import * as z from 'zod';
import {
  dateRangeQuery,
  idParam,
  idQuery,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { lazyRecursive } from '../../core/validation';
import { WIKI_COMMENT_STATUSES, type WikiCommentStatus, WIKI_COMMENT_STATUS_OPTIONS } from '../constants';
import { createWikiCommentSchema, updateWikiCommentStatusSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 评论；评论树中顶层评论携带二级回复，自引用结构，类型需手写供递归 schema 标注 */
export type WikiComment = {
  id: number;
  docId: number;
  /** 所属文档标题（评论管理列表返回） */
  docTitle?: string;
  parentId: number | null;
  content: string;
  status: WikiCommentStatus;
  mentionedUserIds: number[];
  isQuestion: boolean;
  resolvedAt: string | null;
  authorId: number | null;
  authorName: string | null;
  /** 二级回复（文档评论树返回） */
  replies?: WikiComment[];
  createdAt: string;
};

/** 评论节点字段（不含二级回复）；服务端行投影用它，评论树在此基础上递归挂 replies */
export const wikiCommentFieldsSchema = z.object({
  id: z.int(),
  docId: z.int(),
  docTitle: z.string().optional(),
  parentId: z.int().nullable(),
  content: z.string(),
  status: z.enum(WIKI_COMMENT_STATUSES),
  mentionedUserIds: z.array(z.int()),
  isQuestion: z.boolean(),
  resolvedAt: z.string().nullable(),
  authorId: z.int().nullable(),
  authorName: z.string().nullable(),
  createdAt: z.string(),
});

export const wikiCommentSchema: z.ZodType<WikiComment> = lazyRecursive(() =>
  wikiCommentFieldsSchema.extend({
    replies: z.array(wikiCommentSchema).optional(),
  }),
).meta({ id: 'WikiComment' });

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const wikiCommentListQuery = paginationQuery.extend({
  keyword: keywordQuery('评论内容'),
  status: queryEnum(WIKI_COMMENT_STATUSES, { options: WIKI_COMMENT_STATUS_OPTIONS }),
  docId: idQuery(),
  ...dateRangeQuery('评论时间'),
});

export const wikiCommentContract = defineContract(
  '/api/wiki/comments',
  {
    docComments: op.get('/doc/{id}', {
      access: { permission: 'wiki:doc:list' },
      params: idParam,
      response: z.array(wikiCommentSchema),
      summary: '文档评论树',
    }),
    deleteMine: op.delete('/mine/{id}', {
      command: {
        type: 'wiki.wiki.comments.delete-mine',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'wiki:doc:list' },
      params: idParam,
      summary: '删除自己的评论',
    }),
    list: op.get('/', {
      access: { permission: 'wiki:comment:list' },
      query: wikiCommentListQuery,
      response: paginated(wikiCommentSchema),
      summary: '评论管理列表',
    }),
    create: op.post('/', {
      access: { permission: 'wiki:doc:list' },
      body: createWikiCommentSchema,
      response: wikiCommentSchema,
      summary: '发表评论 / 回复（支持 @提及与问题标记）',
      command: { type: 'wiki.comments.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    resolve: op.post('/{id}/resolve', {
      command: { type: 'wiki.wiki.comments.resolve', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'wiki:doc:list' },
      params: idParam,
      response: wikiCommentSchema,
      summary: '标记问题评论为已解决',
    }),
    updateStatus: op.put('/{id}/status', {
      command: {
        type: 'wiki.wiki.comments.update-status',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'wiki:comment:audit' },
      audit: '审核评论',
      params: idParam,
      body: updateWikiCommentStatusSchema,
      response: wikiCommentSchema,
      summary: '隐藏 / 恢复评论',
    }),
    remove: op.delete('/{id}', {
      command: { type: 'wiki.wiki.comments.remove', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'wiki:comment:delete' },
      audit: '删除评论',
      params: idParam,
      summary: '删除评论（管理端）',
    }),
  },
  { auditModule: '知识中心', tags: ['知识中心-评论'] },
);
