import * as z from 'zod';
import { CMS_WIDGET_RENDERER_KEYS } from '../cms/constants';
import { partialForUpdate } from '../core/validation';
import { workflowFormSchemaSchema } from '../workflow/validation';
import { entityStatusSchema } from '../core/api-schemas';
import { reportIdentifierSchema } from './validation-shared';
import { reportAssetTemplateTypeSchema, reportChatbiSessionStatusSchema } from './validation-platform';

export const createReportAssetTemplateSchema = z.object({
  folderId: z.number().int().positive().nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  code: reportIdentifierSchema('模板编码', 64),
  name: z.string().trim().min(1).max(128),
  type: reportAssetTemplateTypeSchema,
  description: z.string().max(1000).nullable().optional(),
  content: z.record(z.string(), z.unknown()),
  previewFileId: z.uuid().nullable().optional(),
  status: entityStatusSchema.default('enabled'),
});

export const updateReportAssetTemplateSchema = partialForUpdate(createReportAssetTemplateSchema).omit({ code: true });

export const cloneReportAssetTemplateSchema = z.object({
  name: z.string().trim().min(1).max(128),
  folderId: z.number().int().positive().nullable().optional(),
});

export const applyReportAssetTemplateSchema = z.object({
  name: z.string().trim().min(1).max(128).optional(),
  folderId: z.number().int().positive().nullable().optional(),
  targetResourceId: z.number().int().positive().optional(),
});

export type CreateReportAssetTemplateInput = z.input<typeof createReportAssetTemplateSchema>;

export type UpdateReportAssetTemplateInput = z.input<typeof updateReportAssetTemplateSchema>;

export type ApplyReportAssetTemplateInput = z.input<typeof applyReportAssetTemplateSchema>;

export const createReportChatbiSessionSchema = z
  .object({
    title: z.string().trim().min(1).max(128),
    datasourceId: z.number().int().positive().nullable().optional(),
    datasetId: z.number().int().positive().nullable().optional(),
    allowedTables: z.array(reportIdentifierSchema('允许访问的表')).max(100).default([]),
  })
  .refine((value) => value.datasourceId != null || value.datasetId != null, {
    path: ['datasetId'],
    message: '必须选择数据源或数据集上下文',
  });

export const updateReportChatbiSessionSchema = z.object({
  title: z.string().trim().min(1).max(128).optional(),
  status: reportChatbiSessionStatusSchema.optional(),
});

export const createReportChatbiMessageSchema = z
  .object({
    content: z.string().trim().min(1, '请输入问题').max(4000),
    requestChart: z.boolean().default(true),
    maxRows: z.number().int().positive().max(1000).default(100),
    configSource: z.enum(['system', 'user']).optional(),
    configId: z.number().int().positive().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.configSource === 'user' && !value.configId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['configId'], message: '使用个人 AI 配置时必须选择配置' });
    }
  });

export const saveReportChatbiMessageAssetSchema = z
  .object({
    resourceType: z.enum(['dataset', 'dashboard']),
    name: z.string().trim().min(1).max(128).optional(),
    folderId: z.number().int().positive().nullable().optional(),
    targetDashboardId: z.number().int().positive().optional(),
    expectedDashboardRevision: z.number().int().positive().optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.targetDashboardId && !value.name) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: '新建资源时必须填写名称' });
    }
    if (value.targetDashboardId && value.resourceType !== 'dashboard') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['targetDashboardId'], message: '仅仪表盘保存支持目标仪表盘' });
    }
    if (value.targetDashboardId && !value.expectedDashboardRevision) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expectedDashboardRevision'],
        message: '添加到现有仪表盘必须提供期望修订号',
      });
    }
  });

export type CreateReportChatbiSessionInput = z.input<typeof createReportChatbiSessionSchema>;

export type UpdateReportChatbiSessionInput = z.input<typeof updateReportChatbiSessionSchema>;

export type CreateReportChatbiMessageInput = z.input<typeof createReportChatbiMessageSchema>;

export type SaveReportChatbiMessageAssetInput = z.input<typeof saveReportChatbiMessageAssetSchema>;

const reportFillTemplateSchemaBase = z.object({
  folderId: z.number().int().positive().nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  code: reportIdentifierSchema('填报模板编码', 64),
  name: z.string().trim().min(1).max(128),
  description: z.string().max(1000).nullable().optional(),
  formSchema: workflowFormSchemaSchema,
  workflowDefinitionId: z.number().int().positive().nullable().optional(),
  needReview: z.boolean().default(false),
});

function refineReportFillTemplate(
  _value: { needReview?: boolean; workflowDefinitionId?: number | null },
  _ctx: z.RefinementCtx,
) {
  // 工作流可选：需要审核但未绑定工作流时走模块内人工审核。
}

export const createReportFillTemplateSchema = reportFillTemplateSchemaBase.superRefine(refineReportFillTemplate);

export const updateReportFillTemplateSchema = partialForUpdate(reportFillTemplateSchemaBase.omit({ code: true }))
  .extend({ expectedRevision: z.number().int().positive() })
  .superRefine(refineReportFillTemplate);

export const reportFillTemplateLifecycleActionSchema = z.object({
  action: z.enum(['publish', 'offline']),
  expectedRevision: z.number().int().positive(),
  note: z.string().max(500).optional(),
});

export const cloneReportFillTemplateSchema = z.object({
  code: reportIdentifierSchema('填报模板编码', 64),
  name: z.string().trim().min(1).max(128),
  folderId: z.number().int().positive().nullable().optional(),
});

export type CreateReportFillTemplateInput = z.input<typeof createReportFillTemplateSchema>;

export type UpdateReportFillTemplateInput = z.input<typeof updateReportFillTemplateSchema>;

export type ReportFillTemplateLifecycleActionInput = z.input<typeof reportFillTemplateLifecycleActionSchema>;

export type CloneReportFillTemplateInput = z.input<typeof cloneReportFillTemplateSchema>;

export const createReportFillRecordSchema = z.object({
  templateId: z.number().int().positive(),
  data: z.record(z.string(), z.unknown()).default({}),
});

export const updateReportFillRecordSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  expectedRevision: z.number().int().positive(),
});

export const submitReportFillRecordSchema = z.object({
  expectedRevision: z.number().int().positive(),
  comment: z.string().max(1000).optional(),
});

export const reviewReportFillRecordSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  expectedRevision: z.number().int().positive(),
  comment: z.string().max(1000).optional(),
});

export const cancelReportFillRecordSchema = z.object({
  expectedRevision: z.number().int().positive(),
  reason: z.string().max(500).optional(),
});

export type CreateReportFillRecordInput = z.input<typeof createReportFillRecordSchema>;

export type UpdateReportFillRecordInput = z.input<typeof updateReportFillRecordSchema>;

export type SubmitReportFillRecordInput = z.input<typeof submitReportFillRecordSchema>;

export type ReviewReportFillRecordInput = z.input<typeof reviewReportFillRecordSchema>;

export type CancelReportFillRecordInput = z.input<typeof cancelReportFillRecordSchema>;

export const saveCmsWidgetSlotSchema = z.strictObject({
  siteId: z.number().int().positive(),
  widgetId: z.number().int().positive().nullable(),
  rendererKey: z.enum(CMS_WIDGET_RENDERER_KEYS).default('list-sidebar'),
  styleProps: z.record(z.string(), z.unknown()).default({}),
});

export type SaveCmsWidgetSlotInput = z.input<typeof saveCmsWidgetSlotSchema>;
