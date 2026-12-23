// ─── 任务异步作业（延时唤醒/触发器重试/超时）（拆分自 workflow-instances.service.ts）───
import { db } from '../../../db';
import { eq } from 'drizzle-orm';
import { workflowInstances, workflowTasks } from '../../../db/schema';
import type { WorkflowFlowData } from '@zenith/shared/workflow';
import type { DbExecutor } from '../../../db/types';
import { enqueueJob, enqueueWorkflowJobsInTx, type EnqueueJobInput } from '../../../lib/workflow-jobs/engine';
import { computeTimeoutAt } from '../../../lib/workflow-timeout';
import type { WorkflowTriggerNodeConfig } from '@zenith/shared/workflow';
import { runtimeDelayWakeAt } from '../runtime/clock';

/**
 * 子实例结束后入队 subprocess_join 作业唤醒/汇聚父任务（不同步直接调用 resumeParentSubProcess）。
 * 幂等键含 childInst.id，确保每个子实例的结束都触发一次（多实例汇聚靠 reconcile 绝对重算收敛）。
 */
export async function enqueueSubprocessJoin(
  childInst: typeof workflowInstances.$inferSelect,
  executor: DbExecutor = db,
): Promise<void> {
  if (!childInst.parentTaskId || !['approved', 'rejected', 'withdrawn', 'cancelled'].includes(childInst.status)) return;
  await enqueueJob(
    {
      jobType: 'subprocess_join',
      taskId: childInst.parentTaskId,
      instanceId: childInst.parentInstanceId ?? null,
      payload: { parentTaskId: childInst.parentTaskId },
      maxAttempts: 5,
      idempotencyKey: `subprocess_join:${childInst.parentTaskId}:${childInst.id}`,
      tenantId: childInst.tenantId ?? null,
    },
    executor,
  );
}

/** 触发器最大尝试次数：continue=1，block=1+maxRetries（封顶 11） */
function resolveTriggerMaxAttempts(cfg?: WorkflowTriggerNodeConfig): number {
  const onFailure = cfg?.onFailure ?? 'continue';
  if (onFailure === 'continue') return 1;
  return Math.min(11, Math.max(1, (cfg?.maxRetries ?? 0) + 1));
}

/**
 * 为新建任务挂载异步作业（统一作业账本）：延时唤醒、审批超时、触发器派发、外部审批派发。
 * 子流程（spawn/join）仍走既有 maybeSpawnSubProcessChild / 恢复巡检，不在此处理。
 * 默认用 db 执行器（在提交后的事件发射循环中调用）。
 */
type Task = typeof workflowTasks.$inferSelect;
type TaskInstance = {
  id: number;
  flowData: WorkflowFlowData | null;
  formData: Record<string, unknown> | null;
  tenantId: number | null;
};

export async function armTaskAsyncJobs(task: Task, inst: TaskInstance, executor: DbExecutor = db): Promise<void> {
  const job = await taskJob(task, inst, executor);
  if (job) await enqueueJob(job, executor);
}

export async function armNewTasksAsyncJobs(
  tasks: readonly Task[],
  inst: TaskInstance,
  executor: DbExecutor,
): Promise<void> {
  const nodes = new Map(inst.flowData?.nodes.map(({ data }) => [data.key, data]));
  const jobs: EnqueueJobInput[] = [];
  for (const task of tasks) {
    const job = await taskJob(task, inst, executor, nodes);
    if (job) jobs.push(job);
  }
  await enqueueWorkflowJobsInTx(executor, jobs);
}

async function taskJob(
  task: Task,
  inst: TaskInstance,
  executor: DbExecutor,
  nodes?: Map<string, NonNullable<TaskInstance['flowData']>['nodes'][number]['data']>,
): Promise<EnqueueJobInput | undefined> {
  const cfg = nodes ? nodes.get(task.nodeKey) : inst.flowData?.nodes.find((n) => n.data.key === task.nodeKey)?.data;
  if (!cfg) return;
  const tenantId = inst.tenantId ?? null;
  const base = {
    instanceId: inst.id,
    nodeKey: task.nodeKey,
    taskId: task.id,
    tenantId,
    payload: { taskId: task.id },
  } as const;

  if (task.nodeType === 'subProcess') {
    return { ...base, jobType: 'subprocess_spawn', maxAttempts: 5, idempotencyKey: `subprocess_spawn:${task.id}` };
  }
  if (task.nodeType === 'delay' && task.status === 'waiting') {
    return {
      ...base,
      jobType: 'delay_wake',
      runAt: runtimeDelayWakeAt(cfg, inst.formData ?? {}),
      maxAttempts: 3,
      idempotencyKey: `delay_wake:${task.id}`,
    };
  }
  if (task.nodeType === 'trigger') {
    return {
      ...base,
      jobType: 'trigger_dispatch',
      // triggerType 只存在于定义快照的节点配置，读取侧拿不到，随作业落库；
      // nodeName 不复制，读取侧从 workflow_tasks.node_name 取权威值
      payload: { taskId: task.id, triggerType: cfg.triggerConfig?.triggerType ?? 'webhook' },
      maxAttempts: resolveTriggerMaxAttempts(cfg.triggerConfig),
      idempotencyKey: `trigger_dispatch:${task.id}`,
    };
  }
  if (
    task.nodeType === 'approve' &&
    task.status === 'waiting' &&
    task.externalCallbackId &&
    cfg.externalApproval?.enabled
  ) {
    return { ...base, jobType: 'external_dispatch', maxAttempts: 3, idempotencyKey: `external_dispatch:${task.id}` };
  }
  if ((task.nodeType === 'approve' || task.nodeType === 'handler') && task.status === 'pending') {
    if (!task.activatedAt) throw new Error('活动审批任务缺少激活时间');
    const timeoutAt =
      task.slaPausedRemainingMs != null
        ? new Date(Date.now() + task.slaPausedRemainingMs)
        : (task.slaDeadline ?? computeTimeoutAt(cfg.timeout, task.activatedAt));
    if (timeoutAt)
      await executor
        .update(workflowTasks)
        .set({ slaDeadline: timeoutAt, slaPausedRemainingMs: null, slaVersion: task.slaVersion + 1 })
        .where(eq(workflowTasks.id, task.id));
    if (timeoutAt) {
      return {
        ...base,
        jobType: 'task_timeout',
        runAt: timeoutAt,
        maxAttempts: 3,
        idempotencyKey: `task_timeout:${task.id}:${task.activatedAt.getTime()}`,
      };
    }
  }
}
