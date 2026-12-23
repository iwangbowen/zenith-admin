/** 支付订单、意图、退款与通知日志（原 payment.ts）。 */
import { timestampColumns, idColumn, timestamptz } from '../common';
import { auditColumns, departments, users, tenantIdColumn } from '../core';
import { paymentApps } from './apps-contracts';
import {
  paymentChannelEnum,
  paymentMethodEnum,
  paymentOrderStatusEnum,
  paymentRefundStatusEnum,
  paymentRefundApprovalStatusEnum,
  paymentChannelEnvironmentEnum,
  paymentChannelAccounts,
  paymentChannelConfigs,
} from './channels';
import { PAYMENT_EXCEPTION_STATUSES, type CreatePaymentResult, type PaymentDeductPeriod } from '@zenith/shared/payment';
import { sql } from 'drizzle-orm';
import {
  pgTable,
  varchar,
  pgEnum,
  integer,
  boolean,
  unique,
  uniqueIndex,
  text,
  index,
  jsonb,
  check,
  uuid,
} from 'drizzle-orm/pg-core';

/** 一笔业务应收只允许有一个支付单。渠道流水、凭据和支付参数归属尝试。 */
export const paymentIntents = pgTable(
  'payment_intents',
  {
    id: idColumn(),
    paymentNo: uuid().defaultRandom().notNull().unique('payment_intents_payment_no_uq'),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    environment: paymentChannelEnvironmentEnum().notNull(),
    kind: varchar({ length: 16 }).$type<'checkout' | 'deduction' | 'capture'>().notNull(),
    bizType: varchar({ length: 64 }).notNull(),
    bizId: varchar({ length: 128 }).notNull(),
    receivableKey: varchar({ length: 256 }).notNull(),
    amount: integer().notNull(),
    currency: varchar({ length: 8 }).notNull(),
    cancelledAt: timestamptz(),
    tenantId: tenantIdColumn('restrict'),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('payment_intents_business_uq').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.appId,
      t.environment,
      t.kind,
      t.bizType,
      t.receivableKey,
      t.currency,
    ),
    check('payment_intents_positive_amount', sql`${t.amount} > 0`),
  ],
);
export type PaymentIntentRow = typeof paymentIntents.$inferSelect;

// ─── 渠道支付尝试 ─────────────────────────────────────────────────────────────
export type MemberVipPaymentTerms = {
  period: PaymentDeductPeriod;
  customDays: number | null;
  contractNo: string | null;
};

export const paymentOrders = pgTable(
  'payment_orders',
  {
    id: idColumn(),
    intentId: integer()
      .notNull()
      .references(() => paymentIntents.id, { onDelete: 'restrict' }),
    credentialVersion: integer().notNull().default(1),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    orderNo: varchar({ length: 64 }).notNull().unique('payment_orders_order_no_unique'),
    outTradeNo: varchar({ length: 64 }).notNull(),
    channelTradeNo: varchar({ length: 128 }),
    bizType: varchar({ length: 64 }).notNull(),
    bizId: varchar({ length: 128 }).notNull(),
    memberVipTerms: jsonb().$type<MemberVipPaymentTerms>(),
    subject: varchar({ length: 256 }).notNull(),
    body: varchar({ length: 512 }),
    amount: integer().notNull(),
    currency: varchar({ length: 8 }).notNull().default('CNY'),
    channel: paymentChannelEnum().notNull(),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    /** 下单归属应用。支付业务事实必须有明确应用作用域。 */
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    payMethod: paymentMethodEnum().notNull(),
    status: paymentOrderStatusEnum().notNull().default('pending'),
    submittedAt: timestamptz(),
    payParams: jsonb().$type<CreatePaymentResult>(),
    exceptionalPayment: boolean().notNull().default(false),
    superseded: boolean().notNull().default(false),
    userId: integer().references(() => users.id, { onDelete: 'set null' }),
    openId: varchar({ length: 128 }),
    clientIp: varchar({ length: 64 }),
    departmentId: integer().references(() => departments.id, { onDelete: 'set null' }),
    paidAmount: integer(),
    feeAmount: integer(),
    netAmount: integer(),
    /** 支付成功时匹配到的费率规则快照；后续费率变更不影响本单。 */
    feeRuleSnapshot: jsonb(),
    /** 优惠前原价（分）；null = 无优惠（等于 amount） */
    originalAmount: integer(),
    /** 优惠立减金额（分） */
    discountAmount: integer(),
    /** 支付使用的会员券（member_coupons.id；跨域松耦合不建 FK，核销/释放由事件订阅者按状态原子流转） */
    memberCouponId: integer(),
    paidAt: timestamptz(),
    expiredAt: timestamptz(),
    returnUrl: varchar({ length: 512 }),
    notifyData: text(),
    errorMessage: varchar({ length: 512 }),
    requestHash: varchar({ length: 64 }),
    version: integer().notNull().default(0),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_orders_user_idx').on(t.userId),
    index('payment_orders_tenant_idx').on(t.tenantId),
    unique('payment_orders_account_out_trade_no_uq').on(t.channelAccountId, t.outTradeNo),
    index('payment_orders_intent_idx').on(t.intentId),
    uniqueIndex('payment_orders_active_attempt_uq')
      .on(t.intentId)
      .where(sql`${t.status} in ('pending', 'paying', 'unknown')`),
    uniqueIndex('payment_orders_fulfilled_intent_uq')
      .on(t.intentId)
      .where(sql`${t.paidAt} is not null and ${t.exceptionalPayment} = false`),
    index('payment_orders_biz_idx').on(t.tenantId, t.appId, t.bizType, t.bizId, t.currency),
    index('payment_orders_config_out_trade_idx').on(t.channelConfigId, t.outTradeNo),
    index('payment_orders_status_idx').on(t.status),
    index('payment_orders_status_created_idx').on(t.status, t.createdAt),
    index('payment_orders_status_paid_idx').on(t.status, t.paidAt),
    index('payment_orders_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('payment_orders_expired_idx').on(t.expiredAt),
  ],
);

export type PaymentOrderRow = typeof paymentOrders.$inferSelect;

export type NewPaymentOrder = typeof paymentOrders.$inferInsert;

/** 每个已接受的下单请求都绑定一次渠道尝试，包括复用进行中尝试的请求。 */
export const paymentAttemptRequests = pgTable(
  'payment_attempt_requests',
  {
    id: idColumn(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    attemptId: integer()
      .notNull()
      .references(() => paymentOrders.id, { onDelete: 'restrict' }),
    idempotencyKey: varchar({ length: 128 }).notNull(),
    requestHash: varchar({ length: 64 }).notNull(),
    tenantId: tenantIdColumn('restrict'),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('payment_attempt_requests_scope_uq').on(sql`coalesce(${t.tenantId}, 0)`, t.appId, t.idempotencyKey),
    index('payment_attempt_requests_attempt_idx').on(t.attemptId),
  ],
);

// ─── 支付退款表 ───────────────────────────────────────────────────────────────
export const paymentRefunds = pgTable(
  'payment_refunds',
  {
    id: idColumn(),
    credentialVersion: integer().notNull().default(1),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    refundNo: varchar({ length: 64 }).notNull().unique('payment_refunds_refund_no_unique'),
    outRefundNo: varchar({ length: 64 }).notNull(),
    orderNo: varchar({ length: 64 }).notNull(),
    orderId: integer()
      .notNull()
      .references(() => paymentOrders.id, { onDelete: 'restrict' }),
    channelRefundNo: varchar({ length: 128 }),
    channel: paymentChannelEnum().notNull(),
    refundAmount: integer().notNull(),
    totalAmount: integer().notNull(),
    reason: varchar({ length: 256 }),
    status: paymentRefundStatusEnum().notNull().default('pending'),
    approvalStatus: paymentRefundApprovalStatusEnum().notNull().default('none'),
    /** 渠道退款请求已发出的时间；null = 尚未提交渠道，可由恢复任务幂等重提。 */
    channelSubmittedAt: timestamptz(),
    /** 渠道退款提交次数（不含查单）。 */
    submitAttempts: integer().notNull().default(0),
    lastQueryAt: timestamptz(),
    unknownSince: timestamptz(),
    appliedById: integer().references(() => users.id, { onDelete: 'set null' }),
    approverId: integer().references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamptz(),
    approvalRemark: varchar({ length: 256 }),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    refundedAt: timestamptz(),
    notifyData: text(),
    errorMessage: varchar({ length: 512 }),
    idempotencyKey: varchar({ length: 128 }),
    requestHash: varchar({ length: 64 }),
    version: integer().notNull().default(0),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_refunds_order_idx').on(t.orderId),
    index('payment_refunds_operator_idx').on(t.operatorId),
    index('payment_refunds_tenant_idx').on(t.tenantId),
    index('payment_refunds_order_no_idx').on(t.orderNo),
    index('payment_refunds_status_idx').on(t.status),
    index('payment_refunds_status_created_idx').on(t.status, t.createdAt),
    index('payment_refunds_tenant_created_idx').on(t.tenantId, t.createdAt),
    uniqueIndex('payment_refunds_out_refund_no_uq').on(t.outRefundNo),
    uniqueIndex('payment_refunds_idempotency_scope_uq')
      .on(sql`coalesce(${t.tenantId}, 0)`, t.orderId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
);

export type PaymentRefundRow = typeof paymentRefunds.$inferSelect;

export type NewPaymentRefund = typeof paymentRefunds.$inferInsert;

// ─── 支付回调日志表（追加型，不含审计列）──────────────────────────────────────
export const paymentNotifyLogs = pgTable(
  'payment_notify_logs',
  {
    id: idColumn(),
    channel: paymentChannelEnum().notNull(),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    appId: integer().references(() => paymentApps.id, { onDelete: 'set null' }),
    providerEventId: varchar({ length: 128 }),
    scene: varchar({ length: 16 }).notNull().default('payment'),
    orderNo: varchar({ length: 64 }),
    rawBody: text(),
    headers: text(),
    signatureValid: boolean().notNull().default(false),
    merchantId: varchar({ length: 128 }),
    providerAppId: varchar({ length: 128 }),
    paidAmount: integer(),
    currency: varchar({ length: 8 }),
    result: varchar({ length: 32 }),
    message: varchar({ length: 512 }),
    ip: varchar({ length: 64 }),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('payment_notify_logs_tenant_idx').on(t.tenantId),
    index('payment_notify_logs_config_idx').on(t.channelConfigId),
    uniqueIndex('payment_notify_logs_provider_event_uq')
      .on(t.channelConfigId, t.providerEventId)
      .where(sql`${t.providerEventId} is not null`),
    index('payment_notify_logs_order_no_idx').on(t.orderNo),
  ],
);

export type PaymentNotifyLogRow = typeof paymentNotifyLogs.$inferSelect;

export type NewPaymentNotifyLog = typeof paymentNotifyLogs.$inferInsert;

// ─── 支付异常（迟到支付 / 金额不一致 / 未知结果等，待人工处置）────────────────
export const paymentExceptionStatusEnum = pgEnum('payment_exception_status', PAYMENT_EXCEPTION_STATUSES);

export const paymentExceptions = pgTable(
  'payment_exceptions',
  {
    id: idColumn(),
    type: varchar({ length: 64 }).notNull(),
    dedupeKey: varchar({ length: 160 }).notNull().unique('payment_exceptions_dedupe_key_unique'),
    orderNo: varchar({ length: 64 }),
    refundNo: varchar({ length: 64 }),
    channel: paymentChannelEnum(),
    channelConfigId: integer().references(() => paymentChannelConfigs.id, { onDelete: 'set null' }),
    appId: integer().references(() => paymentApps.id, { onDelete: 'set null' }),
    amount: integer(),
    currency: varchar({ length: 8 }),
    message: varchar({ length: 512 }),
    payload: jsonb(),
    status: paymentExceptionStatusEnum().notNull().default('open'),
    assignedTo: integer().references(() => users.id, { onDelete: 'set null' }),
    dueAt: timestamptz(),
    tenantId: tenantIdColumn(),
    resolvedAt: timestamptz(),
    resolvedBy: integer().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('payment_exceptions_status_created_idx').on(t.status, t.createdAt),
    index('payment_exceptions_tenant_status_idx').on(t.tenantId, t.status),
    index('payment_exceptions_order_idx').on(t.orderNo),
  ],
);

export type PaymentExceptionRow = typeof paymentExceptions.$inferSelect;

export type NewPaymentException = typeof paymentExceptions.$inferInsert;

export const paymentExceptionActions = pgTable(
  'payment_exception_actions',
  {
    id: idColumn(),
    exceptionId: integer()
      .notNull()
      .references(() => paymentExceptions.id, { onDelete: 'restrict' }),
    action: varchar({ length: 24 }).notNull(),
    remark: varchar({ length: 500 }).notNull(),
    result: varchar({ length: 512 }).notNull(),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn('restrict'),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [index('payment_exception_actions_parent_idx').on(t.exceptionId, t.id)],
);
