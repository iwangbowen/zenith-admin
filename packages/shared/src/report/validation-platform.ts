import * as z from 'zod';
import { dateTimeStringSchema, httpUrl, partialForUpdate } from '../core/validation';
import {
  REPORT_ACL_ROLES,
  REPORT_ACL_SUBJECT_TYPES,
  REPORT_APPROVAL_STATUSES,
  REPORT_ASSET_TEMPLATE_TYPES,
  REPORT_CHATBI_MESSAGE_ROLES,
  REPORT_CHATBI_SESSION_STATUSES,
  REPORT_DQ_ANOMALY_STATUSES,
  REPORT_DQ_RULE_TYPES,
  REPORT_DQ_RUN_STATUSES,
  REPORT_DQ_SEVERITIES,
  REPORT_ENVIRONMENT_KINDS,
  REPORT_FILL_RECORD_STATUSES,
  REPORT_FILL_TEMPLATE_STATUSES,
  REPORT_MATERIALIZATION_STRATEGIES,
  REPORT_METRIC_LIFECYCLE_STATUSES,
  REPORT_METRIC_TYPES,
  REPORT_PROMOTION_STATUSES,
  REPORT_QUOTA_SCOPES,
  REPORT_SLA_TYPES,
  REPORT_SLA_VIOLATION_STATUSES,
  REPORT_SNAPSHOT_STATUSES,
  REPORT_TRANSFER_STATUSES,
} from './types';
import { entityStatusSchema } from '../core/api-schemas';
import { reportIdentifierSchema, reportResourceRefSchema, reportResourceTypeSchema } from './validation-shared';

export const reportMetricTypeSchema = z.enum(REPORT_METRIC_TYPES);

export const reportMetricLifecycleStatusSchema = z.enum(REPORT_METRIC_LIFECYCLE_STATUSES);

export const reportAclSubjectTypeSchema = z.enum(REPORT_ACL_SUBJECT_TYPES);

export const reportAclRoleSchema = z.enum(REPORT_ACL_ROLES);

export const reportApprovalStatusSchema = z.enum(REPORT_APPROVAL_STATUSES);

export const reportTransferStatusSchema = z.enum(REPORT_TRANSFER_STATUSES);

export const reportEnvironmentKindSchema = z.enum(REPORT_ENVIRONMENT_KINDS);

export const reportPromotionStatusSchema = z.enum(REPORT_PROMOTION_STATUSES);

export const reportDqRuleTypeSchema = z.enum(REPORT_DQ_RULE_TYPES);

export const reportDqSeveritySchema = z.enum(REPORT_DQ_SEVERITIES);

export const reportDqRunStatusSchema = z.enum(REPORT_DQ_RUN_STATUSES);

export const reportDqAnomalyStatusSchema = z.enum(REPORT_DQ_ANOMALY_STATUSES);

export const reportMaterializationStrategySchema = z.enum(REPORT_MATERIALIZATION_STRATEGIES);

export const reportSnapshotStatusSchema = z.enum(REPORT_SNAPSHOT_STATUSES);

export const reportQuotaScopeSchema = z.enum(REPORT_QUOTA_SCOPES);

export const reportSlaTypeSchema = z.enum(REPORT_SLA_TYPES);

export const reportSlaViolationStatusSchema = z.enum(REPORT_SLA_VIOLATION_STATUSES);

export const reportAssetTemplateTypeSchema = z.enum(REPORT_ASSET_TEMPLATE_TYPES);

export const reportChatbiSessionStatusSchema = z.enum(REPORT_CHATBI_SESSION_STATUSES);

export const reportChatbiMessageRoleSchema = z.enum(REPORT_CHATBI_MESSAGE_ROLES);

export const reportFillTemplateStatusSchema = z.enum(REPORT_FILL_TEMPLATE_STATUSES);

export const reportFillRecordStatusSchema = z.enum(REPORT_FILL_RECORD_STATUSES);

export const reportPlatformListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(20),
  keyword: z.string().trim().max(128).optional(),
  resourceType: reportResourceTypeSchema.optional(),
  folderId: z.coerce.number().int().positive().nullable().optional(),
  ownerId: z.coerce.number().int().positive().nullable().optional(),
  status: z.string().max(32).optional(),
  startAt: dateTimeStringSchema.optional(),
  endAt: dateTimeStringSchema.optional(),
});

export type ReportPlatformListQueryInput = z.input<typeof reportPlatformListQuerySchema>;

export const createReportFolderSchema = z.object({
  parentId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1, '名称不能为空').max(64),
  resourceType: reportResourceTypeSchema,
  ownerId: z.number().int().positive().nullable().optional(),
  sort: z.number().int().min(-1_000_000).max(1_000_000).default(0),
  status: entityStatusSchema.default('enabled'),
});

export const updateReportFolderSchema = partialForUpdate(createReportFolderSchema).omit({ resourceType: true });

export const moveReportFolderSchema = z.object({
  parentId: z.number().int().positive().nullable(),
  sort: z.number().int().min(-1_000_000).max(1_000_000).optional(),
});

export type CreateReportFolderInput = z.input<typeof createReportFolderSchema>;

export type UpdateReportFolderInput = z.input<typeof updateReportFolderSchema>;

export type MoveReportFolderInput = z.input<typeof moveReportFolderSchema>;

const reportMetricSchemaBase = z.object({
  folderId: z.number().int().positive().nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  code: reportIdentifierSchema('指标编码', 64),
  name: z.string().trim().min(1).max(128),
  description: z.string().max(1000).nullable().optional(),
  type: reportMetricTypeSchema,
  datasetId: z.number().int().positive(),
  sourceField: reportIdentifierSchema('来源字段').nullable().optional(),
  formula: z.string().trim().min(1).max(2000).nullable().optional(),
  aggregate: z.enum(['sum', 'avg', 'max', 'min', 'count', 'distinct_count']).nullable().optional(),
  dimensions: z.array(reportIdentifierSchema('维度字段')).max(32).default([]),
  timeField: reportIdentifierSchema('时间字段').nullable().optional(),
  unit: z.string().max(32).nullable().optional(),
  format: z.string().max(128).nullable().optional(),
  caliber: z.string().max(2000).nullable().optional(),
});

function refineReportMetric(
  value: { type?: z.infer<typeof reportMetricTypeSchema>; sourceField?: string | null; formula?: string | null },
  ctx: z.RefinementCtx,
) {
  if (value.type === 'simple' && !value.sourceField) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sourceField'], message: '简单指标必须指定来源字段' });
  }
  if ((value.type === 'ratio' || value.type === 'composite') && !value.formula) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['formula'], message: '比率或复合指标必须填写公式' });
  }
}

export const createReportMetricSchema = reportMetricSchemaBase.superRefine(refineReportMetric);

export const updateReportMetricSchema = partialForUpdate(reportMetricSchemaBase)
  .extend({
    expectedRevision: z.number().int().positive(),
  })
  .superRefine(refineReportMetric);

export const reportMetricLifecycleActionSchema = z.object({
  expectedRevision: z.number().int().positive(),
  reason: z.string().max(500).optional(),
});

export const reportMetricEvaluateSchema = z.object({
  params: z.record(z.string(), z.unknown()).optional(),
});

export type CreateReportMetricInput = z.input<typeof createReportMetricSchema>;

export type UpdateReportMetricInput = z.input<typeof updateReportMetricSchema>;

export type ReportMetricLifecycleActionInput = z.input<typeof reportMetricLifecycleActionSchema>;

export const grantReportResourceAclSchema = reportResourceRefSchema.extend({
  subjectType: reportAclSubjectTypeSchema,
  subjectId: z.number().int().positive(),
  role: reportAclRoleSchema,
  inheritFromFolder: z.boolean().default(false),
  expiresAt: dateTimeStringSchema.nullable().optional(),
});

/** 检查（目标）用户对某资源是否具备指定角色；userId 省略时检查当前登录用户 */
export const checkReportResourceAccessSchema = reportResourceRefSchema.extend({
  requiredRole: reportAclRoleSchema,
  userId: z.number().int().positive().optional(),
});

export type CheckReportResourceAccessInput = z.input<typeof checkReportResourceAccessSchema>;

export const updateReportResourceAclSchema = partialForUpdate(
  grantReportResourceAclSchema.pick({ role: true, inheritFromFolder: true, expiresAt: true }),
);

export const revokeReportResourceAclSchema = z.object({ reason: z.string().max(500).optional() });

export type GrantReportResourceAclInput = z.input<typeof grantReportResourceAclSchema>;

export type UpdateReportResourceAclInput = z.input<typeof updateReportResourceAclSchema>;

export const createReportPublishApprovalSchema = reportResourceRefSchema.extend({
  action: z.enum(['publish', 'promote', 'deprecate']),
  requestedRevision: z.number().int().positive(),
  snapshot: z.record(z.string(), z.unknown()),
  note: z.string().max(500).optional(),
});

export const decideReportPublishApprovalSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().max(1000).optional(),
});

export const cancelReportPublishApprovalSchema = z.object({ reason: z.string().max(500).optional() });

export type CreateReportPublishApprovalInput = z.input<typeof createReportPublishApprovalSchema>;

export type DecideReportPublishApprovalInput = z.input<typeof decideReportPublishApprovalSchema>;

export const createReportResourceTransferSchema = reportResourceRefSchema.extend({
  toOwnerId: z.number().int().positive(),
  reason: z.string().max(500).optional(),
});

export const decideReportResourceTransferSchema = z.object({
  decision: z.enum(['accepted', 'rejected']),
  note: z.string().max(500).optional(),
});

export const cancelReportResourceTransferSchema = z.object({ reason: z.string().max(500).optional() });

export type CreateReportResourceTransferInput = z.input<typeof createReportResourceTransferSchema>;

export type DecideReportResourceTransferInput = z.input<typeof decideReportResourceTransferSchema>;

export const createReportEnvironmentSchema = z.object({
  code: reportIdentifierSchema('环境编码', 64),
  name: z.string().trim().min(1).max(128),
  kind: reportEnvironmentKindSchema,
  description: z.string().max(500).nullable().optional(),
  baseUrl: httpUrl('环境地址必须是合法的 http(s) URL').max(1024).nullable().optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  isDefault: z.boolean().default(false),
  status: entityStatusSchema.default('enabled'),
});

export const updateReportEnvironmentSchema = partialForUpdate(createReportEnvironmentSchema).omit({ code: true });

export type CreateReportEnvironmentInput = z.input<typeof createReportEnvironmentSchema>;

export type UpdateReportEnvironmentInput = z.input<typeof updateReportEnvironmentSchema>;

export const createReportEnvironmentPromotionSchema = reportResourceRefSchema
  .extend({
    sourceEnvironmentId: z.number().int().positive(),
    targetEnvironmentId: z.number().int().positive(),
    sourceRevision: z.number().int().positive(),
    sourceSnapshot: z.record(z.string(), z.unknown()),
  })
  .refine((value) => value.sourceEnvironmentId !== value.targetEnvironmentId, {
    path: ['targetEnvironmentId'],
    message: '目标环境不能与来源环境相同',
  });

export const reportEnvironmentPromotionActionSchema = z.object({
  action: z.enum(['approve', 'deploy', 'cancel', 'rollback']),
  note: z.string().max(1000).optional(),
  expectedStatus: reportPromotionStatusSchema,
});

export type CreateReportEnvironmentPromotionInput = z.input<typeof createReportEnvironmentPromotionSchema>;

export type ReportEnvironmentPromotionActionInput = z.input<typeof reportEnvironmentPromotionActionSchema>;
