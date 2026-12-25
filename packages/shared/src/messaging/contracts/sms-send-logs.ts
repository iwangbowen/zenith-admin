import * as z from 'zod';
import { idParam, keywordQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { sensitive } from '../../core/sensitive';
import { SEND_SOURCES, SEND_STATUSES, SMS_PROVIDERS } from '../constants';
import { sendSmsSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const smsSendLogSchema = z
  .object({
    id: z.int(),
    configId: z.int().nullable(),
    configName: z.string().nullable(),
    templateId: z.int().nullable(),
    templateName: z.string().nullable(),
    provider: z.enum(SMS_PROVIDERS),
    phone: sensitive(z.string(), 'phone', '接收手机号'),
    content: z.string(),
    status: z.enum(SEND_STATUSES),
    errorMsg: z.string().nullable(),
    bizId: z.string().nullable().meta({ description: '服务商回执 ID' }),
    deliveryStatus: z.string().nullable(),
    deliveredAt: z.string().nullable(),
    source: z.enum(SEND_SOURCES),
    userId: z.int().nullable(),
    username: z.string().nullable().meta({ description: '操作人用户名' }),
    ip: z.string().nullable(),
    sentAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'SmsSendLog' });

export type SmsSendLog = z.infer<typeof smsSendLogSchema>;

export const smsSendResultSchema = z
  .object({
    logId: z.int(),
    status: z.enum(SEND_STATUSES),
    bizId: z.string().nullable(),
    errorMsg: z.string().nullable(),
  })
  .meta({ id: 'SmsSendResult' });

export type SmsSendResult = z.infer<typeof smsSendResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const smsSendLogSortFields = ['sentAt', 'createdAt'] as const;

export const smsSendLogListQuery = paginationQuery.extend({
  sortBy: z.enum(smsSendLogSortFields).optional().meta({ description: '排序字段，默认按记录 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('内容'),
  phone: keywordQuery('手机号'),
  provider: queryEnum(SMS_PROVIDERS),
  status: queryEnum(SEND_STATUSES),
  source: queryEnum(SEND_SOURCES),
});

export const smsSendLogContract = defineContract(
  '/api/sms-send-logs',
  {
    list: op.get('/', {
      access: { permission: 'system:sms-send-log:list' },
      query: smsSendLogListQuery,
      response: paginated(smsSendLogSchema),
      summary: '短信发送记录列表',
    }),
    testSend: op.post('/test-send', {
      access: { permission: 'system:sms-send-log:test' },
      audit: '测试发送短信',
      body: sendSmsSchema,
      response: smsSendResultSchema,
      summary: '测试发送短信',
      command: { type: 'sms.send.logs.test.send.post', execution: 'durable', idempotency: 'required' },
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'messaging.sms-send-logs.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:sms-send-log:delete' },
      audit: '删除短信发送记录',
      params: idParam,
      summary: '删除短信发送记录',
    }),
  },
  { auditModule: '短信发送记录', tags: ['SmsSendLogs'] },
);
