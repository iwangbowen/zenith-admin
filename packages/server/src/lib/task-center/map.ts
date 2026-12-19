import { isAsyncTaskTerminal, type AsyncTask, type AsyncTaskItem } from '@zenith/shared/tasks';
import type { AsyncTaskRow, asyncTaskItems } from '../../db/schema';
import { formatNullableDateTime, formatTimestamps } from '../datetime';
import { sendToUser } from '../ws-manager';
import { sendToUserReliable } from '../ws-outbox';
import logger from '../logger';
import { getTaskTypeMeta } from './registry';

type AsyncTaskRowWithCreator = AsyncTaskRow & {
  createdByUser?: { nickname: string | null; username: string } | null;
};
/** Internal publication snapshots are never part of task list/detail/WS payloads. */
export function publicAsyncTaskPayload(payload: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const { configurationCapture: _configurationCapture, configurationCaptures: _configurationCaptures, ...visible } = payload ?? {};
  return visible;
}

export function mapAsyncTask(row: AsyncTaskRowWithCreator): AsyncTask {
  return {
    id: row.id,
    taskType: row.taskType,
    title: row.title,
    module: getTaskTypeMeta(row.taskType)?.module ?? null,
    status: row.status,
    payload: publicAsyncTaskPayload(row.payload),
    totalCount: row.totalCount ?? null,
    processedCount: row.processedCount,
    failedCount: row.failedCount,
    progressNote: row.progressNote ?? null,
    result: row.result ?? null,
    errorMessage: row.errorMessage ?? null,
    cancelRequested: row.cancelRequested,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    retryDelayMs: row.retryDelayMs,
    nextRunAt: formatNullableDateTime(row.nextRunAt),
    createdBy: row.createdBy ?? null,
    createdByName: row.createdByUser?.nickname || row.createdByUser?.username || null,
    tenantId: row.tenantId ?? null,
    correlationId: row.correlationId ?? null,
    startedAt: formatNullableDateTime(row.startedAt),
    completedAt: formatNullableDateTime(row.completedAt),
    ...formatTimestamps(row),
  };
}

/** 任务子项（逐条处理明细）→ 契约实体；任务中心列表与 CMS 发布 / 分发的明细视图共用 */
export function mapAsyncTaskItem(row: typeof asyncTaskItems.$inferSelect): AsyncTaskItem {
  return {
    id: row.id,
    taskId: row.taskId,
    itemKey: row.itemKey,
    label: row.label ?? null,
    status: row.status,
    message: row.message ?? null,
    data: row.data ?? null,
    attempt: row.attempt,
    ...formatTimestamps(row),
  };
}

/** 进度 WS 推送最小间隔（毫秒），避免逐条任务刷屏；状态变更总是立即推送 */
const PUSH_THROTTLE_MS = 300;
const lastPushAt = new Map<number, number>();

/** 向创建者所有会话提示重新拉取，记录读取仍由各会话的当前权限决定。 */
export function pushTaskProgress(
  row: Pick<AsyncTaskRowWithCreator, 'id' | 'status' | 'createdBy'>,
  opts?: { force?: boolean },
): void {
  const createdBy = row.createdBy;
  if (!createdBy) return;
  const now = Date.now();
  const terminal = isAsyncTaskTerminal(row.status);
  const force = opts?.force === true || terminal;
  if (!force && now - (lastPushAt.get(row.id) ?? 0) < PUSH_THROTTLE_MS) return;
  if (terminal) lastPushAt.delete(row.id);
  else lastPushAt.set(row.id, now);
  if (terminal) {
    // 终态是用户必须感知的一次性事件：落可靠发件箱，断线重连补投（进度 tick 仍走直推）
    void sendToUserReliable(createdBy, { type: 'task:changed', payload: { stateChanged: true } })
      .catch((err) => {
        // 落库失败时回退直推：在线用户仍能收到终态提示，离线用户靠重新打开任务列表兜底
        logger.warn('[task-center] 终态可靠投递失败，回退直推', err);
        sendToUser(createdBy, { type: 'task:changed', payload: { stateChanged: true } });
      });
  } else {
    sendToUser(createdBy, { type: 'task:changed', payload: { stateChanged: force } });
  }
}
