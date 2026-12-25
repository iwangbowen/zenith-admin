import * as z from 'zod';
import { dateRangeQuery, idParam, keywordQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { PAYMENT_CHANNELS, PAYMENT_TRANSFER_APPROVAL_STATUSES, PAYMENT_TRANSFER_STATUSES } from '../constants';
import { approvePaymentTransferSchema, createPaymentTransferSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const paymentTransferSchema = z
  .object({
    id: z.int(),
    transferNo: z.string(),
    outTransferNo: z.string(),
    channel: z.enum(PAYMENT_CHANNELS),
    appId: z.int(),
    channelConfigId: z.int(),
    channelAccountId: z.int(),
    credentialVersion: z.int(),
    currency: z.string(),
    receiverAccount: z.string(),
    receiverName: z.string().nullable().optional(),
    amount: z.int().meta({ description: '转账金额（分）' }),
    remark: z.string().nullable().optional(),
    status: z.enum(PAYMENT_TRANSFER_STATUSES),
    approvalStatus: z.enum(PAYMENT_TRANSFER_APPROVAL_STATUSES),
    appliedById: z.int().nullable().optional(),
    approverId: z.int().nullable().optional(),
    approvedAt: z.string().nullable().optional(),
    approvalRemark: z.string().nullable().optional(),
    channelTransferNo: z.string().nullable().optional(),
    failReason: z.string().nullable().optional(),
    attempts: z.int(),
    fundReservationId: z.int(),
    version: z.int().nonnegative(),
    bizType: z.string().nullable().optional(),
    bizId: z.string().nullable().optional(),
    finishedAt: z.string().nullable().optional(),
    operatorName: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentTransfer' });

export type PaymentTransfer = z.infer<typeof paymentTransferSchema>;

/** 转账汇总（列表页顶部统计） */
export const paymentTransferSummarySchema = z
  .object({
    totalAmount: z.int().meta({ description: '成功转账金额合计（分）' }),
    successCount: z.int(),
    processingCount: z.int().meta({ description: '处理中 + 结果待确认笔数' }),
    failedCount: z.int(),
  })
  .meta({ id: 'PaymentTransferSummary' });

export type PaymentTransferSummary = z.infer<typeof paymentTransferSummarySchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const paymentTransferSortFields = ['amount', 'createdAt'] as const;

export const paymentTransferListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentTransferSortFields).optional().meta({ description: '排序字段，默认按转账单 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  channel: queryEnum(PAYMENT_CHANNELS),
  status: queryEnum(PAYMENT_TRANSFER_STATUSES),
  approvalStatus: queryEnum(PAYMENT_TRANSFER_APPROVAL_STATUSES),
  ...dateRangeQuery(),
});

export const paymentTransferSummaryQuery = paymentTransferListQuery.omit({ page: true, pageSize: true });

export const paymentTransferContract = defineContract(
  '/api/payment/transfers',
  {
    list: op.get('/', {
      access: { permission: 'payment:transfer:list' },
      query: paymentTransferListQuery,
      response: paginated(paymentTransferSchema),
      summary: '转账单列表',
    }),
    summary: op.get('/summary', {
      access: { permission: 'payment:transfer:list' },
      query: paymentTransferSummaryQuery,
      response: paymentTransferSummarySchema,
      summary: '转账汇总（成功金额/各状态笔数）',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'payment:transfer:list' },
      params: idParam,
      response: paymentTransferSchema,
      summary: '转账单详情',
    }),
    create: op.post('/', {
      access: { permission: 'payment:transfer:create' },
      audit: '发起转账',
      body: createPaymentTransferSchema,
      response: paymentTransferSchema,
      summary: '发起转账（微信零钱 / 支付宝账户）',
      description:
        '低于审批阈值时由 durable 命令异步调用渠道执行；达到阈值时仅冻结资金并等待四眼审批，审批前不会调用渠道。',
      command: { type: 'payment.transfer.create', execution: 'durable', idempotency: 'required' },
    }),
    approve: op.post('/{id}/approve', {
      access: { permission: 'payment:transfer:approve' },
      audit: '审批通过转账',
      params: idParam,
      body: approvePaymentTransferSchema,
      response: paymentTransferSchema,
      summary: '审批通过待审批转账',
      description: '申请人与审批人必须为不同用户。审批状态通过 CAS 抢占，只有审批成功的一方会触发渠道转账。',
      command: { type: 'payment.transfer.approve', execution: 'durable', idempotency: 'required' },
    }),
    reject: op.post('/{id}/reject', {
      access: { permission: 'payment:transfer:approve' },
      audit: '驳回转账',
      params: idParam,
      body: approvePaymentTransferSchema,
      response: paymentTransferSchema,
      summary: '驳回待审批转账',
      description: '驳回转账并在同一事务内释放对应的资金预占。',
      command: { type: 'payment.transfer.reject', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    query: op.post('/{id}/query', {
      access: { permission: 'payment:transfer:sync' },
      params: idParam,
      response: paymentTransferSchema,
      summary: '主动查询渠道转账结果并同步本地状态',
      command: { type: 'payment.transfers.id.query.post', execution: 'durable', idempotency: 'required' },
    }),
  },
  { auditModule: '支付中心', tags: ['支付中心-转账'] },
);
