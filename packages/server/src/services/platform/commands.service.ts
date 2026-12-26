import { and, eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { commandOperationKey, type AnyOperation } from '@zenith/shared/core';
import { listAllOperations } from '@zenith/shared/contracts';
import type { CommandStatusView } from '@zenith/shared/platform';
import { db } from '../../db';
import { withSystemDbScope } from '../../db/scope';
import { commands, commandEffects, commandResults, type CommandRow } from '../../db/schema';
import { formatDateTime } from '../../lib/datetime';
import { applyDataMaskingToData } from '../../lib/data-mask/boundary';
import logger from '../../lib/logger';
import {
  commandPayloadContext,
  decryptJsonPayload,
  finalizeDurableCommand,
  getCommandForScope,
  type CommandActorContext,
} from '../../lib/command-kernel';

type ErrorCategory = NonNullable<CommandStatusView['errorCategory']>;

const operationByKey = new Map<string, AnyOperation>();
for (const { op } of listAllOperations()) {
  const key = commandOperationKey(op.method, op.fullPath);
  if (!operationByKey.has(key)) operationByKey.set(key, op);
}

function classifyError(command: CommandRow, error: string | null): ErrorCategory | null {
  if (!error && command.status !== 'failed') return null;
  if (command.resultStatus === 503 || /timeout|超时/i.test(error ?? '')) return 'timeout';
  if (command.resultStatus === 409 || /conflict|冲突/i.test(error ?? '')) return 'conflict';
  if (command.resultStatus === 404) return 'not_found';
  if (command.resultStatus === 401 || command.resultStatus === 403) return 'auth';
  if (command.resultStatus === 400 || command.resultStatus === 413 || command.resultStatus === 422) return 'validation';
  if (/provider|channel|adapter|渠道|微信|支付宝|云闪付/i.test(error ?? '')) return 'provider';
  return 'internal';
}

/** 命令结果按原始契约操作声明的敏感字段与当前查看者策略重新脱敏；缺少契约映射时 fail-closed。 */
async function maskCommandResult(command: CommandRow, result: unknown): Promise<unknown> {
  if (result === null || result === undefined) return null;
  const op = operationByKey.get(command.operationKey);
  if (!op) {
    logger.warn('[command-kernel] 命令缺少操作契约映射，拒绝返回结果快照', {
      commandId: command.id,
      operationKey: command.operationKey,
    });
    throw new HTTPException(500, { message: '命令结果缺少脱敏契约映射' });
  }
  return applyDataMaskingToData(op, result);
}

async function mapCommandStatus(command: CommandRow, result: unknown): Promise<CommandStatusView> {
  const error = command.lastError;
  return {
    id: command.id,
    commandType: command.commandType,
    executionMode: command.executionMode,
    status: command.status,
    resultStatus: command.resultStatus ?? null,
    message: command.resultMessage ?? null,
    resourceRef: command.resourceRef ?? null,
    result: await maskCommandResult(command, result),
    error,
    errorCategory: classifyError(command, error),
    createdAt: formatDateTime(command.createdAt),
    updatedAt: formatDateTime(command.updatedAt),
    completedAt: command.completedAt ? formatDateTime(command.completedAt) : null,
  };
}

async function readResultForCommand(command: CommandRow) {
  const [resultRow] = await db.select().from(commandResults).where(eq(commandResults.commandId, command.id)).limit(1);
  return decryptJsonPayload(resultRow?.resultEncrypted, commandPayloadContext('result', command.id));
}

export async function getCommandStatus(id: string, context: CommandActorContext): Promise<CommandStatusView> {
  const found = await getCommandForScope(id, context.scopeKey);
  if (!found) throw new HTTPException(404, { message: '命令不存在' });
  return mapCommandStatus(found.command, found.result);
}

/** 公开命令（如公开支付链接）只能按不可猜测的 commandId 查询，且严格限制在 public scope。 */
export async function getPublicCommandStatus(id: string): Promise<CommandStatusView> {
  return withSystemDbScope('command-public:status', async () => {
    const [command] = await db.select().from(commands).where(eq(commands.id, id)).limit(1);
    if (!command || !command.scopeKey.startsWith('public:')) {
      throw new HTTPException(404, { message: '命令不存在' });
    }
    return mapCommandStatus(command, await readResultForCommand(command));
  });
}

async function loadCommandForAdmin(id: string) {
  return withSystemDbScope('command-admin:load', async () => {
    const [command] = await db.select().from(commands).where(eq(commands.id, id)).limit(1);
    if (!command) throw new HTTPException(404, { message: '命令不存在' });
    return command;
  });
}

async function readStatusForAdmin(id: string): Promise<CommandStatusView> {
  return withSystemDbScope('command-admin:status', async () => {
    const [command] = await db.select().from(commands).where(eq(commands.id, id)).limit(1);
    if (!command) throw new HTTPException(404, { message: '命令不存在' });
    return mapCommandStatus(command, await readResultForCommand(command));
  });
}

/** 管理员重试失败的 durable 命令：只重置 dead 副作用，不打断仍被 Worker 持有的租约。 */
export async function retryFailedCommand(id: string): Promise<CommandStatusView> {
  const command = await loadCommandForAdmin(id);
  if (command.executionMode !== 'durable') throw new HTTPException(409, { message: '仅 durable 命令支持重试' });
  if (command.status === 'succeeded') throw new HTTPException(409, { message: '命令已成功，无需重试' });
  if (command.status === 'pending') throw new HTTPException(409, { message: '命令仍在执行中，请等待其结束' });

  await withSystemDbScope('command-admin:retry', async () => {
    await db.transaction(async (tx) => {
      const reset = await tx
        .update(commandEffects)
        .set({
          status: 'pending',
          attempts: 0,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: sql`now()`,
          lastError: null,
          completedAt: null,
        })
        .where(and(eq(commandEffects.commandId, id), eq(commandEffects.status, 'dead')))
        .returning({ id: commandEffects.id });
      await tx.delete(commandResults).where(eq(commandResults.commandId, id));
      await tx
        .update(commands)
        .set({
          status: 'pending',
          resultStatus: null,
          resultMessage: null,
          lastError: null,
          completedAt: null,
        })
        .where(and(eq(commands.id, id), eq(commands.status, 'failed')));
      // 没有失败副作用（例如仅 finalizer 失败）时，直接在同一事务重新执行 finalizer。
      if (reset.length === 0) {
        const finished = await finalizeDurableCommand(tx, id, command.resourceRef ?? null);
        if (finished === 'failed') {
          throw new HTTPException(409, { message: '命令重试仍失败，请查看命令错误' });
        }
      }
    });
  });
  return readStatusForAdmin(id);
}

/** 管理员将 dead 副作用重新投递；命令若已 failed 则恢复 pending 以便完成后自动终结。 */
export async function redeliverDeadCommandEffects(id: string): Promise<CommandStatusView> {
  const command = await loadCommandForAdmin(id);
  if (command.executionMode !== 'durable') throw new HTTPException(409, { message: '仅 durable 命令支持副作用重投' });
  await withSystemDbScope('command-admin:redeliver', async () => {
    await db.transaction(async (tx) => {
      const reset = await tx
        .update(commandEffects)
        .set({
          status: 'pending',
          attempts: 0,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: sql`now()`,
          lastError: null,
          completedAt: null,
        })
        .where(and(eq(commandEffects.commandId, id), eq(commandEffects.status, 'dead')))
        .returning({ id: commandEffects.id });
      if (reset.length === 0) return;
      await tx.delete(commandResults).where(eq(commandResults.commandId, id));
      await tx
        .update(commands)
        .set({
          status: 'pending',
          resultStatus: null,
          resultMessage: null,
          lastError: null,
          completedAt: null,
          updatedAt: sql`now()`,
        })
        .where(and(eq(commands.id, id), eq(commands.status, 'failed')));
    });
  });
  return readStatusForAdmin(id);
}
