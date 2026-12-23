import * as z from 'zod';
import {
  dateRangeQuery,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryBool,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { PAYMENT_CHANNELS } from '../constants';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const paymentNotifyLogSchema = z
  .object({
    id: z.int(),
    channel: z.enum(PAYMENT_CHANNELS),
    channelConfigId: z.int(),
    appId: z.int().nullable().optional(),
    providerEventId: z.string().nullable().optional(),
    scene: z.string(),
    orderNo: z.string().nullable().optional(),
    signatureValid: z.boolean(),
    merchantId: z.string().nullable().optional(),
    providerAppId: z.string().nullable().optional(),
    paidAmount: z.int().nullable().optional(),
    currency: z.string().nullable().optional(),
    result: z.string().nullable().optional(),
    message: z.string().nullable().optional(),
    ip: z.string().nullable().optional(),
    rawBody: z
      .string()
      .nullable()
      .optional()
      .meta({ description: '原始回调 body（最多 8000 字节），用于排查验签 / 对账争议' }),
    headers: z.string().nullable().optional().meta({ description: '回调请求头（JSON 字符串），用于排查验签 / 来源' }),
    createdAt: z.string(),
  })
  .meta({ id: 'PaymentNotifyLog' });

export type PaymentNotifyLog = z.infer<typeof paymentNotifyLogSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const paymentNotifyLogSortFields = ['createdAt'] as const;

export const paymentNotifyLogListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentNotifyLogSortFields).optional().meta({ description: '排序字段，默认按日志 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  channel: queryEnum(PAYMENT_CHANNELS),
  scene: queryEnum(['payment', 'refund']),
  signatureValid: queryBool('只看验签通过 / 失败的回调'),
  ...dateRangeQuery(),
});

/** 渠道回调日志：共用支付资源根 */
export const paymentNotifyLogContract = defineContract(
  '/api/payment',
  {
    logs: op.get('/logs', {
      access: { permission: 'payment:log:list' },
      query: paymentNotifyLogListQuery,
      response: paginated(paymentNotifyLogSchema),
      summary: '支付回调日志',
    }),
    logDetail: op.get('/logs/{id}', {
      access: { permission: 'payment:log:list' },
      params: idParam,
      response: paymentNotifyLogSchema,
      summary: '支付回调日志详情',
    }),
  },
  { tags: ['支付中心'] },
);
