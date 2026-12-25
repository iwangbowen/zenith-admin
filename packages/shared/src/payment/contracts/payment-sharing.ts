import * as z from 'zod';
import {
  dateRangeQuery,
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  idQuery,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  PAYMENT_SHARING_ORDER_STATUSES,
  PAYMENT_SHARING_RECEIVER_TYPES,
  PAYMENT_SHARING_REVERSAL_STATUSES,
} from '../constants';
import {
  createPaymentSharingReceiverSchema,
  createPaymentSharingReversalSchema,
  dispatchPaymentSharingSchema,
  updatePaymentSharingReceiverSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const paymentSharingReceiverSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    receiverType: z.enum(PAYMENT_SHARING_RECEIVER_TYPES),
    account: z.string(),
    ratioBps: z.int().nullable().optional().meta({ description: '分账比例（万分比）' }),
    autoShare: z.boolean().meta({ description: '自动分账：支付成功后按 ratioBps 自动发起分账' }),
    status: entityStatusSchema,
    remark: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentSharingReceiver' });

export type PaymentSharingReceiver = z.infer<typeof paymentSharingReceiverSchema>;

export const paymentSharingOrderSchema = z
  .object({
    id: z.int(),
    sharingNo: z.string(),
    orderNo: z.string(),
    receiverId: z.int(),
    receiverName: z.string().nullable().optional(),
    amount: z.int().meta({ description: '分账金额（分）' }),
    status: z.enum(PAYMENT_SHARING_ORDER_STATUSES),
    channelSharingNo: z.string().nullable().optional(),
    version: z.int().nonnegative(),
    finishedAt: z.string().nullable().optional(),
    remark: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentSharingOrder' });

export type PaymentSharingOrder = z.infer<typeof paymentSharingOrderSchema>;

export const paymentSharingReversalSchema = z
  .object({
    id: z.int(),
    reversalNo: z.string(),
    sharingOrderId: z.int(),
    sharingNo: z.string(),
    orderNo: z.string(),
    amount: z.int().meta({ description: '冲正金额（分）' }),
    status: z.enum(PAYMENT_SHARING_REVERSAL_STATUSES),
    channelReversalNo: z.string().nullable().optional(),
    reason: z.string(),
    attempts: z.int().nonnegative(),
    queryAttempts: z.int().nonnegative(),
    version: z.int().nonnegative(),
    errorMessage: z.string().nullable().optional(),
    finishedAt: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentSharingReversal' });

export type PaymentSharingReversal = z.infer<typeof paymentSharingReversalSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const paymentSharingReceiverSortFields = ['name', 'ratioBps', 'createdAt'] as const;

export const paymentSharingReceiverListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentSharingReceiverSortFields).optional().meta({ description: '排序字段，默认按接收方 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  status: entityStatusQuery,
});

export const paymentSharingOrderSortFields = ['amount', 'createdAt', 'finishedAt'] as const;

export const paymentSharingOrderListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentSharingOrderSortFields).optional().meta({ description: '排序字段，默认按分账单倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  status: queryEnum(PAYMENT_SHARING_ORDER_STATUSES),
  receiverId: idQuery(),
});

export const paymentSharingReversalListQuery = paginationQuery.extend({
  sharingOrderId: idQuery(),
  status: queryEnum(PAYMENT_SHARING_REVERSAL_STATUSES),
  ...dateRangeQuery(),
});

/** 分账：接收方 / 分账单 / 分账冲正共用一个路由根 */
export const paymentSharingContract = defineContract(
  '/api/payment/sharing',
  {
    receivers: op.get('/receivers', {
      access: { permission: 'payment:sharing:list' },
      query: paymentSharingReceiverListQuery,
      response: paginated(paymentSharingReceiverSchema),
      summary: '分账接收方列表',
    }),
    receiverDetail: op.get('/receivers/{id}', {
      access: { permission: 'payment:sharing:list' },
      params: idParam,
      response: paymentSharingReceiverSchema,
      summary: '分账接收方详情',
    }),
    createReceiver: op.post('/receivers', {
      command: {
        type: 'payment.sharing.create-receiver',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'payment:sharing:manage' },
      audit: '新增分账接收方',
      body: createPaymentSharingReceiverSchema,
      response: paymentSharingReceiverSchema,
      summary: '新增分账接收方',
    }),
    updateReceiver: op.put('/receivers/{id}', {
      command: {
        type: 'payment.sharing.update-receiver',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'payment:sharing:manage' },
      audit: '编辑分账接收方',
      params: idParam,
      body: updatePaymentSharingReceiverSchema,
      response: paymentSharingReceiverSchema,
      summary: '编辑分账接收方',
    }),
    removeReceiver: op.delete('/receivers/{id}', {
      command: {
        type: 'payment.sharing.remove-receiver',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'payment:sharing:manage' },
      audit: '删除分账接收方',
      params: idParam,
      summary: '删除分账接收方',
    }),
    orders: op.get('/orders', {
      access: { permission: 'payment:sharing:list' },
      query: paymentSharingOrderListQuery,
      response: paginated(paymentSharingOrderSchema),
      summary: '分账单列表',
    }),
    orderDetail: op.get('/orders/{id}', {
      access: { permission: 'payment:sharing:list' },
      params: idParam,
      response: paymentSharingOrderSchema,
      summary: '分账单详情',
    }),
    dispatch: op.post('/orders', {
      access: { permission: 'payment:sharing:dispatch' },
      audit: '发起支付分账',
      body: dispatchPaymentSharingSchema,
      response: paymentSharingOrderSchema,
      summary: '发起分账',
      command: { type: 'payment.sharing.orders.post', execution: 'durable', idempotency: 'required' },
    }),
    reversals: op.get('/reversals', {
      access: { permission: 'payment:sharing:list' },
      query: paymentSharingReversalListQuery,
      response: paginated(paymentSharingReversalSchema),
      summary: '分账冲正列表',
    }),
    reverse: op.post('/orders/{id}/reverse', {
      access: { permission: 'payment:sharing:dispatch' },
      audit: '发起支付分账冲正',
      params: idParam,
      body: createPaymentSharingReversalSchema,
      response: paymentSharingReversalSchema,
      summary: '发起分账冲正',
      command: { type: 'payment.sharing.reversal.create', execution: 'durable', idempotency: 'required' },
    }),
    queryReversal: op.post('/reversals/{id}/query', {
      access: { permission: 'payment:sharing:dispatch' },
      audit: '查询支付分账冲正',
      params: idParam,
      response: paymentSharingReversalSchema,
      summary: '查询分账冲正结果',
      command: { type: 'payment.sharing.reversals.id.query.post', execution: 'durable', idempotency: 'required' },
    }),
    reversalDetail: op.get('/reversals/{id}', {
      access: { permission: 'payment:sharing:list' },
      params: idParam,
      response: paymentSharingReversalSchema,
      summary: '分账冲正详情',
    }),
  },
  { auditModule: '支付中心', tags: ['支付中心-分账'] },
);
