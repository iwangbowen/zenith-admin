import { and, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import {
  paymentChannelConfigs,
  paymentChannelCredentialVersions,
  paymentIntents,
  paymentApps,
  paymentOrders,
  paymentRefunds,
  type PaymentChannelConfigRow,
  type PaymentNotifyLogRow,
  type PaymentOrderRow,
  type PaymentRefundRow,
} from '../../db/schema';
import { config } from '../../config';
import { requireRow } from '../../lib/db-assert';
import { currentUser, currentUserOrNull } from '../../lib/context';
import { tenantCondition, exactTenantCondition } from '../../lib/tenant';
import { getDataScopeCondition } from '../../lib/data-scope';
import { buildWhere } from '../../lib/where-helpers';
import { decryptField } from '../../lib/encryption';
import { paymentOrderSchema, paymentRefundSchema, paymentNotifyLogSchema } from '@zenith/shared/payment';
import type {
  PaymentChannel,
  PaymentNotifyLog,
  PaymentOrder,
  PaymentOrderStatus,
  PaymentRefund,
} from '@zenith/shared/payment';
import type { AdapterContext, DecryptedSecrets, NotifyResult } from '../../lib/payment';
import { recordEvent } from './payment-outbox.service';
import { buildPaymentEventPayload } from './payment-events';
import { releaseCouponForPaymentWithin } from './payment-coupon.service';
import {
  MEMBER_RENEWAL_BIZ_TYPE,
  MEMBER_VIP_PURCHASE_BIZ_TYPE,
  MEMBER_WALLET_RECHARGE_BIZ_TYPE,
} from '@zenith/shared/member';
import type { DbExecutor } from '../../db/types';
import { assertEffectivePaymentOperation } from './payment-capability-evaluator';
import { pickEntity } from '../../lib/entity-map';
import { postSystemJournalWithin } from './payment-journal.service';

export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : '未知错误';
}

/** 能力评估器用 OPERATION_UNSUPPORTED 标识“渠道没有该操作”，区别于业务失败。 */
export function isOperationUnsupported(err: unknown): boolean {
  return err instanceof HTTPException && /OPERATION_UNSUPPORTED/.test(err.message);
}

export function resolveNotifyUrl(channel: PaymentChannel, channelConfig: PaymentChannelConfigRow): string {
  const base = channelConfig.notifyUrl || config.payment.notifyBaseUrl || config.publicBaseUrl;
  return `${base.replace(/\/+$/, '')}/api/public/payment/notify/${channel}/${channelConfig.callbackToken}`;
}

/**
 * 校验回调地址为公网 http(s) 绝对地址；下单/退款前调用，缺失时快速报错而非让渠道接口报晦涩错误。
 * 沙箱渠道豁免：模拟实现不产生真实渠道回调，不应因缺少公网地址阻断联调/演示。
 */
export function assertNotifyUrl(notifyUrl: string, sandbox: boolean): void {
  if (sandbox) return;
  if (!/^https?:\/\//.test(notifyUrl)) {
    throw new HTTPException(400, {
      message:
        '未配置有效的支付回调地址（需公网 http(s) 绝对地址）：请在渠道配置填写 notifyUrl，或设置 PAYMENT_NOTIFY_BASE_URL / PUBLIC_BASE_URL 环境变量',
    });
  }
}

/** 解密渠道密钥并组装适配器上下文 */
export function buildAdapterContext(config: PaymentChannelConfigRow): AdapterContext {
  const secrets: DecryptedSecrets = {
    wechatApiV3Key: decryptField(config.wechatApiV3KeyEncrypted) ?? undefined,
    wechatPrivateKey: decryptField(config.wechatPrivateKeyEncrypted) ?? undefined,
    alipayPrivateKey: decryptField(config.alipayPrivateKeyEncrypted) ?? undefined,
    unionpayPrivateKey: decryptField(config.unionpayPrivateKeyEncrypted) ?? undefined,
    sandboxNotifySecret: decryptField(config.sandboxNotifySecretEncrypted) ?? undefined,
  };
  return { config, secrets, notifyUrl: resolveNotifyUrl(config.channel, config) };
}

export async function assertPaymentOperation(
  configRow: PaymentChannelConfigRow,
  operation: Parameters<typeof assertEffectivePaymentOperation>[0]['operation'],
  payMethod?: PaymentOrderRow['payMethod'],
  currency = 'CNY',
  options?: { recovery?: boolean },
): Promise<void> {
  await assertEffectivePaymentOperation({
    configRow,
    operation,
    method: payMethod,
    currency,
    recovery: options?.recovery,
  });
}

/** 根据订单快照精确加载渠道配置，禁止按渠道回退到其他商户账户。 */
export async function loadOrderConfig(order: PaymentOrderRow): Promise<PaymentChannelConfigRow | null> {
  const tenantScope = exactTenantCondition(paymentChannelConfigs.tenantId, order.tenantId);
  const [row] = await db
    .select()
    .from(paymentChannelConfigs)
    .where(
      and(
        eq(paymentChannelConfigs.id, order.channelConfigId),
        eq(paymentChannelConfigs.channel, order.channel),
        tenantScope,
      ),
    )
    .limit(1);
  if (!row || row.channelAccountId !== order.channelAccountId) return null;
  if (row.credentialVersion === order.credentialVersion) return row;
  const [version] = await db
    .select()
    .from(paymentChannelCredentialVersions)
    .where(
      and(
        eq(paymentChannelCredentialVersions.channelConfigId, row.id),
        eq(paymentChannelCredentialVersions.channelAccountId, order.channelAccountId),
        eq(paymentChannelCredentialVersions.version, order.credentialVersion),
        exactTenantCondition(paymentChannelCredentialVersions.tenantId, order.tenantId),
      ),
    )
    .limit(1);
  const snapshot = version && decryptField(version.encryptedSnapshot);
  if (!snapshot) return null;
  return { ...row, ...JSON.parse(snapshot), credentialVersion: order.credentialVersion };
}

/** 订单 → 渠道配置的解析函数；批量任务可传入带缓存的实现替换默认的逐单查询 */
export type OrderConfigResolver = (order: PaymentOrderRow) => Promise<PaymentChannelConfigRow | null>;

/**
 * 批量任务专用的渠道配置解析器：一批订单通常只落在少数几份配置上，
 * 逐单调用 `loadOrderConfig` 会把同一份配置反复查回来。
 *
 * 缓存键取 `channelConfigId + channel + tenantId`，三者共同构成订单绑定的商户身份。
 * 每个任务实例独立 new，不跨任务复用，避免长驻缓存读到过期配置。
 */
export function createOrderConfigResolver(): OrderConfigResolver {
  const cache = new Map<string, Promise<PaymentChannelConfigRow | null>>();
  return (order) => {
    const key = `${order.channelConfigId}|${order.credentialVersion}|${order.tenantId ?? 'global'}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const pending = loadOrderConfig(order);
    cache.set(key, pending);
    // 失败不留缓存：一次数据库抖动不应让整批后续订单直接复用这次失败
    void pending.catch(() => cache.delete(key));
    return pending;
  };
}

export async function getOrderRowByNo(orderNo: string): Promise<PaymentOrderRow> {
  const tc = currentUserOrNull() ? tenantCondition(paymentOrders, currentUser()) : undefined;
  const [row] = await db
    .select()
    .from(paymentOrders)
    .where(and(eq(paymentOrders.orderNo, orderNo), tc))
    .limit(1);
  requireRow(row, '支付订单不存在');
  return row;
}

export async function buildOrderIdWhere(id: number) {
  const user = currentUser();
  const scope = await getDataScopeCondition({
    currentUserId: user.userId,
    deptColumn: paymentOrders.departmentId,
    ownerColumn: paymentOrders.createdBy,
  });
  return buildWhere(buildWhere(eq(paymentOrders.id, id), tenantCondition(paymentOrders, user)), scope);
}

export async function buildOrderNoWhere(orderNo: string) {
  const user = currentUser();
  const scope = await getDataScopeCondition({
    currentUserId: user.userId,
    deptColumn: paymentOrders.departmentId,
    ownerColumn: paymentOrders.createdBy,
  });
  return buildWhere(buildWhere(eq(paymentOrders.orderNo, orderNo), tenantCondition(paymentOrders, user)), scope);
}

export async function markOrderClosed(
  order: PaymentOrderRow,
  options: { replacement?: boolean; cancel?: boolean } = {},
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (options.cancel) {
      await tx
        .select({ id: paymentIntents.id })
        .from(paymentIntents)
        .where(
          and(eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId)),
        )
        .for('update');
    }
    const updated = await tx
      .update(paymentOrders)
      .set({ status: 'closed', superseded: options.replacement ?? false, version: sql`${paymentOrders.version} + 1` })
      .where(
        and(
          eq(paymentOrders.id, order.id),
          eq(paymentOrders.version, order.version),
          inArray(paymentOrders.status, ['pending', 'paying', 'unknown']),
        ),
      )
      .returning();
    if (updated.length === 0) return false;
    if (options.replacement) {
      if (order.memberCouponId != null) await releaseCouponForPaymentWithin(tx, order.memberCouponId, order.orderNo);
      return true;
    }
    const finalOrder = updated[0];
    if (options.cancel) {
      await tx
        .update(paymentIntents)
        .set({ cancelledAt: new Date() })
        .where(
          and(eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId)),
        );
    }
    await recordEvent(tx, {
      type: 'payment.closed',
      orderNo: finalOrder.orderNo,
      tenantId: finalOrder.tenantId,
      payload: buildPaymentEventPayload('payment.closed', finalOrder),
    });
    return true;
  });
}

export async function recomputeOrderRefundState(executor: DbExecutor, orderId: number): Promise<PaymentOrderStatus> {
  await executor.execute(sql`SELECT id FROM payment_orders WHERE id = ${orderId} FOR UPDATE`);
  const [order] = await executor
    .select({ amount: paymentOrders.amount, status: paymentOrders.status })
    .from(paymentOrders)
    .where(eq(paymentOrders.id, orderId))
    .limit(1);
  requireRow(order, '原支付订单不存在');
  const refunds = await executor
    .select({ amount: paymentRefunds.refundAmount, status: paymentRefunds.status })
    .from(paymentRefunds)
    .where(eq(paymentRefunds.orderId, orderId));
  const hasActive = refunds.some((item) => ['pending', 'processing', 'unknown'].includes(item.status));
  const successTotal = refunds
    .filter((item) => item.status === 'success')
    .reduce((sum, item) => sum + BigInt(item.amount), 0n);
  const nextStatus: PaymentOrderStatus = hasActive
    ? 'refunding'
    : successTotal >= BigInt(order.amount)
      ? 'refunded'
      : 'success';
  if (order.status !== nextStatus) {
    await executor
      .update(paymentOrders)
      .set({ status: nextStatus, version: sql`${paymentOrders.version} + 1` })
      .where(and(eq(paymentOrders.id, orderId), inArray(paymentOrders.status, ['success', 'refunding', 'refunded'])));
  }
  return nextStatus;
}

export async function markRefundFailed(
  order: PaymentOrderRow,
  refund: Pick<PaymentRefundRow, 'id' | 'refundNo' | 'refundAmount'>,
  message?: string,
): Promise<void> {
  const setValues: Partial<PaymentRefundRow> = { status: 'failed' };
  if (message) setValues.errorMessage = message.slice(0, 500);
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM payment_orders WHERE id = ${order.id} FOR UPDATE`);
    const updated = await tx
      .update(paymentRefunds)
      .set({ ...setValues, version: sql`${paymentRefunds.version} + 1` })
      .where(and(eq(paymentRefunds.id, refund.id), notInArray(paymentRefunds.status, ['success', 'failed'])))
      .returning({ id: paymentRefunds.id });
    if (updated.length === 0) return null;
    await recomputeOrderRefundState(tx, order.id);
    if (order.exceptionalPayment) return;
    return recordEvent(tx, {
      type: 'refund.failed',
      orderNo: order.orderNo,
      tenantId: order.tenantId,
      payload: buildPaymentEventPayload('refund.failed', order, {
        refundId: refund.id,
        refundNo: refund.refundNo,
        refundAmount: refund.refundAmount,
      }),
    });
  });
}

// ─── 映射 ─────────────────────────────────────────────────────────────────────

export function mapOrder(row: PaymentOrderRow): PaymentOrder {
  return pickEntity(paymentOrderSchema, row);
}

export function mapRefund(row: PaymentRefundRow): PaymentRefund {
  return pickEntity(paymentRefundSchema, row);
}

export function mapNotifyLog(row: PaymentNotifyLogRow): PaymentNotifyLog {
  return pickEntity(paymentNotifyLogSchema, row);
}

export function isMemberPaymentBusiness(bizType: string): boolean {
  return (
    bizType === MEMBER_WALLET_RECHARGE_BIZ_TYPE ||
    bizType === MEMBER_RENEWAL_BIZ_TYPE ||
    bizType === MEMBER_VIP_PURCHASE_BIZ_TYPE
  );
}

export class ProviderResultMismatchError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderResultMismatchError';
  }
}

type ProviderIdentityResult = Pick<NotifyResult, 'merchantId' | 'providerAppId' | 'paidAmount' | 'currency'>;

function expectedProviderIdentity(configRow: PaymentChannelConfigRow): { merchantId: string; providerAppId?: string } {
  const sandboxMerchantId = `sandbox-merchant-${configRow.id}`;
  const sandboxAppId = `sandbox-app-${configRow.id}`;
  if (configRow.channel === 'wechat') {
    return {
      merchantId: configRow.wechatMchId || (configRow.sandbox ? sandboxMerchantId : ''),
      providerAppId: configRow.wechatAppId || (configRow.sandbox ? sandboxAppId : ''),
    };
  }
  if (configRow.channel === 'alipay') {
    return {
      merchantId: configRow.alipaySellerId || (configRow.sandbox ? sandboxMerchantId : ''),
      providerAppId: configRow.alipayAppId || (configRow.sandbox ? sandboxAppId : ''),
    };
  }
  return { merchantId: configRow.unionpayMerId || (configRow.sandbox ? sandboxMerchantId : '') };
}

export async function assertProviderResultMatchesOrder(
  configRow: PaymentChannelConfigRow,
  order: PaymentOrderRow,
  result: ProviderIdentityResult,
  expectedAmount?: number,
): Promise<void> {
  if (order.channelConfigId !== configRow.id || (order.tenantId ?? null) !== (configRow.tenantId ?? null)) {
    throw new ProviderResultMismatchError('CONFIG_MISMATCH', '回调商户配置或租户与订单不一致');
  }
  if (order.appId != null) {
    const tenantScope = exactTenantCondition(paymentApps.tenantId, order.tenantId);
    const [app] = await db
      .select({ id: paymentApps.id })
      .from(paymentApps)
      .where(and(eq(paymentApps.id, order.appId), tenantScope))
      .limit(1);
    if (!app) throw new ProviderResultMismatchError('APPLICATION_MISMATCH', '订单归属支付应用不存在或租户不一致');
  }

  const expected = expectedProviderIdentity(configRow);
  if (!expected.merchantId || !result.merchantId || result.merchantId !== expected.merchantId) {
    throw new ProviderResultMismatchError('MERCHANT_MISMATCH', '渠道商户身份与订单绑定配置不一致');
  }
  if (expected.providerAppId && result.providerAppId !== expected.providerAppId) {
    throw new ProviderResultMismatchError('PROVIDER_APP_MISMATCH', '渠道应用身份与订单绑定配置不一致');
  }
  if (expectedAmount !== undefined) {
    if (result.paidAmount == null || result.paidAmount !== expectedAmount) {
      throw new ProviderResultMismatchError('AMOUNT_MISMATCH', `渠道金额与预期金额不一致（预期 ${expectedAmount} 分）`);
    }
    if (!result.currency || result.currency.toUpperCase() !== order.currency.toUpperCase()) {
      throw new ProviderResultMismatchError('CURRENCY_MISMATCH', `渠道币种与订单币种不一致（订单 ${order.currency}）`);
    }
  }
}

export async function markOrderFailedAfterQuery(order: PaymentOrderRow, replacement = false): Promise<PaymentOrderRow> {
  const result = await db.transaction(async (tx) => {
    const [failed] = await tx
      .update(paymentOrders)
      .set({
        status: 'failed',
        superseded: replacement,
        errorMessage: '渠道查单确认支付失败',
        version: sql`${paymentOrders.version} + 1`,
      })
      .where(
        and(
          eq(paymentOrders.id, order.id),
          eq(paymentOrders.version, order.version),
          inArray(paymentOrders.status, ['pending', 'paying', 'unknown']),
        ),
      )
      .returning();
    if (!failed) return { row: order, eventId: null };
    if (replacement) {
      if (order.memberCouponId != null) await releaseCouponForPaymentWithin(tx, order.memberCouponId, order.orderNo);
      return { row: failed, eventId: null };
    }
    const eventId = await recordEvent(tx, {
      type: 'payment.failed',
      orderNo: failed.orderNo,
      tenantId: failed.tenantId,
      payload: buildPaymentEventPayload('payment.failed', failed),
    });
    return { row: failed, eventId };
  });
  return result.row;
}

/**
 * 退款成功统一收口（单事务原子化）：
 * 1) 条件更新退款单置 success（幂等 claim，并发下只有一方生效）；
 * 2) 同事务汇总成功退款重算订单状态（退满 → refunded，部分退 → 回到 success）；
 * 3) 同事务写 refund.succeeded Outbox 事件。
 * 渠道受理、异步回调、主动查单三条路径共用，杜绝「退款单已成功但订单状态/事件丢失」的中间态。
 */
export async function settleRefundSuccess(
  order: PaymentOrderRow,
  refund: Pick<PaymentRefundRow, 'id' | 'refundNo' | 'refundAmount'>,
  patch: { channelRefundNo?: string | null; refundedAt?: Date; notifyData?: string | null } = {},
): Promise<boolean> {
  const eventId = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM payment_orders WHERE id = ${order.id} FOR UPDATE`);
    const setValues: Partial<PaymentRefundRow> = {
      status: 'success',
      refundedAt: patch.refundedAt ?? new Date(),
    };
    if (patch.channelRefundNo !== undefined && patch.channelRefundNo !== null)
      setValues.channelRefundNo = patch.channelRefundNo;
    if (patch.notifyData !== undefined) setValues.notifyData = patch.notifyData;
    const claimed = await tx
      .update(paymentRefunds)
      .set({ ...setValues, version: sql`${paymentRefunds.version} + 1` })
      .where(and(eq(paymentRefunds.id, refund.id), ne(paymentRefunds.status, 'success')))
      .returning({ id: paymentRefunds.id });
    if (claimed.length === 0) return null; // 已被并发处理，幂等跳过

    await recomputeOrderRefundState(tx, order.id);
    if (order.exceptionalPayment) {
      const amount = String(refund.refundAmount);
      await postSystemJournalWithin(tx, {
        tenantId: order.tenantId,
        appId: order.appId,
        currency: order.currency,
        channelConfigId: order.channelConfigId,
        sourceType: 'payment.exception.refund',
        sourceId: refund.refundNo,
        operatorId: null,
        description: `待查收款原路退回 ${refund.refundNo}`,
        lines: [
          { accountCode: 'suspense', debitAmount: amount },
          { accountCode: 'provider_clearing', creditAmount: amount },
        ],
      });
      return true;
    }
    return recordEvent(tx, {
      type: 'refund.succeeded',
      orderNo: order.orderNo,
      tenantId: order.tenantId,
      payload: buildPaymentEventPayload('refund.succeeded', order, {
        refundId: refund.id,
        refundNo: refund.refundNo,
        refundAmount: refund.refundAmount,
      }),
    });
  });
  if (eventId == null) return false;
  return true;
}

/**
 * 计算指定退款记录列表中的"已锁定退款总额"（待审批/处理中/成功均占用可退余额）。
 * 纯函数，无副作用，可独立单测。
 */
export function calcLockedRefundAmount(refunds: Array<{ amount: number; status: string }>): number {
  return refunds
    .filter(
      (r) => r.status === 'pending' || r.status === 'processing' || r.status === 'unknown' || r.status === 'success',
    )
    .reduce((s, r) => s + r.amount, 0);
}
