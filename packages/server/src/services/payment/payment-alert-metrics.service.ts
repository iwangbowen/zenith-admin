/**
 * 支付域告警指标源：供监控告警评估器（monitor-alert）实时采集的派生指标。
 *
 * 全部为轻量计数 / 比率查询，随评估周期（默认 30 秒）执行，因此只走带索引的状态列 + 时间窗口，
 * 不做任何跨表大范围扫描。指标口径与阈值含义见 `@zenith/shared/platform` 的 MONITOR_METRIC_META。
 */
import { and, eq, exists, gte, inArray, like, lte, or } from 'drizzle-orm';
import { db } from '../../db';
import {
  appWebhookDeliveries,
  oauth2Clients,
  paymentChannelAccounts,
  paymentIntents,
  paymentOrders,
  paymentReconCases,
} from '../../db/schema';
import { buildWhere } from '../../lib/where-helpers';
import { metricTenantFilter, ratePercent } from '../../lib/alert-metrics';
import { getPaymentEventHealth } from './payment-events.service';

/** 比率型指标的统计窗口 */
const RECENT_WINDOW_MS = 60 * 60_000;

/** 进入「支付中」后多久没有终态就算卡单 */
const STUCK_PAYING_GRACE_MS = 30 * 60_000;

export interface PaymentAlertMetrics {
  /** 近 60 分钟支付失败率（%） */
  paymentFailureRate: number;
  /** 支付中超过宽限期未拿到终态的订单数 */
  paymentStuckPaying: number;
  /** 对账差异中仍待人工处理的条目数 */
  paymentReconDiff: number;
  /** 未成功派发的支付事件数 */
  paymentEventBacklog: number;
  /** 近 60 分钟商户 Webhook 投递失败率（%） */
  paymentWebhookFailureRate: number;
}

/**
 * 采集支付域告警指标。`tenantId` 为空表示平台级统计（全租户汇总）。
 *
 * 失败率的分母只取「成功 + 失败」：`closed`（超时未支付自动关单）是用户放弃，
 * 计入分母会让失败率随下单量波动而失真，掩盖真正的渠道故障。
 */
export async function getPaymentAlertMetrics(tenantId: number | null): Promise<PaymentAlertMetrics> {
  const now = Date.now();
  const recentCutoff = new Date(now - RECENT_WINDOW_MS);
  const stuckCutoff = new Date(now - STUCK_PAYING_GRACE_MS);

  const orderScope = and(
    metricTenantFilter(paymentOrders.tenantId, tenantId),
    eq(paymentOrders.exceptionalPayment, false),
    eq(paymentOrders.superseded, false),
    exists(
      db
        .select({ id: paymentIntents.id })
        .from(paymentIntents)
        .where(and(eq(paymentIntents.id, paymentOrders.intentId), eq(paymentIntents.environment, 'production'))),
    ),
  );
  const paymentWebhook = and(
    metricTenantFilter(appWebhookDeliveries.tenantId, tenantId),
    or(like(appWebhookDeliveries.eventType, 'payment.%'), like(appWebhookDeliveries.eventType, 'refund.%')),
    exists(
      db
        .select({ id: oauth2Clients.id })
        .from(oauth2Clients)
        .where(
          and(eq(oauth2Clients.clientId, appWebhookDeliveries.clientId), eq(oauth2Clients.environment, 'production')),
        ),
    ),
  );
  const reconScope = and(
    metricTenantFilter(paymentReconCases.tenantId, tenantId),
    exists(
      db
        .select({ id: paymentChannelAccounts.id })
        .from(paymentChannelAccounts)
        .where(
          and(
            eq(paymentChannelAccounts.id, paymentReconCases.accountId),
            eq(paymentChannelAccounts.environment, 'production'),
          ),
        ),
    ),
  );

  const [paidCount, failedCount, stuckPaying, reconDiff, eventHealth, webhookSuccess, webhookFailed] =
    await Promise.all([
      db.$count(
        paymentOrders,
        buildWhere(
          inArray(paymentOrders.status, ['success', 'refunding', 'refunded']),
          gte(paymentOrders.paidAt, recentCutoff),
          orderScope,
        ),
      ),
      db.$count(
        paymentOrders,
        buildWhere(eq(paymentOrders.status, 'failed'), gte(paymentOrders.updatedAt, recentCutoff), orderScope),
      ),
      db.$count(
        paymentOrders,
        buildWhere(
          inArray(paymentOrders.status, ['paying', 'unknown']),
          lte(paymentOrders.updatedAt, stuckCutoff),
          orderScope,
        ),
      ),
      db.$count(
        paymentReconCases,
        buildWhere(inArray(paymentReconCases.status, ['open', 'investigating', 'suspended']), reconScope),
      ),
      getPaymentEventHealth(tenantId ?? undefined, 'production'),
      db.$count(
        appWebhookDeliveries,
        buildWhere(
          eq(appWebhookDeliveries.status, 'success'),
          gte(appWebhookDeliveries.finishedAt, recentCutoff),
          paymentWebhook,
        ),
      ),
      db.$count(
        appWebhookDeliveries,
        buildWhere(
          eq(appWebhookDeliveries.status, 'failed'),
          gte(appWebhookDeliveries.finishedAt, recentCutoff),
          paymentWebhook,
        ),
      ),
    ]);

  return {
    paymentFailureRate: ratePercent(failedCount, paidCount + failedCount),
    paymentStuckPaying: stuckPaying,
    paymentReconDiff: reconDiff,
    paymentEventBacklog: eventHealth.counts.stuck + (eventHealth.counts.dead ?? 0),
    paymentWebhookFailureRate: ratePercent(webhookFailed, webhookSuccess + webhookFailed),
  };
}
