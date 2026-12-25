import * as z from 'zod';
import {
  auditFieldsSchema,
  dateRangeBound,
  idParam,
  idQuery,
  paginated,
  paginationQuery,
  queryBool,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { REPORT_QUOTA_SCOPES } from '../types';
import { createReportQueryQuotaSchema, resetReportQueryQuotaSchema, updateReportQueryQuotaSchema } from '../validation';
import { reportQueryCapacitySchema, reportQueryCostTrendPointSchema } from './executions';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const reportQueryQuotaSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    scope: z.enum(REPORT_QUOTA_SCOPES),
    userId: z.int().nullable().optional(),
    maxConcurrent: z.int(),
    dailyQueryLimit: z.int(),
    dailyRowLimit: z.int(),
    dailyByteLimit: z.int(),
    dailyCostLimit: z.number(),
    resetTimezone: z.string(),
    enabled: z.boolean(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportQueryQuota' });

export type ReportQueryQuota = z.infer<typeof reportQueryQuotaSchema>;

export const reportQueryQuotaUsageSchema = z
  .object({
    tenantId: z.int().nullable(),
    userId: z.int().nullable(),
    timezone: z.string(),
    day: z.string(),
    concurrent: z.int(),
    queries: z.int(),
    rows: z.int(),
    bytes: z.int(),
    costUnits: z.number(),
    maxConcurrent: z.int(),
    dailyQueryLimit: z.int(),
    dailyRowLimit: z.int(),
    dailyByteLimit: z.int(),
    dailyCostLimit: z.number(),
  })
  .meta({ id: 'ReportQueryQuotaUsage' });

export type ReportQueryQuotaUsage = z.infer<typeof reportQueryQuotaUsageSchema>;

export const reportQueryCostLogSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    userId: z.int().nullable().optional(),
    datasetId: z.int().nullable().optional(),
    datasourceId: z.int().nullable().optional(),
    scene: z.string(),
    requestId: z.string(),
    queuedMs: z.int(),
    durationMs: z.int(),
    rowCount: z.int(),
    byteSize: z.int(),
    costUnits: z.number(),
    cacheHit: z.boolean(),
    success: z.boolean(),
    errorCode: z.string().nullable().optional(),
    occurredAt: z.string(),
  })
  .meta({ id: 'ReportQueryCostLog' });

export type ReportQueryCostLog = z.infer<typeof reportQueryCostLogSchema>;

export const reportQueryCostStatsSchema = z
  .object({
    queries: z.int(),
    rows: z.int(),
    bytes: z.int(),
    costUnits: z.number(),
    avgDurationMs: z.int(),
    failures: z.int(),
    capacity: reportQueryCapacitySchema,
  })
  .meta({ id: 'ReportQueryCostStats' });

export type ReportQueryCostStats = z.infer<typeof reportQueryCostStatsSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

const rangeQueryFields = {
  datasetId: idQuery(),
  datasourceId: idQuery(),
  start: dateRangeBound('起始时间'),
  end: dateRangeBound('结束时间', 'end'),
};

export const reportQueryCostRangeQuery = z.object(rangeQueryFields);

export const reportQueryCostTrendQuery = z.object({
  ...rangeQueryFields,
  bucket: queryEnum(['hour', 'day'] as const).default('day'),
});

export const reportQueryCostLogListQuery = paginationQuery.extend({
  userId: idQuery(),
  datasetId: idQuery(),
  datasourceId: idQuery(),
  scene: z.string().max(64).optional(),
  success: queryBool(),
  start: dateRangeBound('起始时间'),
  end: dateRangeBound('结束时间', 'end'),
});

export const reportQuotaUsageQuery = z.object({
  scopeDate: z.string().date().optional().meta({ description: '统计日（YYYY-MM-DD），缺省为当日' }),
});

export const reportQueryCapacityContract = defineContract(
  '/api/report/query-capacity',
  {
    quotas: op.get('/quotas', {
      access: { permission: 'report:query-quota:list' },
      query: paginationQuery,
      response: paginated(reportQueryQuotaSchema),
      summary: '查询配额列表',
    }),
    quotaDetail: op.get('/quotas/{id}', {
      access: { permission: 'report:query-quota:list' },
      params: idParam,
      response: reportQueryQuotaSchema,
      summary: '查询配额详情',
    }),
    createQuota: op.post('/quotas', {
      command: {
        type: 'report.query-capacity.create-quota',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:query-quota:create' },
      audit: '创建查询配额',
      body: createReportQueryQuotaSchema,
      response: reportQueryQuotaSchema,
      summary: '创建查询配额',
    }),
    updateQuota: op.put('/quotas/{id}', {
      command: {
        type: 'report.query-capacity.update-quota',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:query-quota:update' },
      audit: '更新查询配额',
      params: idParam,
      body: updateReportQueryQuotaSchema,
      response: reportQueryQuotaSchema,
      summary: '更新查询配额',
    }),
    removeQuota: op.delete('/quotas/{id}', {
      command: {
        type: 'report.query-capacity.remove-quota',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:query-quota:delete' },
      audit: '删除查询配额',
      params: idParam,
      summary: '删除查询配额',
    }),
    quotaUsage: op.get('/quotas/{id}/usage', {
      access: { permission: 'report:query-quota:list' },
      params: idParam,
      query: reportQuotaUsageQuery,
      response: reportQueryQuotaUsageSchema,
      summary: '查询配额用量',
    }),
    resetQuota: op.post('/quotas/{id}/reset', {
      command: { type: 'report.query-capacity.reset-quota', execution: 'sync', idempotency: 'natural' },
      access: { permission: 'report:query-quota:update' },
      audit: '重置查询配额用量',
      params: idParam,
      body: resetReportQueryQuotaSchema,
      summary: '重置查询配额用量',
    }),
    costLogs: op.get('/cost-logs', {
      access: { permission: 'report:query-cost:list' },
      query: reportQueryCostLogListQuery,
      response: paginated(reportQueryCostLogSchema),
      summary: '查询成本日志',
    }),
    costStats: op.get('/cost-stats', {
      access: { permission: 'report:query-cost:list' },
      query: reportQueryCostRangeQuery,
      response: reportQueryCostStatsSchema,
      summary: '查询成本统计',
    }),
    costTrend: op.get('/cost-trend', {
      access: { permission: 'report:query-cost:list' },
      query: reportQueryCostTrendQuery,
      response: z.array(reportQueryCostTrendPointSchema),
      summary: '查询成本趋势',
    }),
  },
  { auditModule: '报表查询容量', tags: ['报表查询容量'] },
);
