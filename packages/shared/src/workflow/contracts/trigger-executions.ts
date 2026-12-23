import * as z from 'zod';
import { idParam, paginated, paginationQuery, queryEnum, idQuery, keywordQuery } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  WORKFLOW_TRIGGER_EXECUTION_STATUSES,
  WORKFLOW_TRIGGER_TYPES,
  WORKFLOW_TRIGGER_EXECUTION_STATUS_OPTIONS,
} from '../constants';
import { workflowOutboundTraceFields } from './_common';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 触发器节点执行记录 */
export const workflowTriggerExecutionSchema = z
  .object({
    id: z.int(),
    instanceId: z.int(),
    instanceTitle: z.string().nullable().meta({ description: '实例标题（实例被清理后为 null）' }),
    taskId: z.int().nullable(),
    nodeKey: z.string(),
    nodeName: z.string().nullable(),
    triggerType: z.enum(WORKFLOW_TRIGGER_TYPES),
    status: z.enum(WORKFLOW_TRIGGER_EXECUTION_STATUSES),
    attempt: z.int(),
    ...workflowOutboundTraceFields,
    tenantId: z.int().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'WorkflowTriggerExecution' });

export type WorkflowTriggerExecution = z.infer<typeof workflowTriggerExecutionSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const workflowTriggerExecutionSortFields = ['createdAt', 'durationMs'] as const;

export const workflowTriggerExecutionListQuery = paginationQuery.extend({
  sortBy: z.enum(workflowTriggerExecutionSortFields).optional().meta({ description: '排序字段，默认按执行记录倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  instanceId: idQuery(),
  nodeKey: keywordQuery('节点标识'),
  status: queryEnum(WORKFLOW_TRIGGER_EXECUTION_STATUSES, { options: WORKFLOW_TRIGGER_EXECUTION_STATUS_OPTIONS }),
});

export const workflowTriggerExecutionContract = defineContract(
  '/api/workflows/trigger-executions',
  {
    list: op.get('/', {
      access: { permission: 'workflow:trigger-execution:view' },
      query: workflowTriggerExecutionListQuery,
      response: paginated(workflowTriggerExecutionSchema),
      summary: '获取触发器执行记录列表',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'workflow:trigger-execution:view' },
      params: idParam,
      response: workflowTriggerExecutionSchema,
      summary: '获取触发器执行记录详情',
    }),
  },
  { tags: ['WorkflowTriggerExecutions'] },
);
