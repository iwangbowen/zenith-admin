/** Webhook 投递 Worker 注册与到期重试扫描（原 app-webhooks.service.ts）。 */
import logger from '../../../lib/logger';
import type { AppWebhookDeliveryRow } from '../../../db/schema';
import { mapWithConcurrency } from '../../../lib/concurrency';
import { withPersistedBusinessSpan } from '../../../lib/telemetry-context';
import { claimWebhookDeliveryBatch, dispatchClaimedDelivery, deliveryLimiter } from './delivery';
import { RETRY_CONCURRENCY } from './shared';

function runClaimedWebhookDelivery(row: AppWebhookDeliveryRow): Promise<boolean> {
  return withPersistedBusinessSpan(
    'zenith.app_webhook.deliver',
    row,
    () => dispatchClaimedDelivery(row),
    {
      'zenith.async.kind': 'app_webhook_delivery',
      'zenith.webhook.event_type': row.eventType,
      'zenith.webhook.attempt': row.attempt,
    },
    { linkCurrent: true },
  );
}

export function claimAppWebhookWork(available: number): Promise<AppWebhookDeliveryRow[]> {
  return claimWebhookDeliveryBatch(
    Math.min(available, Math.max(0, RETRY_CONCURRENCY - deliveryLimiter.active - deliveryLimiter.pending)),
  );
}

export function runAppWebhookWork(row: AppWebhookDeliveryRow): Promise<boolean> {
  return deliveryLimiter.run(() => runClaimedWebhookDelivery(row));
}

/** 由定时任务调用：扫描到期重试的投递并触发派发 */
export async function retryAppWebhookDeliveries(): Promise<{ retried: number }> {
  const deadline = Date.now() + 40_000;
  let retried = 0;
  while (Date.now() < deadline) {
    const available = RETRY_CONCURRENCY - deliveryLimiter.active - deliveryLimiter.pending;
    if (available <= 0) break;
    const rows = await claimWebhookDeliveryBatch(available);
    if (!rows.length) break;
    const results = await mapWithConcurrency(rows, available, (row) =>
      deliveryLimiter.run(async () => {
        try {
          return await runClaimedWebhookDelivery(row);
        } catch (err) {
          logger.error('[app-webhook] batch dispatch failed; lease recovery will retry', { deliveryId: row.id, err });
          return false;
        }
      }),
    );
    retried += results.filter(Boolean).length;
  }
  return { retried };
}
