import * as z from 'zod';
import {
  auditFieldsSchema,
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  WORKFLOW_CONNECTOR_BREAKER_STATES,
  WORKFLOW_CONNECTOR_INVOCATION_SOURCES,
  WORKFLOW_CONNECTOR_TYPES,
} from '../constants';
import {
  createWorkflowConnectorSchema,
  testWorkflowConnectorSchema,
  updateWorkflowConnectorSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 流程连接器（脱敏：仅回传 hasCredentials，绝不回传凭据明文） */
export const workflowConnectorSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    code: z.string().meta({ example: 'erp-gateway' }),
    description: z.string().nullable(),
    type: z.enum(WORKFLOW_CONNECTOR_TYPES),
    config: z.record(z.string(), z.unknown()),
    timeoutMs: z.int(),
    retryMax: z.int(),
    circuitBreakerEnabled: z.boolean(),
    failureThreshold: z.int(),
    cooldownSec: z.int(),
    rateLimitEnabled: z.boolean().meta({ description: '限流开关（与熔断并列）' }),
    rateLimitWindowSec: z.int().meta({ description: '限流：滑动时间窗（秒）' }),
    rateLimitMax: z.int().meta({ description: '限流：窗口内最大调用次数（<=0 不限制）' }),
    status: entityStatusSchema,
    hasCredentials: z.boolean().meta({ description: '是否已配置凭据（脱敏，不回传明文）' }),
    breakerState: z.enum(WORKFLOW_CONNECTOR_BREAKER_STATES).meta({ description: '熔断实时状态（来自 Redis）' }),
    tenantId: z.int().nullable(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'WorkflowConnector' });

export type WorkflowConnector = z.infer<typeof workflowConnectorSchema>;

/** 连接器调用 / 测试结果 */
export const workflowConnectorInvokeResultSchema = z
  .object({
    ok: z.boolean(),
    status: z.int().nullable().meta({ description: 'HTTP 状态码（网络层失败为 null）' }),
    durationMs: z.int(),
    responseSnippet: z.string().nullable().meta({ description: '截断的响应体（测试用）' }),
    error: z.string().nullable(),
  })
  .meta({ id: 'WorkflowConnectorInvokeResult' });

export type WorkflowConnectorInvokeResult = z.infer<typeof workflowConnectorInvokeResultSchema>;

/** 连接器调用统计（按时间窗聚合） */
export const workflowConnectorStatsSchema = z
  .object({
    connectorId: z.int(),
    windowDays: z.int(),
    total: z.int(),
    success: z.int(),
    failed: z.int(),
    successRate: z.number().meta({ description: '成功率 0~1' }),
    avgDurationMs: z.int(),
  })
  .meta({ id: 'WorkflowConnectorStats' });

export type WorkflowConnectorStats = z.infer<typeof workflowConnectorStatsSchema>;

/** 连接器单次调用记录 */
export const workflowConnectorInvocationSchema = z
  .object({
    id: z.int(),
    source: z.enum(WORKFLOW_CONNECTOR_INVOCATION_SOURCES),
    ok: z.boolean(),
    status: z.int().nullable(),
    durationMs: z.int(),
    requestUrl: z.string().nullable(),
    error: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'WorkflowConnectorInvocation' });

export type WorkflowConnectorInvocation = z.infer<typeof workflowConnectorInvocationSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const workflowConnectorSortFields = ['name', 'createdAt', 'updatedAt'] as const;

export const workflowConnectorListQuery = paginationQuery.extend({
  sortBy: z.enum(workflowConnectorSortFields).optional().meta({ description: '排序字段，默认按连接器 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  type: queryEnum(WORKFLOW_CONNECTOR_TYPES),
  status: entityStatusQuery,
  keyword: keywordQuery(),
});

export const workflowConnectorStatsQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).optional().meta({ description: '统计窗口天数，默认 7' }),
});

export const workflowConnectorInvocationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().meta({ description: '返回条数，默认 20' }),
});

export const workflowConnectorContract = defineContract(
  '/api/workflows/connectors',
  {
    list: op.get('/', {
      access: { permission: 'workflow:connector:list' },
      query: workflowConnectorListQuery,
      response: paginated(workflowConnectorSchema),
      summary: '连接器列表',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'workflow:connector:list' },
      params: idParam,
      response: workflowConnectorSchema,
      summary: '连接器详情',
    }),
    create: op.post('/', {
      command: {
        type: 'workflow.connectors.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:connector:create' },
      audit: '创建流程连接器',
      body: createWorkflowConnectorSchema,
      response: workflowConnectorSchema,
      summary: '创建连接器',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'workflow.connectors.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:connector:update' },
      audit: '更新流程连接器',
      params: idParam,
      body: updateWorkflowConnectorSchema,
      response: workflowConnectorSchema,
      summary: '更新连接器',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'workflow.connectors.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:connector:delete' },
      audit: '删除流程连接器',
      params: idParam,
      summary: '删除连接器',
    }),
    test: op.post('/{id}/test', {
      access: { permission: 'workflow:connector:test' },
      audit: '测试流程连接器',
      params: idParam,
      body: testWorkflowConnectorSchema,
      response: workflowConnectorInvokeResultSchema,
      summary: '测试连接器调用',
      command: { type: 'workflows.connectors.id.test.post', execution: 'sync', idempotency: 'natural' },
    }),
    stats: op.get('/{id}/stats', {
      access: { permission: 'workflow:connector:list' },
      params: idParam,
      query: workflowConnectorStatsQuery,
      response: workflowConnectorStatsSchema,
      summary: '连接器调用统计',
    }),
    invocations: op.get('/{id}/invocations', {
      access: { permission: 'workflow:connector:list' },
      params: idParam,
      query: workflowConnectorInvocationsQuery,
      response: z.array(workflowConnectorInvocationSchema),
      summary: '连接器最近调用记录',
    }),
  },
  { auditModule: '流程连接器', tags: ['流程连接器'] },
);
