import { getTaskHandler } from './registry';

const DEFAULT_EXECUTION_TIMEOUT_MS = 10 * 60_000;
const MAX_JOB_EXPIRE_SECONDS = 1_209_600;
const EXPIRE_GRACE_SECONDS = 60;

/** pg-boss job IDs are unique even for standard queues; singletonKey alone is not. */
export function asyncTaskDispatchOptions(task: {
  id: number;
  dispatchToken: string;
  taskType?: string;
  tenantId?: number | null;
}) {
  const handler = task.taskType ? getTaskHandler(task.taskType) : undefined;
  const executionTimeoutMs = Math.max(handler?.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS, 60_000);
  // pg-boss 过期只作进程崩溃/队列异常清理兜底：必须晚于任务中心自身的硬超时（执行观测仍以业务行为准）
  const expireInSeconds = Math.min(Math.ceil(executionTimeoutMs / 1000) + EXPIRE_GRACE_SECONDS, MAX_JOB_EXPIRE_SECONDS);
  return {
    id: task.dispatchToken,
    singletonKey: `async-task-${task.id}`,
    retryLimit: 0,
    retentionSeconds: 60 * 60 * 24,
    expireInSeconds,
    ...(task.tenantId != null ? { group: { id: `tenant:${task.tenantId}` } } : {}),
  };
}
export function dispatchNeedsReplacement(state: string | null): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled';
}
