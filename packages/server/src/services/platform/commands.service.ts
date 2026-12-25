import { HTTPException } from 'hono/http-exception';
import type { CommandStatusView } from '@zenith/shared/platform';
import { formatDateTime } from '../../lib/datetime';
import { decryptJsonPayload, getCommandForScope, type CommandActorContext } from '../../lib/command-kernel';

export async function getCommandStatus(id: string, context: CommandActorContext): Promise<CommandStatusView> {
  const found = await getCommandForScope(id, context.scopeKey);
  if (!found) throw new HTTPException(404, { message: '命令不存在' });
  const { command, payload } = found;
  const error = decryptJsonPayload<{ message?: string }>(payload?.errorEncrypted)?.message ?? command.lastError;
  return {
    id: command.id,
    commandType: command.commandType,
    executionMode: command.executionMode,
    status: command.status,
    resultStatus: command.resultStatus ?? null,
    message: command.resultMessage ?? null,
    resourceRef: command.resourceRef ?? null,
    result: found.result ?? null,
    error,
    createdAt: formatDateTime(command.createdAt),
    updatedAt: formatDateTime(command.updatedAt),
    completedAt: command.completedAt ? formatDateTime(command.completedAt) : null,
  };
}
