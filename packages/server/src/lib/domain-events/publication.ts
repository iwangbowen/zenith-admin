import { sendSystemJob } from '../pg-boss-scheduler';
import logger from '../logger';
import { deferTransactionEffectIfActive, rememberTransactionEffect } from '../transaction-effects';
import type { DbExecutor } from '../../db/types';
import { EVENT_OUTBOX_QUEUE } from '../pg-boss-scheduler/queue-names';

export { EVENT_OUTBOX_QUEUE };
let publishing: Promise<void> | undefined;
let scheduledWake: ReturnType<typeof setTimeout> | undefined;
let wakeDeferSeq = 0;
function wakeEventConsumersNow(): Promise<void> {
  return (publishing ??= Promise.all(
    [EVENT_OUTBOX_QUEUE, `${EVENT_OUTBOX_QUEUE}-analytics`].map((name) =>
      sendSystemJob(name, {}, { retryLimit: 0, retentionSeconds: 60 }),
    ),
  )
    .then(() => undefined)
    .catch((error) => {
      logger.warn('[domain-events] wake failed; polling will recover', { error });
    })
    .finally(() => {
      publishing = undefined;
    }));
}
export function wakeEventConsumers(): Promise<void> {
  if (deferTransactionEffectIfActive(`domain-events-wake:${++wakeDeferSeq}`, async () => wakeEventConsumersNow())) {
    return Promise.resolve();
  }
  return wakeEventConsumersNow();
}
async function scheduleBatchWake(): Promise<void> {
  // The ledger is already committed. One hint covers every publication in this window.
  scheduledWake ??= setTimeout(() => {
    scheduledWake = undefined;
    void wakeEventConsumers();
  }, 100).unref();
}

export function rememberEventPickup(tx: DbExecutor, mode?: 'batch'): void {
  rememberTransactionEffect(tx, EVENT_OUTBOX_QUEUE, mode === 'batch' ? scheduleBatchWake : wakeEventConsumers);
}
