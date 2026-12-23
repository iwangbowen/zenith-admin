import * as z from 'zod';
import { dateTimeStringSchema, httpUrl, partialForUpdate } from '../core/validation';
import { REPORT_NOTIFY_CHANNELS, REPORT_SCHEDULE_MISFIRE_POLICIES } from './constants';

// ─── 公开分享 ────────────────────────────────────────────────────────────────
export const createReportShareSchema = z.object({
  /** 过期时间：不传=默认 30 天；null=永久有效 */
  expireAt: dateTimeStringSchema.nullable().optional(),
  password: z.string().min(8, '访问密码至少 8 位').max(64).optional(),
  enabled: z.boolean().default(true),
  maxAccessCount: z.number().int().positive().nullable().optional(),
  allowedCidrs: z.array(z.string().min(1).max(64)).max(50).optional(),
  allowedIps: z.array(z.string().min(1).max(64)).max(50).optional(),
});

export const updateReportShareSchema = z.object({
  expireAt: dateTimeStringSchema.nullable().optional(),
  password: z.string().min(8, '访问密码至少 8 位').max(64).nullable().optional(),
  enabled: z.boolean().optional(),
  maxAccessCount: z.number().int().positive().nullable().optional(),
  allowedCidrs: z.array(z.string().min(1).max(64)).max(50).optional(),
  allowedIps: z.array(z.string().min(1).max(64)).max(50).optional(),
});

export type CreateReportShareInput = z.input<typeof createReportShareSchema>;

export type UpdateReportShareInput = z.input<typeof updateReportShareSchema>;

export const reportPublicAccessSchema = z.object({
  password: z.string().min(8).max(64).optional(),
});

export type ReportPublicAccessInput = z.input<typeof reportPublicAccessSchema>;

export const reportPublicSessionHeaderSchema = z.object({
  session: z.string().min(16),
});

export const createReportEmbedTokenSchema = z.object({
  allowedFilterIds: z.array(z.string().min(1).max(64)).max(100).default([]),
  fixedFilters: z.record(z.string(), z.unknown()).default({}),
  expireAt: dateTimeStringSchema.nullable().optional(),
  remark: z.string().max(256).optional(),
});

export const revokeReportEmbedTokenSchema = z.object({});

export type CreateReportEmbedTokenInput = z.input<typeof createReportEmbedTokenSchema>;

// ─── 订阅推送 ────────────────────────────────────────────────────────────────
export const reportNotifyChannelSchema = z.enum(REPORT_NOTIFY_CHANNELS);

export const reportScheduleMisfirePolicySchema = z.enum(REPORT_SCHEDULE_MISFIRE_POLICIES);

export const createReportSubscriptionSchema = z.strictObject({
  dashboardId: z.number().int().positive(),
  cron: z.string().min(1, '请填写 Cron 表达式').max(64),
  timezone: z.string().min(1, '请选择时区').max(64).default('Asia/Shanghai'),
  misfirePolicy: reportScheduleMisfirePolicySchema.default('fire_once'),
  channels: z.array(reportNotifyChannelSchema).min(1, '至少选择一个推送通道'),
  recipients: z.string().max(512).optional(),
  webhookUrl: httpUrl('Webhook 地址必须是合法的 http(s) URL').max(512).nullable().optional(),
  enabled: z.boolean().default(true),
  remark: z.string().max(256).optional(),
});

export const updateReportSubscriptionSchema = partialForUpdate(createReportSubscriptionSchema, { strict: true }).extend(
  {
    webhookUrl: z
      .union([httpUrl('Webhook 地址必须是合法的 http(s) URL').max(512), z.literal('******')])
      .nullable()
      .optional(),
  },
);

export type CreateReportSubscriptionInput = z.input<typeof createReportSubscriptionSchema>;

export type UpdateReportSubscriptionInput = z.input<typeof updateReportSubscriptionSchema>;

// ─── 数据预警 ────────────────────────────────────────────────────────────────
const reportAlertSchemaBase = z.strictObject({
  name: z.string().min(1, '名称不能为空').max(64),
  datasetId: z.number().int().positive('请选择数据集').nullable().optional(),
  metricId: z.number().int().positive('请选择指标').nullable().optional(),
  field: z.string().max(128).nullable().optional(),
  /** 分组维度（可空=全局聚合；有值=按组聚合，任一组命中即触发） */
  groupByField: z.string().max(128).nullable().optional(),
  aggregate: z.enum(['sum', 'avg', 'max', 'min', 'count', 'first']).default('sum'),
  op: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'neq']).default('gt'),
  threshold: z.number(),
  cron: z.string().max(64).nullable().optional(),
  timezone: z.string().min(1, '请选择时区').max(64).default('Asia/Shanghai'),
  misfirePolicy: reportScheduleMisfirePolicySchema.default('fire_once'),
  channels: z.array(reportNotifyChannelSchema).min(1, '至少选择一个通知通道'),
  recipients: z.string().max(512).optional(),
  webhookUrl: httpUrl('Webhook 地址必须是合法的 http(s) URL').max(512).nullable().optional(),
  /** 静默期（分钟）：持续触发时距上次通知不足该时长不重复通知；0=每次触发都通知（上限 7 天） */
  silenceMins: z.number().int().min(0).max(10080).default(60),
  /** 从触发恢复正常时是否发送恢复通知 */
  notifyOnRecover: z.boolean().default(false),
  enabled: z.boolean().default(true),
  remark: z.string().max(256).optional(),
});

function refineReportAlertSource(
  value: { datasetId?: number | null; metricId?: number | null; groupByField?: string | null },
  ctx: z.RefinementCtx,
) {
  if (!value.datasetId && !value.metricId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['datasetId'], message: '数据集或指标必须选择一个' });
  }
  if (value.datasetId && value.metricId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['metricId'], message: '数据集与指标不能同时选择' });
  }
  if (value.metricId && value.groupByField) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['groupByField'], message: '指标预警不支持分组' });
  }
}

export const createReportAlertSchema = reportAlertSchemaBase.superRefine(refineReportAlertSource);

export const updateReportAlertSchema = partialForUpdate(reportAlertSchemaBase, { strict: true })
  .extend({
    webhookUrl: z
      .union([httpUrl('Webhook 地址必须是合法的 http(s) URL').max(512), z.literal('******')])
      .nullable()
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.datasetId !== undefined || value.metricId !== undefined) refineReportAlertSource(value, ctx);
    if (value.metricId && value.groupByField) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['groupByField'], message: '指标预警不支持分组' });
    }
  });

export type CreateReportAlertInput = z.input<typeof createReportAlertSchema>;

export type UpdateReportAlertInput = z.input<typeof updateReportAlertSchema>;

export const acknowledgeReportDeliveryRunSchema = z.object({
  note: z.string().max(500).optional(),
});

export type AcknowledgeReportDeliveryRunInput = z.input<typeof acknowledgeReportDeliveryRunSchema>;
