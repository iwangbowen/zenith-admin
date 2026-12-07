import type { QueryOutputOf } from '@zenith/shared/core';
/**
 * 支付中心门面 Service。
 *
 * 业务模块统一入口：createPayment / queryPayment / refund / closePayment。
 * 内部负责：解析渠道配置、解密密钥组装 AdapterContext、订单状态机、事务落库、
 * 回调验签后处理、发支付事件。所有渠道差异封装在适配器内，业务层无感知。
 */
import { and, asc, desc, eq, exists, gte, inArray, isNull, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomUUID } from 'node:crypto';
import { allocateBusinessNumber, attachBusinessNumber } from '../platform/numbering-runtime';
import { db } from '../../db';
import { listRows } from '../../lib/list-query';
import { appWebhookDeliveries, oauth2Clients, paymentChannelConfigs, paymentChannelCredentialVersions, paymentIntents, paymentApps, paymentNotifyLogs, paymentOrders, paymentRefunds, paymentSharingOrders, users, type PaymentChannelConfigRow, type PaymentNotifyLogRow, type PaymentOrderRow, type PaymentRefundRow } from '../../db/schema';
import { config } from '../../config';
import { requireRow } from '../../lib/db-assert';
import { currentUser, currentUserOrNull, hasPermission, setAuditSubjects } from '../../lib/context';
import { requireTenantScopeId, tenantCondition, exactTenantCondition } from '../../lib/tenant';
import { getDataScopeCondition } from '../../lib/data-scope';
import { buildWhere, dateRangeConditions, keywordCondition } from '../../lib/where-helpers';
import { decryptField } from '../../lib/encryption';
import { getSettings } from '../../lib/settings';
import logger from '../../lib/logger';
import { PAYMENT_METHOD_CHANNEL, paymentAttemptGroupSchema, paymentOrderContract, paymentRefundContract, paymentNotifyLogContract, paymentOrderSchema, paymentRefundSchema, paymentNotifyLogSchema } from '@zenith/shared/payment';
import type { CreatePaymentInput, CreatePaymentResponse, CreateRefundInput, PaymentChannel, PaymentNotifyLog, PaymentOrder, PaymentOrderStatus, PaymentRefund } from '@zenith/shared/payment';
import { getAdapter } from '../../lib/payment';
import type { AdapterContext, DecryptedSecrets, NotifyResult } from '../../lib/payment';
import { recordEvent } from './payment-outbox.service';
import { matchFeeRule } from './payment-fee.service';
import { buildPaymentEventPayload } from './payment-events';
import { assertMethodEnabled } from './payment-method.service';
import { recordPaymentException } from './payment-exception.service';
import { assertNoPendingRiskReview, evaluateRisk, recordRiskHit, suspendOrderForReview, type RiskCheckInput } from './payment-risk.service';
import { lockCouponForPayment, releaseCouponForPaymentWithin, type CouponLockResult } from './payment-coupon.service';
import { lockPaymentMemberForActivityWithin } from '../member/member-activity';
import { MEMBER_RENEWAL_BIZ_TYPE, MEMBER_VIP_PURCHASE_BIZ_TYPE, MEMBER_WALLET_RECHARGE_BIZ_TYPE } from '@zenith/shared/member';
import type { MemberVipPaymentTerms } from '../../db/schema/payment';
import { resolveApplicationChannelConfig } from './payment-apps.service';
import { assertPaymentEngineConfig, resolvePaymentChannelConfig } from './payment-channel-config-resolver';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { assertEffectivePaymentOperation } from './payment-capability-evaluator';
import { pickEntity } from '../../lib/entity-map';
import { bindPaymentAttemptRequest, ensurePaymentIntentWithin, findActiveAttempt, findPaymentAttemptRequest, findSuccessfulAttempt, paymentIntentBusinessScope } from './payment-intent.service';
import { postSystemJournalWithin } from './payment-journal.service';
import { formatNullableDateTime } from '../../lib/datetime';

// ─── 工具 ─────────────────────────────────────────────────────────────────────

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : '未知错误';
}

/** 能力评估器用 OPERATION_UNSUPPORTED 标识“渠道没有该操作”，区别于业务失败。 */
function isOperationUnsupported(err: unknown): boolean {
  return err instanceof HTTPException && /OPERATION_UNSUPPORTED/.test(err.message);
}

function resolveNotifyUrl(channel: PaymentChannel, channelConfig: PaymentChannelConfigRow): string {
  const base = channelConfig.notifyUrl || config.payment.notifyBaseUrl || config.publicBaseUrl;
  return `${base.replace(/\/+$/, '')}/api/public/payment/notify/${channel}/${channelConfig.callbackToken}`;
}

/**
 * 校验回调地址为公网 http(s) 绝对地址；下单/退款前调用，缺失时快速报错而非让渠道接口报晦涩错误。
 * 沙箱渠道豁免：模拟实现不产生真实渠道回调，不应因缺少公网地址阻断联调/演示。
 */
function assertNotifyUrl(notifyUrl: string, sandbox: boolean): void {
  if (sandbox) return;
  if (!/^https?:\/\//.test(notifyUrl)) {
    throw new HTTPException(400, {
      message: '未配置有效的支付回调地址（需公网 http(s) 绝对地址）：请在渠道配置填写 notifyUrl，或设置 PAYMENT_NOTIFY_BASE_URL / PUBLIC_BASE_URL 环境变量',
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

async function assertPaymentOperation(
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
    .where(and(
      eq(paymentChannelConfigs.id, order.channelConfigId),
      eq(paymentChannelConfigs.channel, order.channel),
      tenantScope,
    ))
    .limit(1);
  if (!row || row.channelAccountId !== order.channelAccountId) return null;
  if (row.credentialVersion === order.credentialVersion) return row;
  const [version] = await db.select().from(paymentChannelCredentialVersions).where(and(
    eq(paymentChannelCredentialVersions.channelConfigId, row.id),
    eq(paymentChannelCredentialVersions.channelAccountId, order.channelAccountId),
    eq(paymentChannelCredentialVersions.version, order.credentialVersion),
    exactTenantCondition(paymentChannelCredentialVersions.tenantId, order.tenantId),
  )).limit(1);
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

async function getOrderRowByNo(orderNo: string): Promise<PaymentOrderRow> {
  const tc = currentUserOrNull() ? tenantCondition(paymentOrders, currentUser()) : undefined;
  const [row] = await db.select().from(paymentOrders).where(and(eq(paymentOrders.orderNo, orderNo), tc)).limit(1);
  requireRow(row, '支付订单不存在');
  return row;
}

async function buildOrderIdWhere(id: number) {
  const user = currentUser();
  const scope = await getDataScopeCondition({ currentUserId: user.userId, deptColumn: paymentOrders.departmentId, ownerColumn: paymentOrders.createdBy });
  return buildWhere(buildWhere(eq(paymentOrders.id, id), tenantCondition(paymentOrders, user)), scope);
}

async function buildOrderNoWhere(orderNo: string) {
  const user = currentUser();
  const scope = await getDataScopeCondition({ currentUserId: user.userId, deptColumn: paymentOrders.departmentId, ownerColumn: paymentOrders.createdBy });
  return buildWhere(buildWhere(eq(paymentOrders.orderNo, orderNo), tenantCondition(paymentOrders, user)), scope);
}

async function markOrderClosed(order: PaymentOrderRow, options: { replacement?: boolean; cancel?: boolean } = {}): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (options.cancel) {
      await tx.select({ id: paymentIntents.id }).from(paymentIntents).where(and(
        eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId),
      )).for('update');
    }
    const updated = await tx
      .update(paymentOrders)
      .set({ status: 'closed', superseded: options.replacement ?? false, version: sql`${paymentOrders.version} + 1` })
      .where(and(
        eq(paymentOrders.id, order.id),
        eq(paymentOrders.version, order.version),
        inArray(paymentOrders.status, ['pending', 'paying', 'unknown']),
      ))
      .returning();
    if (updated.length === 0) return false;
    if (options.replacement) {
      if (order.memberCouponId != null) await releaseCouponForPaymentWithin(tx, order.memberCouponId, order.orderNo);
      return true;
    }
    const finalOrder = updated[0];
    if (options.cancel) {
      await tx.update(paymentIntents).set({ cancelledAt: new Date() }).where(and(
        eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId),
      ));
    }
    await recordEvent(tx, { type: 'payment.closed', orderNo: finalOrder.orderNo, tenantId: finalOrder.tenantId, payload: buildPaymentEventPayload('payment.closed', finalOrder) });
    return true;
  });
}

async function recomputeOrderRefundState(executor: DbExecutor, orderId: number): Promise<PaymentOrderStatus> {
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

async function markRefundFailed(order: PaymentOrderRow, refund: Pick<PaymentRefundRow, 'id' | 'refundNo' | 'refundAmount'>, message?: string): Promise<void> {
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
      payload: buildPaymentEventPayload('refund.failed', order, { refundId: refund.id, refundNo: refund.refundNo, refundAmount: refund.refundAmount }),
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

// ─── 下单 ─────────────────────────────────────────────────────────────────────

interface InternalCreatePaymentInput extends CreatePaymentInput {
  clientIp?: string;
  tenantId?: number | null;
  idempotencyKey?: string;
  receivableKey?: string;
  memberVipTerms?: MemberVipPaymentTerms;
  /** 服务端构造的同步回跳地址，仅允许与 PAYMENT_CASHIER_BASE_URL 同源。 */
  returnUrl?: string;
  /** 支付立减：使用的会员券 id（须与 couponMemberId 成对传入，由会员侧业务入口组装） */
  memberCouponId?: number;
  /** 券归属会员 id（锁券校验归属，防串用他人券） */
  couponMemberId?: number;
}


function hashPaymentRequest(input: InternalCreatePaymentInput, userId: number | null): string {
  return createHash('sha256').update(JSON.stringify({
    bizType: input.bizType,
    bizId: input.bizId,
    receivableKey: input.receivableKey ?? input.bizId,
    subject: input.subject.trim(),
    body: input.body?.trim() || null,
    amount: input.amount,
    currency: input.currency,
    payMethod: input.payMethod,
    openId: input.openId?.trim() || null,
    userId,
    expireMinutes: input.expireMinutes,
    memberCouponId: input.memberCouponId ?? null,
    couponMemberId: input.couponMemberId ?? null,
    returnUrl: input.returnUrl ?? null,
    ...(input.memberVipTerms ? { memberVipTerms: input.memberVipTerms } : {}),
  })).digest('hex');
}

async function markOrderUnknown(order: PaymentOrderRow, error: unknown): Promise<void> {
  await db.update(paymentOrders).set({
    status: 'unknown',
    errorMessage: `渠道结果待确认：${errMessage(error)}`.slice(0, 500),
    version: sql`${paymentOrders.version} + 1`,
  }).where(and(
    eq(paymentOrders.id, order.id),
    eq(paymentOrders.version, order.version),
    inArray(paymentOrders.status, ['pending', 'paying']),
  ));
}

function assertInternalReturnUrl(returnUrl?: string): void {
  if (!returnUrl) return;
  if (returnUrl.length > 512) throw new HTTPException(400, { message: '支付回跳地址过长' });
  let target: URL;
  let cashierBase: URL;
  try {
    target = new URL(returnUrl);
    cashierBase = new URL(config.payment.cashierBaseUrl);
  } catch {
    throw new HTTPException(400, { message: '支付回跳地址格式不正确' });
  }
  if (target.origin !== cashierBase.origin) {
    throw new HTTPException(400, { message: '支付回跳地址必须与收银台配置同源' });
  }
}


function isMemberPaymentBusiness(bizType: string): boolean {
  return bizType === MEMBER_WALLET_RECHARGE_BIZ_TYPE || bizType === MEMBER_RENEWAL_BIZ_TYPE || bizType === MEMBER_VIP_PURCHASE_BIZ_TYPE;
}

export async function createPayment(input: InternalCreatePaymentInput): Promise<CreatePaymentResponse> {
  assertInternalReturnUrl(input.returnUrl);
  const channel = PAYMENT_METHOD_CHANNEL[input.payMethod];
  if (input.payMethod === 'wechat_jsapi' && !input.openId?.trim()) {
    throw new HTTPException(400, { message: '微信 JSAPI 支付必须提供 OpenID' });
  }
  const user = currentUserOrNull();
  if (input.tenantId === undefined && !user) {
    throw new HTTPException(500, { message: '内部支付下单必须显式提供租户作用域' });
  }
  const tenantId = input.tenantId === undefined ? requireTenantScopeId(user!) : input.tenantId;
  const { appId, channelConfigId } = await resolveApplicationChannelConfig(input.applicationId, channel, tenantId);
  const currency = input.currency ?? 'CNY';
  const scope = { appId, tenantId, currency };
  const channelConfig = await resolvePaymentChannelConfig({ channel, channelConfigId, tenantId });
  await assertPaymentOperation(channelConfig, 'payment.create', input.payMethod, currency);
  assertNotifyUrl(resolveNotifyUrl(channel, channelConfig), channelConfig.sandbox);
  await assertMethodEnabled(input.payMethod, tenantId);
  const userId = input.userId ?? user?.userId ?? null;
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey && idempotencyKey.length > 128) throw new HTTPException(400, { message: '幂等键不能超过 128 字符' });
  const requestHash = hashPaymentRequest(input, userId);
  const intentInput = {
    ...scope,
    kind: 'checkout' as const,
    environment: channelConfig.sandbox ? 'sandbox' as const : 'production' as const,
    bizType: input.bizType,
    bizId: input.bizId,
    receivableKey: input.receivableKey ?? input.bizId,
    amount: input.amount,
  };

  const [intent] = await db.select().from(paymentIntents).where(paymentIntentBusinessScope(intentInput)).limit(1);
  const previousRequest = await findPaymentAttemptRequest(db, scope, idempotencyKey);
  if (previousRequest && (previousRequest.requestHash !== requestHash || !intent)) {
    throw new HTTPException(409, { message: '同一幂等键对应的支付参数不一致' });
  }
  if (intent) {
    if (intent.amount !== input.amount || intent.cancelledAt) throw new HTTPException(409, { message: '应收金额已固定或支付单已取消' });
    if (await findSuccessfulAttempt(db, intent)) throw new HTTPException(409, { message: '该业务应收已支付', cause: { paymentNo: intent.paymentNo } });
    const active = await findActiveAttempt(db, intent);
    if (previousRequest && previousRequest.attemptId !== active?.id) {
      throw new HTTPException(409, { message: '原支付尝试已结束，请使用新的请求标识重新发起' });
    }
    if (active && (active.requestHash !== requestHash || (active.expiredAt && active.expiredAt <= new Date())
      || (active.status === 'paying' && !active.payParams))) {
      if (previousRequest) throw new HTTPException(409, { message: '支付参数已失效，请使用新的请求标识' });
      if (active.memberCouponId !== (input.memberCouponId ?? null)) {
        throw new HTTPException(409, { message: '同一支付单的优惠券不可变更' });
      }
      if (!await closeAttemptSafely(active, { replacement: true })) {
        throw new HTTPException(409, { message: '原渠道尝试已被处理中请求或支付结果更新，请先查单' });
      }
    }
  }

  const riskInput: RiskCheckInput = {
    channel, bizType: input.bizType, bizId: input.bizId, amount: input.amount,
    openId: input.openId ?? null, userId, clientIp: input.clientIp ?? null, tenantId,
  };
  const activeBeforeClaim = intent && await findActiveAttempt(db, intent);
  const riskDecision = activeBeforeClaim ? null : await evaluateRisk(riskInput);
  if (riskDecision?.action === 'block') {
    await recordRiskHit(riskDecision, riskInput);
    throw new HTTPException(400, { message: riskDecision.message });
  }
  const [operator] = user ? await db.select({ departmentId: users.departmentId }).from(users).where(eq(users.id, user.userId)).limit(1) : [];
  const claimed = await db.transaction(async (tx) => {
    const member = isMemberPaymentBusiness(input.bizType)
      ? await lockPaymentMemberForActivityWithin(tx, input.bizId, tenantId, { allowClosing: true })
      : null;
    const lockedIntent = await ensurePaymentIntentWithin(tx, intentInput);
    if (lockedIntent.cancelledAt) throw new HTTPException(409, { message: '支付单已取消' });
    if (await findSuccessfulAttempt(tx, lockedIntent)) throw new HTTPException(409, { message: '该业务应收已支付' });
    await assertNoPendingRiskReview({ ...scope, bizType: input.bizType, bizId: input.bizId }, tx);
    const active = await findActiveAttempt(tx, lockedIntent);
    const existingRequest = await findPaymentAttemptRequest(tx, scope, idempotencyKey);
    if (existingRequest && (existingRequest.attemptId !== active?.id || existingRequest.requestHash !== requestHash)) {
      throw new HTTPException(409, { message: '幂等请求已对应另一次渠道尝试' });
    }
    if (active) {
      if (active.requestHash !== requestHash || (active.expiredAt && active.expiredAt <= new Date())) {
        throw new HTTPException(409, { message: '支付尝试已变化，请刷新后重试' });
      }
      if (active.status === 'paying' && active.payParams) {
        await bindPaymentAttemptRequest(tx, active, idempotencyKey, requestHash);
        return { intent: lockedIntent, attempt: active, replayed: true as const };
      }
      if (active.submittedAt || active.status !== 'pending') {
        throw new HTTPException(409, { message: '正在确认渠道受理结果，请先查单' });
      }
      await bindPaymentAttemptRequest(tx, active, idempotencyKey, requestHash);
      const [claimedAttempt] = await tx.update(paymentOrders).set({
        submittedAt: new Date(), version: sql`${paymentOrders.version} + 1`,
      }).where(and(eq(paymentOrders.id, active.id), exactTenantCondition(paymentOrders.tenantId, tenantId))).returning();
      return { intent: lockedIntent, attempt: requireRow(claimedAttempt, '渠道尝试不存在'), replayed: false as const };
    }

    if (!riskDecision) throw new HTTPException(409, { message: '渠道尝试已变化，请重新提交' });
    if (member?.deactivationRequestedAt) throw new HTTPException(409, { message: '会员正在注销，暂不能发起新支付' });
    const orderNo = await allocateBusinessNumber(tx, {
      scene: 'payment.order', tenantId, allocationKey: `request:${randomUUID()}`, context: { requestHash },
    });
    let coupon: CouponLockResult | null = null;
    if (input.memberCouponId != null) {
      if (input.couponMemberId == null) throw new HTTPException(400, { message: '用券支付缺少会员上下文' });
      coupon = await lockCouponForPayment(input.memberCouponId, input.couponMemberId, input.amount, orderNo, tx);
    }
    const [attempt] = await tx.insert(paymentOrders).values({
      intentId: lockedIntent.id, orderNo, outTradeNo: orderNo, bizType: input.bizType, bizId: input.bizId,
      memberVipTerms: input.memberVipTerms,
      subject: input.subject, body: input.body ?? null, amount: input.amount - (coupon?.discount ?? 0),
      originalAmount: coupon ? input.amount : null, discountAmount: coupon?.discount ?? null, memberCouponId: coupon?.memberCouponId ?? null,
      currency, channel, channelConfigId: channelConfig.id, channelAccountId: channelConfig.channelAccountId,
      credentialVersion: channelConfig.credentialVersion, appId, payMethod: input.payMethod, userId,
      openId: input.openId ?? null, clientIp: input.clientIp ?? null, departmentId: operator?.departmentId ?? null,
      expiredAt: new Date(Date.now() + input.expireMinutes * 60_000), returnUrl: input.returnUrl ?? null,
      tenantId, requestHash, submittedAt: riskDecision.action === 'review' ? null : new Date(),
    }).onConflictDoNothing().returning();
    if (!attempt) throw new HTTPException(409, { message: '渠道尝试发生冲突，请重新查询支付单' });
    await bindPaymentAttemptRequest(tx, attempt, idempotencyKey, requestHash);
    await attachBusinessNumber(tx, { scene: 'payment.order', tenantId, number: orderNo, businessKey: String(attempt.id) });
    const review = riskDecision.action === 'review' ? await suspendOrderForReview(tx, attempt, riskDecision, riskInput) : null;
    return { intent: lockedIntent, attempt, replayed: false as const, review };
  });

  const { attempt, intent: paymentIntent } = claimed;
  const orderNo = attempt.orderNo;
  setAuditSubjects([{ type: 'payment.order', key: String(attempt.id), role: 'primary' }], attempt.tenantId);
  if (claimed.review) throw new HTTPException(400, { message: `交易已触发风控人工审核（审核单 ${claimed.review.reviewNo}），审核通过后请重新发起支付` });
  if (claimed.replayed && attempt.payParams) return { orderNo, paymentNo: paymentIntent.paymentNo, payParams: attempt.payParams };
  const bound = await loadOrderConfig(attempt);
  if (!bound) throw new HTTPException(409, { message: '渠道尝试绑定的商户凭证不可用' });
  try {
    const payParams = await getAdapter(attempt.channel).createPayment(buildAdapterContext(bound), attempt);
    await db.update(paymentOrders).set({
      status: 'paying', payParams, version: sql`${paymentOrders.version} + 1`,
    }).where(and(eq(paymentOrders.id, attempt.id), eq(paymentOrders.version, attempt.version), eq(paymentOrders.status, 'pending')));
    return { orderNo, paymentNo: paymentIntent.paymentNo, payParams };
  } catch (err) {
    await markOrderUnknown(attempt, err);
    throw new HTTPException(502, { message: `支付请求结果待确认，请通过订单号 ${orderNo} 查单` });
  }
}

// ─── 标记支付成功 / 状态同步 ───────────────────────────────────────────────────

export async function markOrderPaid(
  order: PaymentOrderRow,
  info: { channelTradeNo?: string; paidAmount?: number; paidAt?: Date; notifyData?: string },
): Promise<boolean> {
  const paidAmount = info.paidAmount ?? order.amount;
  if (paidAmount !== order.amount) {
    throw new HTTPException(409, { message: `支付金额不一致：订单 ${order.amount} 分，渠道 ${paidAmount} 分` });
  }
  // 原子条件更新 + 领域事件同事务持久化：确保「标记成功 + 可靠发事件」exactly-once；
  // 提交后的公共 ledger worker 会持续领取，进程崩溃也不会漏履约。
  return db.transaction(async (tx) => {
    const [intent] = await tx.select().from(paymentIntents).where(and(
      eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId),
    )).for('update').limit(1);
    requireRow(intent, '支付单不存在');
    const [attempt] = await tx.select().from(paymentOrders).where(and(
      eq(paymentOrders.id, order.id), eq(paymentOrders.intentId, intent.id),
      exactTenantCondition(paymentOrders.tenantId, intent.tenantId),
    )).for('update').limit(1);
    requireRow(attempt, '渠道尝试不存在');
    if (attempt.paidAt) return !attempt.exceptionalPayment;
    const winner = await findSuccessfulAttempt(tx, intent);
    const exceptionalPayment = Boolean(winner || intent.cancelledAt || attempt.status === 'closed' || attempt.status === 'failed');
    const rule = !exceptionalPayment && attempt.feeRuleSnapshot == null
      ? await matchFeeRule(order.channel, order.payMethod, order.tenantId, tx)
      : null;
    const feeRuleSnapshot = order.feeRuleSnapshot ?? (rule ? {
      id: rule.id,
      name: rule.name,
      rateBps: rule.rateBps,
      fixedFee: rule.fixedFee,
      minFee: rule.minFee,
      maxFee: rule.maxFee,
    } : null);
    const updated = await tx
      .update(paymentOrders)
      .set({
        status: 'success',
        exceptionalPayment,
        channelTradeNo: info.channelTradeNo ?? order.channelTradeNo,
        paidAmount,
        paidAt: info.paidAt ?? new Date(),
        notifyData: info.notifyData ?? order.notifyData,
        feeRuleSnapshot,
        errorMessage: null,
        version: sql`${paymentOrders.version} + 1`,
      })
      .where(and(
        eq(paymentOrders.id, order.id),
        eq(paymentOrders.version, attempt.version),
        exactTenantCondition(paymentOrders.tenantId, attempt.tenantId),
      ))
      .returning();
    const finalOrder = requireRow(updated[0], '渠道尝试状态已变化', 409);
    if (exceptionalPayment) {
      const amount = String(paidAmount);
      await postSystemJournalWithin(tx, {
        tenantId: finalOrder.tenantId, appId: finalOrder.appId, currency: finalOrder.currency,
        channelConfigId: finalOrder.channelConfigId, sourceType: 'payment.exception.capture', sourceId: finalOrder.orderNo,
        operatorId: null, description: `迟到或重复收款 ${finalOrder.orderNo}`,
        lines: [
          { accountCode: 'provider_clearing', debitAmount: amount },
          { accountCode: 'suspense', creditAmount: amount },
        ],
      });
      await recordPaymentException({
        type: 'late_payment', orderNo: finalOrder.orderNo, appId: finalOrder.appId, channel: finalOrder.channel,
        channelConfigId: finalOrder.channelConfigId, amount: paidAmount, currency: finalOrder.currency,
        message: winner ? `应收已由 ${winner.orderNo} 支付，额外扣款已挂账` : '渠道终态晚于本地关闭，实际收款已挂账',
        payload: { channelTradeNo: finalOrder.channelTradeNo, paymentNo: intent.paymentNo },
        tenantId: finalOrder.tenantId,
      }, tx);
      return false;
    }
    await recordEvent(tx, { type: 'payment.succeeded', orderNo: finalOrder.orderNo, tenantId: finalOrder.tenantId, payload: buildPaymentEventPayload('payment.succeeded', finalOrder) });
    return true;
  });
}

class ProviderResultMismatchError extends Error {
  constructor(readonly code: string, message: string) {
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

async function assertProviderResultMatchesOrder(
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

async function markOrderFailedAfterQuery(order: PaymentOrderRow, replacement = false): Promise<PaymentOrderRow> {
  const result = await db.transaction(async (tx) => {
    const [failed] = await tx
      .update(paymentOrders)
      .set({ status: 'failed', superseded: replacement, errorMessage: '渠道查单确认支付失败', version: sql`${paymentOrders.version} + 1` })
      .where(and(
        eq(paymentOrders.id, order.id),
        eq(paymentOrders.version, order.version),
        inArray(paymentOrders.status, ['pending', 'paying', 'unknown']),
      ))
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

/** 主动查单并同步本地状态（回调兜底，供查单接口与对账任务复用） */
export async function syncOrderStatus(
  order: PaymentOrderRow,
  resolveConfig: OrderConfigResolver = loadOrderConfig,
  options: { requireResult?: boolean; replacement?: boolean; verifyTerminal?: boolean } = {},
): Promise<PaymentOrderRow> {
  const terminal = order.paidAt || !['pending', 'paying', 'unknown'].includes(order.status);
  if (terminal && !options.verifyTerminal) return order;
  if (!order.submittedAt && order.status === 'pending') return order;
  const config = await resolveConfig(order);
  if (!config) return order;
  assertPaymentEngineConfig(config, { recovery: true });
  await assertPaymentOperation(config, 'payment.query', order.payMethod, order.currency, { recovery: true });
  let res;
  try {
    res = await getAdapter(order.channel).queryPayment(buildAdapterContext(config), order);
  } catch (err) {
    logger.warn('[payment] query failed', { orderNo: order.orderNo, err: errMessage(err) });
    if (options.requireResult) throw new HTTPException(409, { message: '渠道查单结果未知，请稍后重试' });
    return order;
  }
  if (res.status === 'success') {
    await assertProviderResultMatchesOrder(config, order, res, order.amount);
    await markOrderPaid(order, { channelTradeNo: res.channelTradeNo, paidAmount: res.paidAmount, paidAt: res.paidAt });
    return (await db.select().from(paymentOrders).where(eq(paymentOrders.id, order.id)).limit(1))[0] ?? order;
  }
  if (terminal) return order;
  if (res.status === 'closed') {
    await markOrderClosed(order, { replacement: options.replacement });
    return (await db.select().from(paymentOrders).where(eq(paymentOrders.id, order.id)).limit(1))[0] ?? order;
  }
  if (res.status === 'failed') {
    return markOrderFailedAfterQuery(order, options.replacement);
  }
  if (res.status === 'unknown') {
    if (options.requireResult) throw new HTTPException(409, { message: '渠道尚未确认支付结果' });
    return order;
  }
  if (order.status === 'unknown') {
    const [pending] = await db
      .update(paymentOrders)
      .set({ status: 'paying', errorMessage: null, version: sql`${paymentOrders.version} + 1` })
      .where(and(eq(paymentOrders.id, order.id), eq(paymentOrders.version, order.version), eq(paymentOrders.status, 'unknown')))
      .returning();
    return pending ?? order;
  }
  return order;
}

async function closeAttemptSafely(
  order: PaymentOrderRow,
  options: { replacement?: boolean; cancel?: boolean; resolveConfig?: OrderConfigResolver } = {},
): Promise<boolean> {
  if (!order.submittedAt && order.status === 'pending') return markOrderClosed(order, options);
  if (order.status === 'pending' && order.submittedAt && Date.now() - order.submittedAt.getTime() < 60_000) {
    throw new HTTPException(409, { message: '渠道下单处理中，请稍后查单' });
  }
  const resolveConfig = options.resolveConfig ?? loadOrderConfig;
  const synced = await syncOrderStatus(order, resolveConfig, { requireResult: true, replacement: options.replacement });
  if (synced.status === 'closed' || synced.status === 'failed') {
    if (options.cancel) {
      await cancelIdlePaymentIntent(synced);
    }
    return true;
  }
  if (synced.status !== 'pending' && synced.status !== 'paying') return false;
  const bound = await resolveConfig(synced);
  if (!bound) throw new HTTPException(409, { message: '订单绑定的商户配置不可用，无法安全关单' });
  assertPaymentEngineConfig(bound, { recovery: true });
  try {
    await assertPaymentOperation(bound, 'payment.close', synced.payMethod, synced.currency, { recovery: true });
  } catch (err) {
    if (isOperationUnsupported(err) && synced.channel === 'unionpay') {
      // 模拟凭证有明确有效期。真实银联二维码须收到渠道终态，才可换码。
      if (bound.sandbox && synced.expiredAt && synced.expiredAt <= new Date()) return markOrderClosed(synced, options);
      throw new HTTPException(409, { message: '银联支付凭证仍可能被支付，请等渠道确认终态后重试' });
    }
    throw err;
  }
  try {
    await getAdapter(synced.channel).closePayment(buildAdapterContext(bound), synced);
  } catch (err) {
    await markOrderUnknown(synced, err);
    throw new HTTPException(409, { message: '渠道关单结果待确认，请先查单' });
  }
  return markOrderClosed(synced, options);
}

async function cancelIdlePaymentIntent(order: PaymentOrderRow): Promise<void> {
  await db.transaction(async (tx) => {
    const [intent] = await tx.select().from(paymentIntents).where(and(
      eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId),
    )).for('update').limit(1);
    requireRow(intent, '支付单不存在');
    if (await findActiveAttempt(tx, intent) || await findSuccessfulAttempt(tx, intent)) {
      throw new HTTPException(409, { message: '支付单已有新的渠道尝试或已经支付' });
    }
    if (intent.cancelledAt) return;
    await tx.update(paymentIntents).set({ cancelledAt: new Date() }).where(and(
      eq(paymentIntents.id, intent.id), exactTenantCondition(paymentIntents.tenantId, intent.tenantId),
    ));
  });
}

export async function closeExpiredOrderSafely(
  order: PaymentOrderRow,
  resolveConfig: OrderConfigResolver = loadOrderConfig,
): Promise<boolean> {
  return closeAttemptSafely(order, { resolveConfig });
}

export async function queryPayment(orderNo: string, options: { verifyTerminal?: boolean } = {}): Promise<PaymentOrder> {
  const [order] = currentUserOrNull()
    ? await db.select().from(paymentOrders).where(await buildOrderNoWhere(orderNo)).limit(1)
    : [await getOrderRowByNo(orderNo)];
  requireRow(order, '支付订单不存在');
  return mapOrder(await syncOrderStatus(order, loadOrderConfig, { ...options, requireResult: options.verifyTerminal }));
}

export async function closePayment(orderNo: string): Promise<void> {
  const order = await getOrderRowByNo(orderNo);
  if (order.status === 'closed' || order.status === 'failed') return cancelIdlePaymentIntent(order);
  if (!await closeAttemptSafely(order, { cancel: true })) {
    throw new HTTPException(409, { message: '该支付单已支付或渠道结果尚未确认' });
  }
}

// ─── 退款 ─────────────────────────────────────────────────────────────────────

/**
 * 退款成功统一收口（单事务原子化）：
 * 1) 条件更新退款单置 success（幂等 claim，并发下只有一方生效）；
 * 2) 同事务汇总成功退款重算订单状态（退满 → refunded，部分退 → 回到 success）；
 * 3) 同事务写 refund.succeeded Outbox 事件。
 * 渠道受理、异步回调、主动查单三条路径共用，杜绝「退款单已成功但订单状态/事件丢失」的中间态。
 */
async function settleRefundSuccess(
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
    if (patch.channelRefundNo !== undefined && patch.channelRefundNo !== null) setValues.channelRefundNo = patch.channelRefundNo;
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
        tenantId: order.tenantId, appId: order.appId, currency: order.currency,
        channelConfigId: order.channelConfigId, sourceType: 'payment.exception.refund', sourceId: refund.refundNo,
        operatorId: null, description: `待查收款原路退回 ${refund.refundNo}`,
        lines: [
          { accountCode: 'suspense', debitAmount: amount },
          { accountCode: 'provider_clearing', creditAmount: amount },
        ],
      });
      return true;
    }
    return recordEvent(tx, { type: 'refund.succeeded', orderNo: order.orderNo, tenantId: order.tenantId, payload: buildPaymentEventPayload('refund.succeeded', order, { refundId: refund.id, refundNo: refund.refundNo, refundAmount: refund.refundAmount }) });
  });
  if (eventId == null) return false;
  return true;
}

/** 执行渠道退款并落库（审批通过或免审批后调用）。失败时回滚订单状态并抛出。 */
export async function executeChannelRefund(
  order: PaymentOrderRow,
  refundRow: PaymentRefundRow,
  config: PaymentChannelConfigRow,
): Promise<{ refundNo: string; status: string }> {
  assertPaymentEngineConfig(config);
  await assertPaymentOperation(config, 'refund.create', order.payMethod, order.currency, { recovery: true });
  if (!config.sandbox && order.channel === 'wechat') {
    const { approveWechatComplaintBeforeRefund } = await import('./payment-dispute.service');
    try {
      await approveWechatComplaintBeforeRefund(refundRow.refundNo, refundRow.tenantId);
    } catch (err) {
      const message = `微信投诉退款审批待同步：${errMessage(err)}`.slice(0, 500);
      await db.update(paymentRefunds).set({ errorMessage: message }).where(and(
        eq(paymentRefunds.id, refundRow.id), eq(paymentRefunds.status, 'processing'), isNull(paymentRefunds.channelSubmittedAt),
      ));
      return { refundNo: refundRow.refundNo, status: 'processing' };
    }
  }
  try {
    const ctx = buildAdapterContext(config);
    assertNotifyUrl(ctx.notifyUrl, config.sandbox);
    // 先把“已提交渠道”持久化，进程在调用前后崩溃都能区分“未提交”和“结果未知”。
    const [claimed] = await db
      .update(paymentRefunds)
      .set({
        channelSubmittedAt: new Date(),
        submitAttempts: sql`${paymentRefunds.submitAttempts} + 1`,
        unknownSince: null,
      })
      .where(and(eq(paymentRefunds.id, refundRow.id), eq(paymentRefunds.status, 'processing'), isNull(paymentRefunds.channelSubmittedAt)))
      .returning({ id: paymentRefunds.id });
    if (!claimed) {
      const [current] = await db.select({ status: paymentRefunds.status }).from(paymentRefunds).where(eq(paymentRefunds.id, refundRow.id)).limit(1);
      return { refundNo: refundRow.refundNo, status: current?.status ?? 'unknown' };
    }
    const res = await getAdapter(order.channel).refund(ctx, order, refundRow);

    if (res.status === 'success') {
      // 单事务收口：退款单置 success + 订单状态流转 + refund.succeeded 事件原子持久化
      await settleRefundSuccess(order, refundRow, { channelRefundNo: res.channelRefundNo ?? null });
    } else if (res.status === 'failed') {
      await db.update(paymentRefunds).set({ channelRefundNo: res.channelRefundNo ?? null }).where(eq(paymentRefunds.id, refundRow.id));
      await markRefundFailed(order, refundRow, '渠道退款失败');
    } else {
      await db
        .update(paymentRefunds)
        .set({ status: res.status, channelRefundNo: res.channelRefundNo ?? null, refundedAt: null, version: sql`${paymentRefunds.version} + 1` })
        .where(and(eq(paymentRefunds.id, refundRow.id), inArray(paymentRefunds.status, ['pending', 'processing'])));
    }
    return { refundNo: refundRow.refundNo, status: res.status };
  } catch (err) {
    const [unknownRefund] = await db
      .update(paymentRefunds)
      .set({
        status: 'unknown',
        unknownSince: new Date(),
        errorMessage: `渠道结果待确认：${errMessage(err)}`.slice(0, 500),
        version: sql`${paymentRefunds.version} + 1`,
      })
      .where(and(
        eq(paymentRefunds.id, refundRow.id),
        eq(paymentRefunds.version, refundRow.version),
        inArray(paymentRefunds.status, ['pending', 'processing']),
      ))
      .returning({ status: paymentRefunds.status });
    if (unknownRefund) return { refundNo: refundRow.refundNo, status: unknownRefund.status };
    const [latest] = await db
      .select({ status: paymentRefunds.status })
      .from(paymentRefunds)
      .where(eq(paymentRefunds.id, refundRow.id))
      .limit(1);
    return { refundNo: refundRow.refundNo, status: latest?.status ?? 'unknown' };
  }
}

/** 退款审批金额阈值（分）；≥阈值需审批，0=不审批。来源：运行时设置 payment.refundApprovalThreshold，按订单所属租户解析（未覆盖继承平台）。 */
async function refundApprovalThreshold(tenantId: number | null): Promise<number> {
  const v = (await getSettings('payment', { tenantId })).refundApprovalThreshold;
  return Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

function hashRefundRequest(input: CreateRefundInput): string {
  return createHash('sha256').update(JSON.stringify({
    orderNo: input.orderNo,
    refundAmount: input.refundAmount,
    reason: input.reason?.trim() || null,
  })).digest('hex');
}

async function findIdempotentRefund(order: PaymentOrderRow, idempotencyKey: string): Promise<PaymentRefundRow | null> {
  const exactTenant = exactTenantCondition(paymentRefunds.tenantId, order.tenantId);
  const [row] = await db
    .select()
    .from(paymentRefunds)
    .where(and(
      eq(paymentRefunds.orderId, order.id),
      eq(paymentRefunds.idempotencyKey, idempotencyKey),
      exactTenant,
    ))
    .limit(1);
  return row ?? null;
}

export async function refund(input: CreateRefundInput & {
  idempotencyKey: string;
  operatorId?: number;
  /** Internal domain linkage, committed with the refund before calling the payment provider. */
  onPersisted?: (tx: DbTransaction, row: PaymentRefundRow) => Promise<void>;
}): Promise<{ refundNo: string; status: string }> {
  const order = await getOrderRowByNo(input.orderNo);
  setAuditSubjects([{ type: 'payment.order', key: String(order.id), role: 'primary' }], order.tenantId);
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey) throw new HTTPException(400, { message: '退款请求必须提供 Idempotency-Key' });
  const requestHash = hashRefundRequest(input);
  const existingIdempotent = await findIdempotentRefund(order, idempotencyKey);
  if (existingIdempotent) {
    auditRefundSubjects(existingIdempotent);
    if (existingIdempotent.requestHash !== requestHash) {
      throw new HTTPException(409, { message: '同一 Idempotency-Key 不可用于不同退款请求' });
    }
    if (input.onPersisted) await db.transaction((tx) => input.onPersisted!(tx, existingIdempotent));
    return { refundNo: existingIdempotent.refundNo, status: existingIdempotent.status };
  }

  if (order.status !== 'success' && order.status !== 'refunding') {
    throw new HTTPException(400, { message: '订单未支付成功，无法退款' });
  }
  const config = await loadOrderConfig(order);
  if (!config) throw new HTTPException(400, { message: '支付渠道配置不存在，无法退款' });
  const activeSharingCount = await db.$count(
    paymentSharingOrders,
    and(
      eq(paymentSharingOrders.orderNo, order.orderNo),
      inArray(paymentSharingOrders.status, ['processing', 'success']),
      exactTenantCondition(paymentSharingOrders.tenantId, order.tenantId),
    ),
  );
  if (activeSharingCount > 0) {
    throw new HTTPException(409, { message: '订单存在已受理分账，请先完成分账回退后再退款' });
  }

  // Reject deterministic configuration/capability failures before creating a
  // refund row. Otherwise the row would reserve the order's refundable amount
  // and leave the order in `refunding` even though no provider call occurred.
  assertPaymentEngineConfig(config);
  await assertPaymentOperation(config, 'refund.create', order.payMethod, order.currency, { recovery: true });
  assertNotifyUrl(buildAdapterContext(config).notifyUrl, config.sandbox);

  const operatorId = input.operatorId ?? currentUserOrNull()?.userId ?? null;
  const threshold = await refundApprovalThreshold(order.tenantId ?? null);
  const needApproval = threshold > 0 && input.refundAmount >= threshold;

  // ── 原子校验 + 插入（事务内 SELECT FOR UPDATE 防并发超退） ──────────────────
  const refundResult = await db.transaction(async (tx) => {
    if (isMemberPaymentBusiness(order.bizType)) {
      await lockPaymentMemberForActivityWithin(tx, order.bizId, order.tenantId, { allowClosing: true });
    }
    await tx.execute(sql`SELECT id FROM payment_orders WHERE id = ${order.id} FOR UPDATE`);
    const exactTenant = exactTenantCondition(paymentRefunds.tenantId, order.tenantId);
    const [raced] = await tx
      .select()
      .from(paymentRefunds)
      .where(and(
        eq(paymentRefunds.orderId, order.id),
        eq(paymentRefunds.idempotencyKey, idempotencyKey),
        exactTenant,
      ))
      .limit(1);
    if (raced) {
      if (raced.requestHash !== requestHash) {
        throw new HTTPException(409, { message: '同一 Idempotency-Key 不可用于不同退款请求' });
      }
      await input.onPersisted?.(tx, raced);
      return { row: raced, reused: true };
    }
    const existing = await tx
      .select({ amount: paymentRefunds.refundAmount, status: paymentRefunds.status })
      .from(paymentRefunds)
      .where(eq(paymentRefunds.orderId, order.id));
    const lockedTotal = calcLockedRefundAmount(existing);
    if (lockedTotal + input.refundAmount > order.amount) {
      throw new HTTPException(400, { message: `退款金额超过可退余额（剩余 ${order.amount - lockedTotal} 分）` });
    }
    const refundNo = await allocateBusinessNumber(tx, {
      scene: 'payment.refund', tenantId: order.tenantId,
      allocationKey: `order:${order.id}:request:${idempotencyKey}`, context: { requestHash },
    });
    const [row] = await tx
      .insert(paymentRefunds)
      .values({
        refundNo,
        outRefundNo: refundNo,
        orderNo: order.orderNo,
        orderId: order.id,
        channelAccountId: order.channelAccountId,
        credentialVersion: config.credentialVersion,
        channel: order.channel,
        refundAmount: input.refundAmount,
        totalAmount: order.amount,
        reason: input.reason ?? null,
        status: needApproval ? 'pending' : 'processing',
        approvalStatus: needApproval ? 'pending' : 'none',
        appliedById: operatorId,
        operatorId,
        idempotencyKey,
        requestHash,
        tenantId: order.tenantId,
      })
      .returning();
    await attachBusinessNumber(tx, { scene: 'payment.refund', tenantId: order.tenantId, number: refundNo, businessKey: String(row.id) });
    // 退款申请一经落库即占用可退额度，订单状态统一由全部退款操作重算。
    await recomputeOrderRefundState(tx, order.id);
    await input.onPersisted?.(tx, row);
    return { row, reused: false };
  });

  const refundRow = refundResult.row;
  auditRefundSubjects(refundRow);
  if (refundResult.reused) return { refundNo: refundRow.refundNo, status: refundRow.status };

  if (needApproval) return { refundNo: refundRow.refundNo, status: 'pending' };
  return executeChannelRefund(order, refundRow, config);
}

function auditRefundSubjects(row: Pick<PaymentRefundRow, 'id' | 'orderId' | 'tenantId'>): void {
  setAuditSubjects([
    { type: 'payment.refund', key: String(row.id), role: 'primary' },
    { type: 'payment.order', key: String(row.orderId), role: 'related' },
  ], row.tenantId);
}

/** 审批 / 驳回共用的前置：租户可见的待审批退款单 + 原订单 */
async function loadPendingRefundForApproval(id: number) {
  const user = currentUser();
  const [refundRow] = await db.select().from(paymentRefunds)
    .where(buildWhere(eq(paymentRefunds.id, id), tenantCondition(paymentRefunds, user))).limit(1);
  requireRow(refundRow, '退款记录不存在');
  auditRefundSubjects(refundRow);
  if (refundRow.approvalStatus !== 'pending') throw new HTTPException(400, { message: '该退款单无需审批或已处理' });
  const [order] = await db.select().from(paymentOrders).where(eq(paymentOrders.orderNo, refundRow.orderNo)).limit(1);
  requireRow(order, '原支付订单不存在');
  return { user, refundRow, order };
}

/** 审批通过待审批退款单并执行渠道退款。 */
export async function approveRefund(id: number, remark?: string): Promise<{ refundNo: string; status: string }> {
  const { user, refundRow, order } = await loadPendingRefundForApproval(id);
  const applicantId = refundRow.appliedById ?? refundRow.operatorId;
  if (applicantId != null && applicantId === user.userId) {
    throw new HTTPException(403, { message: '退款申请人与审批人必须为不同用户' });
  }
  const config = await loadOrderConfig(order);
  if (!config) throw new HTTPException(400, { message: '支付渠道配置不存在，无法退款' });

  const [maybeApproved] = await db
    .update(paymentRefunds)
    .set({
      approvalStatus: 'approved',
      status: 'processing',
      approverId: user.userId,
      approvedAt: new Date(),
      approvalRemark: remark ?? null,
      version: sql`${paymentRefunds.version} + 1`,
    })
    .where(and(eq(paymentRefunds.id, id), eq(paymentRefunds.version, refundRow.version), eq(paymentRefunds.approvalStatus, 'pending')))
    .returning();
  const approved = requireRow(maybeApproved, '退款审批状态已变化，请刷新后重试', 409);
  await db
    .update(paymentOrders)
    .set({ status: 'refunding', version: sql`${paymentOrders.version} + 1` })
    .where(and(eq(paymentOrders.id, order.id), eq(paymentOrders.status, 'success')));
  return executeChannelRefund(order, approved, config);
}

/** 驳回待审批退款单（退款单置失败，订单不变）。 */
export async function rejectRefund(id: number, remark: string): Promise<void> {
  const { user, refundRow, order } = await loadPendingRefundForApproval(id);
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM payment_orders WHERE id = ${order.id} FOR UPDATE`);
    const updated = await tx
      .update(paymentRefunds)
      .set({ approvalStatus: 'rejected', approverId: user.userId, approvedAt: new Date(), approvalRemark: remark, status: 'failed', errorMessage: '退款审批被驳回', version: sql`${paymentRefunds.version} + 1` })
      .where(and(eq(paymentRefunds.id, id), eq(paymentRefunds.version, refundRow.version), eq(paymentRefunds.approvalStatus, 'pending')))
      .returning({ id: paymentRefunds.id });
    if (updated.length === 0) return null;
    await recomputeOrderRefundState(tx, order.id);
    if (order.exceptionalPayment) return;
    return recordEvent(tx, {
      type: 'refund.failed',
      orderNo: order.orderNo,
      tenantId: order.tenantId,
      payload: buildPaymentEventPayload('refund.failed', order, { refundId: refundRow.id, refundNo: refundRow.refundNo, refundAmount: refundRow.refundAmount }),
    });
  });
}

// ─── 异步回调处理 ───────────────────────────────────────────────────────────────

function serializeHeaders(headers: Headers): string {
  const obj: Record<string, string> = {};
  headers.forEach((value, key) => {
    obj[key] = value;
  });
  return JSON.stringify(obj);
}

async function applyNotify(
  configRow: PaymentChannelConfigRow,
  result: NotifyResult,
): Promise<{ orderNo: string; appId: number | null; outcome?: 'late_payment' }> {
  if (result.scene === 'refund') {
    if (!result.outRefundNo) throw new ProviderResultMismatchError('REFUND_NO_MISSING', '退款回调缺少商户退款单号');
    const [refundRow] = await db.select().from(paymentRefunds).where(eq(paymentRefunds.outRefundNo, result.outRefundNo)).limit(1);
    if (!refundRow) throw new ProviderResultMismatchError('REFUND_NOT_FOUND', '退款回调未匹配到本地退款单');
    const order = refundRow.orderId
      ? (await db.select().from(paymentOrders).where(and(
        eq(paymentOrders.id, refundRow.orderId),
        eq(paymentOrders.channelConfigId, configRow.id),
      )).limit(1))[0]
      : undefined;
    if (!order) throw new ProviderResultMismatchError('ORDER_NOT_FOUND', '退款回调未匹配到绑定该商户配置的订单');
    await assertProviderResultMatchesOrder(
      configRow,
      order,
      { ...result, currency: result.currency ?? order.currency },
      result.tradeStatus === 'refunded' ? refundRow.refundAmount : undefined,
    );
    if (result.tradeStatus === 'refunded') {
      await settleRefundSuccess(order, refundRow, {
        channelRefundNo: result.channelRefundNo ?? refundRow.channelRefundNo,
        refundedAt: result.paidAt ?? new Date(),
        notifyData: result.raw ? JSON.stringify(result.raw).slice(0, 8000) : null,
      });
    } else if (result.tradeStatus === 'failed') {
      await markRefundFailed(order, refundRow, '渠道退款回调确认失败');
    }
    return { orderNo: order.orderNo, appId: order.appId ?? null };
  }

  if (!result.outTradeNo) throw new ProviderResultMismatchError('ORDER_NO_MISSING', '支付回调缺少商户订单号');
  const [order] = await db
    .select()
    .from(paymentOrders)
    .where(and(
      eq(paymentOrders.outTradeNo, result.outTradeNo),
      eq(paymentOrders.channel, configRow.channel),
      eq(paymentOrders.channelConfigId, configRow.id),
    ))
    .limit(1);
  if (!order) throw new ProviderResultMismatchError('ORDER_NOT_FOUND', '支付回调未匹配到绑定该商户配置的订单');
  await assertProviderResultMatchesOrder(
    configRow,
    order,
    result,
    result.tradeStatus === 'success' ? order.amount : undefined,
  );
  if (result.tradeStatus === 'success') {
    const paid = await markOrderPaid(order, {
      channelTradeNo: result.channelTradeNo,
      paidAmount: result.paidAmount,
      paidAt: result.paidAt,
      notifyData: result.raw ? JSON.stringify(result.raw).slice(0, 8000) : undefined,
    });
    if (!paid) return { orderNo: order.orderNo, appId: order.appId ?? null, outcome: 'late_payment' };
  } else if (result.tradeStatus === 'closed') {
    await markOrderClosed(order);
  } else if (result.tradeStatus === 'failed') {
    await markOrderFailedAfterQuery(order);
  }
  return { orderNo: order.orderNo, appId: order.appId ?? null };
}

/** 业务处理失败时的渠道失败应答：渠道将按各自重试策略再次通知（与验签失败的安全拒绝区分开）。 */
function buildFailureAck(channel: PaymentChannel): NotifyResult['ack'] {
  if (channel === 'wechat') {
    return { body: JSON.stringify({ code: 'FAIL', message: '业务处理失败，请重试' }), contentType: 'application/json', status: 500 };
  }
  return { body: 'failure', contentType: 'text/plain', status: 200 };
}

/** 处理渠道异步回调：callbackToken 精确绑定单一配置，验签与业务校验后再推进订单状态。 */
export async function handleNotify(
  channel: PaymentChannel,
  callbackToken: string,
  rawBody: string,
  headers: Headers,
  ip: string,
): Promise<{ ack: NotifyResult['ack'] }> {
  const [configRow] = await db
    .select()
    .from(paymentChannelConfigs)
    .where(and(
      eq(paymentChannelConfigs.channel, channel),
      eq(paymentChannelConfigs.callbackToken, callbackToken),
    ))
    .limit(1);
  if (!configRow) {
    return { ack: { body: 'failure', contentType: 'text/plain', status: 401 } };
  }
  try {
    assertPaymentEngineConfig(configRow, { recovery: true });
  } catch (err) {
    logger.warn('[payment] callback rejected by engine mode', { channel, configId: configRow.id, err: errMessage(err) });
    return { ack: buildFailureAck(channel) };
  }

  const result = await getAdapter(channel).verifyNotify(buildAdapterContext(configRow), rawBody, headers);

  const [insertedLog] = await db.insert(paymentNotifyLogs).values({
    channel,
    channelConfigId: configRow.id,
    providerEventId: result.providerEventId ?? null,
    scene: result.scene,
    orderNo: result.outTradeNo ?? result.outRefundNo ?? null,
    rawBody: rawBody.slice(0, 8000),
    headers: serializeHeaders(headers).slice(0, 2000),
    signatureValid: result.valid,
    merchantId: result.merchantId ?? null,
    providerAppId: result.providerAppId ?? null,
    paidAmount: result.paidAmount ?? null,
    currency: result.currency ?? null,
    result: result.valid ? `verified:${result.tradeStatus}` : 'invalid_sign',
    message: result.message ?? null,
    ip,
    tenantId: configRow.tenantId ?? null,
  }).onConflictDoNothing().returning({ id: paymentNotifyLogs.id });

  let notifyLogId = insertedLog?.id ?? null;
  if (notifyLogId == null && result.providerEventId) {
    const [existingLog] = await db
      .select({ id: paymentNotifyLogs.id })
      .from(paymentNotifyLogs)
      .where(and(
        eq(paymentNotifyLogs.channelConfigId, configRow.id),
        eq(paymentNotifyLogs.providerEventId, result.providerEventId),
      ))
      .limit(1);
    notifyLogId = existingLog?.id ?? null;
  }

  if (!result.valid) return { ack: result.ack };
  try {
    const applied = await applyNotify(configRow, result);
    if (notifyLogId != null) {
      await db
        .update(paymentNotifyLogs)
        .set({
          orderNo: applied.orderNo,
          appId: applied.appId,
          result: applied.outcome === 'late_payment' ? 'late_payment' : `processed:${result.tradeStatus}`,
        })
        .where(eq(paymentNotifyLogs.id, notifyLogId));
    }
  } catch (err) {
    if (err instanceof ProviderResultMismatchError) {
      if (notifyLogId != null) {
        await db
          .update(paymentNotifyLogs)
          .set({ result: `rejected:${err.code}`, message: err.message.slice(0, 500) })
          .where(eq(paymentNotifyLogs.id, notifyLogId));
      }
      logger.warn('[payment] provider callback rejected', { channel, configId: configRow.id, code: err.code, err: err.message });
      return { ack: result.ack };
    }
    // 验签已通过但本地落库失败：返回失败 ACK 让渠道重发通知（幂等保护已就位），避免静默吞错后只能依赖查单兜底
    logger.error('[payment] apply notify failed', { channel, err: errMessage(err) });
    if (notifyLogId != null) {
      await db
        .update(paymentNotifyLogs)
        .set({ result: 'processing_failed', message: errMessage(err).slice(0, 500) })
        .where(eq(paymentNotifyLogs.id, notifyLogId));
    }
    return { ack: buildFailureAck(channel) };
  }
  return { ack: result.ack };
}

// ─── 后台查询接口 ───────────────────────────────────────────────────────────────

export type ListOrdersQuery = QueryOutputOf<typeof paymentOrderContract.orders>;
export type PaymentOrderListFilter = Omit<ListOrdersQuery, 'page' | 'pageSize'>;

export async function buildOrdersWhere(q: PaymentOrderListFilter, executor: DbExecutor = db) {
  const user = currentUser();
  const tc = tenantCondition(paymentOrders, user);
  const scope = await getDataScopeCondition({ currentUserId: user.userId, deptColumn: paymentOrders.departmentId, ownerColumn: paymentOrders.createdBy, executor });
  const paymentNo = paymentAttemptGroupSchema.shape.paymentNo.safeParse(q.keyword?.trim());
  const keyword = q.keyword ? or(
    keywordCondition(q.keyword, [paymentOrders.orderNo, paymentOrders.outTradeNo, paymentOrders.subject, paymentOrders.bizId, paymentOrders.channelTradeNo]),
    paymentNo.success ? exists(executor.select({ id: paymentIntents.id }).from(paymentIntents).where(and(
      eq(paymentIntents.id, paymentOrders.intentId), eq(paymentIntents.paymentNo, paymentNo.data),
    ))) : undefined,
  ) : undefined;
  return buildWhere(
    keyword,
    q.status ? eq(paymentOrders.status, q.status) : undefined,
    q.channel ? eq(paymentOrders.channel, q.channel) : undefined,
    q.payMethod ? eq(paymentOrders.payMethod, q.payMethod) : undefined,
    q.bizType ? eq(paymentOrders.bizType, q.bizType) : undefined,
    q.minAmount != null ? gte(paymentOrders.amount, q.minAmount) : undefined,
    q.maxAmount != null ? lte(paymentOrders.amount, q.maxAmount) : undefined,
    ...dateRangeConditions(paymentOrders.createdAt, q.startTime, q.endTime),
    tc,
    scope,
  );
}

export async function listOrders(q: ListOrdersQuery) {
  const { page, pageSize } = q;
  const finalWhere = await buildOrdersWhere(q);
  const direction = q.sortOrder === 'asc' ? asc : desc;
  const orderBy = [desc(paymentOrders.id)];
  if (q.sortBy) orderBy.unshift(sql`${direction(paymentOrders[q.sortBy])} nulls last`);
  return listRows({
    page,
    pageSize,
    table: paymentOrders,
    where: finalWhere,
    orderBy,
    map: mapOrder,
  });
}

export async function getOrderDetail(id: number): Promise<PaymentOrder> {
  const [row] = await db.select().from(paymentOrders).where(await buildOrderIdWhere(id)).limit(1);
  requireRow(row, '支付订单不存在');
  return mapOrder(row);
}

export async function getOrderAttempts(id: number) {
  const scope = await buildOrderIdWhere(id);
  const [maybeOrder] = await db.select().from(paymentOrders).where(scope).limit(1);
  const order = requireRow(maybeOrder, '支付订单不存在');
  const [intent] = await db.select().from(paymentIntents).where(and(
    eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId),
  )).limit(1);
  requireRow(intent, '应收支付单不存在');
  const filters = await buildOrdersWhere({});
  const attempts = await db.select().from(paymentOrders).where(buildWhere(
    eq(paymentOrders.intentId, intent.id), exactTenantCondition(paymentOrders.tenantId, intent.tenantId), filters,
  )).orderBy(desc(paymentOrders.id));
  return paymentAttemptGroupSchema.parse({
    paymentNo: intent.paymentNo, cancelledAt: formatNullableDateTime(intent.cancelledAt), attempts: attempts.map(mapOrder),
  });
}

export async function getOrderWebhookDeliveries(id: number) {
  if (!await hasPermission('payment:order:list')) throw new HTTPException(403, { message: '缺少读取支付订单权限' });
  const where = await buildOrderIdWhere(id);
  const [scope] = await db.select({ paymentNo: paymentIntents.paymentNo, clientId: oauth2Clients.clientId,
    tenantId: paymentOrders.tenantId }).from(paymentOrders)
    .innerJoin(paymentIntents, eq(paymentIntents.id, paymentOrders.intentId))
    .innerJoin(paymentApps, eq(paymentApps.id, paymentOrders.appId))
    .innerJoin(oauth2Clients, eq(oauth2Clients.id, paymentApps.openClientId))
    .where(where).limit(1);
  requireRow(scope, '支付订单不存在');
  const rows = await db.select({ id: appWebhookDeliveries.id, eventType: appWebhookDeliveries.eventType,
    status: appWebhookDeliveries.status, attempt: appWebhookDeliveries.attempt,
    responseStatus: appWebhookDeliveries.responseStatus, finishedAt: appWebhookDeliveries.finishedAt,
  }).from(appWebhookDeliveries).where(and(
    eq(appWebhookDeliveries.clientId, scope.clientId), exactTenantCondition(appWebhookDeliveries.tenantId, scope.tenantId),
    sql`coalesce(${appWebhookDeliveries.payload}->'data'->>'paymentNo', ${appWebhookDeliveries.payload}->>'paymentNo') = ${scope.paymentNo}`,
  )).orderBy(desc(appWebhookDeliveries.id)).limit(50);
  return rows.map(row => ({ ...row, finishedAt: formatNullableDateTime(row.finishedAt) }));
}

export async function getOrderDetailByNo(orderNo: string): Promise<PaymentOrder> {
  const [row] = await db.select().from(paymentOrders).where(await buildOrderNoWhere(orderNo)).limit(1);
  requireRow(row, '支付订单不存在');
  return mapOrder(row);
}

export async function refreshOrderById(id: number): Promise<PaymentOrder> {
  const [row] = await db.select().from(paymentOrders).where(await buildOrderIdWhere(id)).limit(1);
  requireRow(row, '支付订单不存在');
  setAuditSubjects([{ type: 'payment.order', key: String(row.id), role: 'primary' }], row.tenantId);
  return mapOrder(await syncOrderStatus(row));
}

export async function closeOrderById(id: number): Promise<void> {
  const [row] = await db.select({ id: paymentOrders.id, orderNo: paymentOrders.orderNo, tenantId: paymentOrders.tenantId }).from(paymentOrders).where(await buildOrderIdWhere(id)).limit(1);
  requireRow(row, '支付订单不存在');
  setAuditSubjects([{ type: 'payment.order', key: String(row.id), role: 'primary' }], row.tenantId);
  await closePayment(row.orderNo);
}

export async function listOrderRefunds(orderId: number): Promise<PaymentRefund[]> {
  const [order] = await db.select({ id: paymentOrders.id }).from(paymentOrders).where(await buildOrderIdWhere(orderId)).limit(1);
  requireRow(order, '支付订单不存在');
  const rows = await db
    .select()
    .from(paymentRefunds)
    .where(and(eq(paymentRefunds.orderId, order.id), tenantCondition(paymentRefunds, currentUser())))
    .orderBy(desc(paymentRefunds.id));
  return rows.map(mapRefund);
}

export type ListRefundsQuery = QueryOutputOf<typeof paymentRefundContract.refunds>;
export type PaymentRefundListFilter = Omit<ListRefundsQuery, 'page' | 'pageSize'>;

export function buildRefundsWhere(q: PaymentRefundListFilter) {
  return buildWhere(
    keywordCondition(q.keyword, [paymentRefunds.refundNo, paymentRefunds.orderNo]),
    q.status ? eq(paymentRefunds.status, q.status) : undefined,
    q.approvalStatus ? eq(paymentRefunds.approvalStatus, q.approvalStatus) : undefined,
    q.channel ? eq(paymentRefunds.channel, q.channel) : undefined,
    ...dateRangeConditions(paymentRefunds.createdAt, q.startTime, q.endTime),
    tenantCondition(paymentRefunds, currentUser()),
  );
}

export async function listRefunds(q: ListRefundsQuery) {
  const { page, pageSize } = q;
  const finalWhere = buildRefundsWhere(q);
  const direction = q.sortOrder === 'asc' ? asc : desc;
  const orderBy = [desc(paymentRefunds.id)];
  if (q.sortBy) orderBy.unshift(sql`${direction(paymentRefunds[q.sortBy])} nulls last`);
  return listRows({
    page,
    pageSize,
    table: paymentRefunds,
    where: finalWhere,
    orderBy,
    map: mapRefund,
  });
}

export async function getRefundDetail(id: number): Promise<PaymentRefund> {
  const tc = tenantCondition(paymentRefunds, currentUser());
  const [row] = await db.select().from(paymentRefunds).where(and(eq(paymentRefunds.id, id), tc)).limit(1);
  requireRow(row, '退款记录不存在');
  return mapRefund(row);
}

/** 已持久化退款单的查单收敛入口，供人工查询与后台 unknown 扫描复用。 */
export async function syncRefundStatus(
  refundRow: PaymentRefundRow,
  order: PaymentOrderRow,
  config: PaymentChannelConfigRow,
): Promise<PaymentRefundRow> {
  if (refundRow.status === 'success' || refundRow.status === 'failed' || !refundRow.channelSubmittedAt) return refundRow;
  assertPaymentEngineConfig(config, { recovery: true });
  await assertPaymentOperation(config, 'refund.query', order.payMethod, order.currency, { recovery: true });
  await db.update(paymentRefunds).set({ lastQueryAt: new Date() }).where(eq(paymentRefunds.id, refundRow.id));
  const res = await getAdapter(refundRow.channel).queryRefund(buildAdapterContext(config), refundRow, order);

  if (res.status === 'success') {
    // 单事务收口：退款单置 success + 订单状态流转 + refund.succeeded 事件原子持久化
    await settleRefundSuccess(order, refundRow, { channelRefundNo: res.channelRefundNo ?? refundRow.channelRefundNo, refundedAt: res.refundedAt ?? new Date() });
  } else if (res.status === 'failed') {
    await markRefundFailed(order, refundRow, '渠道退款查单失败');
  } else {
    await db
      .update(paymentRefunds)
      .set({
        status: 'processing',
        channelRefundNo: res.channelRefundNo ?? refundRow.channelRefundNo,
        errorMessage: null,
        version: sql`${paymentRefunds.version} + 1`,
      })
      .where(and(
        eq(paymentRefunds.id, refundRow.id),
        eq(paymentRefunds.version, refundRow.version),
        inArray(paymentRefunds.status, ['pending', 'processing', 'unknown']),
      ));
  }

  const [latest] = await db.select().from(paymentRefunds).where(eq(paymentRefunds.id, refundRow.id)).limit(1);
  return latest ?? refundRow;
}

/**
 * 恢复“已落库但从未提交渠道”的退款。
 *
 * 退款单创建后、渠道调用前进程崩溃会留下 processing + channelSubmittedAt IS NULL。
 * 这里用渠道幂等键 outRefundNo 重提；已提交过的退款不会进入本查询，避免重复退款。
 */
export async function retryUnsubmittedRefunds(): Promise<{ scanned: number; submitted: number }> {
  const cutoff = new Date(Date.now() - 2 * 60_000);
  const rows = await db
    .select()
    .from(paymentRefunds)
    .where(and(
      eq(paymentRefunds.status, 'processing'),
      isNull(paymentRefunds.channelSubmittedAt),
      inArray(paymentRefunds.approvalStatus, ['none', 'approved']),
      lt(paymentRefunds.createdAt, cutoff),
    ))
    .orderBy(paymentRefunds.id)
    .limit(100);
  let submitted = 0;
  for (const refundRow of rows) {
    const [order] = await db.select().from(paymentOrders).where(eq(paymentOrders.id, refundRow.orderId)).limit(1);
    if (!order || (order.status !== 'success' && order.status !== 'refunding')) continue;
    const config = await loadOrderConfig(order);
    if (!config) continue;
    try {
      await executeChannelRefund(order, refundRow, config);
      submitted += 1;
    } catch (err) {
      logger.warn('[payment] retry unsubmitted refund failed', { refundNo: refundRow.refundNo, err: errMessage(err) });
    }
  }
  return { scanned: rows.length, submitted };
}

/** 主动向渠道查询退款状态并同步本地（供后台「退款查单」）。 */
export async function refreshRefundById(id: number): Promise<PaymentRefund> {
  const tc = tenantCondition(paymentRefunds, currentUser());
  const [refundRow] = await db.select().from(paymentRefunds).where(and(eq(paymentRefunds.id, id), tc)).limit(1);
  requireRow(refundRow, '退款记录不存在');
  auditRefundSubjects(refundRow);
  if (refundRow.status === 'success' || refundRow.status === 'failed') return mapRefund(refundRow);

  const exactTenant = exactTenantCondition(paymentOrders.tenantId, refundRow.tenantId);
  const [order] = await db
    .select()
    .from(paymentOrders)
    .where(and(eq(paymentOrders.orderNo, refundRow.orderNo), exactTenant))
    .limit(1);
  requireRow(order, '原支付订单不存在');
  const config = await loadOrderConfig(order);
  if (!config) throw new HTTPException(400, { message: '支付渠道配置不存在，无法查单' });
  try {
    return mapRefund(await syncRefundStatus(refundRow, order, config));
  } catch (err) {
    logger.warn('[payment] query refund failed', { refundNo: refundRow.refundNo, err: errMessage(err) });
    throw new HTTPException(502, { message: `退款查单失败：${errMessage(err)}` });
  }
}

export async function listNotifyLogs(q: QueryOutputOf<typeof paymentNotifyLogContract.logs>) {
  const { page, pageSize } = q;
  const finalWhere = buildWhere(
    keywordCondition(q.keyword, [paymentNotifyLogs.orderNo]),
    q.channel ? eq(paymentNotifyLogs.channel, q.channel) : undefined,
    q.scene ? eq(paymentNotifyLogs.scene, q.scene) : undefined,
    q.signatureValid != null ? eq(paymentNotifyLogs.signatureValid, q.signatureValid) : undefined,
    ...dateRangeConditions(paymentNotifyLogs.createdAt, q.startTime, q.endTime),
    tenantCondition(paymentNotifyLogs, currentUser()),
  );
  return listRows({
    page,
    pageSize,
    table: paymentNotifyLogs,
    where: finalWhere,
    orderBy: [q.sortBy
      ? sql`${paymentNotifyLogs.createdAt} ${q.sortOrder === 'asc' ? sql`asc` : sql`desc`} nulls last`
      : desc(paymentNotifyLogs.id)],
    map: mapNotifyLog,
  });
}

export async function getNotifyLog(id: number): Promise<PaymentNotifyLog> {
  const [row] = await db.select().from(paymentNotifyLogs).where(and(eq(paymentNotifyLogs.id, id), tenantCondition(paymentNotifyLogs, currentUser()))).limit(1);
  requireRow(row, '回调日志不存在');
  return mapNotifyLog(row);
}

// ─── 纯函数：可供单测直接导入 ──────────────────────────────────────────────────

/**
 * 计算指定退款记录列表中的"已锁定退款总额"（待审批/处理中/成功均占用可退余额）。
 * 纯函数，无副作用，可独立单测。
 */
export function calcLockedRefundAmount(refunds: Array<{ amount: number; status: string }>): number {
  return refunds
    .filter((r) => r.status === 'pending' || r.status === 'processing' || r.status === 'unknown' || r.status === 'success')
    .reduce((s, r) => s + r.amount, 0);
}

// ─── 渠道连通性测试 ─────────────────────────────────────────────────────────────

/**
 * 对指定渠道配置发起轻量探测请求（查询一个不存在的订单号），
 * 验证商户凭据（API Key / 私钥 / 商户号等）是否正确。
 * @returns { success, message, latencyMs }
 */
export async function testChannelConnectivity(
  id: number,
): Promise<{ success: boolean; message: string; latencyMs: number }> {
  const { ensureChannelConfigExists } = await import('./payment-channels.service');
  const channelConfig = await ensureChannelConfigExists(id);
  try {
    // Connectivity probes exercise the provider's query path. Reuse the same
    // effective capability gate as real payment operations so engine
    // sandbox/off modes can never reach a live adapter by mistake.
    await assertEffectivePaymentOperation({
      configRow: channelConfig,
      operation: 'payment.query',
      currency: 'CNY',
    });
  } catch (err) {
    const message = err instanceof HTTPException ? err.message : String(err);
    return { success: false, message: `连通性测试被支付能力策略阻止：${message}`, latencyMs: 0 };
  }
  // 沙箱渠道全链路为模拟实现，不外呼真实渠道；直接判定可用，避免「渠道可用但测试报凭据缺失」的矛盾
  if (channelConfig.sandbox) {
    return { success: true, message: '沙箱模式：跳过真实渠道探测（所有支付操作走模拟实现）', latencyMs: 0 };
  }
  const adapter = getAdapter(channelConfig.channel as PaymentChannel);
  if (!adapter.testConnectivity) {
    return { success: false, message: `渠道 ${channelConfig.channel} 暂不支持连通性测试`, latencyMs: 0 };
  }
  const ctx = buildAdapterContext(channelConfig);
  const start = Date.now();
  try {
    await adapter.testConnectivity(ctx);
    return { success: true, message: '连通性测试通过（凭据有效）', latencyMs: Date.now() - start };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof HTTPException ? err.message : String(err);
    return { success: false, message: `连通性测试失败：${msg}`, latencyMs };
  }
}
