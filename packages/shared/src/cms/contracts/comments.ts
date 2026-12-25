import * as z from 'zod';
import { batchIdsBody, paginated, paginationQuery, queryEnum, requiredIdQuery } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { CMS_COMMENT_SOURCES, CMS_COMMENT_STATUSES } from '../constants';
import { cmsSiteScopeQuery } from './tags';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const cmsCommentStatusSchema = z.enum(CMS_COMMENT_STATUSES);

export const cmsCommentSchema = z
  .object({
    id: z.int(),
    siteId: z.int(),
    contentId: z.int(),
    contentTitle: z.string().nullable().optional(),
    parentId: z.int().meta({ description: '父评论 id，0 = 顶级' }),
    parentNickname: z.string().nullable().optional(),
    memberId: z.int().nullable().meta({ description: '会员评论：非空表示由登录会员提交' }),
    memberUsername: z.string().nullable().optional(),
    nickname: z.string(),
    content: z.string(),
    likeCount: z.int(),
    status: cmsCommentStatusSchema,
    riskFlag: z.string().nullable().meta({ description: '风控标注：watchlist=命中观察灰名单' }),
    ip: z.string().nullable(),
    userAgent: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'CmsComment' });

export type CmsComment = z.infer<typeof cmsCommentSchema>;

export const cmsPendingCommentCountSchema = z
  .object({
    count: z.int(),
  })
  .meta({ id: 'CmsPendingCommentCount' });

export type CmsPendingCommentCount = z.infer<typeof cmsPendingCommentCountSchema>;

// ─── 入参 ────────────────────────────────────────────────────────────────────

export const cmsCommentSortFields = ['createdAt', 'likeCount'] as const;

export const cmsCommentListQuery = paginationQuery.extend({
  sortBy: z.enum(cmsCommentSortFields).optional().meta({ description: '排序字段，默认按评论 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  siteId: requiredIdQuery(),
  status: queryEnum(CMS_COMMENT_STATUSES),
  source: queryEnum(CMS_COMMENT_SOURCES, '来源筛选：member=会员评论 guest=游客评论'),
});

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const cmsCommentContract = defineContract(
  '/api/cms/comments',
  {
    list: op.get('/', {
      access: { permission: 'cms:comment:list' },
      query: cmsCommentListQuery,
      response: paginated(cmsCommentSchema),
      summary: '评论分页列表',
    }),
    pendingCount: op.get('/pending-count', {
      access: { permission: 'cms:comment:list' },
      query: cmsSiteScopeQuery,
      response: cmsPendingCommentCountSchema,
      summary: '待审核评论数',
    }),
    approve: op.post('/approve', {
      access: { permission: 'cms:comment:audit' },
      audit: 'CMS 评论审核通过',
      body: batchIdsBody,
      summary: '批量审核通过（同步刷新详情页静态文件）',
      command: { type: 'cms.comments.approve.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    reject: op.post('/reject', {
      access: { permission: 'cms:comment:audit' },
      audit: 'CMS 评论拒绝',
      body: batchIdsBody,
      summary: '批量拒绝',
      command: { type: 'cms.comments.reject.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    batchDelete: op.post('/delete', {
      access: { permission: 'cms:comment:delete' },
      audit: 'CMS 评论删除',
      body: batchIdsBody,
      summary: '批量删除',
      command: { type: 'cms.comments.delete.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { auditModule: 'CMS内容管理', tags: ['CMS-评论管理'] },
);
