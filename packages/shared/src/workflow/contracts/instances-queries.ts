import * as z from 'zod';
import { idQuery, keywordQuery, paginationQuery, queryBool, queryEnum } from '../../core/api-schemas';
import {
  WORKFLOW_INSTANCE_PRIORITIES,
  WORKFLOW_INSTANCE_PRIORITY_OPTIONS,
  WORKFLOW_INSTANCE_PRINT_SOURCES,
  WORKFLOW_INSTANCE_STATUS_FILTERS,
  WORKFLOW_INSTANCE_STATUS_OPTIONS,
} from '../constants';

// ─── 实例查询契约 ────────────────────────────────────────────────────────────

export const workflowMyInstanceListQuery = paginationQuery.extend({
  sortBy: z.enum(['createdAt']).optional().meta({ description: '排序字段，默认按优先级与提交时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('申请标题 / 业务编号 / 流程名称'),
  status: queryEnum(WORKFLOW_INSTANCE_STATUS_FILTERS, {
    description: '实例状态',
    options: WORKFLOW_INSTANCE_STATUS_OPTIONS,
  }),
  priority: queryEnum(WORKFLOW_INSTANCE_PRIORITIES, {
    description: '优先级',
    options: WORKFLOW_INSTANCE_PRIORITY_OPTIONS,
  }),
  definitionId: idQuery(),
});

export const workflowPendingMineSortFields = ['createdAt', 'priority'] as const;

export const workflowPendingMineQuery = paginationQuery.extend({
  sortBy: z
    .enum(workflowPendingMineSortFields)
    .optional()
    .meta({ description: '排序字段，默认按优先级与提交时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  priority: queryEnum(WORKFLOW_INSTANCE_PRIORITIES),
  overdue: queryBool(),
  keyword: keywordQuery('申请标题 / 业务编号 / 流程名称'),
  definitionId: idQuery(),
});

export const workflowCcMineSortFields = ['ccDeliveredAt'] as const;

export const workflowCcMineQuery = paginationQuery.extend({
  sortBy: z.enum(workflowCcMineSortFields).optional().meta({ description: '排序字段，默认按抄送任务倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  definitionId: idQuery(),
  priority: queryEnum(WORKFLOW_INSTANCE_PRIORITIES),
  keyword: keywordQuery('申请标题 / 业务编号 / 流程名称'),
});

export const workflowKeywordPageQuery = paginationQuery.extend({
  sortBy: z.enum(['myActionAt']).optional().meta({ description: '排序字段，默认按处理时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  definitionId: idQuery(),
  priority: queryEnum(WORKFLOW_INSTANCE_PRIORITIES),
  keyword: keywordQuery('申请标题 / 业务编号 / 流程名称'),
});

export const workflowInstanceMonitorQuery = paginationQuery.extend({
  sortBy: z.enum(['createdAt']).optional().meta({ description: '排序字段，默认按优先级与创建时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  status: queryEnum(WORKFLOW_INSTANCE_STATUS_FILTERS, {
    description: '实例状态',
    options: WORKFLOW_INSTANCE_STATUS_OPTIONS,
  }),
  keyword: keywordQuery(),
  categoryId: idQuery(),
  definitionId: idQuery(),
  initiatorKeyword: z.string().optional(),
  priority: queryEnum(WORKFLOW_INSTANCE_PRIORITIES, {
    description: '优先级',
    options: WORKFLOW_INSTANCE_PRIORITY_OPTIONS,
  }),
});

export const workflowRelationOptionsQuery = z.object({
  definitionId: idQuery(),
  keyword: keywordQuery(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const workflowAnalyticsQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).optional(),
  timeAxis: queryEnum(['created', 'submitted', 'completed'] as const),
  definitionId: idQuery(),
});

export const workflowOverdueQuery = paginationQuery.extend({
  definitionId: idQuery(),
});

export const workflowCcTaskParam = z.object({
  ccTaskId: z.coerce.number().int().positive().meta({ description: '抄送任务 ID', example: 1 }),
});

/** 审批单打印：可临时指定模板（设计器预览 / 更正版式），缺省用流程绑定模板，再缺省按表单快照自动生成 */
export const workflowInstancePrintQuery = z.object({
  templateId: idQuery('临时指定的打印模板 ID（需为 workflow_instance 实体模板）'),
  source: queryEnum(
    WORKFLOW_INSTANCE_PRINT_SOURCES,
    'auto（默认）= 有归档件则返回归档件否则实时渲染；archive = 只要归档件；live = 强制按当前模板重新渲染',
  ),
});

/** 批量导出审批单 PDF（导出中心 workflow.approval-sheets 的查询载荷） */
export const workflowBatchPrintQuerySchema = z.object({
  instanceIds: z.array(z.int().positive()).min(1, '请选择要导出的审批单').max(200, '单次最多导出 200 份审批单'),
});

export type WorkflowBatchPrintQueryInput = z.infer<typeof workflowBatchPrintQuerySchema>;
