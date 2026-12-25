import * as z from 'zod';
import {
  idParam,
  idQuery,
  paginated,
  paginationQuery,
  queryBool,
  queryEnum,
  keywordQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  REPORT_CHATBI_MESSAGE_ROLES,
  REPORT_CHATBI_SESSION_STATUSES,
  REPORT_DATASOURCE_TYPES,
  REPORT_RESOURCE_TYPES,
  REPORT_WIDGET_TYPES,
} from '../types';
import {
  createReportChatbiMessageSchema,
  createReportChatbiSessionSchema,
  saveReportChatbiMessageAssetSchema,
  updateReportChatbiSessionSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const reportChatbiChartSuggestionSchema = z
  .object({
    type: z.enum(REPORT_WIDGET_TYPES),
    title: z.string(),
    categoryField: z.string().optional(),
    valueFields: z.array(z.string()).optional(),
    options: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: 'ReportChatbiChartSuggestion' });

export type ReportChatbiChartSuggestion = z.infer<typeof reportChatbiChartSuggestionSchema>;

/** 会话创建时冻结的数据上下文（数据源 / 表 / 列） */
export const reportChatbiContextSnapshotSchema = z
  .object({
    datasourceId: z.int(),
    datasourceName: z.string(),
    datasourceType: z.enum(REPORT_DATASOURCE_TYPES),
    datasetId: z.int().nullable().optional(),
    tables: z.array(
      z.object({
        name: z.string(),
        columns: z.array(z.object({ name: z.string(), type: z.string() })),
      }),
    ),
    frozenAt: z.string(),
  })
  .meta({ id: 'ReportChatbiContextSnapshot' });

export type ReportChatbiContextSnapshot = z.infer<typeof reportChatbiContextSnapshotSchema>;

export const reportChatbiSessionSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    userId: z.int(),
    title: z.string(),
    datasourceId: z.int().nullable().optional(),
    datasetId: z.int().nullable().optional(),
    allowedTables: z.array(z.string()),
    contextSnapshot: reportChatbiContextSnapshotSchema,
    status: z.enum(REPORT_CHATBI_SESSION_STATUSES),
    totalTokens: z.int(),
    totalCostUnits: z.number(),
    lastMessageAt: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportChatbiSession' });

export type ReportChatbiSession = z.infer<typeof reportChatbiSessionSchema>;

export const reportChatbiMessageSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    sessionId: z.int(),
    userId: z.int().nullable().optional(),
    role: z.enum(REPORT_CHATBI_MESSAGE_ROLES),
    content: z.string(),
    generatedSql: z.string().nullable().optional(),
    chartSuggestion: reportChatbiChartSuggestionSchema.nullable().optional(),
    resultSample: z.array(z.record(z.string(), z.unknown())),
    resultRowCount: z.int(),
    resultByteSize: z.int(),
    savedResourceType: z.enum(REPORT_RESOURCE_TYPES).nullable().optional(),
    savedResourceId: z.int().nullable().optional(),
    savedDatasetId: z.int().nullable().optional(),
    savedDashboardId: z.int().nullable().optional(),
    promptTokens: z.int(),
    completionTokens: z.int(),
    costUnits: z.number(),
    latencyMs: z.int().nullable().optional(),
    modelId: z.string().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    createdAt: z.string(),
  })
  .meta({ id: 'ReportChatbiMessage' });

export type ReportChatbiMessage = z.infer<typeof reportChatbiMessageSchema>;

export const reportChatbiSessionDetailSchema = z
  .object({
    session: reportChatbiSessionSchema,
    messages: z.array(reportChatbiMessageSchema),
  })
  .meta({ id: 'ReportChatbiSessionDetail' });

export type ReportChatbiSessionDetail = z.infer<typeof reportChatbiSessionDetailSchema>;

export const reportChatbiQuotaSchema = z
  .object({
    aiPromptTokensToday: z.int(),
    aiCompletionTokensToday: z.int(),
    aiRequestsToday: z.int(),
    queryCountToday: z.int(),
    queryRowsToday: z.int(),
    queryBytesToday: z.int(),
    queryCostUnitsToday: z.number(),
  })
  .meta({ id: 'ReportChatbiQuota' });

export type ReportChatbiQuota = z.infer<typeof reportChatbiQuotaSchema>;

export const reportChatbiSavedResourceSchema = z
  .object({
    resourceType: z.enum(['dataset', 'dashboard']),
    resourceId: z.int(),
    name: z.string(),
    datasetId: z.int().nullable().optional(),
  })
  .meta({ id: 'ReportChatbiSavedResource' });

export type ReportChatbiSavedResource = z.infer<typeof reportChatbiSavedResourceSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const reportChatbiSessionListQuery = paginationQuery.extend({
  keyword: keywordQuery(undefined, { max: 128 }),
  status: queryEnum(REPORT_CHATBI_SESSION_STATUSES),
  userId: idQuery(),
});

export const reportChatbiAuditQuery = paginationQuery.extend({
  userId: idQuery(),
  failedOnly: queryBool(),
});

export const reportChatbiContract = defineContract(
  '/api/report/chatbi',
  {
    sessions: op.get('/sessions', {
      access: { permission: 'report:chatbi:list' },
      query: reportChatbiSessionListQuery,
      response: paginated(reportChatbiSessionSchema),
      summary: 'ChatBI 会话列表',
    }),
    createSession: op.post('/sessions', {
      command: {
        type: 'report.chatbi.create-session',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:chatbi:create' },
      audit: '创建 ChatBI 会话',
      body: createReportChatbiSessionSchema,
      response: reportChatbiSessionSchema,
      summary: '创建 ChatBI 会话',
    }),
    sessionDetail: op.get('/sessions/{id}', {
      access: { permission: 'report:chatbi:list' },
      params: idParam,
      response: reportChatbiSessionDetailSchema,
      summary: 'ChatBI 会话详情与消息历史',
    }),
    updateSession: op.put('/sessions/{id}', {
      command: {
        type: 'report.chatbi.update-session',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:chatbi:update' },
      audit: '更新 ChatBI 会话',
      params: idParam,
      body: updateReportChatbiSessionSchema,
      response: reportChatbiSessionSchema,
      summary: '更新 ChatBI 会话',
    }),
    archiveSession: op.post('/sessions/{id}/archive', {
      command: {
        type: 'report.chatbi.archive-session',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:chatbi:update' },
      audit: '归档 ChatBI 会话',
      params: idParam,
      response: reportChatbiSessionSchema,
      summary: '归档 ChatBI 会话',
    }),
    removeSession: op.delete('/sessions/{id}', {
      command: {
        type: 'report.chatbi.remove-session',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:chatbi:delete' },
      audit: '删除 ChatBI 会话',
      params: idParam,
      summary: '删除 ChatBI 会话',
    }),
    ask: op.post('/sessions/{id}/ask', {
      access: { permission: 'report:chatbi:ask' },
      audit: { description: '执行 ChatBI 提问', recordResponseBody: false },
      params: idParam,
      body: createReportChatbiMessageSchema,
      response: reportChatbiMessageSchema,
      summary: 'ChatBI 多轮提问',
      command: { type: 'report.chatbi.sessions.id.ask.post', execution: 'durable', idempotency: 'required' },
    }),
    saveMessage: op.post('/messages/{id}/save', {
      command: {
        type: 'report.chatbi.save-message',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:chatbi:save' },
      audit: '保存 ChatBI 资源',
      params: idParam,
      body: saveReportChatbiMessageAssetSchema,
      response: reportChatbiSavedResourceSchema,
      summary: '保存 ChatBI 回答为数据集或仪表盘',
    }),
    myQuota: op.get('/quotas/me', {
      access: { permission: 'report:chatbi:list' },
      response: reportChatbiQuotaSchema,
      summary: '我的 ChatBI 当日用量',
    }),
    audit: op.get('/audit', {
      access: { permission: 'report:chatbi:audit' },
      query: reportChatbiAuditQuery,
      response: paginated(reportChatbiMessageSchema),
      summary: 'ChatBI 审计与成本明细',
    }),
  },
  { auditModule: '报表 ChatBI', tags: ['报表 ChatBI'] },
);
