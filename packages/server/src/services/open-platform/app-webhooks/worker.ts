/** Webhook 投递 Worker 注册与到期重试扫描（原 app-webhooks.service.ts）。 */
import logger from '../../../lib/logger';
import type { AppWebhookDeliveryRow } from '../../../db/schema';
import { mapWithConcurrency } from '../../../lib/concurrency';
import { registerSystemLedgerWorker } from '../../../lib/pg-boss-scheduler';
import { claimWebhookDeliveryBatch, dispatchClaimedDelivery, deliveryLimiter } from './delivery';
import { RETRY_CONCURRENCY } from './shared';

/** 由定时任务调用：扫描到期重试的投递并触发派发 */
export async function retryAppWebhookDeliveries(): Promise<{ retried: number }> {
  const deadline = Date.now() + 40_000;
  let retried = 0;
  while (Date.now() < deadline) {
    const available = RETRY_CONCURRENCY - deliveryLimiter.active - deliveryLimiter.pending;
    if (available <= 0) break;
    const rows = await claimWebhookDeliveryBatch(available);
    if (!rows.length) break;
    const results = await mapWithConcurrency(rows, available, (row) => deliveryLimiter.run(async () => {
      try { return await dispatchClaimedDelivery(row); }
      catch (err) { logger.error('[app-webhook] batch dispatch failed; lease recovery will retry', { deliveryId: row.id, err }); return false; }
    }));
    retried += results.filter(Boolean).length;
  }
  return { retried };
}

export async function registerAppWebhookWorker(): Promise<void> {
  await registerSystemLedgerWorker<AppWebhookDeliveryRow>({
    name: 'app-webhook-deliveries', title: '应用 Webhook 投递', module: '开放平台',
    description: '领取持久化投递意图，执行授权复检、限流外呼和独立重试', concurrency: RETRY_CONCURRENCY,
    pollingIntervalMs: 2000,
    claim: (available) => claimWebhookDeliveryBatch(Math.min(available, Math.max(0, RETRY_CONCURRENCY - deliveryLimiter.active - deliveryLimiter.pending))),
    execute: (row) => deliveryLimiter.run(() => dispatchClaimedDelivery(row)),
    onError: (error) => logger.error('[app-webhook] worker failed', { error }),
  });
}
