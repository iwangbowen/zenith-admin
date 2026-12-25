import * as z from 'zod';
import {
  batchIdsBody,
  dateRangeQuery,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { USER_FEEDBACK_CATEGORIES, USER_FEEDBACK_STATUSES } from '../constants';
import { createUserFeedbackSchema, handleUserFeedbackSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const userFeedbackSchema = z
  .object({
    id: z.int(),
    userId: z.int(),
    userNickname: z.string().nullable().meta({ description: '提交人昵称（JOIN 后附加）' }),
    score: z.int().min(1).max(5).nullable().meta({ description: '满意度评分 1-5，可空', example: 5 }),
    category: z.enum(USER_FEEDBACK_CATEGORIES),
    content: z.string().nullable().meta({ example: '希望增加深色模式的自动切换' }),
    pagePath: z.string().nullable().meta({ description: '提交时所在页面路由', example: '/system/users' }),
    replayId: z.string().nullable().meta({ description: '提交时活跃的会话回放 ID（反馈联动）' }),
    status: z.enum(USER_FEEDBACK_STATUSES),
    handleRemark: z.string().nullable(),
    handledBy: z.int().nullable(),
    handlerNickname: z.string().nullable().meta({ description: '处理人昵称（JOIN 后附加）' }),
    handledAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'UserFeedback' });

export type UserFeedback = z.infer<typeof userFeedbackSchema>;

// ─── 入参 ────────────────────────────────────────────────────────────────────

export const userFeedbackListQuery = paginationQuery.extend({
  sortBy: z.enum(['createdAt']).optional().meta({ description: '排序字段，默认按反馈 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('反馈内容'),
  category: queryEnum(USER_FEEDBACK_CATEGORIES),
  status: queryEnum(USER_FEEDBACK_STATUSES),
  ...dateRangeQuery('提交时间'),
});

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const userFeedbackContract = defineContract(
  '/api/feedbacks',
  {
    submit: op.post('/', {
      access: 'authenticated',
      body: createUserFeedbackSchema,
      response: userFeedbackSchema,
      summary: '提交意见反馈',
      command: { type: 'feedback.submit', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    list: op.get('/', {
      access: { permission: 'system:feedback:list' },
      query: userFeedbackListQuery,
      response: paginated(userFeedbackSchema),
      summary: '反馈列表',
    }),
    handle: op.put('/{id}/handle', {
      command: { type: 'platform.feedbacks.handle', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'system:feedback:handle' },
      audit: '处理意见反馈',
      params: idParam,
      body: handleUserFeedbackSchema,
      response: userFeedbackSchema,
      summary: '处理反馈',
    }),
    removeBatch: op.delete('/batch', {
      command: {
        type: 'platform.feedbacks.remove-batch',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:feedback:delete' },
      audit: '批量删除意见反馈',
      body: batchIdsBody,
      summary: '批量删除反馈',
    }),
    remove: op.delete('/{id}', {
      command: { type: 'platform.feedbacks.remove', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'system:feedback:delete' },
      audit: '删除意见反馈',
      params: idParam,
      summary: '删除反馈',
    }),
  },
  { auditModule: '意见反馈', tags: ['意见反馈'] },
);
