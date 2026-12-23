import * as z from 'zod';
import { dateRangeBound, idQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { aiFeedbackContextSchema, aiFeedbackItemSchema, aiMessageIdParam } from './ai-messages';

// ─── 查询参数 ────────────────────────────────────────────────────────────────

export const aiAuditSortFields = ['createdAt'] as const;

export const aiAuditMessageQuery = paginationQuery.extend({
  sortBy: z.enum(aiAuditSortFields).optional().meta({ description: '排序字段，默认按消息时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: z.string().max(200).optional().meta({ description: '内容关键词' }),
  userId: idQuery('按用户 ID 筛选'),
  role: queryEnum(['user', 'assistant'] as const, '按消息角色筛选'),
  startDate: dateRangeBound('时间起（YYYY-MM-DD）'),
  endDate: dateRangeBound('时间止（YYYY-MM-DD）', 'end'),
});

// ─── 契约：对话内容合规审计（管理员） ─────────────────────────────────────────

export const aiAuditContract = defineContract(
  '/api/ai/audit',
  {
    messages: op.get('/messages', {
      access: { permission: 'ai:audit:view' },
      audit: 'AI 对话审计检索',
      query: aiAuditMessageQuery,
      response: paginated(aiFeedbackItemSchema),
      summary: '管理员对话内容合规审计检索',
    }),
    messageContext: op.get('/messages/{msgId}/context', {
      access: { permission: 'ai:audit:view' },
      params: aiMessageIdParam,
      response: aiFeedbackContextSchema,
      summary: '管理员查看审计消息的会话上下文',
    }),
  },
  { auditModule: '智能助手', tags: ['AI'] },
);
