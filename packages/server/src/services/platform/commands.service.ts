import { and, eq, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { CommandStatusView } from '@zenith/shared/platform';
import { db } from '../../db';
import { withSystemDbScope } from '../../db/scope';
import { commands, commandEffects, commandPayloads, type CommandPayloadRow, type CommandRow } from '../../db/schema';
import { formatDateTime } from '../../lib/datetime';
import { decryptJsonPayload, getCommandForScope, type CommandActorContext } from '../../lib/command-kernel';

type ErrorCategory = NonNullable<CommandStatusView['errorCategory']>;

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

function mapCommandStatus(
  command: CommandRow,
  payload: CommandPayloadRow | undefined,
  result: unknown,
): CommandStatusView {
  const error = decryptJsonPayload<{ message?: string }>(payload?.errorEncrypted)?.message ?? command.lastError;
  return {
    id: command.id,
    commandType: command.commandType,
    executionMode: command.executionMode,
    status: command.status,
    resultStatus: command.resultStatus ?? null,
    message: command.resultMessage ?? null,
    resourceRef: command.resourceRef ?? null,
    result: result ?? null,
    error,
    errorCategory: classifyError(command, error),
    createdAt: formatDateTime(command.createdAt),
    updatedAt: formatDateTime(command.updatedAt),
    completedAt: command.completedAt ? formatDateTime(command.completedAt) : null,
  };
}

export async function getCommandStatus(id: string, context: CommandActorContext): Promise<CommandStatusView> {
  const found = await getCommandForScope(id, context.scopeKey);
  if (!found) throw new HTTPException(404, { message: '命令不存在' });
  return mapCommandStatus(found.command, found.payload ?? undefined, found.result);
}

/** 公开命令（如公开支付链接）只能按不可猜测的 commandId 查询，且严格限制在 public scope。 */
export async function getPublicCommandStatus(id: string): Promise<CommandStatusView> {
  return withSystemDbScope('command-public:status', async () => {
    const [command] = await db.select().from(commands).where(eq(commands.id, id)).limit(1);
    if (!command || !command.scopeKey.startsWith('public:')) {
      throw new HTTPException(404, { message: '命令不存在' });
    }
    const [payload] = await db.select().from(commandPayloads).where(eq(commandPayloads.commandId, id)).limit(1);
    return mapCommandStatus(command, payload, decryptJsonPayload(payload?.resultEncrypted));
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
    const [payload] = await db.select().from(commandPayloads).where(eq(commandPayloads.commandId, id)).limit(1);
    return mapCommandStatus(command, payload, decryptJsonPayload(payload?.resultEncrypted));
  });
}

/** 管理员重试失败 / 取消的 durable 命令：重置命令与失败副作用，由 Worker 重新领取。 */
export async function retryFailedCommand(id: string): Promise<CommandStatusView> {
  const command = await loadCommandForAdmin(id);
  if (command.executionMode !== 'durable') throw new HTTPException(409, { message: '仅 durable 命令支持重试' });
  if (command.status === 'succeeded') throw new HTTPException(409, { message: '命令已成功，无需重试' });
  if (command.status === 'pending' || command.status === 'running') {
    throw new HTTPException(409, { message: '命令仍在执行中，请等待其结束' });
  }
  await withSystemDbScope('command-admin:retry', async () => {
    await db.transaction(async (tx) => {
      await tx
        .update(commands)
        .set({
          status: 'pending',
          attempts: 0,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: new Date(),
          lastError: null,
          completedAt: null,
        })
        .where(eq(commands.id, id));
      await tx
        .update(commandEffects)
        .set({
          status: 'pending',
          attempts: 0,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: new Date(),
          lastError: null,
          completedAt: null,
        })
        .where(and(eq(commandEffects.commandId, id), inArray(commandEffects.status, ['failed', 'dead', 'leased'])));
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
          nextRunAt: new Date(),
          lastError: null,
          completedAt: null,
        })
        .where(and(eq(commandEffects.commandId, id), eq(commandEffects.status, 'dead')))
        .returning({ id: commandEffects.id });
      if (reset.length === 0) return;
      await tx
        .update(commands)
        .set({
          status: 'pending',
          lastError: null,
          nextRunAt: new Date(),
          completedAt: null,
          updatedAt: sql`now()`,
        })
        .where(and(eq(commands.id, id), eq(commands.status, 'failed')));
    });
  });
  return readStatusForAdmin(id);
}
