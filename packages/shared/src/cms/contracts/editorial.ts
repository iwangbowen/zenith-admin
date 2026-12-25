import * as z from 'zod';
import { idParam, requiredIdQuery } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  createCmsEditorialNoteSchema,
  createCmsTranslationSchema,
  resolveCmsEditorialNoteSchema,
  replyCmsEditorialNoteSchema,
  cmsTypeConversionSchema,
  applyCmsTypeConversionSchema,
} from '../design-validation';
import { cmsQualityIssueSchema } from '../model-design';
import { cmsDocumentAnchorSchema } from '../document';

export const cmsEditorialNoteReplySchema = z
  .object({
    id: z.int(),
    noteId: z.int(),
    message: z.string(),
    mentionedUserIds: z.array(z.int()),
    createdBy: z.int().nullable(),
    createdByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'CmsEditorialNoteReply' });
export type CmsEditorialNoteReply = z.infer<typeof cmsEditorialNoteReplySchema>;

export const cmsEditorialNoteSchema = z
  .object({
    id: z.int(),
    contentId: z.int(),
    revisionId: z.int().nullable(),
    fieldPath: z.string().nullable(),
    message: z.string(),
    anchor: cmsDocumentAnchorSchema.nullable(),
    anchorStatus: z.enum(['current', 'changed', 'missing']).nullable(),
    replies: z.array(cmsEditorialNoteReplySchema),
    resolvedBy: z.int().nullable(),
    resolvedByName: z.string().nullable(),
    resolvedAt: z.string().nullable(),
    mentionedUserIds: z.array(z.int()),
    resolved: z.boolean(),
    createdBy: z.int().nullable(),
    createdByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'CmsEditorialNote' });
export type CmsEditorialNote = z.infer<typeof cmsEditorialNoteSchema>;
export const cmsTranslationSchema = z
  .object({
    id: z.int(),
    title: z.string(),
    locale: z.string(),
    status: z.string(),
    sourceRevisionId: z.int().nullable().meta({ description: '创建译稿时实际复制的冻结来源修订' }),
    sourceChanged: z
      .boolean()
      .meta({ description: '来源当前工作稿的可翻译内容是否偏离该冻结基线；预览、修订编号及运营字段不计入' }),
  })
  .meta({ id: 'CmsTranslation' });
export const cmsEditorialMetricsSchema = z
  .object({
    total: z.int(),
    working: z.int(),
    pending: z.int(),
    overdue: z.int(),
    scheduled: z.int(),
    unpublishedChanges: z.int(),
    unresolvedNotes: z.int(),
  })
  .meta({ id: 'CmsEditorialMetrics' });

export const cmsEditorialContract = defineContract(
  '/api/cms/editorial',
  {
    previewConversion: op.post('/{id}/conversion-preview', {
      command: { type: 'cms.cms.editorial.preview-conversion', execution: 'sync', idempotency: 'natural' },
      access: { permission: 'cms:content:update' },
      params: idParam,
      body: cmsTypeConversionSchema,
      response: z.object({
        version: z.int(),
        modelVersionId: z.int(),
        values: z.record(z.string(), z.unknown()),
        droppedFields: z.array(z.string()),
        issues: z.array(cmsQualityIssueSchema),
      }),
      summary: '预览内容类型转换及字段损失',
    }),
    convertType: op.post('/{id}/convert-type', {
      access: { permission: 'cms:content:update' },
      params: idParam,
      body: applyCmsTypeConversionSchema,
      response: z.object({ version: z.int() }),
      audit: '转换 CMS 内容类型',
      summary: '显式字段映射并创建转换工作稿',
      command: {
        type: 'cms.editorial.id.convert.type.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    distributionConflict: op.get('/{id}/distribution-conflict', {
      access: { permission: 'cms:content:list' },
      params: idParam,
      response: z
        .object({
          version: z.int(),
          sourceVersion: z.int(),
          targetOwnedFields: z.array(z.string()),
          conflicts: z.array(
            z.object({ field: z.string(), base: z.unknown(), target: z.unknown(), incoming: z.unknown() }),
          ),
        })
        .nullable(),
      summary: '分发三方差异',
    }),
    resolveDistribution: op.post('/{id}/distribution-conflict', {
      access: { permission: 'cms:content:update' },
      params: idParam,
      body: z.object({
        expectedVersion: z.int().positive(),
        choices: z.record(z.string(), z.enum(['source', 'target'])),
      }),
      response: z.object({ version: z.int() }),
      audit: '合并 CMS 分发差异',
      summary: '逐字段选择来源或目标并生成工作稿',
      command: {
        type: 'cms.editorial.id.distribution.conflict.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    notes: op.get('/{id}/notes', {
      access: { permission: 'cms:content:list' },
      params: idParam,
      response: z.array(cmsEditorialNoteSchema),
      summary: '内容审稿批注',
    }),
    addNote: op.post('/{id}/notes', {
      access: { permission: ['cms:content:update', 'cms:content:audit'] },
      params: idParam,
      body: createCmsEditorialNoteSchema,
      response: cmsEditorialNoteSchema,
      audit: '添加 CMS 审稿批注',
      summary: '添加字段或修订批注',
      command: {
        type: 'cms.editorial.id.notes.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    resolveNote: op.put('/{id}/notes/{noteId}', {
      access: { permission: ['cms:content:update', 'cms:content:audit'] },
      params: idParam.extend({ noteId: idParam.shape.id }),
      body: resolveCmsEditorialNoteSchema,
      response: cmsEditorialNoteSchema,
      audit: '处理 CMS 审稿批注',
      summary: '处理或重新打开批注',
      command: {
        type: 'cms.editorial.id.notes.noteId.put',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    replyNote: op.post('/{id}/notes/{noteId}/replies', {
      access: { permission: ['cms:content:update', 'cms:content:audit'] },
      params: idParam.extend({ noteId: idParam.shape.id }),
      body: replyCmsEditorialNoteSchema,
      response: cmsEditorialNoteReplySchema,
      audit: '回复 CMS 审稿批注',
      summary: '回复批注会话（已解决会话须先重新打开）',
      command: {
        type: 'cms.editorial.id.notes.noteId.replies.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    quality: op.get('/{id}/quality', {
      access: { permission: 'cms:content:list' },
      params: idParam,
      response: z.object({ version: z.int(), issues: z.array(cmsQualityIssueSchema) }),
      summary: '当前工作稿质量检查',
    }),
    translations: op.get('/{id}/translations', {
      access: { permission: 'cms:content:list' },
      params: idParam,
      response: z.array(cmsTranslationSchema),
      summary: '人工语言变体与源稿变化',
    }),
    createTranslation: op.post('/{id}/translations', {
      access: { permission: 'cms:content:create' },
      params: idParam,
      body: createCmsTranslationSchema,
      response: z.object({ id: z.int() }),
      audit: '创建 CMS 人工翻译稿',
      summary: '创建独立审核发布的语言变体',
      command: {
        type: 'cms.editorial.id.translations.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    metrics: op.get('/metrics', {
      access: { permission: 'cms:content:list' },
      query: z.object({ siteId: requiredIdQuery() }),
      response: cmsEditorialMetricsSchema,
      summary: '内容生产指标',
    }),
  },
  { tags: ['CMS-编辑协作'], auditModule: 'CMS内容管理' },
);
