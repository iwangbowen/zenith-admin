import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  COMMAND_EFFECT_HANDLER_TIMEOUT_MS,
  COMMAND_EFFECT_HEARTBEAT_MS,
  COMMAND_EFFECT_LEASE_MS,
} from '@zenith/shared/core';
import { db } from '../../db';
import { withDbScope, withSystemDbScope } from '../../db/scope';
import { commands, commandEffects, commandResults, type CommandEffectRow, type CommandRow } from '../../db/schema';
import { commandPayloadContext, decryptJsonPayload, tryEncryptJsonPayload } from './encoding';
import { dbScopeForStoredCommand } from './context';
import { ensureCommandEffectHandlersRegistered } from './effects';
import { runWithCommandId } from './command-context';
import { finalizeDurableCommand } from './execute';
import { recordCommandCleanupDeleted, recordCommandEffectOutcome } from './metrics';
import { runWithCorrelationId } from '../trace-context';
import { withPersistedBusinessSpan } from '../telemetry-context';
import logger from '../logger';

export type ClaimedCommandEffect = {
  readonly id: string;
  readonly commandId: string;
  readonly tenantId: number | null;
  readonly effectKey: string;
  readonly effectType: string;
  readonly payloadEncrypted: Buffer | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly leaseOwner: string;
  readonly traceParent?: string | null;
  readonly traceState?: string | null;
};

export interface CommandEffectContext {
  readonly commandId: string;
  readonly commandType: string;
  readonly effectKey: string;
  readonly effectType: string;
  /** 确定性幂等键：command:<commandId>:effect:<effectKey>，幂等副作用必须透传给外部系统或业务分配器。 */
  readonly idempotencyKey: string;
  readonly tenantId: number | null;
  readonly scopeKey: string;
  readonly payload: unknown;
}

/** Effect handler 可返回该结构，把最终业务结果、消息与资源引用写入命令快照。 */
export interface CommandEffectResult<T = unknown> {
  readonly data: T;
  readonly message?: string;
  readonly status?: number;
  readonly resourceRef?: { type: string; id: string | number } | null;
}

export type CommandEffectHandler = (context: CommandEffectContext) => Promise<unknown>;

function isCommandEffectResult(value: unknown): value is CommandEffectResult {
  return Boolean(value && typeof value === 'object' && 'data' in (value as Record<string, unknown>));
}

const effectHandlers = new Map<string, CommandEffectHandler>();

export function registerCommandEffectHandler(effectType: string, handler: CommandEffectHandler): void {
  effectHandlers.set(effectType, handler);
}

/** 永久失败：不再重试，直接进入 dead。 */
export class PermanentCommandEffectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentCommandEffectError';
  }
}

function leaseOwnerId(): string {
  return `cmd-${hostname().slice(0, 24)}-${process.pid}-${randomUUID().slice(0, 8)}`;
}

function failureStatus(error: unknown): number {
  return error instanceof HTTPException ? error.status : 500;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2048);
}

async function failCommandsAndSiblings(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  commandIds: readonly string[],
  resultStatus: number,
  message: string,
): Promise<void> {
  if (commandIds.length === 0) return;
  await tx
    .update(commandEffects)
    .set({
      status: 'dead',
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: message,
      completedAt: new Date(),
    })
    .where(and(inArray(commandEffects.commandId, commandIds), inArray(commandEffects.status, ['pending', 'leased'])));
  await tx.delete(commandResults).where(inArray(commandResults.commandId, commandIds));
  await tx
    .update(commands)
    .set({
      status: 'failed',
      resultStatus,
      resultMessage: message.slice(0, 256),
      lastError: message,
      completedAt: new Date(),
    })
    .where(and(inArray(commands.id, commandIds), eq(commands.status, 'pending')));
}

/**
 * 领取到期命令副作用：
 * 1. 先把“租约过期且尝试次数耗尽”的 leased 记录收口为 dead，并失败其命令 / 兄弟 effect；
 * 2. 再领取 pending 到期或仍有尝试次数的过期 leased 记录。
 */
export async function claimDueCommandEffects(limit = 16): Promise<ClaimedCommandEffect[]> {
  if (limit <= 0) return [];
  const owner = leaseOwnerId();
  const capped = Math.min(Math.floor(limit), 64);
  return withSystemDbScope('command-kernel:claim-effects', async () => {
    return db.transaction(async (tx) => {
      const expiredDead = await tx.execute<{ commandId: string }>(sql`
        with expired as (
          select e.id
          from command_effects e
          where e.status = 'leased'
            and e.lease_expires_at <= now()
            and e.attempts >= e.max_attempts
          order by e.lease_expires_at, e.id
          limit ${capped}
          for no key update skip locked
        )
        update command_effects e
        set status = 'dead',
            lease_owner = null,
            lease_expires_at = null,
            last_error = coalesce(e.last_error, '副作用租约过期且重试次数耗尽'),
            completed_at = now(),
            updated_at = now()
        from expired x
        where e.id = x.id
        returning e.command_id as "commandId"
      `);
      const deadCommandIds = new Set([...expiredDead].map((row) => row.commandId));
      if (deadCommandIds.size > 0) {
        await failCommandsAndSiblings(tx, [...deadCommandIds], 504, '副作用租约过期且重试次数耗尽');
        for (let i = 0; i < deadCommandIds.size; i++) recordCommandEffectOutcome('dead');
      }

      const remaining = Math.max(0, capped - deadCommandIds.size);
      if (remaining === 0) return [];

      const rows = await tx.execute<ClaimedCommandEffect>(sql`
        with candidates as (
          select e.id
          from command_effects e
          where (
              (e.status = 'pending' and e.next_run_at <= now())
              or (e.status = 'leased' and e.lease_expires_at <= now())
            )
            and e.attempts < e.max_attempts
            and exists (
              select 1 from commands c where c.id = e.command_id and c.status = 'pending'
            )
          order by e.next_run_at, e.id
          limit ${remaining}
          for no key update of e skip locked
        )
        update command_effects e
        set status = 'leased',
            attempts = e.attempts + 1,
            lease_owner = ${owner},
            lease_expires_at = now() + (${COMMAND_EFFECT_LEASE_MS}::integer) * interval '1 millisecond',
            updated_at = now()
        from candidates c
        where e.id = c.id
        returning e.id,
                  e.command_id as "commandId",
                  e.tenant_id as "tenantId",
                  e.effect_key as "effectKey",
                  e.effect_type as "effectType",
                  e.payload_encrypted as "payloadEncrypted",
                  e.attempts,
                  e.max_attempts as "maxAttempts",
                  e.lease_owner as "leaseOwner",
                  e.trace_parent as "traceParent",
                  e.trace_state as "traceState"
      `);
      return [...rows];
    });
  });
}

async function loadCommandForEffect(commandId: string): Promise<CommandRow | null> {
  return withSystemDbScope('command-kernel:load-effect-command', async () => {
    const [row] = await db.select().from(commands).where(eq(commands.id, commandId)).limit(1);
    return row ?? null;
  });
}

async function markEffectFailed(claimed: ClaimedCommandEffect, error: unknown, permanent: boolean): Promise<void> {
  const message = errorMessage(error);
  const dead = permanent || claimed.attempts >= claimed.maxAttempts;
  await withSystemDbScope('command-kernel:settle-effect-failure', async () => {
    await db.transaction(async (tx) => {
      if (dead) {
        const updated = await tx
          .update(commandEffects)
          .set({
            status: 'dead',
            lastError: message,
            leaseOwner: null,
            leaseExpiresAt: null,
            completedAt: new Date(),
          })
          .where(
            and(
              eq(commandEffects.id, claimed.id),
              eq(commandEffects.leaseOwner, claimed.leaseOwner),
              eq(commandEffects.status, 'leased'),
            ),
          )
          .returning({ id: commandEffects.id });
        if (updated.length === 0) return;
        await failCommandsAndSiblings(tx, [claimed.commandId], failureStatus(error), message);
        recordCommandEffectOutcome('dead');
        return;
      }
      const backoffMs = Math.min(300_000, 1000 * 2 ** Math.min(claimed.attempts, 8));
      const updated = await tx
        .update(commandEffects)
        .set({
          status: 'pending',
          lastError: message,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: sql`now() + (${backoffMs} * interval '1 millisecond')`,
        })
        .where(
          and(
            eq(commandEffects.id, claimed.id),
            eq(commandEffects.leaseOwner, claimed.leaseOwner),
            eq(commandEffects.status, 'leased'),
          ),
        )
        .returning({ id: commandEffects.id });
      if (updated.length > 0) recordCommandEffectOutcome('retry');
    });
  });
}

async function confirmEffectSuccess(
  claimed: ClaimedCommandEffect,
  command: CommandRow,
  outcome: unknown,
): Promise<void> {
  const scope = dbScopeForStoredCommand(command.scopeMode, command.tenantId);
  let resultPayload: { encrypted: Buffer; bytes: number } | null | undefined;
  if (isCommandEffectResult(outcome)) {
    resultPayload = tryEncryptJsonPayload(outcome.data, '结果', commandPayloadContext('result', claimed.commandId));
  }
  let confirmed = false;
  await withDbScope(scope, async () => {
    await db.transaction(async (tx) => {
      const updated = await tx
        .update(commandEffects)
        .set({
          status: 'succeeded',
          lastError: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(commandEffects.id, claimed.id),
            eq(commandEffects.leaseOwner, claimed.leaseOwner),
            eq(commandEffects.status, 'leased'),
          ),
        )
        .returning({ id: commandEffects.id });
      if (updated.length === 0) return;
      confirmed = true;

      if (isCommandEffectResult(outcome)) {
        if (resultPayload) {
          await tx
            .insert(commandResults)
            .values({
              commandId: claimed.commandId,
              tenantId: command.tenantId,
              resultEncrypted: resultPayload.encrypted,
              resultBytes: resultPayload.bytes,
            })
            .onConflictDoUpdate({
              target: commandResults.commandId,
              set: { resultEncrypted: resultPayload.encrypted, resultBytes: resultPayload.bytes },
            });
        }
        await tx
          .update(commands)
          .set({
            resultStatus: outcome.status ?? 200,
            resultMessage: resultPayload
              ? (outcome.message ?? 'success').slice(0, 256)
              : '命令已执行，结果快照超过大小上限',
            ...(outcome.resourceRef !== undefined ? { resourceRef: outcome.resourceRef } : {}),
          })
          .where(eq(commands.id, claimed.commandId));
      }

      if (command.executionMode !== 'durable') return;

      // 先锁命令行，保证多 effect 并发完成时只有一个事务判定剩余并执行终结。
      const [current] = await tx
        .select()
        .from(commands)
        .where(eq(commands.id, claimed.commandId))
        .for('update')
        .limit(1);
      if (!current || current.status !== 'pending') return;

      const active = await tx
        .select({ id: commandEffects.id })
        .from(commandEffects)
        .where(
          and(eq(commandEffects.commandId, claimed.commandId), inArray(commandEffects.status, ['pending', 'leased'])),
        )
        .limit(1);
      if (active.length > 0) return;

      const [dead] = await tx
        .select({ lastError: commandEffects.lastError })
        .from(commandEffects)
        .where(and(eq(commandEffects.commandId, claimed.commandId), eq(commandEffects.status, 'dead')))
        .limit(1);
      if (dead) {
        const message = dead.lastError ?? '命令副作用失败';
        await failCommandsAndSiblings(tx, [claimed.commandId], 500, message);
        return;
      }

      await finalizeDurableCommand(tx, claimed.commandId, current.resourceRef ?? null);
    });
  });
  if (confirmed) recordCommandEffectOutcome('succeeded');
}

/** 执行一个已领取的 effect；Handler 在命令所属租户 / 平台作用域内运行，并保持租约心跳。 */
export async function executeClaimedCommandEffect(claimed: ClaimedCommandEffect): Promise<void> {
  await ensureCommandEffectHandlersRegistered();
  const handler = effectHandlers.get(claimed.effectType);
  if (!handler) {
    await markEffectFailed(claimed, new Error(`未注册的命令副作用处理器：${claimed.effectType}`), true);
    return;
  }
  const command = await loadCommandForEffect(claimed.commandId);
  if (!command) {
    await markEffectFailed(claimed, new Error('命令记录不存在'), true);
    return;
  }
  if (command.status !== 'pending') {
    await withSystemDbScope('command-kernel:skip-terminal-effect', async () => {
      await db
        .update(commandEffects)
        .set({
          status: 'dead',
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: `命令状态为 ${command.status}，不再执行副作用`,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(commandEffects.id, claimed.id),
            eq(commandEffects.leaseOwner, claimed.leaseOwner),
            eq(commandEffects.status, 'leased'),
          ),
        );
    });
    return;
  }

  let payload: unknown;
  try {
    payload = decryptJsonPayload(
      claimed.payloadEncrypted,
      commandPayloadContext('effect', command.id, claimed.effectKey),
    );
  } catch (error) {
    await markEffectFailed(claimed, error, true);
    return;
  }

  const scope = dbScopeForStoredCommand(command.scopeMode, command.tenantId);
  const heartbeat = setInterval(() => {
    void withSystemDbScope('command-kernel:effect-heartbeat', async () => {
      await db
        .update(commandEffects)
        .set({
          leaseExpiresAt: sql`now() + (${COMMAND_EFFECT_LEASE_MS}::integer) * interval '1 millisecond'`,
        })
        .where(
          and(
            eq(commandEffects.id, claimed.id),
            eq(commandEffects.leaseOwner, claimed.leaseOwner),
            eq(commandEffects.status, 'leased'),
          ),
        );
    }).catch((error) => logger.warn('[command-kernel] effect lease heartbeat failed', { error }));
  }, COMMAND_EFFECT_HEARTBEAT_MS);
  heartbeat.unref?.();

  try {
    const handlerPromise = withPersistedBusinessSpan(
      'zenith.command_effect.execute',
      { traceParent: claimed.traceParent ?? null, traceState: claimed.traceState ?? null },
      () =>
        runWithCorrelationId(command.correlationId ?? command.id, () =>
          runWithCommandId(command.id, () =>
            withDbScope(scope, () =>
              handler({
                commandId: command.id,
                commandType: command.commandType,
                effectKey: claimed.effectKey,
                effectType: claimed.effectType,
                idempotencyKey: `command:${command.id}:effect:${claimed.effectKey}`,
                tenantId: command.tenantId,
                scopeKey: command.scopeKey,
                payload,
              }),
            ),
          ),
        ),
      {
        'zenith.async.kind': 'command_effect',
        'zenith.command.id': command.id,
        'zenith.command.effect_type': claimed.effectType,
        'zenith.command.attempt': claimed.attempts,
      },
      { linkCurrent: true },
    );
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      handlerPromise,
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(
          () => reject(new Error(`命令副作用执行超过 ${COMMAND_EFFECT_HANDLER_TIMEOUT_MS}ms 超时`)),
          COMMAND_EFFECT_HANDLER_TIMEOUT_MS,
        );
      }),
    ]).finally(() => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    });
    await confirmEffectSuccess(claimed, command, outcome);
  } catch (error) {
    // Handler 超时后原 Promise 仍可能在后台结束；这里吞掉其后续拒绝，避免未处理异常。
    if (error instanceof Error && error.message.includes('超时')) void Promise.resolve();
    const permanent =
      error instanceof PermanentCommandEffectError || (error instanceof HTTPException && error.status < 500);
    await markEffectFailed(claimed, error, permanent).catch((markError) =>
      logger.error('[command-kernel] mark effect failed error', { error: markError }),
    );
  } finally {
    clearInterval(heartbeat);
  }
}

/** 供 ledger worker 逐项执行；返回摘要供系统任务日志展示。 */
export async function executeClaimedCommandEffectsBatch(items: readonly ClaimedCommandEffect[]): Promise<string> {
  for (const item of items) {
    await executeClaimedCommandEffect(item);
  }
  return `处理 ${items.length} 个命令副作用`;
}

/** 测试 / 任务入口：领取并执行一批到期 effect。 */
export async function processDueCommandEffects(limit = 16): Promise<{ claimed: number; executed: number }> {
  const claimed = await claimDueCommandEffects(limit);
  let executed = 0;
  for (const item of claimed) {
    await executeClaimedCommandEffect(item);
    executed += 1;
  }
  return { claimed: claimed.length, executed };
}

/** 清理到期的终态命令；先删子表再删主表，仍存在活跃副作用的命令不清理。 */
export async function cleanupExpiredCommands(batchSize = 1000): Promise<number> {
  const capped = Math.max(1, Math.min(Math.floor(batchSize), 5000));
  return withSystemDbScope('command-kernel:cleanup-expired', async () => {
    const deleted = await db.transaction(async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        select c.id from commands c
        where c.expires_at is not null and c.expires_at <= clock_timestamp()
          and c.status in ('succeeded', 'failed')
          and not exists (
            select 1 from command_effects e
            where e.command_id = c.id and e.status in ('pending', 'leased')
          )
        order by c.expires_at, c.id
        limit ${capped}
        for no key update skip locked
      `);
      const ids = [...rows].map((row) => row.id);
      if (ids.length === 0) return 0;
      await tx.delete(commandEffects).where(inArray(commandEffects.commandId, ids));
      await tx.delete(commandResults).where(inArray(commandResults.commandId, ids));
      await tx.delete(commands).where(inArray(commands.id, ids));
      return ids.length;
    });
    recordCommandCleanupDeleted(deleted);
    return deleted;
  });
}

export type { CommandEffectRow };
