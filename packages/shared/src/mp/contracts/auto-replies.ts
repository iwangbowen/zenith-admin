import * as z from 'zod';
import {
  auditFieldsSchema,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  MP_AUTO_REPLY_MATCH_TYPES,
  MP_AUTO_REPLY_TYPES,
  MP_REPLY_CONTENT_TYPES,
  MP_AUTO_REPLY_TYPE_OPTIONS,
} from '../constants';
import { createMpAutoReplySchema, mpReplyArticleSchema, updateMpAutoReplySchema } from '../validation';
import { mpAccountIdQuery } from './common';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const mpAutoReplySchema = z
  .object({
    id: z.int(),
    accountId: z.int(),
    replyType: z.enum(MP_AUTO_REPLY_TYPES),
    keyword: z.string().nullable(),
    matchType: z.enum(MP_AUTO_REPLY_MATCH_TYPES),
    contentType: z.enum(MP_REPLY_CONTENT_TYPES),
    content: z.string().nullable(),
    mediaId: z.string().nullable(),
    newsArticles: z.array(mpReplyArticleSchema).nullable(),
    transferToKf: z.boolean(),
    status: entityStatusSchema,
    sort: z.int(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'MpAutoReply' });

export type MpAutoReply = z.infer<typeof mpAutoReplySchema>;

/** 未命中任何关键词回复的粉丝提问热词（按账号 + 关键词累计） */
export const mpUnmatchedKeywordSchema = z
  .object({
    id: z.int(),
    accountId: z.int(),
    keyword: z.string(),
    count: z.int(),
    lastAt: z.string(),
  })
  .meta({ id: 'MpUnmatchedKeyword' });

export type MpUnmatchedKeyword = z.infer<typeof mpUnmatchedKeywordSchema>;

// ─── 查询参数 ────────────────────────────────────────────────────────────────

export const mpAutoReplyListQuery = paginationQuery.extend({
  ...mpAccountIdQuery.shape,
  replyType: queryEnum(MP_AUTO_REPLY_TYPES, { options: MP_AUTO_REPLY_TYPE_OPTIONS }),
  keyword: keywordQuery('关键词'),
});

export const mpUnmatchedKeywordListQuery = paginationQuery.extend({
  ...mpAccountIdQuery.shape,
});

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const mpAutoReplyContract = defineContract(
  '/api/mp/auto-replies',
  {
    unmatched: op.get('/unmatched', {
      access: { permission: 'mp:reply:list' },
      query: mpUnmatchedKeywordListQuery,
      response: paginated(mpUnmatchedKeywordSchema),
      summary: '未命中热词列表',
    }),
    removeUnmatched: op.delete('/unmatched/{id}', {
      command: {
        type: 'mp.auto-replies.remove-unmatched',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'mp:reply:delete' },
      audit: '删除未命中热词',
      params: idParam,
      summary: '删除未命中热词',
    }),
    list: op.get('/', {
      access: { permission: 'mp:reply:list' },
      query: mpAutoReplyListQuery,
      response: paginated(mpAutoReplySchema),
      summary: '自动回复列表',
    }),
    create: op.post('/', {
      command: { type: 'mp.auto-replies.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:reply:create' },
      audit: '创建自动回复',
      body: createMpAutoReplySchema,
      response: mpAutoReplySchema,
      summary: '创建自动回复',
    }),
    update: op.put('/{id}', {
      command: { type: 'mp.auto-replies.update', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:reply:update' },
      audit: '更新自动回复',
      params: idParam,
      body: updateMpAutoReplySchema,
      response: mpAutoReplySchema,
      summary: '更新自动回复',
    }),
    remove: op.delete('/{id}', {
      command: { type: 'mp.auto-replies.remove', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'mp:reply:delete' },
      audit: '删除自动回复',
      params: idParam,
      summary: '删除自动回复',
    }),
  },
  { auditModule: '公众号自动回复', tags: ['公众号自动回复'] },
);
