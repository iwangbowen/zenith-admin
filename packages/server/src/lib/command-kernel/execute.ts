import { randomUUID } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { and, eq, sql } from 'drizzle-orm';
import {
  COMMAND_DEFAULT_RETENTION_SECONDS,
  COMMAND_DEFAULT_SYNC_TIMEOUT_MS,
  COMMAND_DURABLE_ACCEPT_TIMEOUT_MS,
  COMMAND_DURABLE_DEFAULT_RETENTION_SECONDS,
  COMMAND_EFFECT_DEFAULT_MAX_ATTEMPTS,
  COMMAND_EFFECT_IDEMPOTENT_DEFAULT_MAX_ATTEMPTS,
  COMMAND_EFFECT_MAX_ATTEMPTS_CAP,
  COMMAND_LOCK_TIMEOUT_MS,
  COMMAND_MAX_SYNC_TIMEOUT_MS,
  COMMAND_REQUEST_HASH_VERSION,
  InvalidCommandKeyError,
  normalizeIdempotencyKey,
  type CommandEffectRetryPolicy,
  type CommandEffectStatus,
  type CommandExecutionMode,
  type CommandRequestInput,
  type CommandResourceRef,
  type CommandStatus,
} from '@zenith/shared/core';
import { db, withDbExecutor } from '../../db';
import { withDbScope } from '../../db/scope';
import { commands, commandEffects, commandResults } from '../../db/schema';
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
import {
  commandPayloadContext,
  decryptJsonPayload,
  encryptJsonPayload,
  hashCommandRequest,
  hashIdempotencyKey,
  tryEncryptJsonPayload,
} from './encoding';
import { ensureCommandEffectHandlersRegistered } from './effects';
import { runWithCommandId } from './command-context';
import { recordCommandOutcome, recordCommandRejection } from './metrics';
import { currentPersistedOtelContext } from '../telemetry-context';
import { COMMAND_ERROR_REASONS } from './reasons';

export interface CommandEffectInput {
  readonly effectKey: string;
  readonly effectType: string;
  readonly payload?: unknown;
  /** 默认 none：只执行一次；只有声明 idempotent 并实现确定性幂等键的副作用才允许自动重试。 */
  readonly retryPolicy?: CommandEffectRetryPolicy;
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
  readonly operationKey: string;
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
  readonly operationKey: string;
  readonly commandType: string;
  readonly idempotencyKey: string;
  readonly idempotencyMode?: 'required' | 'derived';
  readonly input?: CommandRequestInput;
  readonly retentionSeconds?: number;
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

function resolveEffectRetry(effect: CommandEffectInput): {
  retryPolicy: CommandEffectRetryPolicy;
  maxAttempts: number;
} {
  const retryPolicy = effect.retryPolicy ?? 'none';
  const requested = effect.maxAttempts;
  if (requested !== undefined && (!Number.isInteger(requested) || requested < 1)) {
    throw new CommandKernelError(500, '命令副作用重试次数配置非法', 'invalid_command_effect');
  }
  if (retryPolicy === 'none') {
    if (requested !== undefined && requested > 1) {
      throw new CommandKernelError(500, '非幂等副作用不能配置自动重试', 'invalid_command_effect');
    }
    return { retryPolicy, maxAttempts: COMMAND_EFFECT_DEFAULT_MAX_ATTEMPTS };
  }
  const maxAttempts = Math.min(
    Math.max(1, requested ?? COMMAND_EFFECT_IDEMPOTENT_DEFAULT_MAX_ATTEMPTS),
    COMMAND_EFFECT_MAX_ATTEMPTS_CAP,
  );
  return { retryPolicy, maxAttempts };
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
    const { retryPolicy, maxAttempts } = resolveEffectRetry(effect);
    const payload = encryptJsonPayload(
      effect.payload ?? null,
      '副作用',
      commandPayloadContext('effect', commandId, effect.effectKey),
    );
    return {
      commandId,
      tenantId,
      effectKey: effect.effectKey,
      effectType: effect.effectType,
      payloadEncrypted: payload.encrypted,
      retryPolicy,
      maxAttempts,
      nextRunAt: sql`now()`,
      ...currentPersistedOtelContext(),
    };
  });
  await tx.insert(commandEffects).values(rows);
}

function mapTransactionError(error: unknown, timeoutMs: number): never {
  if (error instanceof CommandKernelError) throw error;
  const code = getPgErrorCode(error);
  if (code === '55P03' || code === '40001') throw commandInProgressError();
  if (code === '57014' || code === '25P04') throw new CommandKernelTimeoutError(timeoutMs);
  throw error;
}

function recordCommandFailure(commandType: string, mode: 'sync' | 'durable', error: unknown, startedAt: number): never {
  if (error instanceof CommandKernelError) recordCommandRejection(String(error.reason));
  else if (error instanceof HTTPException) recordCommandRejection(`http_${error.status}`);
  else recordCommandRejection('internal_error');
  recordCommandOutcome({
    commandType,
    mode,
    status: 'failed',
    replayed: false,
    durationMs: Date.now() - startedAt,
  });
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

async function loadResult(tx: DbTransaction, commandId: string) {
  const [row] = await tx.select().from(commandResults).where(eq(commandResults.commandId, commandId)).limit(1);
  return row;
}

async function writeResultSnapshot(
  tx: DbTransaction,
  commandId: string,
  tenantId: number | null,
  payload: { encrypted: Buffer; bytes: number },
): Promise<void> {
  await tx
    .insert(commandResults)
    .values({
      commandId,
      tenantId,
      resultEncrypted: payload.encrypted,
      resultBytes: payload.bytes,
    })
    .onConflictDoUpdate({
      target: commandResults.commandId,
      set: { resultEncrypted: payload.encrypted, resultBytes: payload.bytes },
    });
}

function assertSameRequest(existing: { requestHash: string; requestHashVersion: number }, requestHash: string): void {
  if (existing.requestHash !== requestHash || existing.requestHashVersion !== COMMAND_REQUEST_HASH_VERSION) {
    throw commandConflictError();
  }
}

/**
 * 执行同步轻量命令：非阻塞抢占、幂等回放、预算与结果加密落库。
 * Handler 只做数据库写入；成功才写一条 succeeded 命令账本，失败随业务事务回滚。
 */
export async function executeSyncCommand<T>(request: SyncCommandRequest<T>): Promise<CommandOutcome<T>> {
  const mode = request.idempotencyMode ?? 'required';
  const idempotencyKey = resolveKey(request.idempotencyKey, mode);
  const keyHash = hashIdempotencyKey(idempotencyKey);
  const input = request.input ?? {};
  const { requestHash } = hashCommandRequest(request.commandType, input, request.canonicalize);
  const timeoutMs = resolveSyncTimeout(request.maxExecutionMs);
  const lockKey = `command:${request.context.scopeKey}:${request.commandType}:${keyHash}`;
  const commandId = randomUUID();
  const startedAt = Date.now();

  let committedTx: DbTransaction | undefined;
  try {
    const commandScope = dbScopeForStoredCommand(request.context.scopeMode, request.context.tenantId);
    const outcome = await withDbScope(commandScope, () =>
      db.transaction<CommandOutcome<T>>(async (tx) => {
        committedTx = tx;
        await tx.execute(
          sql`select set_config('statement_timeout', ${String(timeoutMs)}, true), set_config('transaction_timeout', ${String(timeoutMs)}, true), set_config('lock_timeout', ${String(COMMAND_LOCK_TIMEOUT_MS)}, true), set_config('idle_in_transaction_session_timeout', '5000', true)`,
        );
        await lockCommandKey(tx, lockKey);

        const existing = await findExistingCommand(tx, request.context.scopeKey, request.commandType, keyHash);
        if (existing) {
          assertSameRequest(existing, requestHash);
          if (existing.status === 'pending') throw commandInProgressError();
          if (existing.status !== 'succeeded') {
            throw new CommandKernelError(
              existing.resultStatus ?? 409,
              existing.lastError ?? '相同幂等键的原始请求已失败',
              'idempotency_original_failed',
            );
          }
          const resultRow = await loadResult(tx, existing.id);
          if (!resultRow?.resultEncrypted) {
            throw new CommandKernelError(500, '命令结果快照缺失', COMMAND_ERROR_REASONS.payloadCorrupt);
          }
          const data = decryptJsonPayload<T>(
            resultRow.resultEncrypted,
            commandPayloadContext('result', existing.id),
          ) as T;
          return {
            commandId: existing.id,
            replayed: true,
            status: existing.resultStatus ?? 200,
            message: existing.resultMessage ?? 'success',
            data,
            resourceRef: existing.resourceRef ?? null,
          };
        }

        const result = await runWithCommandId(commandId, () =>
          runWithCommandTransaction(tx, () =>
            withDbExecutor(tx, () => request.run({ tx, commandId, context: request.context })),
          ),
        );
        const resultStatus = result.status ?? 200;
        const message = result.message ?? 'success';
        const resourceRef = result.resourceRef ?? null;
        const resultPayload = encryptJsonPayload(result.data, '结果', commandPayloadContext('result', commandId));

        await tx.insert(commands).values({
          id: commandId,
          tenantId: request.context.tenantId,
          scopeMode: request.context.scopeMode,
          scopeKey: request.context.scopeKey,
          operationKey: request.operationKey,
          commandType: request.commandType,
          idempotencyKeyHash: keyHash,
          requestHash,
          requestHashVersion: COMMAND_REQUEST_HASH_VERSION,
          executionMode: 'sync',
          status: 'succeeded',
          resultStatus,
          resultMessage: message.slice(0, 256),
          resourceRef,
          correlationId: request.context.correlationId,
          expiresAt: expiresAt(request.retentionSeconds, COMMAND_DEFAULT_RETENTION_SECONDS),
          completedAt: new Date(),
        });
        await writeResultSnapshot(tx, commandId, request.context.tenantId, {
          encrypted: resultPayload.encrypted,
          bytes: resultPayload.bytes,
        });
        await insertEffects(tx, commandId, request.context.tenantId, result.effects);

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
  const lockKey = `command:${request.context.scopeKey}:${request.commandType}:${keyHash}`;
  const commandId = randomUUID();
  const startedAt = Date.now();

  let committedTx: DbTransaction | undefined;
  try {
    const commandScope = dbScopeForStoredCommand(request.context.scopeMode, request.context.tenantId);
    const outcome = await withDbScope(commandScope, () =>
      db.transaction<DurableCommandOutcome>(async (tx) => {
        committedTx = tx;
        await tx.execute(
          sql`select set_config('statement_timeout', ${String(COMMAND_DURABLE_ACCEPT_TIMEOUT_MS)}, true), set_config('transaction_timeout', ${String(COMMAND_DURABLE_ACCEPT_TIMEOUT_MS)}, true), set_config('lock_timeout', ${String(COMMAND_LOCK_TIMEOUT_MS)}, true), set_config('idle_in_transaction_session_timeout', '5000', true)`,
        );
        await lockCommandKey(tx, lockKey);

        const existing = await findExistingCommand(tx, request.context.scopeKey, request.commandType, keyHash);
        if (existing) {
          assertSameRequest(existing, requestHash);
          const resultRow = await loadResult(tx, existing.id);
          return {
            commandId: existing.id,
            replayed: true,
            status: existing.status,
            resourceRef: existing.resourceRef ?? null,
            result: resultRow?.resultEncrypted
              ? decryptJsonPayload(resultRow.resultEncrypted, commandPayloadContext('result', existing.id))
              : null,
          };
        }

        await tx.insert(commands).values({
          id: commandId,
          tenantId: request.context.tenantId,
          scopeMode: request.context.scopeMode,
          scopeKey: request.context.scopeKey,
          operationKey: request.operationKey,
          commandType: request.commandType,
          idempotencyKeyHash: keyHash,
          requestHash,
          requestHashVersion: COMMAND_REQUEST_HASH_VERSION,
          executionMode: 'durable',
          status: 'pending',
          correlationId: request.context.correlationId,
          expiresAt: expiresAt(request.retentionSeconds, COMMAND_DURABLE_DEFAULT_RETENTION_SECONDS),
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
        let status: CommandStatus = 'pending';
        if (effects.length === 0) {
          status = await finalizeDurableCommand(tx, commandId, resourceRef);
        }
        return {
          commandId,
          replayed: false,
          status,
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
      mapTransactionError(error, COMMAND_DURABLE_ACCEPT_TIMEOUT_MS);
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

/**
 * 终结 durable 命令：锁定命令行后在当前事务内执行 finalizer 并写结果快照。
 * finalizer / 结果序列化失败只把命令标为 failed，不回滚已成功的副作用，避免外部副作用重跑。
 */
export async function finalizeDurableCommand(
  tx: DbTransaction,
  commandId: string,
  resourceRef: CommandResourceRef | null,
): Promise<CommandStatus> {
  await ensureCommandEffectHandlersRegistered();
  const [command] = await tx.select().from(commands).where(eq(commands.id, commandId)).for('update').limit(1);
  if (!command) return 'failed';
  if (command.status === 'succeeded' || command.status === 'failed') return command.status;
  const finalizer = finalizers.get(command.commandType);
  let resultData: unknown;
  let hasResultData = false;
  let resultStatus = command.resultStatus ?? 200;
  let resultMessage = command.resultMessage ?? 'success';
  let finalResourceRef = resourceRef ?? command.resourceRef ?? null;

  if (finalizer) {
    try {
      const result = await runWithCommandId(commandId, () =>
        withDbExecutor(tx, () =>
          finalizer({
            tx,
            commandId,
            tenantId: command.tenantId,
            resourceRef: finalResourceRef,
          }),
        ),
      );
      if (result) {
        if (result.data !== undefined) {
          resultData = result.data;
          hasResultData = true;
        }
        resultStatus = result.status ?? 200;
        resultMessage = result.message ?? 'success';
        if (result.resourceRef !== undefined) finalResourceRef = result.resourceRef;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await tx
        .update(commands)
        .set({
          status: 'failed',
          resultStatus: error instanceof HTTPException ? error.status : 500,
          resultMessage: message.slice(0, 256),
          lastError: message,
          resourceRef: finalResourceRef,
          completedAt: new Date(),
        })
        .where(eq(commands.id, commandId));
      return 'failed';
    }
  }

  if (hasResultData) {
    const payload = tryEncryptJsonPayload(resultData, '结果', commandPayloadContext('result', commandId));
    if (payload) {
      await writeResultSnapshot(tx, commandId, command.tenantId, payload);
    } else if (!resultMessage || resultMessage === 'success') {
      resultMessage = '命令已执行，结果快照超过大小上限';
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
  return 'succeeded';
}

export async function loadCommandResult<T>(
  tx: DbTransaction | typeof db,
  payloadEncrypted: Buffer | null | undefined,
  context: string,
): Promise<T | null> {
  return decryptJsonPayload<T>(payloadEncrypted, context);
}

/** 查询命令状态（调用方必须按 scopeKey 过滤，RLS 同时提供租户隔离）。 */
export async function getCommandForScope(commandId: string, scopeKey: string) {
  const [command] = await db
    .select()
    .from(commands)
    .where(and(eq(commands.id, commandId), eq(commands.scopeKey, scopeKey)))
    .limit(1);
  if (!command) return null;
  const [resultRow] = await db.select().from(commandResults).where(eq(commandResults.commandId, command.id)).limit(1);
  const result = decryptJsonPayload(resultRow?.resultEncrypted, commandPayloadContext('result', command.id));
  return {
    command,
    result,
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
