import * as z from 'zod';
import { COMMAND_EXECUTION_MODES, COMMAND_STATUSES } from '../../core/command';
import { defineContract, op } from '../../core/contract';

export const commandResourceRefSchema = z.object({
  type: z.string(),
  id: z.union([z.string(), z.number()]),
});

/** durable 命令统一 202 Accepted 响应体（位于统一 response envelope 的 `data` 中）。 */
export const commandAcceptedSchema = z
  .object({
    commandId: z.string().meta({ description: '命令 ID，可通过 GET /api/commands/{id} 查询执行状态与结果' }),
    status: z.enum(COMMAND_STATUSES).meta({ description: '受理或重放时的命令当前状态' }),
    resourceRef: commandResourceRefSchema
      .nullable()
      .meta({ description: '命令关联的业务资源提示；终态后可按该引用刷新业务对象' }),
  })
  .meta({ id: 'CommandAccepted' });

export type CommandAccepted = z.infer<typeof commandAcceptedSchema>;

export function isCommandAccepted(value: unknown): value is CommandAccepted {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.commandId === 'string' &&
    typeof record.status === 'string' &&
    (COMMAND_STATUSES as readonly string[]).includes(record.status) &&
    (record.resourceRef === null ||
      (typeof record.resourceRef === 'object' &&
        record.resourceRef !== null &&
        typeof (record.resourceRef as { type?: unknown }).type === 'string'))
  );
}

export const commandStatusSchema = z
  .object({
    id: z.string(),
    commandType: z.string(),
    executionMode: z.enum(COMMAND_EXECUTION_MODES),
    status: z.enum(COMMAND_STATUSES),
    resultStatus: z.int().nullable(),
    message: z.string().nullable(),
    resourceRef: commandResourceRefSchema.nullable(),
    result: z.unknown().nullable(),
    error: z.string().nullable(),
    errorCategory: z
      .enum(['validation', 'conflict', 'not_found', 'auth', 'timeout', 'provider', 'internal'])
      .nullable()
      .meta({ description: '失败分类，便于前端提示与管理员排查' }),
    createdAt: z.string(),
    updatedAt: z.string(),
    completedAt: z.string().nullable(),
  })
  .meta({ id: 'CommandStatus' });

export type CommandStatusView = z.infer<typeof commandStatusSchema>;

export const commandContract = defineContract(
  '/api/commands',
  {
    detail: op.get('/{id}', {
      public: true,
      params: z.object({ id: z.uuid() }),
      response: commandStatusSchema,
      summary: '查询写命令状态与结果快照',
      description:
        '按创建命令时的身份凭证自动解析作用域（管理端 / 会员 / 开放平台 / 公开命令）；公开命令仅可查询 public scope 的 commandId。',
    }),
    retry: op.post('/{id}/retry', {
      access: { platformOnly: true },
      audit: '重试失败写命令',
      params: z.object({ id: z.uuid() }),
      response: commandStatusSchema,
      summary: '管理员重试失败的 durable 命令',
      command: { type: 'platform.command.retry', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    redeliver: op.post('/{id}/redeliver', {
      access: { platformOnly: true },
      audit: '重投命令死信副作用',
      params: z.object({ id: z.uuid() }),
      response: commandStatusSchema,
      summary: '管理员将 dead 的命令副作用重新置为待执行',
      command: { type: 'platform.command.redeliver', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { tags: ['Commands'], auditModule: '命令中心' },
);
