import { and, eq, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomUUID } from 'node:crypto';
import { allocateBusinessNumber, attachBusinessNumber } from '../platform/numbering-runtime';
import { db } from '../../db';
import { paymentIntents, paymentOrders, users, type PaymentOrderRow } from '../../db/schema';
import { config } from '../../config';
import { requireRow } from '../../lib/db-assert';
import { currentUserOrNull, setAuditSubjects } from '../../lib/context';
import { requireTenantScopeId, exactTenantCondition, tenantScope } from '../../lib/tenant';
import logger from '../../lib/logger';
import { PAYMENT_METHOD_CHANNEL } from '@zenith/shared/payment';
import type { CreatePaymentInput, CreatePaymentResponse, PaymentOrder } from '@zenith/shared/payment';
import { getAdapter } from '../../lib/payment';
import { recordEvent } from './payment-outbox.service';
import { matchFeeRule } from './payment-fee.service';
import { buildPaymentEventPayload } from './payment-events';
import { assertMethodEnabled } from './payment-method.service';
import { recordPaymentException } from './payment-exception.service';
import {
  assertNoPendingRiskReview,
  evaluateRisk,
  recordRiskHit,
  suspendOrderForReview,
  type RiskCheckInput,
} from './payment-risk.service';
import { lockCouponForPayment, type CouponLockResult } from './payment-coupon.service';
import { lockPaymentMemberForActivityWithin } from '../member/member-activity';
import type { MemberVipPaymentTerms } from '../../db/schema/payment';
import { resolveApplicationChannelConfig } from './payment-apps.service';
import { assertPaymentEngineConfig, resolvePaymentChannelConfig } from './payment-channel-config-resolver';
import {
  ensurePaymentIntentWithin,
  findActiveAttempt,
  findSuccessfulAttempt,
  paymentIntentBusinessScope,
} from './payment-intent.service';
import { postSystemJournalWithin } from './payment-journal.service';
import {
  errMessage,
  isOperationUnsupported,
  resolveNotifyUrl,
  assertNotifyUrl,
  buildAdapterContext,
  assertPaymentOperation,
  loadOrderConfig,
  getOrderRowByNo,
  buildOrderNoWhere,
  markOrderClosed,
  mapOrder,
  isMemberPaymentBusiness,
  assertProviderResultMatchesOrder,
  markOrderFailedAfterQuery,
} from './context';
import type { OrderConfigResolver } from './context';

interface InternalCreatePaymentInput extends CreatePaymentInput {
  clientIp?: string;
  tenantId?: number | null;
  idempotencyKey?: string;
  allocationKey?: string;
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
  return createHash('sha256')
    .update(
      JSON.stringify({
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
      }),
    )
    .digest('hex');
}

async function markOrderUnknown(order: PaymentOrderRow, error: unknown): Promise<void> {
  await db
    .update(paymentOrders)
    .set({
      status: 'unknown',
      errorMessage: `渠道结果待确认：${errMessage(error)}`.slice(0, 500),
      version: sql`${paymentOrders.version} + 1`,
    })
    .where(
      and(
        eq(paymentOrders.id, order.id),
        eq(paymentOrders.version, order.version),
        inArray(paymentOrders.status, ['pending', 'paying']),
      ),
    );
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

export interface PreparedPayment {
  readonly orderNo: string;
  readonly paymentNo: string;
  readonly attemptId: number;
  readonly replayed: boolean;
  readonly payParams?: CreatePaymentResponse['payParams'];
  readonly reviewNo?: string;
}

/**
 * 支付下单落库阶段（纯数据库）：校验支付方式/配置/风控，复用或创建渠道尝试并锁定优惠券，
 * 不调用支付渠道。HTTP durable Command 的 accept 与内部同步下单共用此阶段。
 */
export async function preparePaymentAttempt(
  input: InternalCreatePaymentInput & { allocationKey?: string },
): Promise<PreparedPayment> {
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
  const requestHash = hashPaymentRequest(input, userId);
  const intentInput = {
    ...scope,
    kind: 'checkout' as const,
    environment: channelConfig.sandbox ? ('sandbox' as const) : ('production' as const),
    bizType: input.bizType,
    bizId: input.bizId,
    receivableKey: input.receivableKey ?? input.bizId,
    amount: input.amount,
  };

  const [intent] = await db.select().from(paymentIntents).where(paymentIntentBusinessScope(intentInput)).limit(1);
  if (intent) {
    if (intent.amount !== input.amount || intent.cancelledAt)
      throw new HTTPException(409, { message: '应收金额已固定或支付单已取消' });
    if (await findSuccessfulAttempt(db, intent))
      throw new HTTPException(409, { message: '该业务应收已支付', cause: { paymentNo: intent.paymentNo } });
    const active = await findActiveAttempt(db, intent);
    if (
      active &&
      (active.requestHash !== requestHash ||
        (active.expiredAt && active.expiredAt <= new Date()) ||
        (active.status === 'paying' && !active.payParams))
    ) {
      if (active.memberCouponId !== (input.memberCouponId ?? null)) {
        throw new HTTPException(409, { message: '同一支付单的优惠券不可变更' });
      }
      if (!(await closeAttemptSafely(active, { replacement: true }))) {
        throw new HTTPException(409, { message: '原渠道尝试已被处理中请求或支付结果更新，请先查单' });
      }
    }
  }

  const riskInput: RiskCheckInput = {
    channel,
    bizType: input.bizType,
    bizId: input.bizId,
    amount: input.amount,
    openId: input.openId ?? null,
    userId,
    clientIp: input.clientIp ?? null,
    tenantId,
  };
  const activeBeforeClaim = intent && (await findActiveAttempt(db, intent));
  const riskDecision = activeBeforeClaim ? null : await evaluateRisk(riskInput);
  if (riskDecision?.action === 'block') {
    await recordRiskHit(riskDecision, riskInput);
    throw new HTTPException(400, { message: riskDecision.message });
  }
  const [operator] = user
    ? await db.select({ departmentId: users.departmentId }).from(users).where(eq(users.id, user.userId)).limit(1)
    : [];
  const claimed = await db.transaction(async (tx) => {
    const member = isMemberPaymentBusiness(input.bizType)
      ? await lockPaymentMemberForActivityWithin(tx, input.bizId, tenantId, { allowClosing: true })
      : null;
    const lockedIntent = await ensurePaymentIntentWithin(tx, intentInput);
    if (lockedIntent.cancelledAt) throw new HTTPException(409, { message: '支付单已取消' });
    if (await findSuccessfulAttempt(tx, lockedIntent)) throw new HTTPException(409, { message: '该业务应收已支付' });
    await assertNoPendingRiskReview({ ...scope, bizType: input.bizType, bizId: input.bizId }, tx);
    const active = await findActiveAttempt(tx, lockedIntent);
    if (active) {
      if (active.requestHash !== requestHash || (active.expiredAt && active.expiredAt <= new Date())) {
        throw new HTTPException(409, { message: '支付尝试已变化，请刷新后重试' });
      }
      if (active.status === 'paying' && active.payParams) {
        return { intent: lockedIntent, attempt: active, replayed: true as const };
      }
      if (active.submittedAt || active.status !== 'pending') {
        throw new HTTPException(409, { message: '正在确认渠道受理结果，请先查单' });
      }
      const [claimedAttempt] = await tx
        .update(paymentOrders)
        .set({
          submittedAt: new Date(),
          version: sql`${paymentOrders.version} + 1`,
        })
        .where(and(eq(paymentOrders.id, active.id), exactTenantCondition(paymentOrders.tenantId, tenantId)))
        .returning();
      return { intent: lockedIntent, attempt: requireRow(claimedAttempt, '渠道尝试不存在'), replayed: false as const };
    }

    if (!riskDecision) throw new HTTPException(409, { message: '渠道尝试已变化，请重新提交' });
    if (member?.deactivationRequestedAt) throw new HTTPException(409, { message: '会员正在注销，暂不能发起新支付' });
    const orderNo = await allocateBusinessNumber(tx, {
      scene: 'payment.order',
      tenantId,
      allocationKey: input.allocationKey ?? `request:${randomUUID()}`,
      context: { requestHash },
    });
    let coupon: CouponLockResult | null = null;
    if (input.memberCouponId != null) {
      if (input.couponMemberId == null) throw new HTTPException(400, { message: '用券支付缺少会员上下文' });
      coupon = await lockCouponForPayment(input.memberCouponId, input.couponMemberId, input.amount, orderNo, tx);
    }
    const [attempt] = await tx
      .insert(paymentOrders)
      .values({
        intentId: lockedIntent.id,
        orderNo,
        outTradeNo: orderNo,
        bizType: input.bizType,
        bizId: input.bizId,
        memberVipTerms: input.memberVipTerms,
        subject: input.subject,
        body: input.body ?? null,
        amount: input.amount - (coupon?.discount ?? 0),
        originalAmount: coupon ? input.amount : null,
        discountAmount: coupon?.discount ?? null,
        memberCouponId: coupon?.memberCouponId ?? null,
        currency,
        channel,
        channelConfigId: channelConfig.id,
        channelAccountId: channelConfig.channelAccountId,
        credentialVersion: channelConfig.credentialVersion,
        appId,
        payMethod: input.payMethod,
        userId,
        openId: input.openId ?? null,
        clientIp: input.clientIp ?? null,
        departmentId: operator?.departmentId ?? null,
        expiredAt: new Date(Date.now() + input.expireMinutes * 60_000),
        returnUrl: input.returnUrl ?? null,
        tenantId,
        requestHash,
        submittedAt: riskDecision.action === 'review' ? null : new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (!attempt) throw new HTTPException(409, { message: '渠道尝试发生冲突，请重新查询支付单' });
    await attachBusinessNumber(tx, {
      scene: 'payment.order',
      tenantId,
      number: orderNo,
      businessKey: String(attempt.id),
    });
    const review =
      riskDecision.action === 'review' ? await suspendOrderForReview(tx, attempt, riskDecision, riskInput) : null;
    return { intent: lockedIntent, attempt, replayed: false as const, review };
  });

  const { attempt, intent: paymentIntent } = claimed;
  setAuditSubjects([{ type: 'payment.order', key: String(attempt.id), role: 'primary' }], attempt.tenantId);
  if ('review' in claimed && claimed.review) {
    return {
      orderNo: attempt.orderNo,
      paymentNo: paymentIntent.paymentNo,
      attemptId: attempt.id,
      replayed: false,
      reviewNo: claimed.review.reviewNo,
    };
  }
  return {
    orderNo: attempt.orderNo,
    paymentNo: paymentIntent.paymentNo,
    attemptId: attempt.id,
    replayed: claimed.replayed,
    ...(attempt.payParams ? { payParams: attempt.payParams } : {}),
  };
}

/** 渠道下单阶段：按已落库尝试调用支付渠道并持久化 payParams，供 durable effect 重试。 */
export async function submitPaymentAttempt(attemptId: number): Promise<CreatePaymentResponse> {
  const [attempt] = await db
    .select()
    .from(paymentOrders)
    .where(and(eq(paymentOrders.id, attemptId), tenantScope(paymentOrders)))
    .limit(1);
  requireRow(attempt, '渠道尝试不存在', 404);
  const [intent] = await db
    .select()
    .from(paymentIntents)
    .where(
      and(eq(paymentIntents.id, attempt.intentId), exactTenantCondition(paymentIntents.tenantId, attempt.tenantId)),
    )
    .limit(1);
  requireRow(intent, '支付意图不存在', 404);
  if (attempt.status === 'paying' && attempt.payParams) {
    return { orderNo: attempt.orderNo, paymentNo: intent.paymentNo, payParams: attempt.payParams };
  }
  if (attempt.paidAt || attempt.status !== 'pending') {
    throw new HTTPException(409, { message: `支付尝试当前状态为 ${attempt.status}，无法发起渠道下单` });
  }
  const bound = await loadOrderConfig(attempt);
  if (!bound) throw new HTTPException(409, { message: '渠道尝试绑定的商户凭证不可用' });
  try {
    const payParams = await getAdapter(attempt.channel).createPayment(buildAdapterContext(bound), attempt);
    await db
      .update(paymentOrders)
      .set({
        status: 'paying',
        payParams,
        version: sql`${paymentOrders.version} + 1`,
      })
      .where(
        and(
          eq(paymentOrders.id, attempt.id),
          eq(paymentOrders.version, attempt.version),
          eq(paymentOrders.status, 'pending'),
        ),
      );
    return { orderNo: attempt.orderNo, paymentNo: intent.paymentNo, payParams };
  } catch (err) {
    await markOrderUnknown(attempt, err);
    throw new HTTPException(502, { message: `支付请求结果待确认，请通过订单号 ${attempt.orderNo} 查单` });
  }
}

/** 同步内部入口：落库并立即执行渠道下单。HTTP 路由走 durable Command。 */
export async function createPayment(input: InternalCreatePaymentInput): Promise<CreatePaymentResponse> {
  const prepared = await preparePaymentAttempt(input);
  if (prepared.reviewNo) {
    throw new HTTPException(400, {
      message: `交易已触发风控人工审核（审核单 ${prepared.reviewNo}），审核通过后请重新发起支付`,
    });
  }
  if (prepared.replayed && prepared.payParams) {
    return { orderNo: prepared.orderNo, paymentNo: prepared.paymentNo, payParams: prepared.payParams };
  }
  return submitPaymentAttempt(prepared.attemptId);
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
    const [intent] = await tx
      .select()
      .from(paymentIntents)
      .where(and(eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId)))
      .for('update')
      .limit(1);
    requireRow(intent, '支付单不存在');
    const [attempt] = await tx
      .select()
      .from(paymentOrders)
      .where(
        and(
          eq(paymentOrders.id, order.id),
          eq(paymentOrders.intentId, intent.id),
          exactTenantCondition(paymentOrders.tenantId, intent.tenantId),
        ),
      )
      .for('update')
      .limit(1);
    requireRow(attempt, '渠道尝试不存在');
    if (attempt.paidAt) return !attempt.exceptionalPayment;
    const winner = await findSuccessfulAttempt(tx, intent);
    const exceptionalPayment = Boolean(
      winner || intent.cancelledAt || attempt.status === 'closed' || attempt.status === 'failed',
    );
    const rule =
      !exceptionalPayment && attempt.feeRuleSnapshot == null
        ? await matchFeeRule(order.channel, order.payMethod, order.tenantId, tx)
        : null;
    const feeRuleSnapshot =
      order.feeRuleSnapshot ??
      (rule
        ? {
            id: rule.id,
            name: rule.name,
            rateBps: rule.rateBps,
            fixedFee: rule.fixedFee,
            minFee: rule.minFee,
            maxFee: rule.maxFee,
          }
        : null);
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
      .where(
        and(
          eq(paymentOrders.id, order.id),
          eq(paymentOrders.version, attempt.version),
          exactTenantCondition(paymentOrders.tenantId, attempt.tenantId),
        ),
      )
      .returning();
    const finalOrder = requireRow(updated[0], '渠道尝试状态已变化', 409);
    if (exceptionalPayment) {
      const amount = String(paidAmount);
      await postSystemJournalWithin(tx, {
        tenantId: finalOrder.tenantId,
        appId: finalOrder.appId,
        currency: finalOrder.currency,
        channelConfigId: finalOrder.channelConfigId,
        sourceType: 'payment.exception.capture',
        sourceId: finalOrder.orderNo,
        operatorId: null,
        description: `迟到或重复收款 ${finalOrder.orderNo}`,
        lines: [
          { accountCode: 'provider_clearing', debitAmount: amount },
          { accountCode: 'suspense', creditAmount: amount },
        ],
      });
      await recordPaymentException(
        {
          type: 'late_payment',
          orderNo: finalOrder.orderNo,
          appId: finalOrder.appId,
          channel: finalOrder.channel,
          channelConfigId: finalOrder.channelConfigId,
          amount: paidAmount,
          currency: finalOrder.currency,
          message: winner ? `应收已由 ${winner.orderNo} 支付，额外扣款已挂账` : '渠道终态晚于本地关闭，实际收款已挂账',
          payload: { channelTradeNo: finalOrder.channelTradeNo, paymentNo: intent.paymentNo },
          tenantId: finalOrder.tenantId,
        },
        tx,
      );
      return false;
    }
    await recordEvent(tx, {
      type: 'payment.succeeded',
      orderNo: finalOrder.orderNo,
      tenantId: finalOrder.tenantId,
      payload: buildPaymentEventPayload('payment.succeeded', finalOrder),
    });
    return true;
  });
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
      .where(
        and(
          eq(paymentOrders.id, order.id),
          eq(paymentOrders.version, order.version),
          eq(paymentOrders.status, 'unknown'),
        ),
      )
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
    const [intent] = await tx
      .select()
      .from(paymentIntents)
      .where(and(eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId)))
      .for('update')
      .limit(1);
    requireRow(intent, '支付单不存在');
    if ((await findActiveAttempt(tx, intent)) || (await findSuccessfulAttempt(tx, intent))) {
      throw new HTTPException(409, { message: '支付单已有新的渠道尝试或已经支付' });
    }
    if (intent.cancelledAt) return;
    await tx
      .update(paymentIntents)
      .set({ cancelledAt: new Date() })
      .where(and(eq(paymentIntents.id, intent.id), exactTenantCondition(paymentIntents.tenantId, intent.tenantId)));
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
    ? await db
        .select()
        .from(paymentOrders)
        .where(await buildOrderNoWhere(orderNo))
        .limit(1)
    : [await getOrderRowByNo(orderNo)];
  requireRow(order, '支付订单不存在');
  return mapOrder(await syncOrderStatus(order, loadOrderConfig, { ...options, requireResult: options.verifyTerminal }));
}

export async function closePayment(orderNo: string): Promise<void> {
  const order = await getOrderRowByNo(orderNo);
  if (order.status === 'closed' || order.status === 'failed') return cancelIdlePaymentIntent(order);
  if (!(await closeAttemptSafely(order, { cancel: true }))) {
    throw new HTTPException(409, { message: '该支付单已支付或渠道结果尚未确认' });
  }
}
