import * as z from 'zod';
import {
  auditFieldsSchema,
  idParam,
  idQuery,
  paginated,
  paginationQuery,
  queryBool,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { asyncTaskSchema } from '../../tasks/contracts/async-tasks';
import { REPORT_DQ_TRIGGER_TYPES } from '../constants';
import {
  REPORT_DQ_ANOMALY_STATUSES,
  REPORT_DQ_RULE_TYPES,
  REPORT_DQ_RUN_STATUSES,
  REPORT_DQ_SEVERITIES,
} from '../types';
import {
  createReportDqRuleSchema,
  reportDqRuleConfigSchema,
  runReportDqRuleSchema,
  updateReportDqAnomalyStatusSchema,
  updateReportDqRuleSchema,
} from '../validation';

// ─── 数据质量 ───────────────────────────────────────────────────────────────

export type ReportDqRuleConfig = z.infer<typeof reportDqRuleConfigSchema>;

export const reportDqRuleSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    datasetId: z.int(),
    datasetName: z.string().nullable().optional(),
    name: z.string(),
    type: z.enum(REPORT_DQ_RULE_TYPES),
    field: z.string().nullable().optional(),
    severity: z.enum(REPORT_DQ_SEVERITIES),
    config: reportDqRuleConfigSchema,
    cron: z.string().nullable().optional(),
    timezone: z.string(),
    enabled: z.boolean(),
    lastRunAt: z.string().nullable().optional(),
    lastStatus: z.enum(REPORT_DQ_RUN_STATUSES).nullable().optional(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportDqRule' });

export type ReportDqRule = z.infer<typeof reportDqRuleSchema>;

export const reportDqRunSchema = z
  .object({
    id: z.int(),
    taskId: z.int().nullable().optional(),
    tenantId: z.int().nullable(),
    ruleId: z.int(),
    ruleName: z.string().nullable().optional(),
    datasetId: z.int(),
    datasetName: z.string().nullable().optional(),
    status: z.enum(REPORT_DQ_RUN_STATUSES),
    triggerType: z.enum(REPORT_DQ_TRIGGER_TYPES),
    checkedRows: z.int(),
    failedRows: z.int(),
    passRate: z.number().nullable().optional(),
    sampleRows: z.array(z.record(z.string(), z.unknown())),
    sampleRowCount: z.int(),
    sampleBytes: z.int(),
    startedAt: z.string().nullable().optional(),
    completedAt: z.string().nullable().optional(),
    durationMs: z.int().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    schemaSignature: z.string().nullable().optional(),
    requestedBy: z.int().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportDqRun' });

export type ReportDqRun = z.infer<typeof reportDqRunSchema>;

export const reportDqScoreSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    datasetId: z.int(),
    score: z.number(),
    passedRules: z.int(),
    failedRules: z.int(),
    totalRules: z.int(),
    measuredAt: z.string(),
    dimensions: z.record(z.string(), z.number()),
    createdAt: z.string(),
  })
  .meta({ id: 'ReportDqScore' });

export type ReportDqScore = z.infer<typeof reportDqScoreSchema>;

export const reportDqAnomalySchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    datasetId: z.int(),
    datasetName: z.string().nullable().optional(),
    ruleId: z.int().nullable().optional(),
    ruleName: z.string().nullable().optional(),
    runId: z.int().nullable().optional(),
    severity: z.enum(REPORT_DQ_SEVERITIES),
    title: z.string(),
    detail: z.string().nullable().optional(),
    sample: z.record(z.string(), z.unknown()),
    sampleRowCount: z.int().optional(),
    sampleBytes: z.int().optional(),
    status: z.enum(REPORT_DQ_ANOMALY_STATUSES),
    acknowledgedAt: z.string().nullable().optional(),
    acknowledgedBy: z.int().nullable().optional(),
    acknowledgementNote: z.string().nullable().optional(),
    resolvedAt: z.string().nullable().optional(),
    resolvedBy: z.int().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportDqAnomaly' });

export type ReportDqAnomaly = z.infer<typeof reportDqAnomalySchema>;

export const reportDqScoreListQuery = paginationQuery.extend({
  sortBy: z
    .enum(['measuredAt', 'score', 'totalRules', 'passedRules', 'failedRules'])
    .optional()
    .meta({ description: '排序字段，默认按测量时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
});

export const reportDqRuleListQuery = paginationQuery.extend({
  sortBy: z.enum(['lastRunAt', 'severity']).optional().meta({ description: '排序字段，默认按规则 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  datasetId: idQuery(),
  type: queryEnum(REPORT_DQ_RULE_TYPES),
  enabled: queryBool(),
});

export const reportDqRunListQuery = paginationQuery.extend({
  sortBy: z
    .enum(['startedAt', 'passRate', 'durationMs'])
    .optional()
    .meta({ description: '排序字段，默认按运行 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  datasetId: idQuery(),
  ruleId: idQuery(),
  status: queryEnum(REPORT_DQ_RUN_STATUSES),
});

export const reportDqAnomalyListQuery = paginationQuery.extend({
  sortBy: z.enum(['createdAt', 'severity']).optional().meta({ description: '排序字段，默认按异常 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  datasetId: idQuery(),
  status: queryEnum(REPORT_DQ_ANOMALY_STATUSES),
});

export const reportDqContract = defineContract(
  '/api/report/dq',
  {
    rules: op.get('/rules', {
      access: { permission: 'report:dq:list' },
      query: reportDqRuleListQuery,
      response: paginated(reportDqRuleSchema),
      summary: '质量规则列表',
    }),
    ruleDetail: op.get('/rules/{id}', {
      access: { permission: 'report:dq:list' },
      params: idParam,
      response: reportDqRuleSchema,
      summary: '质量规则详情',
    }),
    createRule: op.post('/rules', {
      command: {
        type: 'report.dq.create-rule',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:dq:create' },
      audit: '创建质量规则',
      body: createReportDqRuleSchema,
      response: reportDqRuleSchema,
      summary: '创建质量规则',
    }),
    updateRule: op.put('/rules/{id}', {
      command: {
        type: 'report.dq.update-rule',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:dq:update' },
      audit: '更新质量规则',
      params: idParam,
      body: updateReportDqRuleSchema,
      response: reportDqRuleSchema,
      summary: '更新质量规则',
    }),
    removeRule: op.delete('/rules/{id}', {
      command: {
        type: 'report.dq.remove-rule',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:dq:delete' },
      audit: '删除质量规则',
      params: idParam,
      summary: '删除质量规则',
    }),
    toggleRule: op.post('/rules/{id}/toggle', {
      command: {
        type: 'report.dq.toggle-rule',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:dq:update' },
      audit: '启停质量规则',
      params: idParam,
      response: reportDqRuleSchema,
      summary: '启停质量规则',
    }),
    runRule: op.post('/rules/{id}/run', {
      access: { permission: 'report:dq:run' },
      audit: '执行质量规则',
      params: idParam,
      body: runReportDqRuleSchema,
      response: asyncTaskSchema,
      summary: '异步执行质量规则',
      command: {
        type: 'report.dq.rules.id.run.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    runs: op.get('/runs', {
      access: { permission: 'report:dq:list' },
      query: reportDqRunListQuery,
      response: paginated(reportDqRunSchema),
      summary: '质量运行历史',
    }),
    scores: op.get('/datasets/{id}/scores', {
      access: { permission: 'report:dq:list' },
      params: idParam,
      query: reportDqScoreListQuery,
      response: paginated(reportDqScoreSchema),
      summary: '数据集质量评分历史',
    }),
    currentScore: op.get('/datasets/{id}/score', {
      access: { permission: 'report:dq:list' },
      params: idParam,
      response: reportDqScoreSchema.nullable(),
      summary: '数据集当前质量评分',
    }),
    anomalies: op.get('/anomalies', {
      access: { permission: 'report:dq:list' },
      query: reportDqAnomalyListQuery,
      response: paginated(reportDqAnomalySchema),
      summary: '质量异常列表',
    }),
    updateAnomalyStatus: op.post('/anomalies/{id}/status', {
      command: {
        type: 'report.dq.update-anomaly-status',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:dq:update' },
      audit: '更新质量异常状态',
      params: idParam,
      body: updateReportDqAnomalyStatusSchema,
      response: reportDqAnomalySchema,
      summary: '确认或解决质量异常',
    }),
  },
  { auditModule: '报表数据质量', tags: ['报表数据质量'] },
);
