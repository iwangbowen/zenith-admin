import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import {
  paymentChannelConfigs,
  paymentNotifyLogs,
  paymentOrders,
  paymentRefunds,
  type PaymentChannelConfigRow,
} from '../../db/schema';
import logger from '../../lib/logger';
import type { PaymentChannel } from '@zenith/shared/payment';
import { getAdapter } from '../../lib/payment';
import type { NotifyResult } from '../../lib/payment';
import { assertPaymentEngineConfig } from './payment-channel-config-resolver';
import {
  errMessage,
  buildAdapterContext,
  markOrderClosed,
  markRefundFailed,
  ProviderResultMismatchError,
  assertProviderResultMatchesOrder,
  markOrderFailedAfterQuery,
  settleRefundSuccess,
} from './context';
import { markOrderPaid } from './orders';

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
    const [refundRow] = await db
      .select()
      .from(paymentRefunds)
      .where(eq(paymentRefunds.outRefundNo, result.outRefundNo))
      .limit(1);
    if (!refundRow) throw new ProviderResultMismatchError('REFUND_NOT_FOUND', '退款回调未匹配到本地退款单');
    const order = refundRow.orderId
      ? (
          await db
            .select()
            .from(paymentOrders)
            .where(and(eq(paymentOrders.id, refundRow.orderId), eq(paymentOrders.channelConfigId, configRow.id)))
            .limit(1)
        )[0]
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
    .where(
      and(
        eq(paymentOrders.outTradeNo, result.outTradeNo),
        eq(paymentOrders.channel, configRow.channel),
        eq(paymentOrders.channelConfigId, configRow.id),
      ),
    )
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
    return {
      body: JSON.stringify({ code: 'FAIL', message: '业务处理失败，请重试' }),
      contentType: 'application/json',
      status: 500,
    };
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
    .where(and(eq(paymentChannelConfigs.channel, channel), eq(paymentChannelConfigs.callbackToken, callbackToken)))
    .limit(1);
  if (!configRow) {
    return { ack: { body: 'failure', contentType: 'text/plain', status: 401 } };
  }
  try {
    assertPaymentEngineConfig(configRow, { recovery: true });
  } catch (err) {
    logger.warn('[payment] callback rejected by engine mode', {
      channel,
      configId: configRow.id,
      err: errMessage(err),
    });
    return { ack: buildFailureAck(channel) };
  }

  const result = await getAdapter(channel).verifyNotify(buildAdapterContext(configRow), rawBody, headers);

  const [insertedLog] = await db
    .insert(paymentNotifyLogs)
    .values({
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
    })
    .onConflictDoNothing()
    .returning({ id: paymentNotifyLogs.id });

  let notifyLogId = insertedLog?.id ?? null;
  if (notifyLogId == null && result.providerEventId) {
    const [existingLog] = await db
      .select({ id: paymentNotifyLogs.id })
      .from(paymentNotifyLogs)
      .where(
        and(
          eq(paymentNotifyLogs.channelConfigId, configRow.id),
          eq(paymentNotifyLogs.providerEventId, result.providerEventId),
        ),
      )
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
      logger.warn('[payment] provider callback rejected', {
        channel,
        configId: configRow.id,
        code: err.code,
        err: err.message,
      });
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
