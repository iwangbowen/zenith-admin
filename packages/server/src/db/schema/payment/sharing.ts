/** 分账接收方与订单（原 payment.ts）。 */
import { timestampColumns, idColumn, statusColumn, remarkColumn, timestamptz } from '../common';
import { auditColumns, tenantIdColumn } from '../core';
import { sql } from 'drizzle-orm';
import { pgTable, varchar, pgEnum, integer, boolean, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';

// ─── 分账接收方 + 分账单 ─────────────────────────────────────────────────────
export const paymentSharingReceiverTypeEnum = pgEnum('payment_sharing_receiver_type', ['merchant', 'personal']);

export const paymentSharingOrderStatusEnum = pgEnum('payment_sharing_order_status', [
  'pending',
  'processing',
  'success',
  'failed',
  'reversed',
]);

export const paymentSharingReversalStatusEnum = pgEnum('payment_sharing_reversal_status', [
  'processing',
  'unknown',
  'success',
  'failed',
]);

export const paymentSharingReceivers = pgTable(
  'payment_sharing_receivers',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    receiverType: paymentSharingReceiverTypeEnum().notNull().default('merchant'),
    account: varchar({ length: 128 }).notNull(),
    ratioBps: integer(),
    /** 自动分账：支付成功后按 ratioBps 自动向该接收方发起分账 */
    autoShare: boolean().notNull().default(false),
    status: statusColumn(),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('payment_sharing_receivers_tenant_idx').on(t.tenantId)],
);

export type PaymentSharingReceiverRow = typeof paymentSharingReceivers.$inferSelect;

export type NewPaymentSharingReceiver = typeof paymentSharingReceivers.$inferInsert;

export const paymentSharingOrders = pgTable(
  'payment_sharing_orders',
  {
    id: idColumn(),
    sharingNo: varchar({ length: 64 }).notNull().unique('payment_sharing_orders_sharing_no_unique'),
    orderNo: varchar({ length: 64 }).notNull(),
    receiverId: integer()
      .notNull()
      .references(() => paymentSharingReceivers.id, { onDelete: 'restrict' }),
    amount: integer().notNull(),
    status: paymentSharingOrderStatusEnum().notNull().default('pending'),
    channelSharingNo: varchar({ length: 128 }),
    /** 渠道分账已尝试次数（失败重试用，达上限后不再自动重试） */
    attempts: integer().notNull().default(0),
    version: integer().notNull().default(0),
    finishedAt: timestamptz(),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_sharing_orders_tenant_idx').on(t.tenantId),
    index('payment_sharing_orders_order_no_idx').on(t.orderNo),
    index('payment_sharing_orders_receiver_idx').on(t.receiverId),
  ],
);

export type PaymentSharingOrderRow = typeof paymentSharingOrders.$inferSelect;

export type NewPaymentSharingOrder = typeof paymentSharingOrders.$inferInsert;

/** 分账冲正：一笔成功分账最多一条冲正操作；unknown 只允许查单收敛，禁止重新发起。 */
export const paymentSharingReversals = pgTable(
  'payment_sharing_reversals',
  {
    id: idColumn(),
    reversalNo: varchar({ length: 64 }).notNull().unique('payment_sharing_reversals_reversal_no_unique'),
    sharingOrderId: integer()
      .notNull()
      .references(() => paymentSharingOrders.id, { onDelete: 'restrict' }),
    amount: integer().notNull(),
    status: paymentSharingReversalStatusEnum().notNull().default('processing'),
    channelReversalNo: varchar({ length: 128 }),
    idempotencyKey: varchar({ length: 128 }).notNull(),
    requestHash: varchar({ length: 64 }).notNull(),
    reason: varchar({ length: 256 }).notNull(),
    attempts: integer().notNull().default(0),
    queryAttempts: integer().notNull().default(0),
    version: integer().notNull().default(0),
    errorMessage: varchar({ length: 512 }),
    finishedAt: timestamptz(),
    tenantId: tenantIdColumn('restrict'),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    unique('payment_sharing_reversals_sharing_order_unique').on(t.sharingOrderId),
    uniqueIndex('payment_sharing_reversals_idempotency_scope_uq').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.sharingOrderId,
      t.idempotencyKey,
    ),
    index('payment_sharing_reversals_tenant_status_idx').on(t.tenantId, t.status),
  ],
);

export type PaymentSharingReversalRow = typeof paymentSharingReversals.$inferSelect;

export type NewPaymentSharingReversal = typeof paymentSharingReversals.$inferInsert;
