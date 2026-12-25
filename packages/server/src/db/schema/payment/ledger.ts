/** 资金台账账户与预留（原 payment.ts）。 */
import { timestampColumns, idColumn, statusColumn, timestamptz } from '../common';
import { auditColumns, users, tenantIdColumn } from '../core';
import { paymentApps } from './apps-contracts';
import { paymentChannelAccounts, paymentChannelConfigs } from './channels';
import { paymentSettlementBatches } from './settlement';
import { PAYMENT_LEDGER_ACCOUNT_CODES } from '@zenith/shared/payment';
import { sql } from 'drizzle-orm';
import {
  pgTable,
  varchar,
  pgEnum,
  integer,
  bigint,
  unique,
  uniqueIndex,
  index,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

// ─── 最终资金内核：不可变双分录、资金预占与结算逐笔归属 ───────────────────────
export const paymentLedgerAccountCodeEnum = pgEnum('payment_ledger_account_code', PAYMENT_LEDGER_ACCOUNT_CODES);

export const paymentLedgerNormalBalanceEnum = pgEnum('payment_ledger_normal_balance', ['debit', 'credit']);

export const paymentLedgerAccounts = pgTable(
  'payment_ledger_accounts',
  {
    id: idColumn(),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    accountNo: varchar({ length: 64 }).notNull().unique('payment_ledger_accounts_account_no_unique'),
    name: varchar({ length: 128 }).notNull(),
    code: paymentLedgerAccountCodeEnum().notNull(),
    normalBalance: paymentLedgerNormalBalanceEnum().notNull(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull(),
    status: statusColumn(),
    tenantId: tenantIdColumn('restrict'),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('payment_ledger_accounts_scope_code_uq').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.appId,
      t.channelAccountId,
      t.currency,
      t.code,
    ),
    index('payment_ledger_accounts_scope_idx').on(t.tenantId, t.appId, t.channelAccountId, t.currency),
  ],
);

export type PaymentLedgerAccountRow = typeof paymentLedgerAccounts.$inferSelect;

export type NewPaymentLedgerAccount = typeof paymentLedgerAccounts.$inferInsert;

/** 已过账凭证只追加不修改；冲正通过 reversalOfJournalId 指向原凭证。 */
export const paymentJournals = pgTable(
  'payment_journals',
  {
    id: idColumn(),
    credentialVersion: integer().notNull().default(1),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    journalNo: varchar({ length: 64 }).notNull().unique('payment_journals_journal_no_unique'),
    sourceType: varchar({ length: 64 }).notNull(),
    sourceId: varchar({ length: 128 }).notNull(),
    requestHash: varchar({ length: 64 }).notNull(),
    description: varchar({ length: 512 }).notNull(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull(),
    reversalOfJournalId: integer().references((): AnyPgColumn => paymentJournals.id, { onDelete: 'restrict' }),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn('restrict'),
    postedAt: timestamptz().defaultNow().notNull(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('payment_journals_source_scope_uq').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.appId,
      t.channelAccountId,
      t.currency,
      t.sourceType,
      t.sourceId,
    ),
    uniqueIndex('payment_journals_reversal_once_uq')
      .on(t.reversalOfJournalId)
      .where(sql`${t.reversalOfJournalId} is not null`),
    index('payment_journals_scope_posted_idx').on(t.tenantId, t.appId, t.channelAccountId, t.currency, t.postedAt),
  ],
);

export type PaymentJournalRow = typeof paymentJournals.$inferSelect;

export type NewPaymentJournal = typeof paymentJournals.$inferInsert;

export const paymentJournalLines = pgTable(
  'payment_journal_lines',
  {
    id: idColumn(),
    journalId: integer()
      .notNull()
      .references(() => paymentJournals.id, { onDelete: 'restrict' }),
    lineNo: integer().notNull(),
    accountId: integer()
      .notNull()
      .references(() => paymentLedgerAccounts.id, { onDelete: 'restrict' }),
    debitAmount: bigint({ mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    creditAmount: bigint({ mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    memo: varchar({ length: 256 }),
    createdAt: timestamptz().defaultNow().notNull(),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    unique('payment_journal_lines_journal_line_unique').on(t.journalId, t.lineNo),
    index('payment_journal_lines_account_idx').on(t.accountId),
    check(
      'payment_journal_lines_single_side_check',
      sql`((${t.debitAmount} > 0 and ${t.creditAmount} = 0) or (${t.creditAmount} > 0 and ${t.debitAmount} = 0))`,
    ),
  ],
);

export type PaymentJournalLineRow = typeof paymentJournalLines.$inferSelect;

export type NewPaymentJournalLine = typeof paymentJournalLines.$inferInsert;

export const paymentFundReservationStatusEnum = pgEnum('payment_fund_reservation_status', [
  'active',
  'captured',
  'released',
  'expired',
]);

export const paymentFundReservations = pgTable(
  'payment_fund_reservations',
  {
    id: idColumn(),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    reservationNo: varchar({ length: 64 }).notNull().unique('payment_fund_reservations_reservation_no_unique'),
    accountId: integer()
      .notNull()
      .references(() => paymentLedgerAccounts.id, { onDelete: 'restrict' }),
    sourceType: varchar({ length: 64 }).notNull(),
    sourceId: varchar({ length: 128 }).notNull(),
    amount: bigint({ mode: 'bigint' }).notNull(),
    status: paymentFundReservationStatusEnum().notNull().default('active'),
    version: integer().notNull().default(0),
    reason: varchar({ length: 256 }),
    finalizationReason: varchar({ length: 256 }),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull(),
    tenantId: tenantIdColumn('restrict'),
    expiresAt: timestamptz(),
    finalizedAt: timestamptz(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('payment_fund_reservations_source_scope_uq').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.appId,
      t.channelAccountId,
      t.currency,
      t.sourceType,
      t.sourceId,
    ),
    index('payment_fund_reservations_active_account_idx').on(t.accountId, t.status, t.expiresAt),
    index('payment_fund_reservations_scope_idx').on(t.tenantId, t.appId, t.channelAccountId, t.currency),
    check('payment_fund_reservations_amount_positive_check', sql`${t.amount} > 0`),
  ],
);

export type PaymentFundReservationRow = typeof paymentFundReservations.$inferSelect;

export type NewPaymentFundReservation = typeof paymentFundReservations.$inferInsert;

/** 结算批次逐笔认领 Journal Line；amount 为该行对可结算净额的带符号贡献。 */
export const paymentSettlementItems = pgTable(
  'payment_settlement_items',
  {
    id: idColumn(),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    batchId: integer()
      .notNull()
      .references(() => paymentSettlementBatches.id, { onDelete: 'restrict' }),
    journalLineId: integer()
      .notNull()
      .references(() => paymentJournalLines.id, { onDelete: 'restrict' }),
    amount: bigint({ mode: 'bigint' }).notNull(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull(),
    tenantId: tenantIdColumn('restrict'),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    unique('payment_settlement_items_journal_line_unique').on(t.journalLineId),
    unique('payment_settlement_items_batch_line_unique').on(t.batchId, t.journalLineId),
    index('payment_settlement_items_batch_idx').on(t.batchId),
    index('payment_settlement_items_scope_idx').on(t.tenantId, t.appId, t.channelAccountId, t.currency),
    check('payment_settlement_items_amount_nonzero_check', sql`${t.amount} <> 0`),
  ],
);

export type PaymentSettlementItemRow = typeof paymentSettlementItems.$inferSelect;

export type NewPaymentSettlementItem = typeof paymentSettlementItems.$inferInsert;

// ─── 关系声明（Drizzle Relational Query API）──────────────────────────────────
// 声明后可使用 db.query.xxx.findMany({ with: { ... } }) 进行关联查询
