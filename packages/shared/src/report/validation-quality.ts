import * as z from 'zod';
import { dateTimeStringSchema, httpUrl, partialForUpdate } from '../core/validation';
import {
  reportIdentifierSchema,
  reportResourceRefSchema,
  reportResourceTypeSchema,
  timezoneSchema,
} from './validation-shared';
import { reportNotifyChannelSchema } from './validation-delivery';
import {
  reportDqRuleTypeSchema,
  reportDqSeveritySchema,
  reportMaterializationStrategySchema,
  reportQuotaScopeSchema,
  reportSlaTypeSchema,
} from './validation-platform';

export const reportDqRuleConfigSchema = z.object({
  min: z.number().nullable().optional(),
  max: z.number().nullable().optional(),
  pattern: z.string().max(1000).nullable().optional(),
  maxAgeMinutes: z.number().int().positive().max(525_600).nullable().optional(),
  minRows: z.number().int().nonnegative().nullable().optional(),
  maxRows: z.number().int().nonnegative().nullable().optional(),
  sql: z.string().trim().min(1).max(10_000).nullable().optional(),
});

const reportDqRuleSchemaBase = z.object({
  datasetId: z.number().int().positive(),
  name: z.string().trim().min(1).max(128),
  type: reportDqRuleTypeSchema,
  field: reportIdentifierSchema('质量规则字段').nullable().optional(),
  severity: reportDqSeveritySchema.default('medium'),
  config: reportDqRuleConfigSchema.default({}),
  cron: z.string().max(64).nullable().optional(),
  timezone: timezoneSchema.default('Asia/Shanghai'),
  enabled: z.boolean().default(true),
});

function refineReportDqRule(
  value: {
    type?: z.infer<typeof reportDqRuleTypeSchema>;
    field?: string | null;
    config?: z.infer<typeof reportDqRuleConfigSchema>;
  },
  ctx: z.RefinementCtx,
) {
  const config = value.config ?? {};
  if (value.type && !['row_count', 'custom_sql'].includes(value.type) && !value.field) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['field'], message: '该质量规则必须指定字段' });
  }
  if (value.type === 'range' && config.min == null && config.max == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['config'], message: '范围规则至少指定一个边界' });
  }
  if (value.type === 'pattern' && !config.pattern) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['config', 'pattern'], message: '模式规则必须提供正则表达式' });
  }
  if (value.type === 'freshness' && !config.maxAgeMinutes) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['config', 'maxAgeMinutes'],
      message: '新鲜度规则必须提供最大延迟',
    });
  }
  if (value.type === 'custom_sql' && !config.sql) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['config', 'sql'], message: '自定义 SQL 规则必须提供 SQL' });
  }
  if (config.min != null && config.max != null && config.min > config.max) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['config', 'max'], message: '上界不能小于下界' });
  }
}

export const createReportDqRuleSchema = reportDqRuleSchemaBase.superRefine(refineReportDqRule);

export const updateReportDqRuleSchema = partialForUpdate(reportDqRuleSchemaBase).superRefine(refineReportDqRule);

export const runReportDqRuleSchema = z.object({ sampleLimit: z.number().int().min(0).max(100).default(20) });

export const updateReportDqAnomalyStatusSchema = z.object({
  status: z.enum(['acknowledged', 'resolved', 'ignored']),
  note: z.string().max(1000).optional(),
});

export type CreateReportDqRuleInput = z.input<typeof createReportDqRuleSchema>;

export type UpdateReportDqRuleInput = z.input<typeof updateReportDqRuleSchema>;

export type RunReportDqRuleInput = z.input<typeof runReportDqRuleSchema>;

export type UpdateReportDqAnomalyStatusInput = z.input<typeof updateReportDqAnomalyStatusSchema>;

export const requestReportMaterializationSchema = z
  .object({
    strategy: reportMaterializationStrategySchema.default('full'),
    keyField: reportIdentifierSchema('增量键').nullable().optional(),
    deltaWindowMinutes: z.number().int().positive().max(525_600).nullable().optional(),
    expiresAt: dateTimeStringSchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.strategy === 'incremental' && !value.keyField) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['keyField'], message: '增量物化必须指定增量键' });
    }
  });

export const expireReportMaterializationSchema = z.object({ reason: z.string().max(500).optional() });

export type RequestReportMaterializationInput = z.input<typeof requestReportMaterializationSchema>;

const reportQueryQuotaSchemaBase = z.object({
  scope: reportQuotaScopeSchema,
  userId: z.number().int().positive().nullable().optional(),
  maxConcurrent: z.number().int().nonnegative().max(10_000),
  dailyQueryLimit: z.number().int().nonnegative(),
  dailyRowLimit: z.number().int().nonnegative(),
  dailyByteLimit: z.number().int().nonnegative(),
  dailyCostLimit: z.number().nonnegative(),
  resetTimezone: timezoneSchema.default('Asia/Shanghai'),
  enabled: z.boolean().default(true),
});

function refineReportQueryQuota(
  value: { scope?: z.infer<typeof reportQuotaScopeSchema>; userId?: number | null },
  ctx: z.RefinementCtx,
) {
  if (value.scope === 'user' && !value.userId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['userId'], message: '用户配额必须指定用户' });
  }
  if (value.scope === 'tenant' && value.userId != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['userId'], message: '租户配额不能指定用户' });
  }
}

export const createReportQueryQuotaSchema = reportQueryQuotaSchemaBase.superRefine(refineReportQueryQuota);

export const updateReportQueryQuotaSchema =
  partialForUpdate(reportQueryQuotaSchemaBase).superRefine(refineReportQueryQuota);

export const resetReportQueryQuotaSchema = z.object({ scopeDate: z.string().date().optional() });

export type CreateReportQueryQuotaInput = z.input<typeof createReportQueryQuotaSchema>;

export type UpdateReportQueryQuotaInput = z.input<typeof updateReportQueryQuotaSchema>;

const reportSlaRuleSchemaBase = z.object({
  datasetId: z.number().int().positive(),
  name: z.string().trim().min(1).max(128),
  type: reportSlaTypeSchema,
  targetValue: z.number().nonnegative(),
  warningValue: z.number().nonnegative().nullable().optional(),
  windowMinutes: z.number().int().positive().max(525_600),
  cron: z.string().max(64).nullable().optional(),
  timezone: timezoneSchema.default('Asia/Shanghai'),
  severity: reportDqSeveritySchema.default('high'),
  channels: z.array(reportNotifyChannelSchema).max(3).default([]),
  recipients: z.string().max(512).nullable().optional(),
  webhookUrl: httpUrl('Webhook 地址必须是合法的 http(s) URL').max(512).nullable().optional(),
  silenceMins: z.number().int().min(0).max(10_080).default(60),
  enabled: z.boolean().default(true),
});

export const createReportSlaRuleSchema = reportSlaRuleSchemaBase.superRefine((value, ctx) => {
  if (value.channels.includes('email') && !value.recipients?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['recipients'], message: '邮件通知必须填写收件人' });
  }
  if (value.channels.includes('webhook') && !value.webhookUrl) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['webhookUrl'], message: 'Webhook 通知必须填写地址' });
  }
});

export const updateReportSlaRuleSchema = partialForUpdate(reportSlaRuleSchemaBase).extend({
  webhookUrl: z
    .union([httpUrl('Webhook 地址必须是合法的 http(s) URL').max(512), z.literal('******')])
    .nullable()
    .optional(),
});

export const updateReportSlaViolationSchema = z.object({
  status: z.enum(['acknowledged', 'resolved']),
  note: z.string().max(1000).optional(),
});

export type CreateReportSlaRuleInput = z.input<typeof createReportSlaRuleSchema>;

export type UpdateReportSlaRuleInput = z.input<typeof updateReportSlaRuleSchema>;

export type UpdateReportSlaViolationInput = z.input<typeof updateReportSlaViolationSchema>;

const reportDeprecationNoticeSchemaBase = reportResourceRefSchema.extend({
  title: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1).max(2000),
  replacementResourceType: reportResourceTypeSchema.nullable().optional(),
  replacementResourceId: z.number().int().positive().nullable().optional(),
  effectiveAt: dateTimeStringSchema,
  expiresAt: dateTimeStringSchema.nullable().optional(),
});

function refineReportDeprecationNotice(
  value: {
    replacementResourceType?: z.infer<typeof reportResourceTypeSchema> | null;
    replacementResourceId?: number | null;
  },
  ctx: z.RefinementCtx,
) {
  const hasType = value.replacementResourceType != null;
  const hasId = value.replacementResourceId != null;
  if (hasType !== hasId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['replacementResourceId'],
      message: '替代资源类型和 ID 必须同时提供',
    });
  }
}

export const createReportDeprecationNoticeSchema =
  reportDeprecationNoticeSchemaBase.superRefine(refineReportDeprecationNotice);

export const updateReportDeprecationNoticeSchema = partialForUpdate(
  reportDeprecationNoticeSchemaBase.omit({ resourceType: true, resourceId: true }),
).superRefine(refineReportDeprecationNotice);

export const publishReportDeprecationNoticeSchema = z.object({ publish: z.boolean().default(true) });

export type CreateReportDeprecationNoticeInput = z.input<typeof createReportDeprecationNoticeSchema>;

export type UpdateReportDeprecationNoticeInput = z.input<typeof updateReportDeprecationNoticeSchema>;
