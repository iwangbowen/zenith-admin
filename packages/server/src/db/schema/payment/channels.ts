/** 支付渠道账户与配置（原 payment.ts）。 */
import { timestampColumns, idColumn, statusColumn, remarkColumn, timestamptz } from '../common';
import { auditColumns, users, tenantIdColumn } from '../core';
import { sql } from 'drizzle-orm';
import { pgTable, varchar, pgEnum, integer, boolean, unique, uniqueIndex, text, index } from 'drizzle-orm/pg-core';

// ═══════════════════════════════════════════════════════════════════════════
// 支付中心（Payment Center）
// ═══════════════════════════════════════════════════════════════════════════
export const paymentChannelEnum = pgEnum('payment_channel', ['wechat', 'alipay', 'unionpay']);

export const paymentMethodEnum = pgEnum('payment_method', [
  'wechat_native',
  'wechat_jsapi',
  'wechat_h5',
  'alipay_page',
  'alipay_wap',
  'alipay_app',
  'unionpay_qr',
  // 签约代扣（服务端发起，无用户交互）：微信委托代扣 / 支付宝周期扣款
  'wechat_papay',
  'alipay_cycle',
  // 预授权转支付（冻结资金转正式交易）
  'wechat_preauth',
  'alipay_preauth',
]);

export const paymentOrderStatusEnum = pgEnum('payment_order_status', [
  'pending',
  'paying',
  'unknown',
  'success',
  'closed',
  'refunding',
  'refunded',
  'failed',
]);

export const paymentRefundStatusEnum = pgEnum('payment_refund_status', [
  'pending',
  'processing',
  'unknown',
  'success',
  'failed',
]);

export const paymentRefundApprovalStatusEnum = pgEnum('payment_refund_approval_status', [
  'none',
  'pending',
  'approved',
  'rejected',
]);

// 渠道账户承载资金归属；认证配置可轮换，同一商户的多个应用共享账户。
export const paymentChannelEnvironmentEnum = pgEnum('payment_channel_environment', ['sandbox', 'production']);
export const paymentChannelAccounts = pgTable(
  'payment_channel_accounts',
  {
    id: idColumn(),
    name: varchar({ length: 128 }).notNull(),
    channel: paymentChannelEnum().notNull(),
    environment: paymentChannelEnvironmentEnum().notNull(),
    merchantId: varchar({ length: 128 }).notNull(),
    subMerchantId: varchar({ length: 128 }).notNull().default(''),
    billTimezone: varchar({ length: 64 }).notNull().default('Asia/Shanghai'),
    status: statusColumn(),
    tenantId: tenantIdColumn('restrict'),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('payment_channel_accounts_identity_uq').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.channel,
      t.environment,
      t.merchantId,
      t.subMerchantId,
    ),
    index('payment_channel_accounts_tenant_idx').on(t.tenantId),
  ],
);
export type PaymentChannelAccountRow = typeof paymentChannelAccounts.$inferSelect;

// ─── 支付渠道配置表（密钥字段以 encryptField 加密存储）─────────────────────────
export const paymentChannelConfigs = pgTable(
  'payment_channel_configs',
  {
    id: idColumn(),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    credentialVersion: integer().notNull().default(1),
    name: varchar({ length: 64 }).notNull(),
    channel: paymentChannelEnum().notNull(),
    status: statusColumn(),
    isDefault: boolean().notNull().default(false),
    sandbox: boolean().notNull().default(false),
    callbackToken: varchar({ length: 64 }).notNull().unique('payment_channel_configs_callback_token_unique'),
    sandboxNotifySecretEncrypted: text().notNull(),
    notifyUrl: varchar({ length: 512 }),
    // 微信支付 v3
    wechatAppId: varchar({ length: 64 }),
    wechatMchId: varchar({ length: 64 }),
    wechatApiV3KeyEncrypted: text('wechat_api_v3_key_encrypted'),
    wechatPrivateKeyEncrypted: text(),
    wechatSerialNo: varchar({ length: 128 }),
    wechatPlatformCert: text(),
    wechatPublicKeyId: varchar({ length: 128 }),
    wechatPublicKey: text(),
    wechatComplaintsEnabled: boolean().notNull().default(false),
    // 支付宝
    alipayAppId: varchar({ length: 64 }),
    alipaySellerId: varchar({ length: 64 }),
    alipayPrivateKeyEncrypted: text(),
    alipayPublicKey: text(),
    alipaySignType: varchar({ length: 16 }).default('RSA2'),
    alipayGateway: varchar({ length: 256 }),
    // 云闪付（银联全渠道）
    unionpayMerId: varchar({ length: 64 }),
    unionpayPrivateKeyEncrypted: text(),
    unionpayCertId: varchar({ length: 64 }),
    unionpayPublicKey: text(),
    unionpayGateway: varchar({ length: 256 }),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('payment_channel_configs_tenant_idx').on(t.tenantId),
    uniqueIndex('payment_channel_configs_default_tenant_channel_uq')
      .on(t.tenantId, t.channel)
      .where(sql`${t.isDefault} = true and ${t.tenantId} is not null`),
    uniqueIndex('payment_channel_configs_default_global_channel_uq')
      .on(t.channel)
      .where(sql`${t.isDefault} = true and ${t.tenantId} is null`),
  ],
);

export type PaymentChannelConfigRow = typeof paymentChannelConfigs.$inferSelect;

export type NewPaymentChannelConfig = typeof paymentChannelConfigs.$inferInsert;

/** 凭证版本只追加，密钥仍为密文，不通过公共 API 暴露。 */
export const paymentChannelCredentialVersions = pgTable(
  'payment_channel_credential_versions',
  {
    id: idColumn(),
    channelConfigId: integer()
      .notNull()
      .references(() => paymentChannelConfigs.id, { onDelete: 'restrict' }),
    channelAccountId: integer()
      .notNull()
      .references(() => paymentChannelAccounts.id, { onDelete: 'restrict' }),
    version: integer().notNull(),
    encryptedSnapshot: text().notNull(),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn('restrict'),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [unique('payment_channel_credential_versions_config_version_uq').on(t.channelConfigId, t.version)],
);
