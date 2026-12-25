import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { COMMAND_EFFECT_LEASE_MS } from '@zenith/shared/core';
import { db } from '../../db';
import { withDbScope, withSystemDbScope } from '../../db/scope';
import { commands, commandEffects, commandPayloads, type CommandEffectRow, type CommandRow } from '../../db/schema';
import { decryptJsonPayload, encryptJsonPayload } from './encoding';
import { dbScopeForStoredCommand } from './context';
import { ensureCommandEffectHandlersRegistered } from './effects';
import { runWithCommandId } from './command-context';
import { finalizeDurableCommand } from './execute';
import { recordCommandCleanupDeleted, recordCommandEffectOutcome } from './metrics';
import { runWithCorrelationId } from '../trace-context';

export type ClaimedCommandEffect = {
  readonly id: string;
  readonly commandId: string;
  readonly tenantId: number | null;
  readonly effectKey: string;
  readonly effectType: string;
  readonly payloadEncrypted: string | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly leaseOwner: string;
};

export interface CommandEffectContext {
  readonly commandId: string;
  readonly commandType: string;
  readonly effectKey: string;
  readonly effectType: string;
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

/**
 * 领取到期命令副作用。调用方通常已处于 system scope（ledger worker），函数自身也会兜底。
 * 租约过期后可被重新领取，attempts 每次领取递增。
 */
export async function claimDueCommandEffects(limit = 16): Promise<ClaimedCommandEffect[]> {
  if (limit <= 0) return [];
  const owner = leaseOwnerId();
  const capped = Math.min(Math.floor(limit), 64);
  return withSystemDbScope('command-kernel:claim-effects', async () => {
    const rows = await db.execute<ClaimedCommandEffect>(sql`
      with candidates as (
        select id
        from command_effects
        where (
          (status = 'pending' and (next_run_at is null or next_run_at <= now()))
          or (status = 'leased' and lease_expires_at <= now())
        )
          and attempts < max_attempts
        order by coalesce(next_run_at, created_at), id
        limit ${capped}
        for no key update skip locked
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
                e.lease_owner as "leaseOwner"
    `);
    return [...rows];
  });
}

async function loadCommandForEffect(commandId: string): Promise<CommandRow | null> {
  return withSystemDbScope('command-kernel:load-effect-command', async () => {
    const [row] = await db.select().from(commands).where(eq(commands.id, commandId)).limit(1);
    return row ?? null;
  });
}

function failureStatus(error: unknown): number {
  return error instanceof HTTPException ? error.status : 500;
}

async function markEffectFailed(claimed: ClaimedCommandEffect, error: unknown, permanent: boolean): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2048);
  const dead = permanent || claimed.attempts >= claimed.maxAttempts;
  recordCommandEffectOutcome(dead ? 'dead' : 'retry');
  await withSystemDbScope('command-kernel:settle-effect-failure', async () => {
    await db.transaction(async (tx) => {
      if (dead) {
        await tx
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
          );
        const errorPayload = encryptJsonPayload({ message }, '副作用');
        const [payload] = await tx
          .select({ commandId: commandPayloads.commandId })
          .from(commandPayloads)
          .where(eq(commandPayloads.commandId, claimed.commandId))
          .limit(1);
        if (payload) {
          await tx
            .update(commandPayloads)
            .set({ errorEncrypted: errorPayload.encrypted })
            .where(eq(commandPayloads.commandId, claimed.commandId));
        }
        await tx
          .update(commands)
          .set({
            status: 'failed',
            resultStatus: failureStatus(error),
            resultMessage: message.slice(0, 256),
            lastError: message,
            completedAt: new Date(),
          })
          .where(
            and(
              eq(commands.id, claimed.commandId),
              ne(commands.status, 'succeeded'),
              ne(commands.status, 'failed'),
              ne(commands.status, 'cancelled'),
            ),
          );
        return;
      }
      const backoffMs = Math.min(300_000, 1000 * 2 ** Math.min(claimed.attempts, 8));
      await tx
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
        );
    });
  });
}

async function confirmEffectSuccess(
  claimed: ClaimedCommandEffect,
  command: CommandRow,
  outcome: unknown,
): Promise<void> {
  const scope = dbScopeForStoredCommand(command.tenantId, command.scopeKey);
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
        const resultPayload = encryptJsonPayload(outcome.data, '结果');
        const [payload] = await tx
          .select({ commandId: commandPayloads.commandId })
          .from(commandPayloads)
          .where(eq(commandPayloads.commandId, claimed.commandId))
          .limit(1);
        if (payload) {
          await tx
            .update(commandPayloads)
            .set({ resultEncrypted: resultPayload.encrypted, resultBytes: resultPayload.bytes })
            .where(eq(commandPayloads.commandId, claimed.commandId));
        } else {
          await tx.insert(commandPayloads).values({
            commandId: claimed.commandId,
            tenantId: command.tenantId,
            resultEncrypted: resultPayload.encrypted,
            resultBytes: resultPayload.bytes,
          });
        }
        await tx
          .update(commands)
          .set({
            resultStatus: outcome.status ?? 200,
            resultMessage: (outcome.message ?? 'success').slice(0, 256),
            ...(outcome.resourceRef !== undefined ? { resourceRef: outcome.resourceRef } : {}),
          })
          .where(eq(commands.id, claimed.commandId));
      }
      if (command.executionMode !== 'durable') return;
      const remaining = await tx
        .select({ id: commandEffects.id })
        .from(commandEffects)
        .where(and(eq(commandEffects.commandId, claimed.commandId), ne(commandEffects.status, 'succeeded')))
        .limit(1);
      // 同命令存在 failed/dead effect 时不再自动完成，失败收口由 markEffectFailed 负责。
      if (remaining.length > 0) return;
      const [current] = await tx.select().from(commands).where(eq(commands.id, claimed.commandId)).limit(1);
      if (!current || current.status === 'succeeded' || current.status === 'failed') return;
      await finalizeDurableCommand(tx, claimed.commandId, current.resourceRef ?? null);
    });
  });
  if (confirmed) recordCommandEffectOutcome('succeeded');
}

/** 执行一个已领取的 effect；Handler 在命令所属租户作用域内运行，外部调用不得包在数据库事务里。 */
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
  const scope = dbScopeForStoredCommand(command.tenantId, command.scopeKey);
  const payload = decryptJsonPayload(claimed.payloadEncrypted);
  try {
    const outcome = await runWithCorrelationId(command.correlationId ?? command.id, () =>
      runWithCommandId(command.id, () =>
        withDbScope(scope, () =>
          handler({
            commandId: command.id,
            commandType: command.commandType,
            effectKey: claimed.effectKey,
            effectType: claimed.effectType,
            tenantId: command.tenantId,
            scopeKey: command.scopeKey,
            payload,
          }),
        ),
      ),
    );
    await confirmEffectSuccess(claimed, command, outcome);
  } catch (error) {
    const permanent =
      error instanceof PermanentCommandEffectError || (error instanceof HTTPException && error.status < 500);
    await markEffectFailed(claimed, error, permanent);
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

/** 清理到期的终态命令；先删子表再删主表，活跃命令不清理。 */
export async function cleanupExpiredCommands(batchSize = 1000): Promise<number> {
  const capped = Math.max(1, Math.min(Math.floor(batchSize), 5000));
  return withSystemDbScope('command-kernel:cleanup-expired', async () => {
    const deleted = await db.transaction(async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        select id from commands
        where expires_at is not null and expires_at <= clock_timestamp()
          and status in ('succeeded', 'failed', 'cancelled')
        order by expires_at, id
        limit ${capped}
        for no key update skip locked
      `);
      const ids = [...rows].map((row) => row.id);
      if (ids.length === 0) return 0;
      await tx.delete(commandEffects).where(inArray(commandEffects.commandId, ids));
      await tx.delete(commandPayloads).where(inArray(commandPayloads.commandId, ids));
      await tx.delete(commands).where(inArray(commands.id, ids));
      return ids.length;
    });
    recordCommandCleanupDeleted(deleted);
    return deleted;
  });
}

export type { CommandEffectRow };
