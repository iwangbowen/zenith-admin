import * as z from 'zod';
import {
  auditFieldsSchema,
  idParam,
  idQuery,
  paginated,
  paginationQuery,
  queryEnum,
  keywordQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import type { WorkflowFormSchema } from '../../workflow/types';
import { workflowFormSchemaSchema } from '../../workflow/validation';
import { REPORT_FILL_RECORD_STATUSES, REPORT_FILL_SYNC_STATUSES, REPORT_FILL_TEMPLATE_STATUSES } from '../types';
import {
  cancelReportFillRecordSchema,
  cloneReportFillTemplateSchema,
  createReportFillRecordSchema,
  createReportFillTemplateSchema,
  reportFillTemplateLifecycleActionSchema,
  reviewReportFillRecordSchema,
  submitReportFillRecordSchema,
  updateReportFillRecordSchema,
  updateReportFillTemplateSchema,
} from '../validation';
import { reportCodedResourceFields } from './_common';

/**
 * 表单 schema 复用工作流域的定义；实体类型以 WorkflowFormSchema 为准。
 * 字段定义自引用，OpenAPI 文档中以 object 终结而不展开递归结构。
 */
const fillFormSchema: z.ZodType<WorkflowFormSchema> = workflowFormSchemaSchema.meta({
  id: 'WorkflowFormSchema',
  type: 'object',
  description: '表单 schema：字段定义（fields）+ 表单级设置（settings），结构由工作流域维护',
});

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const reportFillTemplateSchema = z
  .object({
    ...reportCodedResourceFields,
    description: z.string().nullable().optional(),
    formSchema: fillFormSchema,
    publishedSchema: fillFormSchema.nullable().optional(),
    publishedRevision: z.int().nullable().optional(),
    workflowDefinitionId: z.int().nullable().optional(),
    workflowDefinitionName: z.string().nullable().optional(),
    needReview: z.boolean(),
    generatedDatasetId: z.int().nullable().optional(),
    status: z.enum(REPORT_FILL_TEMPLATE_STATUSES),
    revision: z.int(),
    publishedAt: z.string().nullable().optional(),
    publishedBy: z.int().nullable().optional(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportFillTemplate' });

export type ReportFillTemplate = z.infer<typeof reportFillTemplateSchema>;

export const reportFillRecordSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    templateId: z.int(),
    templateName: z.string().nullable().optional(),
    submitterId: z.int(),
    submitterName: z.string().nullable().optional(),
    status: z.enum(REPORT_FILL_RECORD_STATUSES),
    data: z.record(z.string(), z.unknown()),
    templateRevision: z.int(),
    templateSchemaSnapshot: fillFormSchema,
    templateNeedReview: z.boolean(),
    workflowDefinitionIdSnapshot: z.int().nullable().optional(),
    submitComment: z.string().nullable().optional(),
    submittedAt: z.string().nullable().optional(),
    reviewedAt: z.string().nullable().optional(),
    reviewedBy: z.int().nullable().optional(),
    reviewComment: z.string().nullable().optional(),
    workflowInstanceId: z.int().nullable().optional(),
    generatedDatasetId: z.int().nullable().optional(),
    syncStatus: z.enum(REPORT_FILL_SYNC_STATUSES),
    syncTaskId: z.int().nullable().optional(),
    syncError: z.string().nullable().optional(),
    syncedAt: z.string().nullable().optional(),
    revision: z.int(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportFillRecord' });

export type ReportFillRecord = z.infer<typeof reportFillRecordSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const reportFillTemplateSortFields = ['name', 'code', 'updatedAt', 'createdAt'] as const;

export const reportFillTemplateListQuery = paginationQuery.extend({
  sortBy: z.enum(reportFillTemplateSortFields).optional().meta({ description: '排序字段，默认按模板 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(undefined, { max: 128 }),
  status: queryEnum(REPORT_FILL_TEMPLATE_STATUSES),
  ownerId: idQuery(),
  folderId: idQuery(),
});

export const reportFillMyRecordsQuery = paginationQuery.extend({
  sortBy: z.enum(['submittedAt']).optional().meta({ description: '排序字段，默认按更新时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(undefined, { max: 128 }),
  status: queryEnum(REPORT_FILL_RECORD_STATUSES),
  templateId: idQuery(),
});

export const reportFillAdminRecordsQuery = paginationQuery.extend({
  sortBy: z.enum(['submittedAt']).optional().meta({ description: '排序字段，默认按更新时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  status: queryEnum(REPORT_FILL_RECORD_STATUSES),
  templateId: idQuery(),
  submitterId: idQuery(),
});

export const reportFillContract = defineContract(
  '/api/report/fill',
  {
    templates: op.get('/templates', {
      access: { permission: 'report:fill:template:list' },
      query: reportFillTemplateListQuery,
      response: paginated(reportFillTemplateSchema),
      summary: '填报模板列表',
    }),
    templateLookup: op.get('/templates/lookup', {
      access: { permission: 'report:fill:record:create' },
      response: z.array(reportFillTemplateSchema),
      summary: '已发布填报模板选项',
    }),
    createTemplate: op.post('/templates', {
      command: {
        type: 'report.report.fill.create-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:template:create' },
      audit: '创建填报模板',
      body: createReportFillTemplateSchema,
      response: reportFillTemplateSchema,
      summary: '创建填报模板',
    }),
    templateDetail: op.get('/templates/{id}', {
      access: { permission: 'report:fill:template:list' },
      params: idParam,
      response: reportFillTemplateSchema,
      summary: '填报模板详情',
    }),
    updateTemplate: op.put('/templates/{id}', {
      command: {
        type: 'report.report.fill.update-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:template:update' },
      audit: '更新填报模板',
      params: idParam,
      body: updateReportFillTemplateSchema,
      response: reportFillTemplateSchema,
      summary: '更新填报模板',
    }),
    templateLifecycle: op.post('/templates/{id}/lifecycle', {
      command: {
        type: 'report.report.fill.template-lifecycle',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:template:publish' },
      audit: '变更填报模板生命周期',
      params: idParam,
      body: reportFillTemplateLifecycleActionSchema,
      response: reportFillTemplateSchema,
      summary: '发布或下线填报模板',
    }),
    cloneTemplate: op.post('/templates/{id}/clone', {
      command: {
        type: 'report.report.fill.clone-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:template:clone' },
      audit: '克隆填报模板',
      params: idParam,
      body: cloneReportFillTemplateSchema,
      response: reportFillTemplateSchema,
      summary: '克隆填报模板',
    }),
    removeTemplate: op.delete('/templates/{id}', {
      command: {
        type: 'report.report.fill.remove-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:template:delete' },
      audit: '删除填报模板',
      params: idParam,
      summary: '删除填报模板',
    }),
    myRecords: op.get('/records/mine', {
      access: { permission: 'report:fill:record:list' },
      query: reportFillMyRecordsQuery,
      response: paginated(reportFillRecordSchema),
      summary: '我的填报记录',
    }),
    adminRecords: op.get('/records/admin', {
      access: { permission: 'report:fill:record:review' },
      query: reportFillAdminRecordsQuery,
      response: paginated(reportFillRecordSchema),
      summary: '填报记录管理列表',
    }),
    createRecord: op.post('/records', {
      command: {
        type: 'report.report.fill.create-record',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:record:create' },
      audit: '创建填报草稿',
      body: createReportFillRecordSchema,
      response: reportFillRecordSchema,
      summary: '创建填报草稿',
    }),
    recordDetail: op.get('/records/{id}', {
      access: { permission: ['report:fill:record:list', 'report:fill:record:review'] },
      params: idParam,
      response: reportFillRecordSchema,
      summary: '填报记录详情',
    }),
    updateRecord: op.put('/records/{id}', {
      command: {
        type: 'report.report.fill.update-record',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:record:update' },
      audit: '编辑填报草稿',
      params: idParam,
      body: updateReportFillRecordSchema,
      response: reportFillRecordSchema,
      summary: '编辑填报草稿',
    }),
    submitRecord: op.post('/records/{id}/submit', {
      command: {
        type: 'report.report.fill.submit-record',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:record:submit' },
      audit: '提交填报记录',
      params: idParam,
      body: submitReportFillRecordSchema,
      response: reportFillRecordSchema,
      summary: '提交填报记录',
    }),
    cancelRecord: op.post('/records/{id}/cancel', {
      command: {
        type: 'report.report.fill.cancel-record',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:record:cancel' },
      audit: '取消填报记录',
      params: idParam,
      body: cancelReportFillRecordSchema,
      response: reportFillRecordSchema,
      summary: '取消填报记录',
    }),
    withdrawRecord: op.post('/records/{id}/withdraw', {
      command: {
        type: 'report.report.fill.withdraw-record',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:record:cancel' },
      audit: '撤回填报记录',
      params: idParam,
      body: cancelReportFillRecordSchema,
      response: reportFillRecordSchema,
      summary: '撤回填报记录',
    }),
    reviewRecord: op.post('/records/{id}/review', {
      command: {
        type: 'report.report.fill.review-record',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:fill:record:review' },
      audit: '审核填报记录',
      params: idParam,
      body: reviewReportFillRecordSchema,
      response: reportFillRecordSchema,
      summary: '人工批准或拒绝填报记录',
    }),
  },
  { auditModule: '报表填报', tags: ['报表填报'] },
);
