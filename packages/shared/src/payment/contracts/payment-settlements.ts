import * as z from 'zod';
import { idParam, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { PAYMENT_CHANNELS, PAYMENT_SETTLEMENT_STATUSES } from '../constants';
import {
  confirmPaymentSettlementPayoutSchema,
  createPaymentSettlementSchema,
  transitionPaymentSettlementSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const paymentSettlementBatchSchema = z
  .object({
    id: z.int(),
    batchNo: z.string(),
    credentialVersion: z.int(),
    channel: z.enum(PAYMENT_CHANNELS),
    appId: z.int(),
    channelConfigId: z.int(),
    channelAccountId: z.int(),
    currency: z.string(),
    periodStart: z.string().meta({ description: '账期起 YYYY-MM-DD' }),
    periodEnd: z.string().meta({ description: '账期止 YYYY-MM-DD' }),
    status: z.enum(PAYMENT_SETTLEMENT_STATUSES),
    orderCount: z.int(),
    grossAmount: z.int().meta({ description: '成功收款（分）' }),
    feeAmount: z.int().meta({ description: '手续费（分）' }),
    refundAmount: z.int().meta({ description: '退款（分）' }),
    sharingAmount: z.int().meta({ description: '账期内分账支出合计（分），净额已扣除' }),
    netAmount: z.int().meta({ description: '净额（分）' }),
    receivedAmount: z.int().nonnegative(),
    paidOutAt: z.string().nullable(),
    settledAt: z.string().nullable().optional(),
    failureReason: z.string().nullable().optional(),
    payoutReference: z.string().nullable().optional(),
    version: z.int().nonnegative(),
    remark: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentSettlementBatch' });

export type PaymentSettlementBatch = z.infer<typeof paymentSettlementBatchSchema>;

/** 结算批次逐笔资金明细（金额为最小货币单位的十进制字符串，可为负） */
export const paymentSettlementItemSchema = z
  .object({
    id: z.int(),
    batchId: z.int(),
    journalLineId: z.int(),
    amount: z.string().meta({ description: '最小货币单位的十进制字符串，可为负', example: '-1200' }),
    appId: z.int(),
    channelConfigId: z.int(),
    channelAccountId: z.int(),
    currency: z.string(),
    createdAt: z.string(),
  })
  .meta({ id: 'PaymentSettlementItem' });

export type PaymentSettlementItem = z.infer<typeof paymentSettlementItemSchema>;

export const paymentSettlementEvidenceSchema = z
  .object({
    entryId: z.int(),
    statementId: z.int(),
    billDate: z.string(),
    amount: z.string(),
    reference: z.string(),
    occurredAt: z.string(),
    attached: z.boolean(),
  })
  .meta({ id: 'PaymentSettlementEvidence' });

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const paymentSettlementSortFields = ['grossAmount', 'netAmount', 'orderCount', 'createdAt'] as const;

export const paymentSettlementListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentSettlementSortFields).optional().meta({ description: '排序字段，默认按批次 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  channel: queryEnum(PAYMENT_CHANNELS),
  status: queryEnum(PAYMENT_SETTLEMENT_STATUSES),
});

export const paymentSettlementContract = defineContract(
  '/api/payment/settlements',
  {
    list: op.get('/', {
      access: { permission: 'payment:settlement:list' },
      query: paymentSettlementListQuery,
      response: paginated(paymentSettlementBatchSchema),
      summary: '结算批次列表',
    }),
    items: op.get('/{id}/items', {
      access: { permission: 'payment:settlement:list' },
      params: idParam,
      response: z.array(paymentSettlementItemSchema),
      summary: '结算批次逐笔资金明细',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'payment:settlement:list' },
      params: idParam,
      response: paymentSettlementBatchSchema,
      summary: '结算批次详情',
    }),
    generate: op.post('/generate', {
      access: { permission: 'payment:settlement:generate' },
      audit: '生成支付结算批次',
      body: createPaymentSettlementSchema,
      response: paymentSettlementBatchSchema,
      summary: '生成结算批次（聚合账期成功订单）',
      command: {
        type: 'payment.settlements.generate.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    transition: op.post('/{id}/status', {
      access: { permission: 'payment:settlement:settle' },
      audit: '流转支付结算批次状态',
      params: idParam,
      body: transitionPaymentSettlementSchema,
      response: paymentSettlementBatchSchema,
      summary: '开始结算或记录结算失败',
      command: {
        type: 'payment.settlements.id.status.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    payoutCandidates: op.get('/{id}/payout-evidence', {
      access: { permission: 'payment:settlement:settle' },
      params: idParam,
      response: z.array(paymentSettlementEvidenceSchema),
      summary: '查询已核验的渠道出款流水',
    }),
    confirmPayout: op.post('/{id}/payout', {
      access: { permission: 'payment:settlement:settle' },
      audit: '核验渠道出款',
      params: idParam,
      body: confirmPaymentSettlementPayoutSchema,
      response: paymentSettlementBatchSchema,
      summary: '凭渠道账单确认出款',
      command: {
        type: 'payment.settlements.id.payout.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    remove: op.delete('/{id}', {
      access: { permission: 'payment:settlement:settle' },
      audit: '删除支付结算批次',
      params: idParam,
      summary: '删除结算批次',
      command: {
        type: 'payment.settlements.id.delete',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
  },
  { auditModule: '支付中心', tags: ['支付中心-结算'] },
);
