import { and, eq, inArray } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type {
  CreateOpenPaymentIntentInput,
  CreateOpenPaymentRefundInput,
  OpenPaymentApplicationCapabilities,
  OpenPaymentCapability,
  OpenPaymentIntent,
  OpenPaymentIntentCreated,
  OpenPaymentRefund,
  PaymentMethod,
} from '@zenith/shared/payment';
import { db } from '../../db';
import { exactTenantCondition } from '../../lib/tenant';
import { requireRow } from '../../lib/db-assert';
import {
  paymentChannelConfigs,
  paymentIntents,
  paymentMethodConfigs,
  paymentOrders,
  paymentRefunds,
  type PaymentIntentRow,
  type PaymentOrderRow,
} from '../../db/schema';
import type { OpenPrincipal } from '../../middleware/open-gateway';
import { formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { getProviderManifest, initPaymentAdapters } from '../../lib/payment';
import { closePayment, createPayment, refund } from './payment.service';
import { findActiveAttempt, findLatestAttempt, findSuccessfulAttempt } from './payment-intent.service';
import { resolvePaymentApplicationByOpenClient } from './payment-apps.service';
import { decidePaymentCapability } from './payment-capability-evaluator';

/** 轻量开放应用支付主体快照；可安全放入加密命令载荷，不携带签名密钥。 */
export type OpenPaymentPrincipal = Pick<OpenPrincipal, 'tenantId' | 'channel' | 'userId'> & {
  app: Pick<OpenPrincipal['app'], 'id' | 'environment' | 'clientId'>;
};

function mapOpenIntent(intent: PaymentIntentRow, row?: PaymentOrderRow): OpenPaymentIntent {
  return {
    paymentNo: intent.paymentNo,
    attemptNo: row?.orderNo ?? null,
    bizType: intent.bizType,
    bizId: intent.bizId,
    subject: row?.subject ?? '',
    amount: intent.amount,
    currency: intent.currency,
    channel: row?.channel ?? null,
    payMethod: row?.payMethod ?? null,
    status: intent.cancelledAt ? 'closed' : (row?.status ?? 'pending'),
    paidAmount: row?.paidAmount ?? null,
    paidAt: formatNullableDateTime(row?.paidAt),
    expiredAt: formatNullableDateTime(row?.expiredAt),
    errorMessage: row?.errorMessage ?? null,
    ...formatTimestamps(intent),
  };
}

function mapOpenRefund(row: typeof paymentRefunds.$inferSelect, paymentNo: string): OpenPaymentRefund {
  return {
    refundNo: row.refundNo,
    paymentNo,
    refundAmount: row.refundAmount,
    status: row.status,
    approvalStatus: row.approvalStatus,
    refundedAt: formatNullableDateTime(row.refundedAt),
    errorMessage: row.errorMessage ?? null,
    ...formatTimestamps(row),
  };
}

async function applicationContext(principal: OpenPaymentPrincipal) {
  const tenantId = principal.tenantId;
  const app = await resolvePaymentApplicationByOpenClient(principal.app.id, tenantId);
  if (app.openClient.environment !== principal.app.environment) {
    throw new HTTPException(403, { message: '开放应用环境与支付应用环境不一致' });
  }
  return { app, tenantId };
}

async function scopedIntent(principal: OpenPaymentPrincipal, filter: string | { bizType: string; bizId: string }) {
  const { app, tenantId } = await applicationContext(principal);
  const [intent] = await db
    .select()
    .from(paymentIntents)
    .where(
      and(
        eq(paymentIntents.appId, app.id),
        eq(paymentIntents.environment, principal.app.environment),
        eq(paymentIntents.kind, 'checkout'),
        exactTenantCondition(paymentIntents.tenantId, tenantId),
        typeof filter === 'string'
          ? eq(paymentIntents.paymentNo, filter)
          : and(eq(paymentIntents.bizType, filter.bizType), eq(paymentIntents.receivableKey, filter.bizId)),
      ),
    )
    .limit(1);
  return requireRow(intent, '支付单不存在');
}

async function readIntent(principal: OpenPaymentPrincipal, filter: Parameters<typeof scopedIntent>[1]) {
  const intent = await scopedIntent(principal, filter);
  const order =
    (await findSuccessfulAttempt(db, intent)) ??
    (await findActiveAttempt(db, intent)) ??
    (await findLatestAttempt(db, intent));
  return mapOpenIntent(intent, order);
}

export async function createOpenPaymentIntent(input: {
  principal: OpenPaymentPrincipal;
  data: CreateOpenPaymentIntentInput;
  idempotencyKey?: string;
  allocationKey?: string;
  clientIp?: string;
}): Promise<OpenPaymentIntentCreated> {
  if (
    new Set(['member_recharge', 'member_renewal', 'member_vip_purchase', 'biz_pay_demo', 'payment_link']).has(
      input.data.bizType,
    )
  ) {
    throw new HTTPException(403, { message: '该业务类型仅允许由内部业务服务发起' });
  }
  const { app, tenantId } = await applicationContext(input.principal);
  const created = await createPayment({
    ...input.data,
    applicationId: app.id,
    tenantId,
    allocationKey: input.allocationKey ?? input.idempotencyKey,
    clientIp: input.clientIp,
  });
  return { intent: await readIntent(input.principal, created.paymentNo), payParams: created.payParams };
}

export function getOpenPaymentIntent(principal: OpenPaymentPrincipal, paymentNo: string): Promise<OpenPaymentIntent> {
  return readIntent(principal, paymentNo);
}

export function getOpenPaymentIntentByBusiness(
  principal: OpenPaymentPrincipal,
  query: { bizType: string; bizId: string },
) {
  return readIntent(principal, query);
}

export async function cancelOpenPaymentIntent(principal: OpenPaymentPrincipal, paymentNo: string) {
  const intent = await scopedIntent(principal, paymentNo);
  if (!intent.cancelledAt) {
    if (await findSuccessfulAttempt(db, intent)) throw new HTTPException(409, { message: '已支付的订单无法取消' });
    const attempt = (await findActiveAttempt(db, intent)) ?? (await findLatestAttempt(db, intent));
    await closePayment(requireRow(attempt, '渠道尝试不存在').orderNo);
  }
  return readIntent(principal, paymentNo);
}

export async function createOpenPaymentRefund(input: {
  principal: OpenPaymentPrincipal;
  data: CreateOpenPaymentRefundInput;
  idempotencyKey?: string;
  allocationKey?: string;
}): Promise<OpenPaymentRefund> {
  const intent = await scopedIntent(input.principal, input.data.paymentNo);
  const order = requireRow(await findSuccessfulAttempt(db, intent), '支付单尚无成功收款', 409);
  const result = await refund({
    ...input.data,
    orderNo: order.orderNo,
    allocationKey: input.allocationKey ?? input.idempotencyKey,
  });
  const [row] = await db
    .select()
    .from(paymentRefunds)
    .where(
      and(
        eq(paymentRefunds.refundNo, result.refundNo),
        eq(paymentRefunds.orderId, order.id),
        exactTenantCondition(paymentRefunds.tenantId, intent.tenantId),
      ),
    )
    .limit(1);
  if (!row) throw new HTTPException(500, { message: '退款已受理但本地记录读取失败' });
  return mapOpenRefund(row, intent.paymentNo);
}

export async function getOpenPaymentRefund(
  principal: OpenPaymentPrincipal,
  refundNo: string,
): Promise<OpenPaymentRefund> {
  const { app, tenantId } = await applicationContext(principal);
  const [row] = await db
    .select({ refund: paymentRefunds, paymentNo: paymentIntents.paymentNo })
    .from(paymentRefunds)
    .innerJoin(paymentOrders, eq(paymentRefunds.orderId, paymentOrders.id))
    .innerJoin(paymentIntents, eq(paymentOrders.intentId, paymentIntents.id))
    .where(
      and(
        eq(paymentRefunds.refundNo, refundNo),
        eq(paymentIntents.appId, app.id),
        eq(paymentIntents.environment, principal.app.environment),
        eq(paymentOrders.exceptionalPayment, false),
        exactTenantCondition(paymentIntents.tenantId, tenantId),
        exactTenantCondition(paymentOrders.tenantId, tenantId),
        exactTenantCondition(paymentRefunds.tenantId, tenantId),
      ),
    )
    .limit(1);
  requireRow(row, '退款不存在');
  return mapOpenRefund(row.refund, row.paymentNo);
}

export async function getOpenPaymentCapabilities(
  principal: OpenPaymentPrincipal,
): Promise<OpenPaymentApplicationCapabilities> {
  initPaymentAdapters();
  const { app, tenantId } = await applicationContext(principal);
  const configIds = [app.wechatConfigId, app.alipayConfigId, app.unionpayConfigId].filter(
    (id): id is number => id != null,
  );
  const configs =
    configIds.length > 0
      ? await db
          .select()
          .from(paymentChannelConfigs)
          .where(
            and(
              inArray(paymentChannelConfigs.id, configIds),
              exactTenantCondition(paymentChannelConfigs.tenantId, tenantId),
            ),
          )
      : [];
  const methods = await db
    .select()
    .from(paymentMethodConfigs)
    .where(exactTenantCondition(paymentMethodConfigs.tenantId, tenantId));
  const methodByCode = new Map(methods.map((item) => [item.method, item]));
  const capabilities: OpenPaymentCapability[] = [];
  const exposedOperations = new Set(['payment.create', 'payment.query', 'refund.create', 'refund.query']);

  for (const configRow of configs) {
    const manifest = getProviderManifest(configRow.channel);
    for (const capability of manifest.capabilities) {
      if (!exposedOperations.has(capability.operation)) continue;
      const capabilityMethods: Array<PaymentMethod | null> = capability.paymentMethods?.length
        ? [...capability.paymentMethods]
        : [null];
      for (const method of capabilityMethods) {
        for (const currency of capability.currencies) {
          const decision = decidePaymentCapability({
            configRow,
            manifestSandboxFields: manifest.sandboxRequiredConfigFields,
            capability,
            method,
            currency,
            methodByCode,
          });
          capabilities.push({
            channel: configRow.channel,
            operation: capability.operation,
            paymentMethod: method,
            currency,
            execution: capability.execution,
            limits: capability.limits
              ? {
                  maxAmount: capability.limits.maxAmount ?? null,
                  receiverNameRequiredAtOrAbove: capability.limits.receiverNameRequiredAtOrAbove ?? null,
                }
              : null,
            supported: decision.supported,
            reasonCode: decision.reasonCode,
            reason: decision.reason,
          });
        }
      }
    }
  }

  return {
    clientId: principal.app.clientId,
    environment: principal.app.environment,
    capabilities,
  };
}
