import * as z from 'zod';
import {
  auditFieldsSchema,
  entityStatusQuery,
  idParam,
  idQuery,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  createReportPrintTemplateSchema,
  reportBatchStatusSchema,
  reportCloneSchema,
  reportDatasetParamSchema,
  reportLookupQuerySchema,
  reportPrintCellSchema,
  reportPrintCellStyleSchema,
  reportPrintContentSchema,
  reportPrintGridSchema,
  reportPrintMergeSchema,
  reportPrintPageConfigSchema,
  reportPrintRenderSchema,
  reportPrintRowRangeSchema,
  reportPrintSheetSchema,
  updateReportPrintTemplateSchema,
} from '../validation';
import { reportLookupOptionSchema, reportStatusSchema } from './_common';
import { REPORT_PRINT_ENTITY_KINDS, REPORT_PRINT_SOURCE_TYPES } from '../types';

// ─── 归一化网格 / 页面配置（与请求校验同源，渲染引擎共用） ────────────────────────

export type ReportPrintCellStyle = z.infer<typeof reportPrintCellStyleSchema>;
export type ReportPrintBorder = Exclude<NonNullable<ReportPrintCellStyle['border']>, boolean>;
export type ReportPrintBorderSide = NonNullable<ReportPrintBorder['top']>;
export type ReportPrintCell = z.infer<typeof reportPrintCellSchema>;
export type ReportPrintCellImage = NonNullable<ReportPrintCell['image']>;
export type ReportPrintSubreportCell = NonNullable<ReportPrintCell['subreport']>;
export type ReportPrintMerge = z.infer<typeof reportPrintMergeSchema>;
export type ReportPrintGrid = z.infer<typeof reportPrintGridSchema>;
export type ReportPrintRowRange = z.infer<typeof reportPrintRowRangeSchema>;
export type ReportPrintPageConfig = z.infer<typeof reportPrintPageConfigSchema>;
export type ReportPrintCrosstabConfig = NonNullable<ReportPrintPageConfig['crosstab']>;
export type ReportPrintCrosstabValueField = NonNullable<ReportPrintCrosstabConfig['valueFields']>[number];
export type ReportPrintSheet = z.infer<typeof reportPrintSheetSchema>;
export type ReportPrintRepeatBlock = NonNullable<ReportPrintSheet['repeatBlocks']>[number];
export type ReportPrintContent = z.infer<typeof reportPrintContentSchema>;
export type ReportPrintDatasetBinding = NonNullable<ReportPrintContent['datasetBindings']>[number];

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const reportPrintTemplateSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    ownerId: z.int().nullable().optional(),
    ownerName: z.string().nullable().optional(),
    folderId: z.int().nullable().optional(),
    folderName: z.string().nullable().optional(),
    datasetId: z.int().nullable().optional(),
    datasetName: z.string().nullable().optional(),
    sourceType: z
      .enum(REPORT_PRINT_SOURCE_TYPES)
      .meta({ description: 'dataset=报表数据集取数；entity=业务实体注入数据集' }),
    entityKind: z.enum(REPORT_PRINT_ENTITY_KINDS).nullable().optional(),
    entityRefId: z
      .int()
      .nullable()
      .optional()
      .meta({ description: '实体模板设计参照（workflow_instance → 流程定义 ID）' }),
    content: reportPrintContentSchema,
    params: z.array(reportDatasetParamSchema),
    pageConfig: reportPrintPageConfigSchema,
    status: reportStatusSchema,
    remark: z.string().nullable().optional(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportPrintTemplate' });

export type ReportPrintTemplate = z.infer<typeof reportPrintTemplateSchema>;

export const reportPrintRenderPageSchema = z
  .object({
    sheetId: z.string(),
    sheetName: z.string(),
    pageNumber: z.int(),
    totalPages: z.int(),
    grid: reportPrintGridSchema,
    pageConfig: reportPrintPageConfigSchema,
    headerText: z.string().optional(),
    footerText: z.string().optional(),
  })
  .meta({ id: 'ReportPrintRenderPage' });

export type ReportPrintRenderPage = z.infer<typeof reportPrintRenderPageSchema>;

export const reportPrintSheetRenderResultSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    grid: reportPrintGridSchema,
    pageConfig: reportPrintPageConfigSchema,
    pages: z.array(reportPrintRenderPageSchema),
    rowCount: z.int(),
  })
  .meta({ id: 'ReportPrintSheetRenderResult' });

export type ReportPrintSheetRenderResult = z.infer<typeof reportPrintSheetRenderResultSchema>;

/** 填充后的打印报表（渲染 / 导出结果） */
export const reportPrintRenderResultSchema = z
  .object({
    name: z.string(),
    grid: reportPrintGridSchema.meta({ description: '首个 sheet 的完整网格' }),
    pageConfig: reportPrintPageConfigSchema,
    pages: z.array(reportPrintRenderPageSchema).meta({ description: '平铺后的页面列表' }),
    sheets: z.array(reportPrintSheetRenderResultSchema).meta({ description: '多 sheet 渲染结果' }),
  })
  .meta({ id: 'ReportPrintRenderResult' });

export type ReportPrintRenderResult = z.infer<typeof reportPrintRenderResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const reportPrintSortFields = ['name', 'createdAt', 'updatedAt'] as const;

export const reportPrintListQuery = paginationQuery.extend({
  sortBy: z.enum(reportPrintSortFields).optional().meta({ description: '排序字段，默认按打印模板 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  folderId: idQuery(),
  ownerId: idQuery(),
  status: entityStatusQuery,
  sourceType: queryEnum(REPORT_PRINT_SOURCE_TYPES),
  entityKind: queryEnum(REPORT_PRINT_ENTITY_KINDS),
  /** 与 entityKind 联用：命中该参照 ID 或通用模板（entityRefId 为空） */
  entityRefId: idQuery(),
});

export const reportPrintContract = defineContract(
  '/api/report/print',
  {
    list: op.get('/', {
      access: { permission: 'report:print:list' },
      query: reportPrintListQuery,
      response: paginated(reportPrintTemplateSchema),
      summary: '打印报表列表',
    }),
    lookup: op.get('/lookup', {
      access: { permission: 'report:print:list' },
      query: reportLookupQuerySchema,
      response: z.array(reportLookupOptionSchema),
      summary: '打印模板轻量下拉',
    }),
    batchStatus: op.put('/batch-status', {
      command: {
        type: 'report.print.batch-status',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:print:update' },
      audit: '批量更新打印模板状态',
      body: reportBatchStatusSchema,
      summary: '批量启停打印模板',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'report:print:list' },
      params: idParam,
      response: reportPrintTemplateSchema,
      summary: '打印报表详情',
    }),
    create: op.post('/', {
      command: { type: 'report.print.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'report:print:create' },
      audit: '创建打印报表',
      body: createReportPrintTemplateSchema,
      response: reportPrintTemplateSchema,
      summary: '创建打印报表',
    }),
    update: op.put('/{id}', {
      command: { type: 'report.print.update', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'report:print:update' },
      audit: '更新打印报表',
      params: idParam,
      body: updateReportPrintTemplateSchema,
      response: reportPrintTemplateSchema,
      summary: '更新打印报表',
    }),
    remove: op.delete('/{id}', {
      command: { type: 'report.print.remove', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'report:print:delete' },
      audit: '删除打印报表',
      params: idParam,
      summary: '删除打印报表',
    }),
    render: op.post('/{id}/render', {
      access: { permission: 'report:print:list' },
      params: idParam,
      body: reportPrintRenderSchema,
      response: reportPrintRenderResultSchema,
      summary: '取数渲染打印报表',
      command: { type: 'report.print.id.render.post', execution: 'sync', idempotency: 'natural' },
    }),
    clone: op.post('/{id}/clone', {
      command: { type: 'report.print.clone', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'report:print:create' },
      audit: '复制打印模板',
      params: idParam,
      body: reportCloneSchema,
      response: reportPrintTemplateSchema,
      summary: '复制打印模板',
    }),
  },
  { auditModule: '报表打印', tags: ['报表打印'] },
);
