import * as z from 'zod';
import { dateRangeQuery, idParam, keywordQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { PAYMENT_CHANNELS, PAYMENT_REFUND_APPROVAL_STATUSES, PAYMENT_REFUND_STATUSES } from '../constants';
import { approveRefundSchema, createRefundSchema, rejectRefundSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const paymentRefundSchema = z
  .object({
    id: z.int(),
    refundNo: z.string(),
    outRefundNo: z.string(),
    orderNo: z.string(),
    orderId: z.int(),
    channelAccountId: z.int(),
    credentialVersion: z.int(),
    channelRefundNo: z.string().nullable().optional(),
    channel: z.enum(PAYMENT_CHANNELS),
    refundAmount: z.int().meta({ description: '退款金额（分）' }),
    totalAmount: z.int().meta({ description: '原订单金额（分）' }),
    reason: z.string().nullable().optional(),
    status: z.enum(PAYMENT_REFUND_STATUSES),
    approvalStatus: z.enum(PAYMENT_REFUND_APPROVAL_STATUSES),
    appliedById: z.int().nullable().optional(),
    approverId: z.int().nullable().optional(),
    approvedAt: z.string().nullable().optional(),
    approvalRemark: z.string().nullable().optional(),
    operatorId: z.int().nullable().optional(),
    refundedAt: z.string().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    version: z.int().nonnegative(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentRefund' });

export type PaymentRefund = z.infer<typeof paymentRefundSchema>;

/** 发起 / 审批退款的即时结果：退款单号 + 当前状态（pending=待审批，processing=渠道处理中） */
export const paymentRefundResultSchema = z
  .object({
    refundNo: z.string(),
    status: z.string(),
  })
  .meta({ id: 'PaymentRefundResult' });

export type PaymentRefundResult = z.infer<typeof paymentRefundResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const paymentRefundSortFields = ['refundAmount', 'totalAmount', 'refundedAt', 'createdAt'] as const;

export const paymentRefundListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentRefundSortFields).optional().meta({ description: '排序字段，默认按退款单 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  channel: queryEnum(PAYMENT_CHANNELS),
  status: queryEnum(PAYMENT_REFUND_STATUSES),
  approvalStatus: queryEnum(PAYMENT_REFUND_APPROVAL_STATUSES),
  ...dateRangeQuery(),
});

/** 退款：与商户配置 / 订单 / 签约代扣共用支付资源根，操作名在根内唯一 */
export const paymentRefundContract = defineContract(
  '/api/payment',
  {
    orderRefunds: op.get('/orders/{id}/refunds', {
      access: { permission: ['payment:order:list', 'payment:refund:list', 'payment:order:refund'] },
      params: idParam,
      response: z.array(paymentRefundSchema),
      summary: '支付订单关联退款',
    }),
    createRefund: op.post('/refunds', {
      access: { permission: 'payment:order:refund' },
      audit: '发起退款',
      body: createRefundSchema,
      response: paymentRefundResultSchema,
      summary: '发起退款',
      command: { type: 'payment.refund.create', execution: 'durable', idempotency: 'required' },
    }),
    refunds: op.get('/refunds', {
      access: { permission: 'payment:refund:list' },
      query: paymentRefundListQuery,
      response: paginated(paymentRefundSchema),
      summary: '退款记录列表',
    }),
    refundDetail: op.get('/refunds/{id}', {
      access: { permission: 'payment:refund:list' },
      params: idParam,
      response: paymentRefundSchema,
      summary: '退款详情',
    }),
    queryRefund: op.post('/refunds/{id}/query', {
      access: { permission: 'payment:refund:sync' },
      audit: '主动同步退款状态',
      params: idParam,
      response: paymentRefundSchema,
      summary: '主动查询并同步退款状态',
      description: '向支付渠道发起退款查单，纠正本地退款单状态（处理中→成功/失败），回调兜底。',
      command: { type: 'payment.refunds.id.query.post', execution: 'durable', idempotency: 'required' },
    }),
    approveRefund: op.post('/refunds/{id}/approve', {
      access: { permission: 'payment:refund:approve' },
      audit: '审批通过退款',
      params: idParam,
      body: approveRefundSchema,
      response: paymentRefundResultSchema,
      summary: '审批通过退款并执行',
      command: { type: 'payment.refund.approve', execution: 'durable', idempotency: 'required' },
    }),
    rejectRefund: op.post('/refunds/{id}/reject', {
      access: { permission: 'payment:refund:approve' },
      audit: '驳回退款',
      params: idParam,
      body: rejectRefundSchema,
      summary: '驳回退款',
      command: { type: 'payment.refund.reject', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { auditModule: '支付中心', tags: ['支付中心'] },
);
