/** 预授权与转账（原 payment.ts）。 */
import { timestampColumns, idColumn, remarkColumn, timestamptz } from '../common';
import { auditColumns, users, tenantIdColumn } from '../core';
import { paymentApps } from './apps-contracts';
import { paymentChannelEnum, paymentChannelAccounts, paymentChannelConfigs } from './channels';
import { paymentFundReservations } from './ledger';
import { sql } from 'drizzle-orm';
import { pgTable, varchar, pgEnum, integer, unique, uniqueIndex, index, type AnyPgColumn } from 'drizzle-orm/pg-core';

// ─── 预授权（资金冻结/解冻/转支付：押金类场景）───────────────────────────────
export const paymentPreauthStatusEnum = pgEnum('payment_preauth_status', [
  'pending',
  'unknown',
  'frozen',
  'captured',
  'released',
  'failed',
]);

export const paymentPreauthOperationEnum = pgEnum('payment_preauth_operation', ['freeze', 'capture', 'release']);

export const paymentPreauths = pgTable(
  'payment_preauths',
  {
    id: idColumn(),
    credentialVersion: integer().notNull().default(1),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    preauthNo: varchar({ length: 64 }).notNull().unique('payment_preauths_preauth_no_unique'),
    channel: paymentChannelEnum().notNull(),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull().default('CNY'),
    /** 渠道资金授权订单号（冻结成功后回填） */
    channelPreauthNo: varchar({ length: 128 }),
    bizType: varchar({ length: 64 }).notNull(),
    bizId: varchar({ length: 128 }).notNull(),
    subject: varchar({ length: 256 }).notNull(),
    /** 付款人账号（微信 openid / 支付宝账号） */
    payerAccount: varchar({ length: 128 }).notNull(),
    /** 冻结金额（分） */
    frozenAmount: integer().notNull(),
    /** 已转支付金额（分，剩余部分在转支付时自动解冻） */
    capturedAmount: integer(),
    /** 转支付生成的支付订单号 */
    captureOrderNo: varchar({ length: 64 }),
    status: paymentPreauthStatusEnum().notNull().default('pending'),
    unknownOperation: paymentPreauthOperationEnum(),
    version: integer().notNull().default(0),
    errorMessage: varchar({ length: 512 }),
    frozenAt: timestamptz(),
    /** 终态时间（captured / released / failed） */
    finishedAt: timestamptz(),
    remark: remarkColumn(),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_preauths_operator_idx').on(t.operatorId),
    index('payment_preauths_tenant_idx').on(t.tenantId),
    // 同一业务单最多一笔进行中预授权（发起中/冻结中）
    uniqueIndex('payment_preauths_active_biz_uq')
      .on(sql`coalesce(${t.tenantId}, 0)`, t.appId, t.bizType, t.bizId, t.currency)
      .where(sql`${t.status} in ('pending', 'unknown', 'frozen')`),
    index('payment_preauths_status_idx').on(t.status),
    index('payment_preauths_biz_idx').on(t.tenantId, t.appId, t.bizType, t.bizId, t.currency),
  ],
);

export type PaymentPreauthRow = typeof paymentPreauths.$inferSelect;

export type NewPaymentPreauth = typeof paymentPreauths.$inferInsert;

// ─── 转账/代付单 ─────────────────────────────────────────────────────────────
export const paymentTransferStatusEnum = pgEnum('payment_transfer_status', [
  'pending',
  'processing',
  'unknown',
  'success',
  'failed',
]);
export const paymentTransferApprovalStatusEnum = pgEnum('payment_transfer_approval_status', [
  'none',
  'pending',
  'approved',
  'rejected',
]);

export const paymentTransfers = pgTable(
  'payment_transfers',
  {
    id: idColumn(),
    credentialVersion: integer().notNull().default(1),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    transferNo: varchar({ length: 64 }).notNull().unique('payment_transfers_transfer_no_unique'),
    /** 商户转账单号（渠道幂等键，与 transferNo 相同值单独存列便于对账） */
    outTransferNo: varchar({ length: 64 }).notNull(),
    channel: paymentChannelEnum().notNull(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull().default('CNY'),
    /** 收款账号（微信 openid / 支付宝登录账号） */
    receiverAccount: varchar({ length: 128 }).notNull(),
    receiverName: varchar({ length: 64 }),
    amount: integer().notNull(),
    remark: remarkColumn(),
    status: paymentTransferStatusEnum().notNull().default('pending'),
    approvalStatus: paymentTransferApprovalStatusEnum().notNull().default('none'),
    appliedById: integer().references(() => users.id, { onDelete: 'set null' }),
    approverId: integer().references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamptz(),
    approvalRemark: varchar({ length: 256 }),
    channelTransferNo: varchar({ length: 128 }),
    failReason: varchar({ length: 512 }),
    /** 渠道调用已尝试次数（仅渠道未受理的失败单可人工重试） */
    attempts: integer().notNull().default(0),
    idempotencyKey: varchar({ length: 128 }).notNull(),
    requestHash: varchar({ length: 64 }).notNull(),
    fundReservationId: integer()
      .notNull()
      .references((): AnyPgColumn => paymentFundReservations.id, { onDelete: 'restrict' }),
    version: integer().notNull().default(0),
    bizType: varchar({ length: 64 }),
    bizId: varchar({ length: 128 }),
    finishedAt: timestamptz(),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_transfers_operator_idx').on(t.operatorId),
    index('payment_transfers_tenant_idx').on(t.tenantId),
    unique('payment_transfers_config_out_no_uq').on(t.channelConfigId, t.outTransferNo),
    uniqueIndex('payment_transfers_idempotency_scope_uq').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.appId,
      t.idempotencyKey,
    ),
    index('payment_transfers_status_idx').on(t.status),
    index('payment_transfers_biz_idx').on(t.bizType, t.bizId),
  ],
);

export type PaymentTransferRow = typeof paymentTransfers.$inferSelect;

export type NewPaymentTransfer = typeof paymentTransfers.$inferInsert;
