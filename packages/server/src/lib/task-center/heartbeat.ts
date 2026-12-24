import { and, eq, gt, sql } from 'drizzle-orm';
import { db, withoutDbExecutor } from '../../db';
import { asyncTasks } from '../../db/schema';
import logger from '../logger';
import { HEARTBEAT_STALE_MS } from './types';

export const TASK_HEARTBEAT_INTERVAL_MS = Math.floor(HEARTBEAT_STALE_MS / 3);

/** Keep a running lease alive while async handler work is in flight, even between progress reports. */
export function startAsyncTaskHeartbeat(taskId: number, dispatchToken: string, deadline: Date): () => void {
  let inFlight = false;
  const timer = setInterval(() => {
    if (inFlight) return;
    inFlight = true;
    const heartbeat = withoutDbExecutor(() =>
      db
        .update(asyncTasks)
        .set({ heartbeatAt: new Date() })
        .where(
          and(
            eq(asyncTasks.id, taskId),
            eq(asyncTasks.status, 'running'),
            eq(asyncTasks.dispatchToken, dispatchToken),
            eq(asyncTasks.cancelRequested, false),
            gt(asyncTasks.heartbeatAt, sql`clock_timestamp() - ${HEARTBEAT_STALE_MS} * interval '1 millisecond'`),
            sql`clock_timestamp() < ${deadline.toISOString()}::timestamptz`,
          ),
        )
        .returning({ id: asyncTasks.id }),
    );
    void heartbeat
      .then(([row]) => {
        if (!row) clearInterval(timer);
      })
      .catch((err) => {
        logger.warn('[task-center] 任务执行心跳更新失败', { taskId, err });
      })
      .finally(() => {
        inFlight = false;
      });
  }, TASK_HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
