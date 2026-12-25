import * as z from 'zod';
import { idParam, keywordQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { sensitive } from '../../core/sensitive';
import { SEND_SOURCES, SEND_STATUSES } from '../constants';
import { sendEmailSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const emailSendLogSchema = z
  .object({
    id: z.int(),
    templateId: z.int().nullable(),
    templateName: z.string().nullable(),
    toEmail: sensitive(z.string(), 'email', '收件邮箱'),
    subject: z.string(),
    content: z.string(),
    status: z.enum(SEND_STATUSES),
    errorMsg: z.string().nullable(),
    source: z.enum(SEND_SOURCES),
    userId: z.int().nullable(),
    username: z.string().nullable().meta({ description: '操作人用户名' }),
    ip: z.string().nullable(),
    sentAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'EmailSendLog' });

export type EmailSendLog = z.infer<typeof emailSendLogSchema>;

export const emailSendResultSchema = z
  .object({
    logId: z.int(),
    status: z.enum(SEND_STATUSES),
    errorMsg: z.string().nullable(),
  })
  .meta({ id: 'EmailSendResult' });

export type EmailSendResult = z.infer<typeof emailSendResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const emailSendLogSortFields = ['sentAt', 'createdAt'] as const;

export const emailSendLogListQuery = paginationQuery.extend({
  sortBy: z.enum(emailSendLogSortFields).optional().meta({ description: '排序字段，默认按记录 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('主题'),
  toEmail: keywordQuery('收件邮箱'),
  status: queryEnum(SEND_STATUSES),
  source: queryEnum(SEND_SOURCES),
});

export const emailSendLogContract = defineContract(
  '/api/email-send-logs',
  {
    list: op.get('/', {
      access: { permission: 'system:email-send-log:list' },
      query: emailSendLogListQuery,
      response: paginated(emailSendLogSchema),
      summary: '邮件发送记录列表',
    }),
    testSend: op.post('/test-send', {
      access: { permission: 'system:email-config:update' },
      audit: '测试发送邮件',
      body: sendEmailSchema,
      response: emailSendResultSchema,
      summary: '测试发送邮件',
      command: { type: 'email.send.logs.test.send.post', execution: 'durable', idempotency: 'required' },
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'messaging.email-send-logs.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:email-send-log:delete' },
      audit: '删除邮件发送记录',
      params: idParam,
      summary: '删除邮件发送记录',
    }),
  },
  { auditModule: '邮件发送记录', tags: ['EmailSendLogs'] },
);
