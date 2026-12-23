/** 风控规则与命中记录（原 payment.ts）。 */
import { timestampColumns, idColumn, statusColumn, remarkColumn, timestamptz } from '../common';
import { auditColumns, users, tenantIdColumn } from '../core';
import { paymentApps } from './apps-contracts';
import { paymentChannelEnum } from './channels';
import { sql } from 'drizzle-orm';
import { pgTable, varchar, pgEnum, integer, uniqueIndex, index, jsonb } from 'drizzle-orm/pg-core';

// ─── 风控限额规则 ─────────────────────────────────────────────────────────────
export const paymentRiskScopeEnum = pgEnum('payment_risk_scope', ['global', 'channel', 'bizType']);

/** 命中动作：block=直接拦截下单；review=落单挂起进入人工审核队列 */
export const paymentRiskActionEnum = pgEnum('payment_risk_action', ['block', 'review']);

export const paymentRiskRules = pgTable(
  'payment_risk_rules',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    scope: paymentRiskScopeEnum().notNull().default('global'),
    channel: paymentChannelEnum(),
    bizType: varchar({ length: 64 }),
    singleLimit: integer(),
    dailyLimit: integer(),
    dailyCountLimit: integer(),
    /** 引用的黑名单库 key（规则中心名单库，type=black/grey），任一名单命中任一主体标识即触发动作 */
    blockListKeys: jsonb().$type<string[]>().default([]).notNull(),
    /** 引用的白名单库 key（type=white），任一命中则跳过本规则全部检查 */
    allowListKeys: jsonb().$type<string[]>().default([]).notNull(),
    /** 命中动作（block=拦截，review=挂起人工审核） */
    action: paymentRiskActionEnum().notNull().default('block'),
    status: statusColumn(),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('payment_risk_rules_tenant_idx').on(t.tenantId), index('payment_risk_rules_scope_idx').on(t.scope)],
);

export type PaymentRiskRuleRow = typeof paymentRiskRules.$inferSelect;

export type NewPaymentRiskRule = typeof paymentRiskRules.$inferInsert;

// ─── 风控命中留痕（追加型日志：每次拦截/送审都落一条）─────────────────────────
export const paymentRiskDimensionEnum = pgEnum('payment_risk_dimension', [
  'blocklist',
  'single_limit',
  'daily_limit',
  'daily_count',
  'decision',
]);

export const paymentRiskHits = pgTable(
  'payment_risk_hits',
  {
    id: idColumn(),
    ruleId: integer().references(() => paymentRiskRules.id, { onDelete: 'set null' }),
    /** 规则名冗余存储（规则删除后留痕仍可读） */
    ruleName: varchar({ length: 64 }).notNull(),
    action: paymentRiskActionEnum().notNull(),
    /** 命中维度 */
    dimension: paymentRiskDimensionEnum().notNull(),
    /** 命中值描述（名单值 / 金额与限额） */
    dimensionValue: varchar({ length: 256 }),
    channel: paymentChannelEnum().notNull(),
    bizType: varchar({ length: 64 }).notNull(),
    bizId: varchar({ length: 128 }).notNull(),
    /** review 挂起时关联的订单号（block 在落单前拦截，无订单） */
    orderNo: varchar({ length: 64 }),
    amount: integer().notNull(),
    openId: varchar({ length: 128 }),
    userId: integer().references(() => users.id, { onDelete: 'set null' }),
    clientIp: varchar({ length: 64 }),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('payment_risk_hits_user_idx').on(t.userId),
    index('payment_risk_hits_tenant_idx').on(t.tenantId),
    index('payment_risk_hits_created_idx').on(t.createdAt),
    index('payment_risk_hits_rule_idx').on(t.ruleId),
  ],
);

export type PaymentRiskHitRow = typeof paymentRiskHits.$inferSelect;

export type NewPaymentRiskHit = typeof paymentRiskHits.$inferInsert;

// ─── 人工审核队列（review 动作挂起的可疑交易）─────────────────────────────────
export const paymentRiskReviewStatusEnum = pgEnum('payment_risk_review_status', ['pending', 'approved', 'rejected']);

export const paymentRiskReviews = pgTable(
  'payment_risk_reviews',
  {
    id: idColumn(),
    reviewNo: varchar({ length: 64 }).notNull().unique('payment_risk_reviews_review_no_unique'),
    hitId: integer().references(() => paymentRiskHits.id, { onDelete: 'set null' }),
    /** 被挂起的支付订单号 */
    orderNo: varchar({ length: 64 }).notNull(),
    channel: paymentChannelEnum().notNull(),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    bizType: varchar({ length: 64 }).notNull(),
    bizId: varchar({ length: 128 }).notNull(),
    amount: integer().notNull(),
    currency: varchar({ length: 8 }).notNull().default('CNY'),
    /** 触发原因（命中规则与维度描述） */
    reason: varchar({ length: 256 }).notNull(),
    status: paymentRiskReviewStatusEnum().notNull().default('pending'),
    reviewerId: integer().references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamptz(),
    reviewRemark: varchar({ length: 256 }),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_risk_reviews_tenant_idx').on(t.tenantId),
    uniqueIndex('payment_risk_reviews_pending_biz_scope_uq')
      .on(sql`coalesce(${t.tenantId}, 0)`, sql`coalesce(${t.appId}, 0)`, t.bizType, t.bizId, t.currency)
      .where(sql`${t.status} = 'pending'`),
    index('payment_risk_reviews_order_no_idx').on(t.orderNo),
    index('payment_risk_reviews_status_idx').on(t.status),
    index('payment_risk_reviews_biz_idx').on(t.bizType, t.bizId),
  ],
);

export type PaymentRiskReviewRow = typeof paymentRiskReviews.$inferSelect;

export type NewPaymentRiskReview = typeof paymentRiskReviews.$inferInsert;
