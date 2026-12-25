/** 应用、方式配置、代扣合约与争议（原 payment.ts）。 */
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn, timestamptz } from '../common';
import { auditColumns, users, tenantIdColumn } from '../core';
import { oauth2Clients } from '../open-platform';
import { paymentChannelEnum, paymentMethodEnum, paymentChannelAccounts, paymentChannelConfigs } from './channels';
import { sql } from 'drizzle-orm';
import { pgTable, varchar, pgEnum, integer, boolean, unique, uniqueIndex, text, index } from 'drizzle-orm/pg-core';

// ─── 支付应用（开放平台客户端的一对一支付路由画像）────────────────────────────
export const paymentApps = pgTable(
  'payment_apps',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    openClientId: integer()
      .notNull()
      .references(() => oauth2Clients.id, { onDelete: 'restrict' }),
    status: statusColumn(),
    wechatConfigId: integer().references(() => paymentChannelConfigs.id, { onDelete: 'set null' }),
    alipayConfigId: integer().references(() => paymentChannelConfigs.id, { onDelete: 'set null' }),
    unionpayConfigId: integer().references(() => paymentChannelConfigs.id, { onDelete: 'set null' }),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_apps_tenant_idx').on(t.tenantId),
    unique('payment_apps_open_client_unique').on(t.openClientId),
  ],
);

export type PaymentAppRow = typeof paymentApps.$inferSelect;

export type NewPaymentApp = typeof paymentApps.$inferInsert;

// ─── 支付方式配置 ─────────────────────────────────────────────────────────────
export const paymentMethodConfigs = pgTable(
  'payment_method_configs',
  {
    id: idColumn(),
    method: paymentMethodEnum().notNull(),
    channel: paymentChannelEnum().notNull(),
    label: varchar({ length: 64 }).notNull(),
    icon: varchar({ length: 128 }),
    enabled: boolean().notNull().default(true),
    sort: sortColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_method_configs_tenant_idx').on(t.tenantId),
    uniqueIndex('payment_method_configs_tenant_method_uq').on(sql`coalesce(${t.tenantId}, 0)`, t.method),
  ],
);

export type PaymentMethodConfigRow = typeof paymentMethodConfigs.$inferSelect;

export type NewPaymentMethodConfig = typeof paymentMethodConfigs.$inferInsert;

// ─── 扣款计划（签约代扣的周期/金额模板）──────────────────────────────────────
export const paymentDeductPeriodEnum = pgEnum('payment_deduct_period', ['daily', 'weekly', 'monthly', 'custom']);

export const paymentDeductPlans = pgTable(
  'payment_deduct_plans',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    period: paymentDeductPeriodEnum().notNull().default('monthly'),
    /** period=custom 时的自定义周期天数 */
    customDays: integer(),
    /** 每期扣款金额（分） */
    amount: integer().notNull(),
    /** 单期扣款连续失败重试上限，超过后协议自动暂停 */
    maxRetries: integer().notNull().default(3),
    status: statusColumn(),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('payment_deduct_plans_tenant_idx').on(t.tenantId)],
);

export type PaymentDeductPlanRow = typeof paymentDeductPlans.$inferSelect;

export type NewPaymentDeductPlan = typeof paymentDeductPlans.$inferInsert;

// ─── 签约代扣协议（微信委托代扣 / 支付宝周期扣款）────────────────────────────
export const paymentContractStatusEnum = pgEnum('payment_contract_status', [
  'pending',
  'unknown',
  'signed',
  'paused',
  'terminated',
  'failed',
]);

export const paymentContractOperationEnum = pgEnum('payment_contract_operation', ['sign', 'terminate']);

export const paymentContracts = pgTable(
  'payment_contracts',
  {
    id: idColumn(),
    credentialVersion: integer().notNull().default(1),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    contractNo: varchar({ length: 64 }).notNull().unique('payment_contracts_contract_no_unique'),
    channel: paymentChannelEnum().notNull(),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    appId: integer()
      .notNull()
      .references(() => paymentApps.id, { onDelete: 'restrict' }),
    currency: varchar({ length: 8 }).notNull().default('CNY'),
    planId: integer()
      .notNull()
      .references(() => paymentDeductPlans.id, { onDelete: 'restrict' }),
    /** 签约时的计划条款快照；计划后续改价/改周期不影响已签约协议。 */
    planAmountSnapshot: integer(),
    planPeriodSnapshot: paymentDeductPeriodEnum(),
    planCustomDaysSnapshot: integer(),
    planMaxRetriesSnapshot: integer(),
    /** 签约账号（微信 openid / 支付宝账号 / 会员标识） */
    signerAccount: varchar({ length: 128 }).notNull(),
    signerName: varchar({ length: 64 }),
    status: paymentContractStatusEnum().notNull().default('pending'),
    unknownOperation: paymentContractOperationEnum(),
    version: integer().notNull().default(0),
    errorMessage: varchar({ length: 512 }),
    /** 渠道协议号（签约成功后回填） */
    channelContractNo: varchar({ length: 128 }),
    bizType: varchar({ length: 64 }).notNull(),
    bizId: varchar({ length: 128 }).notNull(),
    /** 下次扣款时间（signed 状态下由 cron 扫描执行） */
    nextDeductAt: timestamptz(),
    lastDeductAt: timestamptz(),
    /** 当前期连续扣款失败次数（成功后清零，达到计划 maxRetries 自动暂停） */
    failCount: integer().notNull().default(0),
    totalDeductCount: integer().notNull().default(0),
    lastOrderNo: varchar({ length: 64 }),
    signedAt: timestamptz(),
    terminatedAt: timestamptz(),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_contracts_tenant_idx').on(t.tenantId),
    // 同一业务单（bizType+bizId）最多一份未终止协议，防止重复签约
    uniqueIndex('payment_contracts_active_biz_uq')
      .on(sql`coalesce(${t.tenantId}, 0)`, t.appId, t.bizType, t.bizId, t.currency)
      .where(sql`${t.status} in ('pending', 'unknown', 'signed', 'paused')`),
    uniqueIndex('payment_contracts_member_renewal_active_uq')
      .on(sql`coalesce(${t.tenantId}, 0)`, t.bizType, t.bizId, t.currency)
      .where(sql`${t.bizType} = 'member_renewal' and ${t.status} in ('pending', 'unknown', 'signed', 'paused')`),
    index('payment_contracts_status_idx').on(t.status),
    index('payment_contracts_next_deduct_idx').on(t.nextDeductAt),
    index('payment_contracts_biz_idx').on(t.tenantId, t.appId, t.bizType, t.bizId, t.currency),
  ],
);

export type PaymentContractRow = typeof paymentContracts.$inferSelect;

export type NewPaymentContract = typeof paymentContracts.$inferInsert;

// ─── 交易投诉/争议（微信支付投诉、支付宝交易投诉的本地聚合工单）──────────────
export const paymentDisputeTypeEnum = pgEnum('payment_dispute_type', [
  'refund_request',
  'service_issue',
  'fraud_report',
  'other',
]);

export const paymentDisputeStatusEnum = pgEnum('payment_dispute_status', [
  'pending',
  'processing',
  'resolved',
  'refunded',
]);

export const paymentDisputeReplyAuthorEnum = pgEnum('payment_dispute_reply_author', ['merchant', 'user', 'system']);

export const paymentDisputes = pgTable(
  'payment_disputes',
  {
    id: idColumn(),
    disputeNo: varchar({ length: 64 }).notNull().unique('payment_disputes_dispute_no_unique'),
    /** 渠道投诉单号（微信 complaint_id / 支付宝反馈单号） */
    channelDisputeNo: varchar({ length: 128 }),
    channelConfigId: integer().references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    channelAccountId: integer().references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    providerUpdatedAt: timestamptz(),
    channel: paymentChannelEnum().notNull(),
    /** 关联支付订单号（松耦合，不建外键） */
    orderNo: varchar({ length: 64 }).notNull(),
    /** 投诉人标识（openid / 手机号掩码） */
    complainant: varchar({ length: 128 }),
    complainantPhone: varchar({ length: 32 }),
    type: paymentDisputeTypeEnum().notNull().default('other'),
    content: text().notNull(),
    /** 涉诉金额（分） */
    amount: integer().notNull().default(0),
    status: paymentDisputeStatusEnum().notNull().default('pending'),
    /** 智能分流路由（规则中心 dispute_triage 决策表输出；null=未分流走默认队列） */
    route: varchar({ length: 32 }),
    /** 分流优先级（数值越大越紧急；null=未分流） */
    priority: integer(),
    /** 分流建议 SLA（小时，写入 deadline 的依据留痕） */
    slaHours: integer(),
    /** 处理时效（超过未完结视为超时，触发预警） */
    deadline: timestamptz(),
    /** 关联退款单号（投诉退款后回填） */
    refundNo: varchar({ length: 64 }),
    /** 完结时间（resolved / refunded） */
    resolvedAt: timestamptz(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_disputes_tenant_idx').on(t.tenantId),
    index('payment_disputes_status_idx').on(t.status),
    index('payment_disputes_order_no_idx').on(t.orderNo),
    index('payment_disputes_deadline_idx').on(t.deadline),
    index('payment_disputes_route_idx').on(t.route),
    unique('payment_disputes_account_provider_id_uq').on(t.channelAccountId, t.channelDisputeNo),
  ],
);

export type PaymentDisputeRow = typeof paymentDisputes.$inferSelect;

export type NewPaymentDispute = typeof paymentDisputes.$inferInsert;

/** 投诉处理时间线（追加型日志：商户回复 / 用户补充 / 系统动作） */
export const paymentDisputeReplies = pgTable(
  'payment_dispute_replies',
  {
    id: idColumn(),
    disputeId: integer()
      .notNull()
      .references(() => paymentDisputes.id, { onDelete: 'cascade' }),
    author: paymentDisputeReplyAuthorEnum().notNull().default('merchant'),
    content: text().notNull(),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz().defaultNow().notNull(),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index('payment_dispute_replies_operator_idx').on(t.operatorId),
    index('payment_dispute_replies_dispute_idx').on(t.disputeId),
  ],
);

export type PaymentDisputeReplyRow = typeof paymentDisputeReplies.$inferSelect;

export type NewPaymentDisputeReply = typeof paymentDisputeReplies.$inferInsert;
