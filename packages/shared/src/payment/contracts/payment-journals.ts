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
  PAYMENT_FUND_RESERVATION_STATUSES,
  PAYMENT_LEDGER_ACCOUNT_CODES,
  PAYMENT_LEDGER_NORMAL_BALANCES,
} from '../constants';
import {
  createPaymentFundReservationSchema,
  createPaymentLedgerAccountSchema,
  postPaymentJournalSchema,
  reversePaymentJournalSchema,
  transitionPaymentFundReservationSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 资金内核以最小货币单位的十进制字符串承载金额，避免 bigint 精度丢失 */
const amountString = z.string().meta({ description: '最小货币单位的十进制字符串', example: '10000' });

export const paymentLedgerAccountSchema = z
  .object({
    id: z.int(),
    accountNo: z.string(),
    name: z.string(),
    code: z.enum(PAYMENT_LEDGER_ACCOUNT_CODES),
    normalBalance: z.enum(PAYMENT_LEDGER_NORMAL_BALANCES),
    appId: z.int(),
    channelConfigId: z.int(),
    channelAccountId: z.int(),
    currency: z.string(),
    status: entityStatusSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentLedgerAccount' });

export type PaymentLedgerAccount = z.infer<typeof paymentLedgerAccountSchema>;

export const paymentJournalLineSchema = z
  .object({
    id: z.int(),
    lineNo: z.int(),
    accountId: z.int(),
    accountNo: z.string(),
    accountName: z.string(),
    debitAmount: amountString,
    creditAmount: amountString,
    memo: z.string().nullable().optional(),
  })
  .meta({ id: 'PaymentJournalLine' });

export type PaymentJournalLine = z.infer<typeof paymentJournalLineSchema>;

export const paymentJournalSchema = z
  .object({
    id: z.int(),
    journalNo: z.string(),
    credentialVersion: z.int(),
    sourceType: z.string(),
    sourceId: z.string(),
    description: z.string(),
    appId: z.int(),
    channelConfigId: z.int(),
    channelAccountId: z.int(),
    currency: z.string(),
    reversalOfJournalId: z.int().nullable().optional(),
    reversedByJournalId: z
      .int()
      .nullable()
      .optional()
      .meta({ description: '原始凭证已被冲正时，指向唯一的子冲正凭证' }),
    operatorId: z.int().nullable().optional(),
    postedAt: z.string(),
    createdAt: z.string(),
    lines: z.array(paymentJournalLineSchema),
  })
  .meta({ id: 'PaymentJournal' });

export type PaymentJournal = z.infer<typeof paymentJournalSchema>;

export const paymentFundReservationSchema = z
  .object({
    id: z.int(),
    reservationNo: z.string(),
    accountId: z.int(),
    sourceType: z.string(),
    sourceId: z.string(),
    amount: amountString,
    status: z.enum(PAYMENT_FUND_RESERVATION_STATUSES),
    version: z.int().nonnegative(),
    reason: z.string().nullable().optional(),
    finalizationReason: z.string().nullable().optional(),
    appId: z.int(),
    channelConfigId: z.int(),
    channelAccountId: z.int(),
    currency: z.string(),
    expiresAt: z.string().nullable().optional(),
    finalizedAt: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentFundReservation' });

export type PaymentFundReservation = z.infer<typeof paymentFundReservationSchema>;

export const paymentActiveReservationAmountSchema = z
  .object({
    accountId: z.int(),
    amount: amountString,
  })
  .meta({ id: 'PaymentActiveReservationAmount' });

export type PaymentActiveReservationAmount = z.infer<typeof paymentActiveReservationAmountSchema>;

/** 账户余额：balance 按科目正常余额方向展示，available = balance - 有效预占。 */
export const paymentLedgerAccountBalanceSchema = z
  .object({
    accountId: z.int(),
    accountNo: z.string(),
    name: z.string(),
    code: z.enum(PAYMENT_LEDGER_ACCOUNT_CODES),
    normalBalance: z.enum(PAYMENT_LEDGER_NORMAL_BALANCES),
    currency: z.string(),
    debitTotal: amountString,
    creditTotal: amountString,
    balance: z.string().meta({ description: '按正常余额方向的有符号十进制金额' }),
    activeReservation: amountString,
    available: z.string().meta({ description: '账面余额扣除有效预占后的可用金额' }),
    asOf: z.string(),
  })
  .meta({ id: 'PaymentLedgerAccountBalance' });

export type PaymentLedgerAccountBalance = z.infer<typeof paymentLedgerAccountBalanceSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

const currencyQuery = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .optional();

export const paymentLedgerAccountSortFields = ['createdAt', 'balance', 'available'] as const;

export const paymentLedgerAccountListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentLedgerAccountSortFields).optional().meta({ description: '排序字段，默认按记录 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  appId: idQuery(),
  channelConfigId: idQuery(),
  currency: currencyQuery,
  status: entityStatusQuery,
});

export const paymentFundReservationListQuery = paginationQuery.extend({
  sortBy: z
    .enum(['createdAt', 'expiresAt', 'amount', 'finalizedAt'])
    .optional()
    .meta({ description: '排序字段，默认按记录 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  accountId: idQuery(),
  status: queryEnum(PAYMENT_FUND_RESERVATION_STATUSES),
  sourceType: keywordQuery('来源类型', { max: 64 }),
  ...dateRangeQuery(),
});

export const paymentJournalListQuery = paginationQuery.extend({
  sortBy: z.enum(['postedAt']).optional().meta({ description: '排序字段，默认按记录 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  sourceType: z.string().max(64).optional(),
  appId: idQuery(),
  channelConfigId: idQuery(),
  currency: currencyQuery,
  ...dateRangeQuery(),
});

/** 双分录资金内核：账本账户 / 资金预占 / 资金凭证 */
export const paymentJournalContract = defineContract(
  '/api/payment/journals',
  {
    accounts: op.get('/accounts', {
      access: { permission: 'payment:ledger:list' },
      query: paymentLedgerAccountListQuery,
      response: paginated(paymentLedgerAccountSchema),
      summary: '账本账户列表',
    }),
    createAccount: op.post('/accounts', {
      access: { permission: 'payment:ledger:account:create' },
      audit: '创建支付账本账户',
      body: createPaymentLedgerAccountSchema,
      response: paymentLedgerAccountSchema,
      summary: '创建账本账户',
      command: {
        type: 'payment.journal.account.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    activeReservation: op.get('/accounts/{id}/active-reservation', {
      access: { permission: 'payment:ledger:list' },
      params: idParam,
      response: paymentActiveReservationAmountSchema,
      summary: '查询账户有效预占金额',
    }),
    accountBalance: op.get('/accounts/{id}/balance', {
      access: { permission: 'payment:ledger:list' },
      params: idParam,
      response: paymentLedgerAccountBalanceSchema,
      summary: '查询账户账面余额与可用余额',
    }),
    reservations: op.get('/reservations', {
      access: { permission: 'payment:ledger:list' },
      query: paymentFundReservationListQuery,
      response: paginated(paymentFundReservationSchema),
      summary: '资金预占列表',
    }),
    createReservation: op.post('/reservations', {
      access: { permission: 'payment:ledger:reserve' },
      audit: '创建支付资金预占',
      body: createPaymentFundReservationSchema,
      response: paymentFundReservationSchema,
      summary: '创建资金预占',
      command: {
        type: 'payment.journal.reservation.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    captureReservation: op.post('/reservations/{id}/capture', {
      access: { permission: 'payment:ledger:reserve' },
      audit: '核销支付资金预占',
      params: idParam,
      body: transitionPaymentFundReservationSchema,
      response: paymentFundReservationSchema,
      summary: '核销资金预占',
      command: {
        type: 'payment.journal.reservation.capture',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    releaseReservation: op.post('/reservations/{id}/release', {
      access: { permission: 'payment:ledger:reserve' },
      audit: '释放支付资金预占',
      params: idParam,
      body: transitionPaymentFundReservationSchema,
      response: paymentFundReservationSchema,
      summary: '释放资金预占',
      command: {
        type: 'payment.journal.reservation.release',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    list: op.get('/', {
      access: { permission: 'payment:ledger:list' },
      query: paymentJournalListQuery,
      response: paginated(paymentJournalSchema),
      summary: '资金凭证列表',
    }),
    post: op.post('/', {
      access: { permission: 'payment:ledger:post' },
      audit: '过账支付资金凭证',
      body: postPaymentJournalSchema,
      response: paymentJournalSchema,
      summary: '过账资金凭证',
      command: { type: 'payment.journal.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    detail: op.get('/{id}', {
      access: { permission: 'payment:ledger:list' },
      params: idParam,
      response: paymentJournalSchema,
      summary: '资金凭证详情',
    }),
    reverse: op.post('/{id}/reverse', {
      access: { permission: 'payment:ledger:reverse' },
      audit: '冲正支付资金凭证',
      params: idParam,
      body: reversePaymentJournalSchema,
      response: paymentJournalSchema,
      summary: '冲正资金凭证',
      command: { type: 'payment.journal.reverse', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { auditModule: '支付中心', tags: ['支付中心-双分录'] },
);
