import * as z from 'zod';
import {
  auditFieldsSchema,
  dateRangeBound,
  entityStatusQuery,
  idParam,
  idQuery,
  paginated,
  paginationQuery,
  queryBool,
  queryEnum,
  keywordQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { REPORT_ASSET_TEMPLATE_TYPES, REPORT_RESOURCE_TYPES } from '../types';
import {
  applyReportAssetTemplateSchema,
  cloneReportAssetTemplateSchema,
  createReportAssetTemplateSchema,
  createReportDeprecationNoticeSchema,
  publishReportDeprecationNoticeSchema,
  reportResourceTypeSchema,
  updateReportAssetTemplateSchema,
  updateReportDeprecationNoticeSchema,
} from '../validation';
import { reportCodedResourceFields, reportStatusSchema } from './_common';

const resourceTypeSchema = z.enum(REPORT_RESOURCE_TYPES);

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const reportAssetUsageLogSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    resourceType: resourceTypeSchema,
    resourceId: z.int(),
    userId: z.int().nullable().optional(),
    action: z.enum(['view', 'query', 'export', 'embed', 'share']),
    scene: z.string().nullable().optional(),
    durationMs: z.int().nullable().optional(),
    rowCount: z.int(),
    byteSize: z.int(),
    success: z.boolean(),
    occurredAt: z.string(),
  })
  .meta({ id: 'ReportAssetUsageLog' });

export type ReportAssetUsageLog = z.infer<typeof reportAssetUsageLogSchema>;

export const reportDeprecationNoticeSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    resourceType: resourceTypeSchema,
    resourceId: z.int(),
    title: z.string(),
    message: z.string(),
    replacementResourceType: resourceTypeSchema.nullable().optional(),
    replacementResourceId: z.int().nullable().optional(),
    effectiveAt: z.string(),
    expiresAt: z.string().nullable().optional(),
    publishedAt: z.string().nullable().optional(),
    publishedBy: z.int().nullable().optional(),
    processedAt: z.string().nullable().optional(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportDeprecationNotice' });

export type ReportDeprecationNotice = z.infer<typeof reportDeprecationNoticeSchema>;

export const reportAssetTemplateSchema = z
  .object({
    ...reportCodedResourceFields,
    type: z.enum(REPORT_ASSET_TEMPLATE_TYPES),
    description: z.string().nullable().optional(),
    content: z.record(z.string(), z.unknown()),
    previewFileId: z.string().nullable().optional(),
    version: z.int(),
    usageCount: z.int(),
    status: reportStatusSchema,
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportAssetTemplate' });

export type ReportAssetTemplate = z.infer<typeof reportAssetTemplateSchema>;

export const reportAssetUsageSummarySchema = z
  .object({
    resourceType: resourceTypeSchema,
    resourceId: z.int(),
    views: z.int(),
    queries: z.int(),
    exports: z.int(),
    uniqueUsers: z.int(),
    lastUsedAt: z.string().nullable().optional(),
    deprecated: z.boolean(),
    deprecationNotice: reportDeprecationNoticeSchema.nullable().optional(),
  })
  .meta({ id: 'ReportAssetUsageSummary' });

export type ReportAssetUsageSummary = z.infer<typeof reportAssetUsageSummarySchema>;

export const reportAssetCatalogItemSchema = z
  .object({
    resourceType: resourceTypeSchema,
    resourceId: z.int(),
    tenantId: z.int().nullable(),
    name: z.string(),
    ownerId: z.int().nullable(),
    ownerName: z.string().nullable().optional(),
    folderId: z.int().nullable(),
    folderName: z.string().nullable().optional(),
    lifecycleStatus: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    deprecationEffectiveAt: z.string().nullable().optional(),
    updatedAt: z.string(),
  })
  .meta({ id: 'ReportAssetCatalogItem' });

export type ReportAssetCatalogItem = z.infer<typeof reportAssetCatalogItemSchema>;

export const reportAssetUsageTrendPointSchema = z
  .object({
    bucket: z.string(),
    views: z.int(),
    queries: z.int(),
    exports: z.int(),
    embeds: z.int(),
    shares: z.int(),
    uniqueUsers: z.int(),
  })
  .meta({ id: 'ReportAssetUsageTrendPoint' });

export type ReportAssetUsageTrendPoint = z.infer<typeof reportAssetUsageTrendPointSchema>;

export const reportAssetTemplateApplyResultSchema = z
  .object({
    resourceType: resourceTypeSchema,
    resourceId: z.int(),
    name: z.string(),
  })
  .meta({ id: 'ReportAssetTemplateApplyResult' });

export type ReportAssetTemplateApplyResult = z.infer<typeof reportAssetTemplateApplyResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const reportAssetCatalogSortFields = ['updatedAt'] as const;

export const reportAssetCatalogQuery = paginationQuery.extend({
  sortBy: z.enum(reportAssetCatalogSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  keyword: keywordQuery(undefined, { max: 128 }),
  types: z.string().optional().meta({ description: '资源类型，逗号分隔' }),
  ownerId: idQuery(),
  folderId: idQuery(),
  lifecycle: z.string().max(32).optional(),
  status: z.string().max(32).optional(),
  updatedStart: dateRangeBound('更新时间起'),
  updatedEnd: dateRangeBound('更新时间止', 'end'),
});

export const reportAssetUsageParam = z.object({
  resourceType: reportResourceTypeSchema,
  id: z.coerce.number().int().positive(),
});

const daysQuery = (max: number, defaultDays: number) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .max(max)
    .default(defaultDays)
    .meta({ description: '统计窗口（天）', example: defaultDays });

export const reportAssetUsageQuery = z.object({ days: daysQuery(90, 30) });

export const reportAssetTopQuery = z.object({
  days: daysQuery(90, 30),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const reportAssetInactiveQuery = paginationQuery.extend({ days: daysQuery(3650, 90) });

export const reportAssetTrendQuery = z.object({
  days: daysQuery(90, 30),
  bucket: z.enum(['hour', 'day']).default('day'),
  resourceType: queryEnum(REPORT_RESOURCE_TYPES),
  resourceId: idQuery(),
});

export const reportDeprecationSortFields = ['effectiveAt', 'expiresAt'] as const;

export const reportDeprecationListQuery = paginationQuery.extend({
  sortBy: z.enum(reportDeprecationSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  resourceType: queryEnum(REPORT_RESOURCE_TYPES),
  resourceId: idQuery(),
  published: queryBool(),
});

export const reportAssetTemplateSortFields = ['name', 'updatedAt'] as const;

export const reportAssetTemplateListQuery = paginationQuery.extend({
  sortBy: z.enum(reportAssetTemplateSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  keyword: keywordQuery(undefined, { max: 128 }),
  type: queryEnum(REPORT_ASSET_TEMPLATE_TYPES),
  status: entityStatusQuery,
});

export const reportAssetContract = defineContract(
  '/api/report/assets',
  {
    catalog: op.get('/catalog', {
      access: { permission: 'report:asset:list' },
      query: reportAssetCatalogQuery,
      response: paginated(reportAssetCatalogItemSchema),
      summary: '资产目录',
    }),
    usage: op.get('/usage/{resourceType}/{id}', {
      access: { permission: 'report:asset:usage' },
      params: reportAssetUsageParam,
      query: reportAssetUsageQuery,
      response: reportAssetUsageSummarySchema,
      summary: '资产使用影响',
    }),
    topAssets: op.get('/usage/top', {
      access: { permission: 'report:asset:usage' },
      query: reportAssetTopQuery,
      response: z.array(reportAssetUsageSummarySchema),
      summary: '高频资产',
    }),
    inactiveAssets: op.get('/usage/inactive', {
      access: { permission: 'report:asset:usage' },
      query: reportAssetInactiveQuery,
      response: paginated(reportAssetCatalogItemSchema),
      summary: '闲置资产',
    }),
    usageTrend: op.get('/usage/trend', {
      access: { permission: 'report:asset:usage' },
      query: reportAssetTrendQuery,
      response: z.array(reportAssetUsageTrendPointSchema),
      summary: '资产使用趋势',
    }),
    deprecations: op.get('/deprecations', {
      access: { permission: 'report:deprecation:list' },
      query: reportDeprecationListQuery,
      response: paginated(reportDeprecationNoticeSchema),
      summary: '弃用公告列表',
    }),
    createDeprecation: op.post('/deprecations', {
      command: {
        type: 'report.assets.create-deprecation',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:deprecation:create' },
      audit: '创建弃用公告',
      body: createReportDeprecationNoticeSchema,
      response: reportDeprecationNoticeSchema,
      summary: '创建弃用公告',
    }),
    updateDeprecation: op.put('/deprecations/{id}', {
      command: {
        type: 'report.assets.update-deprecation',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:deprecation:update' },
      audit: '更新弃用公告',
      params: idParam,
      body: updateReportDeprecationNoticeSchema,
      response: reportDeprecationNoticeSchema,
      summary: '更新弃用公告',
    }),
    publishDeprecation: op.post('/deprecations/{id}/publish', {
      command: {
        type: 'report.assets.publish-deprecation',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:deprecation:publish' },
      audit: '发布或撤销弃用公告',
      params: idParam,
      body: publishReportDeprecationNoticeSchema,
      response: reportDeprecationNoticeSchema,
      summary: '发布或撤销弃用公告',
    }),
    removeDeprecation: op.delete('/deprecations/{id}', {
      command: {
        type: 'report.assets.remove-deprecation',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:deprecation:delete' },
      audit: '删除弃用公告',
      params: idParam,
      summary: '删除弃用公告',
    }),
    templates: op.get('/templates', {
      access: { permission: 'report:asset-template:list' },
      query: reportAssetTemplateListQuery,
      response: paginated(reportAssetTemplateSchema),
      summary: '资产模板列表',
    }),
    templateDetail: op.get('/templates/{id}', {
      access: { permission: 'report:asset-template:list' },
      params: idParam,
      response: reportAssetTemplateSchema,
      summary: '资产模板详情',
    }),
    createTemplate: op.post('/templates', {
      command: {
        type: 'report.assets.create-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:asset-template:create' },
      audit: '创建资产模板',
      body: createReportAssetTemplateSchema,
      response: reportAssetTemplateSchema,
      summary: '创建资产模板',
    }),
    updateTemplate: op.put('/templates/{id}', {
      command: {
        type: 'report.assets.update-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:asset-template:update' },
      audit: '更新资产模板',
      params: idParam,
      body: updateReportAssetTemplateSchema,
      response: reportAssetTemplateSchema,
      summary: '更新资产模板',
    }),
    cloneTemplate: op.post('/templates/{id}/clone', {
      command: {
        type: 'report.assets.clone-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:asset-template:create' },
      audit: '克隆资产模板',
      params: idParam,
      body: cloneReportAssetTemplateSchema,
      response: reportAssetTemplateSchema,
      summary: '克隆资产模板',
    }),
    applyTemplate: op.post('/templates/{id}/apply', {
      command: {
        type: 'report.assets.apply-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:asset-template:apply' },
      audit: '应用资产模板',
      params: idParam,
      body: applyReportAssetTemplateSchema,
      response: reportAssetTemplateApplyResultSchema,
      summary: '应用资产模板',
    }),
    removeTemplate: op.delete('/templates/{id}', {
      command: {
        type: 'report.assets.remove-template',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'report:asset-template:delete' },
      audit: '删除资产模板',
      params: idParam,
      summary: '删除资产模板',
    }),
  },
  { auditModule: '报表资产', tags: ['报表资产'] },
);
