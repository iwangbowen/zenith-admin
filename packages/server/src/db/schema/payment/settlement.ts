/** 结算批次与手续费规则（原 payment.ts）。 */
import { timestampColumns, idColumn, statusColumn, remarkColumn, timestamptz } from '../common';
import { auditColumns, tenantIdColumn } from '../core';
import { paymentApps } from './apps-contracts';
import { paymentChannelEnum, paymentMethodEnum, paymentChannelAccounts, paymentChannelConfigs } from './channels';
import { PAYMENT_SETTLEMENT_STATUSES } from '@zenith/shared/payment';
import { sql } from 'drizzle-orm';
import { pgTable, varchar, pgEnum, integer, index, check } from 'drizzle-orm/pg-core';

// ─── 手续费/费率规则 ─────────────────────────────────────────────────────────
export const paymentFeeRules = pgTable(
  'payment_fee_rules',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    channel: paymentChannelEnum().notNull(),
    payMethod: paymentMethodEnum(),
    rateBps: integer().notNull().default(0),
    fixedFee: integer().notNull().default(0),
    minFee: integer(),
    maxFee: integer(),
    status: statusColumn(),
    priority: integer().notNull().default(0),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('payment_fee_rules_tenant_idx').on(t.tenantId), index('payment_fee_rules_channel_idx').on(t.channel)],
);

export type PaymentFeeRuleRow = typeof paymentFeeRules.$inferSelect;

export type NewPaymentFeeRule = typeof paymentFeeRules.$inferInsert;

// ─── 结算批次 ─────────────────────────────────────────────────────────────────
export const paymentSettlementStatusEnum = pgEnum('payment_settlement_status', PAYMENT_SETTLEMENT_STATUSES);

export const paymentSettlementBatches = pgTable(
  'payment_settlement_batches',
  {
    id: idColumn(),
    credentialVersion: integer().notNull().default(1),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    batchNo: varchar({ length: 64 }).notNull().unique('payment_settlement_batches_batch_no_unique'),
    channel: paymentChannelEnum().notNull(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull().default('CNY'),
    periodStart: varchar({ length: 10 }).notNull(),
    periodEnd: varchar({ length: 10 }).notNull(),
    status: paymentSettlementStatusEnum().notNull().default('pending'),
    orderCount: integer().notNull().default(0),
    grossAmount: integer().notNull().default(0),
    feeAmount: integer().notNull().default(0),
    refundAmount: integer().notNull().default(0),
    /** 账期内分账支出合计（分），净额已扣除 */
    sharingAmount: integer().notNull().default(0),
    netAmount: integer().notNull().default(0),
    receivedAmount: integer().notNull().default(0),
    paidOutAt: timestamptz(),
    settledAt: timestamptz(),
    failureReason: varchar({ length: 512 }),
    payoutReference: varchar({ length: 256 }),
    version: integer().notNull().default(0),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_settlement_batches_tenant_idx').on(t.tenantId),
    index('payment_settlement_batches_app_idx').on(t.appId),
    index('payment_settlement_batches_status_idx').on(t.status),
    check('payment_settlement_batches_received_amount', sql`${t.receivedAmount} between 0 and ${t.netAmount}`),
    // 同一账期可存在多个增量批次；逐笔认领的唯一边界由
    // payment_settlement_items.journal_line_id 约束，避免新到账资金被旧批次挡住。
  ],
);

export type PaymentSettlementBatchRow = typeof paymentSettlementBatches.$inferSelect;

export type NewPaymentSettlementBatch = typeof paymentSettlementBatches.$inferInsert;
