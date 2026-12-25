import type { DbExecutor } from '../../db/types';
import { sendSystemJob } from '../pg-boss-scheduler';
import logger from '../logger';
import { flushTransactionEffects, rememberTransactionEffect } from '../transaction-effects';
import { WORKFLOW_JOB_QUEUES } from './types';

const PICKUP_HINT_KEY = 'workflow-job-pickup';
const options = { retryLimit: 0, expireInSeconds: 60, retentionSeconds: 60 };
let pendingPublication: Promise<boolean> | null = null;

/** 通过统一事务提示队列登记，嵌套事务释放不会提前唤醒 Worker。 */
export function rememberWorkflowJobPickup(executor: DbExecutor, _id: number, _runAt: Date): void {
  rememberTransactionEffect(executor, PICKUP_HINT_KEY, () => publishWorkflowJobPickup());
}

export function publishWorkflowJobPickup(): Promise<boolean> {
  if (pendingPublication) return pendingPublication;
  pendingPublication = Promise.resolve().then(async () => {
    try {
      await Promise.all(WORKFLOW_JOB_QUEUES.map((name) => sendSystemJob(name, {}, options)));
      return true; // null means another pending hint already covers this wakeup.
    } catch (err) {
      logger.warn('[workflow-jobs] wakeup failed; ledger polling will retry', { err });
      return false;
    } finally {
      pendingPublication = null;
    }
  });
  return pendingPublication;
}

export function scheduleJobPickup(_id: number, _runAt: Date): void {
  void publishWorkflowJobPickup();
}

/** Call only after the associated transaction has committed. Rolled-back executors are never flushed. */
export async function flushWorkflowJobPickups(executor: DbExecutor): Promise<void> {
  await flushTransactionEffects(executor);
}
