import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  COMMAND_DEFAULT_RETENTION_SECONDS,
  COMMAND_DEFAULT_SYNC_TIMEOUT_MS,
  COMMAND_DURABLE_DEFAULT_RETENTION_SECONDS,
  COMMAND_EFFECT_DEFAULT_MAX_ATTEMPTS,
  COMMAND_LOCK_TIMEOUT_MS,
  COMMAND_MAX_SYNC_TIMEOUT_MS,
  COMMAND_REQUEST_HASH_VERSION,
  InvalidCommandKeyError,
  normalizeIdempotencyKey,
  type CommandEffectStatus,
  type CommandExecutionMode,
  type CommandRequestInput,
  type CommandResourceRef,
  type CommandStatus,
} from '@zenith/shared/core';
import { db, withDbExecutor } from '../../db';
import { withDbScope } from '../../db/scope';
import { commands, commandEffects, commandPayloads } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { getPgErrorCode } from '../db-errors';
import { flushTransactionEffects, runWithCommandTransaction } from '../transaction-effects';
import { dbScopeForStoredCommand, type CommandActorContext } from './context';
import {
  CommandKernelError,
  CommandKernelTimeoutError,
  commandConflictError,
  commandInProgressError,
  commandKeyInvalidError,
  commandKeyRequiredError,
} from './errors';
import { decryptJsonPayload, encryptJsonPayload, hashCommandRequest, hashIdempotencyKey } from './encoding';
import { ensureCommandEffectHandlersRegistered } from './effects';
import { runWithCommandId } from './command-context';
import { recordCommandOutcome, recordCommandRejection } from './metrics';
import { COMMAND_ERROR_REASONS } from './reasons';

export interface CommandEffectInput {
  readonly effectKey: string;
  readonly effectType: string;
  readonly payload?: unknown;
  readonly maxAttempts?: number;
}

export interface CommandRunContext {
  readonly tx: DbTransaction;
  readonly commandId: string;
  readonly context: CommandActorContext;
}

export interface CommandRunResult<T> {
  readonly data: T;
  readonly message?: string;
  readonly status?: number;
  readonly resourceRef?: CommandResourceRef | null;
  readonly effects?: readonly CommandEffectInput[];
}

export interface SyncCommandRequest<T> {
  readonly context: CommandActorContext;
  readonly commandType: string;
  readonly idempotencyKey: string;
  readonly idempotencyMode?: 'required' | 'derived';
  readonly input?: CommandRequestInput;
  readonly retentionSeconds?: number;
  readonly maxExecutionMs?: number;
  readonly canonicalize?: (input: unknown) => unknown;
  readonly run: (ctx: CommandRunContext) => Promise<CommandRunResult<T>>;
}

export interface CommandOutcome<T = unknown> {
  readonly commandId: string;
  readonly replayed: boolean;
  readonly status: number;
  readonly message: string;
  readonly data: T;
  readonly resourceRef: CommandResourceRef | null;
}

export interface DurableCommandAcceptResult {
  readonly resourceRef?: CommandResourceRef | null;
  readonly effects?: readonly CommandEffectInput[];
}

export interface DurableCommandRequest {
  readonly context: CommandActorContext;
  readonly commandType: string;
  readonly idempotencyKey: string;
  readonly idempotencyMode?: 'required' | 'derived';
  readonly input?: CommandRequestInput;
  readonly retentionSeconds?: number;
  readonly maxAttempts?: number;
  readonly canonicalize?: (input: unknown) => unknown;
  readonly accept: (ctx: CommandRunContext) => Promise<DurableCommandAcceptResult>;
}

export interface DurableCommandOutcome {
  readonly commandId: string;
  readonly replayed: boolean;
  readonly status: CommandStatus;
  readonly resourceRef: CommandResourceRef | null;
  readonly result: unknown;
}

function resolveKey(key: string, mode: 'required' | 'derived'): string {
  if (mode === 'required') {
    let normalized: string | null;
    try {
      normalized = normalizeIdempotencyKey(key);
    } catch (error) {
      if (error instanceof InvalidCommandKeyError) throw commandKeyInvalidError();
      throw error;
    }
    if (!normalized) throw commandKeyRequiredError();
    return normalized;
  }
  const trimmed = key.trim();
  if (!trimmed) throw commandKeyRequiredError();
  if (trimmed.length > 256) throw commandKeyInvalidError();
  return trimmed;
}

function resolveSyncTimeout(maxExecutionMs: number | undefined): number {
  const value = maxExecutionMs ?? COMMAND_DEFAULT_SYNC_TIMEOUT_MS;
  if (!Number.isInteger(value) || value <= 0 || value > COMMAND_MAX_SYNC_TIMEOUT_MS) {
    throw new CommandKernelError(500, '同步命令执行预算配置非法', 'invalid_command_configuration');
  }
  return value;
}

function expiresAt(seconds: number | undefined, fallback: number) {
  // 使用数据库时钟，避免应用节点与 PostgreSQL 时钟漂移导致清理 / 调度提前或延迟。
  const totalSeconds = Math.max(0, Math.floor(seconds ?? fallback));
  return sql`now() + (${totalSeconds} * interval '1 second')`;
}

async function insertEffects(
  tx: DbTransaction,
  commandId: string,
  tenantId: number | null,
  effects: readonly CommandEffectInput[] | undefined,
): Promise<void> {
  if (!effects || effects.length === 0) return;
  const keys = new Set<string>();
  const rows = effects.map((effect) => {
    if (!effect.effectKey || keys.has(effect.effectKey)) {
      throw new CommandKernelError(500, '命令副作用 key 缺失或重复', 'invalid_command_effect');
    }
    keys.add(effect.effectKey);
    const payload = encryptJsonPayload(effect.payload ?? null, '副作用');
    return {
      commandId,
      tenantId,
      effectKey: effect.effectKey,
      effectType: effect.effectType,
      payloadEncrypted: payload.encrypted,
      maxAttempts: effect.maxAttempts ?? COMMAND_EFFECT_DEFAULT_MAX_ATTEMPTS,
      nextRunAt: sql`now()`,
    };
  });
  await tx.insert(commandEffects).values(rows);
}

function mapTransactionError(error: unknown, timeoutMs: number): never {
  if (error instanceof CommandKernelError) throw error;
  const code = getPgErrorCode(error);
  if (code === '55P03' || code === '40001') throw commandInProgressError();
  if (code === '57014') throw new CommandKernelTimeoutError(timeoutMs);
  throw error;
}

function recordCommandFailure(commandType: string, mode: 'sync' | 'durable', error: unknown, startedAt: number): never {
  if (error instanceof CommandKernelError) {
    recordCommandRejection(String(error.reason));
    recordCommandOutcome({
      commandType,
      mode,
      status: 'failed',
      replayed: false,
      durationMs: Date.now() - startedAt,
    });
  }
  throw error;
}

async function lockCommandKey(tx: DbTransaction, lockKey: string): Promise<void> {
  const [lock] = await tx.execute<{ acquired: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${lockKey}, 0)) as acquired`,
  );
  if (!lock?.acquired) throw commandInProgressError();
}

async function findExistingCommand(tx: DbTransaction, scopeKey: string, commandType: string, keyHash: string) {
  const [row] = await tx
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.scopeKey, scopeKey),
        eq(commands.commandType, commandType),
        eq(commands.idempotencyKeyHash, keyHash),
      ),
    )
    .limit(1);
  return row;
}

async function loadPayload(tx: DbTransaction, commandId: string) {
  const [row] = await tx.select().from(commandPayloads).where(eq(commandPayloads.commandId, commandId)).limit(1);
  return row;
}

function assertSameRequest(existing: { requestHash: string; requestHashVersion: number }, requestHash: string): void {
  if (existing.requestHash !== requestHash || existing.requestHashVersion !== COMMAND_REQUEST_HASH_VERSION) {
    throw commandConflictError();
  }
}

/**
 * 执行同步轻量命令：非阻塞抢占、幂等回放、超时预算与结果加密落库。
 * Handler 必须只做数据库写入；外部副作用写入 effects，提交后由 Worker 执行。
 */
export async function executeSyncCommand<T>(request: SyncCommandRequest<T>): Promise<CommandOutcome<T>> {
  const mode = request.idempotencyMode ?? 'required';
  const idempotencyKey = resolveKey(request.idempotencyKey, mode);
  const keyHash = hashIdempotencyKey(idempotencyKey);
  const input = request.input ?? {};
  const { requestHash } = hashCommandRequest(request.commandType, input, request.canonicalize);
  const timeoutMs = resolveSyncTimeout(request.maxExecutionMs);
  const inputPayload = encryptJsonPayload(input, '输入');
  const lockKey = `command:${request.context.scopeKey}:${request.commandType}:${keyHash}`;
  const commandId = randomUUID();
  const startedAt = Date.now();

  let committedTx: DbTransaction | undefined;
  try {
    const commandScope = dbScopeForStoredCommand(request.context.tenantId, request.context.scopeKey);
    const outcome = await withDbScope(commandScope, () =>
      db.transaction<CommandOutcome<T>>(async (tx) => {
        committedTx = tx;
        await tx.execute(
          sql`select set_config('statement_timeout', ${String(timeoutMs)}, true), set_config('lock_timeout', ${String(COMMAND_LOCK_TIMEOUT_MS)}, true), set_config('idle_in_transaction_session_timeout', '5000', true)`,
        );
        await lockCommandKey(tx, lockKey);

        const existing = await findExistingCommand(tx, request.context.scopeKey, request.commandType, keyHash);
        if (existing) {
          assertSameRequest(existing, requestHash);
          if (existing.status === 'pending' || existing.status === 'running') {
            throw commandInProgressError();
          }
          if (existing.status !== 'succeeded') {
            throw new CommandKernelError(
              existing.resultStatus ?? 409,
              existing.resultMessage ?? '相同幂等键的原始请求已失败',
              'idempotency_original_failed',
            );
          }
          const payload = await loadPayload(tx, existing.id);
          const data = decryptJsonPayload<T>(payload?.resultEncrypted) as T;
          return {
            commandId: existing.id,
            replayed: true,
            status: existing.resultStatus ?? 200,
            message: existing.resultMessage ?? 'success',
            data,
            resourceRef: existing.resourceRef ?? null,
          };
        }

        await tx.insert(commands).values({
          id: commandId,
          tenantId: request.context.tenantId,
          scopeKey: request.context.scopeKey,
          commandType: request.commandType,
          idempotencyKeyHash: keyHash,
          requestHash,
          requestHashVersion: COMMAND_REQUEST_HASH_VERSION,
          executionMode: 'sync',
          status: 'running',
          attempts: 1,
          correlationId: request.context.correlationId,
          expiresAt: expiresAt(request.retentionSeconds, COMMAND_DEFAULT_RETENTION_SECONDS),
        });
        await tx.insert(commandPayloads).values({
          commandId,
          tenantId: request.context.tenantId,
          inputEncrypted: inputPayload.encrypted,
          inputBytes: inputPayload.bytes,
        });

        const result = await runWithCommandId(commandId, () =>
          runWithCommandTransaction(tx, () =>
            withDbExecutor(tx, () => request.run({ tx, commandId, context: request.context })),
          ),
        );
        const resultStatus = result.status ?? 200;
        const message = result.message ?? 'success';
        const resourceRef = result.resourceRef ?? null;
        const resultPayload = encryptJsonPayload(result.data, '结果');

        await insertEffects(tx, commandId, request.context.tenantId, result.effects);
        await tx
          .update(commandPayloads)
          .set({
            resultEncrypted: resultPayload.encrypted,
            resultBytes: resultPayload.bytes,
          })
          .where(eq(commandPayloads.commandId, commandId));
        await tx
          .update(commands)
          .set({
            status: 'succeeded',
            resultStatus,
            resultMessage: message.slice(0, 256),
            resourceRef,
            completedAt: new Date(),
            lastError: null,
          })
          .where(eq(commands.id, commandId));

        return {
          commandId,
          replayed: false,
          status: resultStatus,
          message,
          data: result.data,
          resourceRef,
        };
      }),
    );
    if (committedTx) await flushTransactionEffects(committedTx);
    recordCommandOutcome({
      commandType: request.commandType,
      mode: 'sync',
      status: 'succeeded',
      replayed: outcome.replayed,
      durationMs: Date.now() - startedAt,
    });
    return outcome;
  } catch (error) {
    try {
      mapTransactionError(error, timeoutMs);
    } catch (mapped) {
      recordCommandFailure(request.commandType, 'sync', mapped, startedAt);
    }
  }
}

/**
 * 创建 durable 异步命令：只写命令、领域初始状态与 effects；HTTP 线程不执行外部副作用。
 */
export async function createDurableCommand(request: DurableCommandRequest): Promise<DurableCommandOutcome> {
  await ensureCommandEffectHandlersRegistered();
  const mode = request.idempotencyMode ?? 'required';
  const idempotencyKey = resolveKey(request.idempotencyKey, mode);
  const keyHash = hashIdempotencyKey(idempotencyKey);
  const input = request.input ?? {};
  const { requestHash } = hashCommandRequest(request.commandType, input, request.canonicalize);
  const inputPayload = encryptJsonPayload(input, '输入');
  const lockKey = `command:${request.context.scopeKey}:${request.commandType}:${keyHash}`;
  const commandId = randomUUID();
  const startedAt = Date.now();

  let committedTx: DbTransaction | undefined;
  try {
    const commandScope = dbScopeForStoredCommand(request.context.tenantId, request.context.scopeKey);
    const outcome = await withDbScope(commandScope, () =>
      db.transaction<DurableCommandOutcome>(async (tx) => {
        committedTx = tx;
        await tx.execute(
          sql`select set_config('lock_timeout', ${String(COMMAND_LOCK_TIMEOUT_MS)}, true), set_config('idle_in_transaction_session_timeout', '5000', true)`,
        );
        await lockCommandKey(tx, lockKey);

        const existing = await findExistingCommand(tx, request.context.scopeKey, request.commandType, keyHash);
        if (existing) {
          assertSameRequest(existing, requestHash);
          const payload = await loadPayload(tx, existing.id);
          return {
            commandId: existing.id,
            replayed: true,
            status: existing.status,
            resourceRef: existing.resourceRef ?? null,
            result: decryptJsonPayload(payload?.resultEncrypted),
          };
        }

        await tx.insert(commands).values({
          id: commandId,
          tenantId: request.context.tenantId,
          scopeKey: request.context.scopeKey,
          commandType: request.commandType,
          idempotencyKeyHash: keyHash,
          requestHash,
          requestHashVersion: COMMAND_REQUEST_HASH_VERSION,
          executionMode: 'durable',
          status: 'pending',
          maxAttempts: request.maxAttempts ?? 1,
          nextRunAt: sql`now()`,
          correlationId: request.context.correlationId,
          expiresAt: expiresAt(request.retentionSeconds, COMMAND_DURABLE_DEFAULT_RETENTION_SECONDS),
        });
        await tx.insert(commandPayloads).values({
          commandId,
          tenantId: request.context.tenantId,
          inputEncrypted: inputPayload.encrypted,
          inputBytes: inputPayload.bytes,
        });

        const accepted = await runWithCommandId(commandId, () =>
          runWithCommandTransaction(tx, () =>
            withDbExecutor(tx, () => request.accept({ tx, commandId, context: request.context })),
          ),
        );
        const effects = accepted.effects ?? [];
        await insertEffects(tx, commandId, request.context.tenantId, effects);
        const resourceRef = accepted.resourceRef ?? null;
        if (resourceRef) {
          await tx.update(commands).set({ resourceRef }).where(eq(commands.id, commandId));
        }
        if (effects.length === 0) {
          await finalizeDurableCommand(tx, commandId, resourceRef);
        }
        return {
          commandId,
          replayed: false,
          status: effects.length === 0 ? 'succeeded' : 'pending',
          resourceRef,
          result: null,
        };
      }),
    );
    if (committedTx) await flushTransactionEffects(committedTx);
    recordCommandOutcome({
      commandType: request.commandType,
      mode: 'durable',
      status: outcome.status,
      replayed: outcome.replayed,
      durationMs: Date.now() - startedAt,
    });
    return outcome;
  } catch (error) {
    try {
      mapTransactionError(error, COMMAND_DEFAULT_SYNC_TIMEOUT_MS);
    } catch (mapped) {
      recordCommandFailure(request.commandType, 'durable', mapped, startedAt);
    }
  }
}

export type CommandFinalizer = (context: {
  tx: DbTransaction;
  commandId: string;
  tenantId: number | null;
  resourceRef: CommandResourceRef | null;
}) => Promise<{ data?: unknown; message?: string; status?: number; resourceRef?: CommandResourceRef | null } | void>;

const finalizers = new Map<string, CommandFinalizer>();

export function registerCommandFinalizer(commandType: string, finalizer: CommandFinalizer): void {
  finalizers.set(commandType, finalizer);
}

export async function finalizeDurableCommand(
  tx: DbTransaction,
  commandId: string,
  resourceRef: CommandResourceRef | null,
): Promise<void> {
  await ensureCommandEffectHandlersRegistered();
  const [command] = await tx.select().from(commands).where(eq(commands.id, commandId)).limit(1);
  if (!command || command.status === 'succeeded' || command.status === 'failed') return;
  const finalizer = finalizers.get(command.commandType);
  let resultData: unknown = null;
  let resultStatus = command.resultStatus ?? 200;
  let resultMessage = command.resultMessage ?? 'success';
  let finalResourceRef = resourceRef ?? command.resourceRef ?? null;
  let shouldWriteResult = true;
  if (finalizer) {
    const result = await runWithCommandId(commandId, () =>
      withDbExecutor(tx, () =>
        finalizer({
          tx,
          commandId,
          tenantId: command.tenantId,
          resourceRef,
        }),
      ),
    );
    if (result) {
      resultData = result.data ?? null;
      resultStatus = result.status ?? 200;
      resultMessage = result.message ?? 'success';
      if (result.resourceRef !== undefined) finalResourceRef = result.resourceRef;
    }
  }
  const [existingPayload] = await tx
    .select({
      commandId: commandPayloads.commandId,
      resultEncrypted: commandPayloads.resultEncrypted,
    })
    .from(commandPayloads)
    .where(eq(commandPayloads.commandId, commandId))
    .limit(1);
  // Effect handler 已通过 CommandEffectResult 写入结果时，没有 finalizer 就保留该快照。
  if (!finalizer && existingPayload?.resultEncrypted) {
    shouldWriteResult = false;
  }
  if (shouldWriteResult) {
    const payload = encryptJsonPayload(resultData, '结果');
    if (existingPayload) {
      await tx
        .update(commandPayloads)
        .set({ resultEncrypted: payload.encrypted, resultBytes: payload.bytes })
        .where(eq(commandPayloads.commandId, commandId));
    } else {
      await tx.insert(commandPayloads).values({
        commandId,
        tenantId: command.tenantId,
        resultEncrypted: payload.encrypted,
        resultBytes: payload.bytes,
      });
    }
  }
  await tx
    .update(commands)
    .set({
      status: 'succeeded',
      resultStatus,
      resultMessage: resultMessage.slice(0, 256),
      resourceRef: finalResourceRef,
      completedAt: new Date(),
      lastError: null,
    })
    .where(eq(commands.id, commandId));
}

export async function loadCommandResult<T>(
  tx: DbTransaction | typeof db,
  payloadEncrypted: string | null | undefined,
): Promise<T | null> {
  return decryptJsonPayload<T>(payloadEncrypted);
}

/** 查询命令状态（调用方必须按 scopeKey 过滤，RLS 同时提供租户隔离）。 */
export async function getCommandForScope(commandId: string, scopeKey: string) {
  const [command] = await db
    .select()
    .from(commands)
    .where(and(eq(commands.id, commandId), eq(commands.scopeKey, scopeKey)))
    .limit(1);
  if (!command) return null;
  const [payload] = await db.select().from(commandPayloads).where(eq(commandPayloads.commandId, command.id)).limit(1);
  return {
    command,
    payload,
    result: decryptJsonPayload(payload?.resultEncrypted),
  };
}

export function commandStatusLabel(status: CommandStatus): string {
  return status;
}

export function commandEffectStatusLabel(status: CommandEffectStatus): string {
  return status;
}

export function commandExecutionModeLabel(mode: CommandExecutionMode): string {
  return mode;
}

export { COMMAND_ERROR_REASONS };
