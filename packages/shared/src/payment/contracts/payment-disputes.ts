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
import { sensitive } from '../../core/sensitive';
import {
  PAYMENT_CHANNELS,
  PAYMENT_DISPUTE_REPLY_AUTHORS,
  PAYMENT_DISPUTE_ROUTES,
  PAYMENT_DISPUTE_STATUSES,
  PAYMENT_DISPUTE_TYPES,
  PAYMENT_ORDER_STATUSES,
} from '../constants';
import {
  refundPaymentDisputeSchema,
  replyPaymentDisputeSchema,
  resolvePaymentDisputeSchema,
  simulatePaymentDisputeSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 交易投诉 / 争议工单 */
export const paymentDisputeSchema = z
  .object({
    id: z.int(),
    disputeNo: z.string(),
    channelDisputeNo: z.string().nullable().optional(),
    channel: z.enum(PAYMENT_CHANNELS),
    orderNo: z.string(),
    complainant: z.string().nullable().optional(),
    complainantPhone: sensitive(z.string().nullable(), 'phone', '投诉人手机号').optional(),
    type: z.enum(PAYMENT_DISPUTE_TYPES),
    content: z.string(),
    amount: z.int().meta({ description: '涉诉金额（分）' }),
    status: z.enum(PAYMENT_DISPUTE_STATUSES),
    route: z
      .string()
      .nullable()
      .meta({ description: '智能分流路由（urgent/manual/auto_refund_suggest；null=未分流走默认队列）' }),
    priority: z.int().nullable().meta({ description: '分流优先级，数值越大越紧急' }),
    slaHours: z.int().nullable().meta({ description: '分流建议 SLA（小时）' }),
    deadline: z.string().nullable().optional(),
    overdue: z.boolean().meta({ description: '是否已超时（未完结且已过处理时效）' }),
    refundNo: z.string().nullable().optional(),
    resolvedAt: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentDispute' });

export type PaymentDispute = z.infer<typeof paymentDisputeSchema>;

export const paymentDisputeReplySchema = z
  .object({
    id: z.int(),
    author: z.enum(PAYMENT_DISPUTE_REPLY_AUTHORS),
    content: z.string(),
    operatorName: z.string().nullable().optional(),
    createdAt: z.string(),
  })
  .meta({ id: 'PaymentDisputeReply' });

export type PaymentDisputeReply = z.infer<typeof paymentDisputeReplySchema>;

/** 关联订单摘要 */
export const paymentDisputeOrderSummarySchema = z
  .object({
    orderNo: z.string(),
    subject: z.string(),
    amount: z.int(),
    status: z.enum(PAYMENT_ORDER_STATUSES),
    paidAt: z.string().nullable().optional(),
  })
  .meta({ id: 'PaymentDisputeOrderSummary' });

export type PaymentDisputeOrderSummary = z.infer<typeof paymentDisputeOrderSummarySchema>;

export const paymentDisputeDetailSchema = paymentDisputeSchema
  .extend({
    replies: z.array(paymentDisputeReplySchema),
    order: paymentDisputeOrderSummarySchema.nullable().optional(),
  })
  .meta({ id: 'PaymentDisputeDetail' });

export type PaymentDisputeDetail = z.infer<typeof paymentDisputeDetailSchema>;

export const paymentDisputeStatsSchema = z
  .object({
    open: z.int().meta({ description: '未完结工单数' }),
    overdue: z.int().meta({ description: '超时未完结工单数' }),
    last30dCount: z.int().meta({ description: '近 30 天投诉单量' }),
    last30dRate: z
      .number()
      .meta({ description: '近 30 天投诉率（投诉数 / 成功订单数，百分比数值，如 1.25 表示 1.25%）' }),
    avgResolveHours: z.number().meta({ description: '平均处理时长（小时，仅统计已完结）' }),
  })
  .meta({ id: 'PaymentDisputeStats' });

export type PaymentDisputeStats = z.infer<typeof paymentDisputeStatsSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const paymentDisputeSortFields = ['amount', 'deadline'] as const;

export const paymentDisputeListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentDisputeSortFields).optional().meta({ description: '排序字段，默认按工单 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  status: queryEnum(PAYMENT_DISPUTE_STATUSES),
  channel: queryEnum(PAYMENT_CHANNELS),
  type: queryEnum(PAYMENT_DISPUTE_TYPES),
  route: queryEnum(PAYMENT_DISPUTE_ROUTES),
  overdueOnly: queryBool('只看已超时工单'),
  ...dateRangeQuery(),
});

export const paymentDisputeContract = defineContract(
  '/api/payment/disputes',
  {
    list: op.get('/', {
      access: { permission: 'payment:dispute:list' },
      query: paymentDisputeListQuery,
      response: paginated(paymentDisputeSchema),
      summary: '投诉工单列表',
    }),
    stats: op.get('/stats', {
      access: { permission: 'payment:dispute:list' },
      response: paymentDisputeStatsSchema,
      summary: '投诉统计（待处理/超时/30天投诉率/平均时长）',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'payment:dispute:list' },
      params: idParam,
      response: paymentDisputeDetailSchema,
      summary: '投诉工单详情（含时间线与订单摘要）',
    }),
    reply: op.post('/{id}/reply', {
      access: { permission: 'payment:dispute:handle' },
      audit: '回复投诉',
      params: idParam,
      body: replyPaymentDisputeSchema,
      response: paymentDisputeDetailSchema,
      summary: '商户回复投诉',
      command: { type: 'payment.dispute.reply', execution: 'durable', idempotency: 'required' },
    }),
    resolve: op.post('/{id}/resolve', {
      access: { permission: 'payment:dispute:handle' },
      audit: '完结投诉',
      params: idParam,
      body: resolvePaymentDisputeSchema,
      response: paymentDisputeDetailSchema,
      summary: '完结投诉（协商解决）',
      command: { type: 'payment.dispute.resolve', execution: 'durable', idempotency: 'required' },
    }),
    refund: op.post('/{id}/refund', {
      access: { permission: 'payment:dispute:handle' },
      audit: '投诉退款',
      params: idParam,
      body: refundPaymentDisputeSchema,
      response: paymentDisputeDetailSchema,
      summary: '投诉退款（复用退款审批链路）',
      description: '资金流出接口，通过 durable 命令调度；大额退款自动进入退款审批。',
      command: { type: 'payment.dispute.refund', execution: 'durable', idempotency: 'required' },
    }),
    simulate: op.post('/simulate', {
      access: { permission: 'payment:dispute:handle' },
      audit: '模拟投诉',
      body: simulatePaymentDisputeSchema,
      response: paymentDisputeSchema,
      summary: '模拟一条投诉（演示/联调）',
      command: { type: 'payment.dispute.simulate', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { auditModule: '支付中心', tags: ['支付中心-交易投诉'] },
);
