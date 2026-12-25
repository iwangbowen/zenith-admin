import * as z from 'zod';
import {
  auditFieldsSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, fileField, multipart, op } from '../../core/contract';
import { MP_MATERIAL_TYPES, MP_MATERIAL_TYPE_OPTIONS } from '../constants';
import { createMpMaterialSchema, mpAccountIdBody, updateMpMaterialSchema } from '../validation';
import { mpAccountIdQuery, mpSyncResultSchema } from './common';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const mpMaterialSchema = z
  .object({
    id: z.int(),
    accountId: z.int(),
    type: z.enum(MP_MATERIAL_TYPES),
    name: z.string(),
    wechatMediaId: z.string().nullable().meta({ description: '微信永久素材 media_id，未上传到微信为 null' }),
    url: z.string().nullable(),
    fileSize: z.int().nullable(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'MpMaterial' });

export type MpMaterial = z.infer<typeof mpMaterialSchema>;

// ─── 入参 ────────────────────────────────────────────────────────────────────

export const mpMaterialSortFields = ['name', 'fileSize', 'createdAt'] as const;

export const mpMaterialListQuery = paginationQuery.extend({
  sortBy: z.enum(mpMaterialSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  ...mpAccountIdQuery.shape,
  type: queryEnum(MP_MATERIAL_TYPES, { options: MP_MATERIAL_TYPE_OPTIONS }),
  keyword: keywordQuery('素材名'),
});

/** 二进制素材上传表单：字段以字符串提交，服务端解析后校验 */
export const uploadMpMaterialBody = multipart(
  z.object({
    accountId: z.string().meta({ description: '公众号 ID' }),
    type: z.string().meta({ description: '素材类型：image / voice / video / thumb' }),
    name: z.string().optional().meta({ description: '素材名称，缺省取文件名' }),
    title: z.string().optional().meta({ description: '视频标题（type=video）' }),
    introduction: z.string().optional().meta({ description: '视频描述（type=video）' }),
    file: fileField('素材文件'),
  }),
);

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const mpMaterialContract = defineContract(
  '/api/mp/materials',
  {
    list: op.get('/', {
      access: { permission: 'mp:material:list' },
      query: mpMaterialListQuery,
      response: paginated(mpMaterialSchema),
      summary: '素材列表',
    }),
    sync: op.post('/sync', {
      access: { permission: 'mp:material:sync' },
      audit: '同步公众号素材',
      body: mpAccountIdBody,
      response: mpSyncResultSchema,
      summary: '从微信同步永久素材',
      command: { type: 'mp.materials.sync.post', execution: 'durable', idempotency: 'required' },
    }),
    upload: op.post('/upload', {
      access: { permission: 'mp:material:create' },
      audit: { description: '上传公众号素材', recordBody: false },
      body: uploadMpMaterialBody,
      response: mpMaterialSchema,
      summary: '上传二进制素材到微信',
      description: '上传图片/语音/视频/缩略图文件到微信永久素材库，成功后登记本地素材。',
      command: { type: 'mp.materials.upload.post', execution: 'sync', idempotency: 'natural' },
    }),
    create: op.post('/', {
      command: { type: 'mp.mp.materials.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:material:create' },
      audit: '新增公众号素材',
      body: createMpMaterialSchema,
      response: mpMaterialSchema,
      summary: '新增素材',
    }),
    update: op.put('/{id}', {
      command: { type: 'mp.mp.materials.update', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:material:update' },
      audit: '更新公众号素材',
      params: idParam,
      body: updateMpMaterialSchema,
      response: mpMaterialSchema,
      summary: '重命名素材',
    }),
    remove: op.delete('/{id}', {
      access: { permission: 'mp:material:delete' },
      audit: '删除公众号素材',
      params: idParam,
      summary: '删除素材',
      command: { type: 'mp.materials.id.delete', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { auditModule: '公众号素材', tags: ['公众号素材'] },
);
