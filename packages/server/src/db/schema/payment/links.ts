/** 支付链接与收银台会话（原 payment.ts）。 */
import { timestampColumns, idColumn, remarkColumn, timestamptz } from '../common';
import { auditColumns, tenantIdColumn } from '../core';
import { paymentApps } from './apps-contracts';
import { paymentMethodEnum } from './channels';
import { type CreatePaymentResult } from '@zenith/shared/payment';
import { sql } from 'drizzle-orm';
import { pgTable, varchar, pgEnum, integer, uniqueIndex, index, jsonb, uuid } from '../pg-core';

// ─── 支付链接/收款码 ─────────────────────────────────────────────────────────
export const paymentLinkStatusEnum = pgEnum('payment_link_status', ['active', 'disabled', 'expired']);

export const paymentLinks = pgTable(
  'payment_links',
  {
    id: idColumn(),
    linkNo: varchar({ length: 64 }).notNull().unique('payment_links_link_no_unique'),
    token: varchar({ length: 64 }).notNull().unique(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    subject: varchar({ length: 256 }).notNull(),
    amount: integer(),
    payMethod: paymentMethodEnum(),
    bizType: varchar({ length: 64 }).notNull(),
    maxUses: integer(),
    usedCount: integer().notNull().default(0),
    reservedCount: integer().notNull().default(0),
    expiredAt: timestamptz(),
    status: paymentLinkStatusEnum().notNull().default('active'),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('payment_links_tenant_idx').on(t.tenantId), index('payment_links_app_idx').on(t.appId)],
);

export type PaymentLinkRow = typeof paymentLinks.$inferSelect;

export type NewPaymentLink = typeof paymentLinks.$inferInsert;

/** 支付链接成功核销记录：仅 payment.succeeded 后追加，orderNo 唯一保证重复事件不重复计数。 */
export const paymentLinkRedemptions = pgTable(
  'payment_link_redemptions',
  {
    id: idColumn(),
    linkId: integer()
      .notNull()
      .references(() => paymentLinks.id, { onDelete: 'cascade' }),
    orderNo: varchar({ length: 64 }).notNull().unique('payment_link_redemptions_order_no_unique'),
    tenantId: tenantIdColumn(),
    redeemedAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('payment_link_redemptions_link_idx').on(t.linkId),
    index('payment_link_redemptions_tenant_idx').on(t.tenantId),
  ],
);

export type PaymentLinkRedemptionRow = typeof paymentLinkRedemptions.$inferSelect;

export type NewPaymentLinkRedemption = typeof paymentLinkRedemptions.$inferInsert;

export const paymentCashierSessionStatusEnum = pgEnum('payment_cashier_session_status', [
  'ready',
  'creating',
  'awaiting',
  'processing',
  'unknown',
  'succeeded',
  'failed',
  'expired',
]);

export const paymentCashierUseSlotStatusEnum = pgEnum('payment_cashier_use_slot_status', [
  'none',
  'reserved',
  'consumed',
  'released',
]);

/** 公开收银台会话：保存第三方跳转前后的订单与支付参数，token 不可枚举。 */
export const paymentCashierSessions = pgTable(
  'payment_cashier_sessions',
  {
    id: idColumn(),
    sessionToken: varchar({ length: 64 }).notNull().unique('payment_cashier_sessions_session_token_unique'),
    commandId: uuid(),
    linkId: integer()
      .notNull()
      .references(() => paymentLinks.id, { onDelete: 'restrict' }),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    orderNo: varchar({ length: 64 }),
    payMethod: paymentMethodEnum().notNull(),
    amount: integer().notNull(),
    status: paymentCashierSessionStatusEnum().notNull().default('ready'),
    useSlotStatus: paymentCashierUseSlotStatusEnum().notNull().default('none'),
    payParams: jsonb().$type<CreatePaymentResult>(),
    returnUrl: varchar({ length: 512 }).notNull(),
    errorMessage: varchar({ length: 512 }),
    expiresAt: timestamptz().notNull(),
    version: integer().notNull().default(0),
    tenantId: tenantIdColumn(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('payment_cashier_sessions_order_no_unique')
      .on(t.orderNo)
      .where(sql`${t.orderNo} is not null`),
    uniqueIndex('payment_cashier_sessions_command_id_unique')
      .on(t.commandId)
      .where(sql`${t.commandId} is not null`),
    index('payment_cashier_sessions_link_idx').on(t.linkId),
    index('payment_cashier_sessions_link_slot_idx').on(t.linkId, t.useSlotStatus, t.expiresAt),
    index('payment_cashier_sessions_status_expiry_idx').on(t.status, t.expiresAt),
    index('payment_cashier_sessions_tenant_idx').on(t.tenantId),
  ],
);

export type PaymentCashierSessionRow = typeof paymentCashierSessions.$inferSelect;

export type NewPaymentCashierSession = typeof paymentCashierSessions.$inferInsert;
