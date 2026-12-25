import * as z from 'zod';
import { COMMAND_EXECUTION_MODES, COMMAND_STATUSES } from '../../core/command';
import { defineContract, op } from '../../core/contract';

export const commandResourceRefSchema = z.object({
  type: z.string(),
  id: z.union([z.string(), z.number()]),
});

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
      access: 'authenticated',
      params: z.object({ id: z.uuid() }),
      response: commandStatusSchema,
      summary: '查询写命令状态与结果快照',
    }),
  },
  { tags: ['Commands'], auditModule: '命令中心' },
);
