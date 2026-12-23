import { isPlatformAdmin } from '../../lib/tenant';
import { workflowMonitorScope } from './workflow-access';
import { getWorkflowHealthSummary } from './workflow-health.service';
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type {
  WorkflowEngineApdex,
  WorkflowEngineComponent,
  WorkflowEngineComponentStatus,
  WorkflowEngineDefinitionSnapshot,
  WorkflowEngineEventBucket,
  WorkflowEngineHistogramBucket,
  WorkflowEngineInstanceBucket,
  WorkflowEngineIntrospection,
  WorkflowEngineMetric,
  WorkflowEngineQueueKey,
  WorkflowEngineQueueSnapshot,
  WorkflowEngineRuntimeIssue,
  WorkflowEngineRuntimeTask,
  WorkflowEngineScoreFactor,
  WorkflowEngineTelemetry,
  WorkflowEngineThresholds,
  WorkflowEngineTriggerExecution,
  WorkflowEngineOutboxEvent,
  WorkflowFlowData,
  WorkflowInstancePriority,
} from '@zenith/shared/workflow';
import {
  buildWorkflowEngineQueueSnapshot as queueSnapshot,
  worstWorkflowEngineStatus as worstStatus,
} from '@zenith/shared/workflow';
import { db } from '../../db';
import {
  eventConsumerDeliveries,
  eventConsumerAttempts,
  eventOutbox,
  workflowDefinitions,
  workflowInstances,
  workflowJobExecutions,
  workflowJobs,
  workflowTasks,
  workflowTokens,
  users,
} from '../../db/schema';
import { currentUser, hasPermission } from '../../lib/context';
import { getDataScopeCondition } from '../../lib/data-scope';
import { formatDateTime, formatNullableDateTime, parseDateTimeInput } from '../../lib/datetime';
import { getSchedulerIntrospection } from '../../lib/pg-boss-scheduler';
import { getSettings } from '../../lib/settings';
import { tenantCondition } from '../../lib/tenant';
import { getWorkflowEventBusIntrospection } from '../../lib/workflow-event-bus';
import { validateFlowData } from '../../lib/workflow-engine';
import { mapTriggerExecution as mapSharedTriggerExecution } from './workflow-trigger-executions.service';
import { jobExecutionsWithJob } from './workflow-job-execution-helpers';
import { buildWhere } from '../../lib/where-helpers';
import { getWorkflowJobRuntimeStatus } from './workflow-jobs.service';
import { WORKFLOW_JOB_QUEUE } from '../../lib/workflow-jobs/types';
import { parseCronExpression } from '../../lib/lazy-cron-parser';

type ComponentKey = WorkflowEngineComponent['key'];

const COMPONENT_LABELS: Record<ComponentKey, { name: string; description: string }> = {
  dagExecutor: {
    name: 'DAG 执行器',
    description: 'advanceTokens 显式执行 Token 引擎的流程图遍历、网关分支与 fork/join 推进规则。',
  },
  taskMaterializer: {
    name: '任务物化器',
    description: '将引擎输出的 TaskAction 展开成 workflow_tasks 行，并处理审批人、超时、外部审批、触发器等运行态。',
  },
  delayScheduler: {
    name: '延时调度器',
    description: '基于 pg-boss 的 delay 节点唤醒队列与 DB 兜底恢复扫描。',
  },
  timeoutProcessor: {
    name: '超时处理器',
    description: '扫描 pending 且 timeoutAt 到期的审批任务，执行提醒、自动通过/拒绝或升级转交。',
  },
  triggerDispatcher: {
    name: '触发器调度器',
    description:
      '监听 node.entered，对 trigger 节点执行 webhook/callback/updateData/deleteData 副作用，并维护重试状态。',
  },
  externalApprover: {
    name: '外部审批分派',
    description: '监听 task.created，将外部审批任务分派给外部系统，并等待公开回调确认。',
  },
  subProcessRecovery: {
    name: '子流程恢复器',
    description: '扫描子流程 spawn / resume / 多实例汇聚中断场景，保证异步副作用最终收敛。',
  },
  eventBus: {
    name: '事件总线',
    description: '工作流事件注册与消费者目录，负责 node/task/instance 事件的类型和订阅关系。',
  },
  outbox: {
    name: '领域事件 Outbox',
    description: '持久化工作流事件，按消费者独立确认、租约和失败重试。',
  },
  scheduler: {
    name: 'pg-boss 调度器',
    description: '承载用户 Cron、系统周期任务、延时唤醒队列和工作流恢复扫描。',
  },
};

function ageMinutes(value: Date | null | undefined, now = new Date()): number | null {
  if (!value) return null;
  return Math.max(0, Math.floor((now.getTime() - value.getTime()) / 60_000));
}

function isDateTimeDue(value: string | null | undefined, boundary: Date): boolean {
  const parsed = parseDateTimeInput(value);
  return parsed != null && parsed.getTime() <= boundary.getTime();
}

function metric(
  label: string,
  value: number | string,
  status?: WorkflowEngineComponentStatus,
  hint?: string | null,
  unit?: string | null,
): WorkflowEngineMetric {
  return { label, value, status: status ?? null, hint: hint ?? null, unit: unit ?? null };
}

function countBy<T extends string>(values: T[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, value) => {
    acc[value] = (acc[value] ?? 0) + 1;
    return acc;
  }, {});
}

function validateDefinitions(rows: Array<typeof workflowDefinitions.$inferSelect>): WorkflowEngineDefinitionSnapshot {
  const nodeTypes: string[] = [];
  let edgeCount = 0;
  const invalidDefinitions: WorkflowEngineDefinitionSnapshot['invalidDefinitions'] = [];
  for (const row of rows) {
    const flowData = row.flowData as WorkflowFlowData | null;
    if (flowData?.nodes) {
      nodeTypes.push(...flowData.nodes.map((node) => node.data.type));
      edgeCount += Array.isArray(flowData.edges) ? flowData.edges.length : 0;
    }
    const validation = validateFlowData(flowData as WorkflowFlowData);
    if (!validation.valid) {
      invalidDefinitions.push({
        definitionId: row.id,
        name: row.name,
        status: row.status,
        version: row.version,
        errors: validation.errors,
      });
    }
  }
  return {
    total: rows.length,
    published: rows.filter((row) => row.status === 'published').length,
    invalid: invalidDefinitions.length,
    invalidPublished: invalidDefinitions.filter((row) => row.status === 'published').length,
    nodeTypeCounts: countBy(nodeTypes),
    edgeCount,
    invalidDefinitions: invalidDefinitions.slice(0, 50),
  };
}

function mapRuntimeTask(
  row: {
    queue: WorkflowEngineQueueKey;
    taskId: number;
    instanceId: number;
    instanceTitle: string;
    serialNo: string | null;
    definitionId: number;
    definitionName: string | null;
    nodeKey: string;
    nodeName: string;
    nodeType: (typeof workflowTasks.$inferSelect)['nodeType'];
    status: (typeof workflowTasks.$inferSelect)['status'];
    assigneeId: number | null;
    assigneeName: string | null;
    assigneeAvatar: string | null;
    priority: string;
    externalCallbackId: string | null;
    externalDispatchStatus: WorkflowEngineRuntimeTask['externalDispatchStatus'];
    triggerDispatchStatus: WorkflowEngineRuntimeTask['triggerDispatchStatus'];
    triggerAttempt: number;
    triggerNextRetryAt: Date | null;
    triggerLastError: string | null;
    timeoutAt: Date | null;
    wakeAt: Date | null;
    createdAt: Date;
  },
  now: Date,
): WorkflowEngineRuntimeTask {
  return {
    queue: row.queue,
    taskId: row.taskId,
    instanceId: row.instanceId,
    instanceTitle: row.instanceTitle,
    serialNo: row.serialNo ?? null,
    definitionId: row.definitionId,
    definitionName: row.definitionName ?? '—',
    nodeKey: row.nodeKey,
    nodeName: row.nodeName,
    nodeType: row.nodeType ?? null,
    status: row.status,
    assigneeId: row.assigneeId ?? null,
    assigneeName: row.assigneeName ?? null,
    assigneeAvatar: row.assigneeAvatar ?? null,
    priority: (row.priority || 'normal') as WorkflowInstancePriority,
    externalCallbackId: row.externalCallbackId ?? null,
    externalDispatchStatus: row.externalDispatchStatus ?? null,
    triggerDispatchStatus: row.triggerDispatchStatus ?? null,
    triggerAttempt: row.triggerAttempt ?? 0,
    triggerNextRetryAt: formatNullableDateTime(row.triggerNextRetryAt),
    triggerLastError: row.triggerLastError ?? null,
    timeoutAt: formatNullableDateTime(row.timeoutAt),
    wakeAt: formatNullableDateTime(row.wakeAt),
    ageMinutes: ageMinutes(row.createdAt, now) ?? 0,
    createdAt: formatDateTime(row.createdAt),
  };
}

function mapTriggerExecution(row: {
  execution: typeof workflowJobExecutions.$inferSelect;
  job: typeof workflowJobs.$inferSelect;
  nodeName: string | null;
  instanceTitle?: string | null;
}): WorkflowEngineTriggerExecution {
  return {
    ...mapSharedTriggerExecution(row),
    instanceTitle: row.instanceTitle ?? null,
  };
}

function mapOutboxEvent(
  row: { delivery: typeof eventConsumerDeliveries.$inferSelect; event: typeof eventOutbox.$inferSelect },
  now: Date,
): WorkflowEngineOutboxEvent {
  const payload = row.event.payload;
  const rawInstanceId = payload.instanceId;
  const rawTask = payload.task;
  const rawTaskId = rawTask && typeof rawTask === 'object' && 'id' in rawTask ? (rawTask as { id?: unknown }).id : null;
  const status =
    row.delivery.status === 'succeeded' || row.delivery.status === 'skipped'
      ? 'success'
      : row.delivery.status === 'running'
        ? 'processing'
        : row.delivery.status === 'dead'
          ? 'failed'
          : row.delivery.status;
  return {
    id: row.delivery.id,
    eventId: row.event.eventId,
    eventType: row.event.eventType,
    instanceId: typeof rawInstanceId === 'number' ? rawInstanceId : null,
    instanceTitle: typeof row.event.scope.label === 'string' ? row.event.scope.label : null,
    taskId: typeof rawTaskId === 'number' ? rawTaskId : null,
    status,
    attempts: row.delivery.attempts,
    errorMessage: row.delivery.lastError ?? null,
    nextRetryAt: row.delivery.status === 'retrying' ? formatDateTime(row.delivery.runAt) : null,
    processedAt: row.delivery.finishedAt ? formatDateTime(row.delivery.finishedAt) : null,
    ageMinutes: ageMinutes(row.event.occurredAt, now) ?? 0,
    createdAt: formatDateTime(row.event.occurredAt),
  };
}

function component(
  key: ComponentKey,
  status: WorkflowEngineComponentStatus,
  metrics: WorkflowEngineMetric[],
  internals?: Record<string, unknown>,
): WorkflowEngineComponent {
  const meta = COMPONENT_LABELS[key];
  return {
    key,
    name: meta.name,
    description: meta.description,
    status,
    metrics,
    internals: internals ?? null,
  };
}

const SCHEDULER_TZ = 'Asia/Shanghai';

function nextCronRun(cron: string, from: Date): string | null {
  try {
    return formatDateTime(parseCronExpression(cron.trim(), { currentDate: from, tz: SCHEDULER_TZ }).next().toDate());
  } catch {
    return null;
  }
}

/**
 * 引擎健康分 0-100：以 100 为基准，按运行时问题严重程度与队列饱和/陈旧度扣分。
 * 返回最终分值与扣分归因（让健康分可解释），用于顶部 Stat 面板 + 解释 tooltip。
 */
function computeHealthScore(
  issues: WorkflowEngineRuntimeIssue[],
  _queues: WorkflowEngineQueueSnapshot[],
): { score: number; breakdown: WorkflowEngineScoreFactor[] } {
  let score = 100;
  const breakdown: WorkflowEngineScoreFactor[] = [];
  const criticalIssues = issues.filter((i) => i.severity === 'critical').length;
  const warningIssues = issues.filter((i) => i.severity === 'warning').length;
  if (criticalIssues > 0) {
    const delta = criticalIssues * 12;
    score -= delta;
    breakdown.push({ reason: `严重问题 ×${criticalIssues}`, delta, severity: 'critical' });
  }
  if (warningIssues > 0) {
    const delta = warningIssues * 4;
    score -= delta;
    breakdown.push({ reason: `警告问题 ×${warningIssues}`, delta, severity: 'warning' });
  }
  return { score: Math.max(0, Math.min(100, Math.round(score))), breakdown };
}

/** 读取可配置阈值（运行时设置 workflow.engine），缺省即 schema 默认值。 */
export async function getWorkflowEngineThresholds(): Promise<WorkflowEngineThresholds & { apdexThresholdMs: number }> {
  return (await getSettings('workflow')).engine;
}
/** 综合严重级别：按健康分档位映射（健康分已综合 issue/queue 扣分）。 */
export function severityFromHealth(score: number, thresholds: WorkflowEngineThresholds): WorkflowEngineComponentStatus {
  if (score >= thresholds.healthWarn) return 'healthy';
  if (score >= thresholds.healthCritical) return 'warning';
  return 'critical';
}

const LATENCY_BUCKETS: Array<{ label: string; min: number; max: number | null }> = [
  { label: '<50ms', min: 0, max: 50 },
  { label: '50-100ms', min: 50, max: 100 },
  { label: '100-250ms', min: 100, max: 250 },
  { label: '250-500ms', min: 250, max: 500 },
  { label: '500ms-1s', min: 500, max: 1000 },
  { label: '1-5s', min: 1000, max: 5000 },
  { label: '≥5s', min: 5000, max: null },
];

/** 将 7 个桶计数数组映射为直方图结构。 */
function buildHistogram(counts: number[]): WorkflowEngineHistogramBucket[] {
  return LATENCY_BUCKETS.map((b, i) => ({ label: b.label, min: b.min, max: b.max, count: counts[i] ?? 0 }));
}

/** 由满意/容忍/沮丧计数计算 Apdex。 */
function buildApdex(
  satisfied: number,
  tolerating: number,
  frustrated: number,
  thresholdMs: number,
): WorkflowEngineApdex {
  const total = satisfied + tolerating + frustrated;
  const score = total > 0 ? (satisfied + tolerating / 2) / total : null;
  return {
    score: score != null ? Math.round(score * 1000) / 1000 : null,
    thresholdMs,
    satisfied,
    tolerating,
    frustrated,
    total,
  };
}

const HOUR_MS = 60 * 60 * 1000;
const SERIES_HOURS = 24;
/** 单次内省拉取的时序明细行上限（manual 刷新的诊断端点，体量可控） */

/** 生成对齐到整点的近 N 小时桶（含当前小时），桶时间用 formatDateTime 统一格式输出。 */
function makeHourSlots(now: Date, count = SERIES_HOURS): Array<{ start: number; hour: string }> {
  const currentHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const slots: Array<{ start: number; hour: string }> = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const start = currentHour - i * HOUR_MS;
    slots.push({ start, hour: formatDateTime(new Date(start)) });
  }
  return slots;
}

function slotIndexOf(value: Date | null | undefined, firstStart: number): number {
  if (!value) return -1;
  return Math.floor((value.getTime() - firstStart) / HOUR_MS);
}

function buildEventSeries(rows: Array<{ createdAt: Date; status: string }>, now: Date): WorkflowEngineEventBucket[] {
  const slots = makeHourSlots(now);
  const firstStart = slots[0]?.start ?? now.getTime();
  const out = slots.map((slot) => ({ hour: slot.hour, total: 0, success: 0, failed: 0 }));
  for (const row of rows) {
    const idx = slotIndexOf(row.createdAt, firstStart);
    if (idx < 0 || idx >= out.length) continue;
    out[idx].total += 1;
    if (row.status === 'success' || row.status === 'succeeded' || row.status === 'skipped') out[idx].success += 1;
    else if (row.status === 'failed' || row.status === 'dead') out[idx].failed += 1;
  }
  return out;
}

function buildInstanceSeries(
  rows: Array<{ createdAt: Date; updatedAt: Date | null; status: string }>,
  now: Date,
  terminalStatuses: readonly string[],
): WorkflowEngineInstanceBucket[] {
  const slots = makeHourSlots(now);
  const firstStart = slots[0]?.start ?? now.getTime();
  const out = slots.map((slot) => ({ hour: slot.hour, created: 0, completed: 0 }));
  const terminal = new Set(terminalStatuses);
  for (const row of rows) {
    const createdIdx = slotIndexOf(row.createdAt, firstStart);
    if (createdIdx >= 0 && createdIdx < out.length) out[createdIdx].created += 1;
    if (terminal.has(row.status)) {
      const completedIdx = slotIndexOf(row.updatedAt, firstStart);
      if (completedIdx >= 0 && completedIdx < out.length) out[completedIdx].completed += 1;
    }
  }
  return out;
}

export async function getWorkflowEngineIntrospection(
  thresholdMinutes = 30,
  options: { systemWide?: boolean } = {},
): Promise<WorkflowEngineIntrospection> {
  const now = new Date();
  const threshold = Math.max(1, Math.min(thresholdMinutes, 24 * 60));
  const dueSoon = new Date(now.getTime() + 24 * 60 * 60_000);
  // systemWide：定时采集等无请求上下文场景，平台级统计，跳过租户/数据权限过滤。
  const systemWide = options.systemWide === true;
  const user = systemWide ? null : currentUser();
  const platform =
    systemWide ||
    !!(
      user &&
      isPlatformAdmin(user) &&
      user.viewingTenantId == null &&
      (await hasPermission('workflow:engine:platform'))
    );
  const assigneeUsers = alias(users, 'workflow_engine_task_assignee');
  const externalJob = alias(workflowJobs, 'workflow_engine_external_job');
  const triggerJob = alias(workflowJobs, 'workflow_engine_trigger_job');
  const timeoutJob = alias(workflowJobs, 'workflow_engine_timeout_job');
  const delayJob = alias(workflowJobs, 'workflow_engine_delay_job');
  const instTenant = user ? tenantCondition(workflowInstances, user) : undefined;
  const defTenant = user ? tenantCondition(workflowDefinitions, user) : undefined;
  const outboxTenant = user ? tenantCondition(eventOutbox, user) : undefined;
  const taskScope = user
    ? await getDataScopeCondition({
        currentUserId: user.userId,
        deptColumn: users.departmentId,
        ownerColumn: workflowInstances.initiatorId,
      })
    : undefined;

  // 实例口径 = 租户 + 数据权限；任务口径在其上叠加「实例运行中」
  const instanceBaseWhere = buildWhere(instTenant, taskScope);
  const taskBaseWhere = buildWhere(eq(workflowInstances.status, 'running'), instTenant, taskScope);

  const since1h = new Date(now.getTime() - 60 * 60_000);
  const since24h = new Date(now.getTime() - 24 * 60 * 60_000);
  const since48h = new Date(now.getTime() - 48 * 60 * 60_000);
  const thresholds = await getWorkflowEngineThresholds();
  const apdexT = thresholds.apdexThresholdMs;
  // 消费者处理延迟：事件发生到该消费者终结；复用于 P95/P99/直方图/Apdex。
  const evLatency = sql`extract(epoch from (${eventConsumerDeliveries.finishedAt} - ${eventOutbox.occurredAt})) * 1000`;
  const evDone24h = and(
    inArray(eventConsumerDeliveries.status, ['succeeded', 'skipped']),
    gte(eventOutbox.occurredAt, since24h),
  );
  const trDone24h = and(
    eq(workflowJobExecutions.jobType, 'trigger_dispatch'),
    eq(workflowJobExecutions.status, 'succeeded'),
    isNotNull(workflowJobExecutions.durationMs),
    gte(workflowJobExecutions.createdAt, since24h),
  );
  const trDuration = sql`${workflowJobExecutions.durationMs}`;
  const terminalStatuses = ['approved', 'rejected', 'withdrawn', 'cancelled'] as const;
  const canceledStatuses = ['withdrawn', 'cancelled'] as const;
  const outboxScopeWhere = buildWhere(
    outboxTenant,
    eq(eventOutbox.domain, 'workflow'),
    user
      ? sql`exists (${db
          .select({ id: workflowInstances.id })
          .from(workflowInstances)
          .where(
            buildWhere(
              await workflowMonitorScope(),
              sql`${eventOutbox.orderingKey} = 'workflow:' || ${workflowInstances.id}::text`,
            ),
          )})`
      : undefined,
  );
  const triggerScopeWhere = buildWhere(eq(workflowJobExecutions.jobType, 'trigger_dispatch'), instTenant, taskScope);

  const [
    definitions,
    runningInstanceRows,
    activeInstanceRows,
    runtimeTaskRows,
    triggerRows,
    outboxRows,
    eventStatsRows,
    triggerStatsRows,
    instanceStatsRows,
    eventSeriesRows,
    instanceSeriesRows,
  ] = await Promise.all([
    db.select().from(workflowDefinitions).where(defTenant),
    db
      .select({
        instanceId: workflowInstances.id,
        title: workflowInstances.title,
        serialNo: workflowInstances.serialNo,
        definitionId: workflowInstances.definitionId,
        definitionName: workflowDefinitions.name,
        currentNodeKey: workflowInstances.currentNodeKey,
        createdAt: workflowInstances.createdAt,
      })
      .from(workflowInstances)
      .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(and(instanceBaseWhere, eq(workflowInstances.status, 'running'))),
    db
      .select({ instanceId: workflowTasks.instanceId })
      .from(workflowTasks)
      .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(and(taskBaseWhere, inArray(workflowTasks.status, ['pending', 'waiting']))),
    db
      .select({
        taskId: workflowTasks.id,
        instanceId: workflowTasks.instanceId,
        instanceTitle: workflowInstances.title,
        serialNo: workflowInstances.serialNo,
        definitionId: workflowInstances.definitionId,
        definitionName: workflowDefinitions.name,
        nodeKey: workflowTasks.nodeKey,
        nodeName: workflowTasks.nodeName,
        nodeType: workflowTasks.nodeType,
        status: workflowTasks.status,
        assigneeId: workflowTasks.assigneeId,
        assigneeName: assigneeUsers.nickname,
        assigneeAvatar: assigneeUsers.avatar,
        priority: workflowInstances.priority,
        externalCallbackId: workflowTasks.externalCallbackId,
        externalDispatchStatus: sql<WorkflowEngineRuntimeTask['externalDispatchStatus']>`
        case
          when ${externalJob.status} = 'pending' then 'pending'
          when ${externalJob.status} = 'running' then 'dispatched'
          when ${externalJob.status} = 'succeeded' then 'dispatched'
          when ${externalJob.status} in ('failed', 'dead') then 'failed'
          else null
        end`,
        triggerDispatchStatus: sql<WorkflowEngineRuntimeTask['triggerDispatchStatus']>`
        case
          when ${triggerJob.id} is null then null
          when ${triggerJob.status} = 'succeeded' then 'success'
          when ${triggerJob.status} = 'running' then 'running'
          when ${triggerJob.status} in ('dead', 'canceled') then 'failed'
          when ${triggerJob.attempts} < ${triggerJob.maxAttempts}
            then case when ${triggerJob.attempts} > 0 then 'retrying' else 'pending' end
          else 'failed'
        end`,
        triggerAttempt: sql<number>`coalesce(${triggerJob.attempts}, 0)`.mapWith(Number),
        triggerNextRetryAt: triggerJob.runAt,
        triggerLastError: triggerJob.lastError,
        timeoutAt: workflowTasks.slaDeadline,
        wakeAt: delayJob.runAt,
        createdAt: workflowTasks.createdAt,
      })
      .from(workflowTasks)
      .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
      .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .leftJoin(assigneeUsers, eq(workflowTasks.assigneeId, assigneeUsers.id))
      .leftJoin(
        externalJob,
        and(eq(externalJob.taskId, workflowTasks.id), eq(externalJob.jobType, 'external_dispatch')),
      )
      .leftJoin(triggerJob, and(eq(triggerJob.taskId, workflowTasks.id), eq(triggerJob.jobType, 'trigger_dispatch')))
      .leftJoin(timeoutJob, and(eq(timeoutJob.taskId, workflowTasks.id), eq(timeoutJob.jobType, 'task_timeout')))
      .leftJoin(delayJob, and(eq(delayJob.taskId, workflowTasks.id), eq(delayJob.jobType, 'delay_wake')))
      .where(
        and(
          taskBaseWhere,
          or(
            eq(workflowTasks.status, 'pending'),
            eq(workflowTasks.status, 'waiting'),
            inArray(externalJob.status, ['failed', 'dead']),
            inArray(triggerJob.status, ['failed', 'dead']),
          )!,
        ),
      )
      .orderBy(asc(workflowTasks.createdAt)),
    jobExecutionsWithJob({
      execution: workflowJobExecutions,
      job: workflowJobs,
      nodeName: workflowTasks.nodeName,
      instanceTitle: workflowInstances.title,
    })
      .innerJoin(workflowInstances, eq(workflowJobs.instanceId, workflowInstances.id))
      .leftJoin(workflowTasks, eq(workflowJobs.taskId, workflowTasks.id))
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(
        buildWhere(
          instTenant,
          taskScope,
          eq(workflowJobExecutions.jobType, 'trigger_dispatch'),
          notInArray(workflowJobExecutions.status, ['succeeded']),
          // 活动问题只关注近 24h 的失败执行：历史失败已沉淀在作业账本/死信，避免长期压制健康分
          gte(workflowJobExecutions.createdAt, since24h),
        ),
      )
      .orderBy(desc(workflowJobExecutions.id)),
    db
      .select({ delivery: eventConsumerDeliveries, event: eventOutbox })
      .from(eventConsumerDeliveries)
      .innerJoin(eventOutbox, eq(eventOutbox.id, eventConsumerDeliveries.eventId))
      .where(buildWhere(outboxScopeWhere, notInArray(eventConsumerDeliveries.status, ['succeeded', 'skipped'])))
      .orderBy(desc(eventConsumerDeliveries.id)),
    db
      .select({
        total1h: sql<number>`count(*) filter (where ${gte(eventOutbox.occurredAt, since1h)})`.mapWith(Number),
        success1h:
          sql<number>`count(*) filter (where ${and(inArray(eventConsumerDeliveries.status, ['succeeded', 'skipped']), gte(eventOutbox.occurredAt, since1h))})`.mapWith(
            Number,
          ),
        failed1h:
          sql<number>`count(*) filter (where ${and(eq(eventConsumerDeliveries.status, 'dead'), gte(eventOutbox.occurredAt, since1h))})`.mapWith(
            Number,
          ),
        total24h: sql<number>`count(*) filter (where ${gte(eventOutbox.occurredAt, since24h)})`.mapWith(Number),
        success24h:
          sql<number>`count(*) filter (where ${and(inArray(eventConsumerDeliveries.status, ['succeeded', 'skipped']), gte(eventOutbox.occurredAt, since24h))})`.mapWith(
            Number,
          ),
        failed24h:
          sql<number>`count(*) filter (where ${and(eq(eventConsumerDeliveries.status, 'dead'), gte(eventOutbox.occurredAt, since24h))})`.mapWith(
            Number,
          ),
        totalPrev24h:
          sql<number>`count(*) filter (where ${and(gte(eventOutbox.occurredAt, since48h), lt(eventOutbox.occurredAt, since24h))})`.mapWith(
            Number,
          ),
        successPrev24h:
          sql<number>`count(*) filter (where ${and(inArray(eventConsumerDeliveries.status, ['succeeded', 'skipped']), gte(eventOutbox.occurredAt, since48h), lt(eventOutbox.occurredAt, since24h))})`.mapWith(
            Number,
          ),
        failedPrev24h:
          sql<number>`count(*) filter (where ${and(eq(eventConsumerDeliveries.status, 'dead'), gte(eventOutbox.occurredAt, since48h), lt(eventOutbox.occurredAt, since24h))})`.mapWith(
            Number,
          ),
        pendingRetry:
          sql<number>`count(*) filter (where ${inArray(eventConsumerDeliveries.status, ['pending', 'running', 'retrying'])})`.mapWith(
            Number,
          ),
        avgLatencyMs: sql<number | null>`avg(${evLatency}) filter (where ${evDone24h})`.mapWith(Number),
        p95LatencyMs: sql<
          number | null
        >`percentile_cont(0.95) within group (order by ${evLatency}) filter (where ${evDone24h})`.mapWith(Number),
        p99LatencyMs: sql<
          number | null
        >`percentile_cont(0.99) within group (order by ${evLatency}) filter (where ${evDone24h})`.mapWith(Number),
        h0: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} < 50)`.mapWith(Number),
        h1: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} >= 50 and ${evLatency} < 100)`.mapWith(
          Number,
        ),
        h2: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} >= 100 and ${evLatency} < 250)`.mapWith(
          Number,
        ),
        h3: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} >= 250 and ${evLatency} < 500)`.mapWith(
          Number,
        ),
        h4: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} >= 500 and ${evLatency} < 1000)`.mapWith(
          Number,
        ),
        h5: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} >= 1000 and ${evLatency} < 5000)`.mapWith(
          Number,
        ),
        h6: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} >= 5000)`.mapWith(Number),
        apdexSatisfied: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} <= ${apdexT})`.mapWith(Number),
        apdexTolerating:
          sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} > ${apdexT} and ${evLatency} <= ${apdexT * 4})`.mapWith(
            Number,
          ),
        apdexFrustrated: sql<number>`count(*) filter (where ${evDone24h} and ${evLatency} > ${apdexT * 4})`.mapWith(
          Number,
        ),
      })
      .from(eventConsumerDeliveries)
      .innerJoin(eventOutbox, eq(eventOutbox.id, eventConsumerDeliveries.eventId))
      .where(outboxScopeWhere),
    jobExecutionsWithJob({
      total24h: sql<number>`count(*) filter (where ${gte(workflowJobExecutions.createdAt, since24h)})`.mapWith(Number),
      success24h:
        sql<number>`count(*) filter (where ${and(eq(workflowJobExecutions.status, 'succeeded'), gte(workflowJobExecutions.createdAt, since24h))})`.mapWith(
          Number,
        ),
      failed24h:
        sql<number>`count(*) filter (where ${and(eq(workflowJobExecutions.status, 'failed'), gte(workflowJobExecutions.createdAt, since24h))})`.mapWith(
          Number,
        ),
      retrying24h:
        sql<number>`count(*) filter (where ${and(eq(workflowJobExecutions.status, 'failed'), sql`${workflowJobs.attempts} < ${workflowJobs.maxAttempts}`, gte(workflowJobExecutions.createdAt, since24h))})`.mapWith(
          Number,
        ),
      totalPrev24h:
        sql<number>`count(*) filter (where ${and(gte(workflowJobExecutions.createdAt, since48h), lt(workflowJobExecutions.createdAt, since24h))})`.mapWith(
          Number,
        ),
      successPrev24h:
        sql<number>`count(*) filter (where ${and(eq(workflowJobExecutions.status, 'succeeded'), gte(workflowJobExecutions.createdAt, since48h), lt(workflowJobExecutions.createdAt, since24h))})`.mapWith(
          Number,
        ),
      failedPrev24h:
        sql<number>`count(*) filter (where ${and(eq(workflowJobExecutions.status, 'failed'), gte(workflowJobExecutions.createdAt, since48h), lt(workflowJobExecutions.createdAt, since24h))})`.mapWith(
          Number,
        ),
      retryingPrev24h:
        sql<number>`count(*) filter (where ${and(eq(workflowJobExecutions.status, 'failed'), sql`${workflowJobs.attempts} < ${workflowJobs.maxAttempts}`, gte(workflowJobExecutions.createdAt, since48h), lt(workflowJobExecutions.createdAt, since24h))})`.mapWith(
          Number,
        ),
      avgDurationMs: sql<number | null>`avg(${trDuration}) filter (where ${trDone24h})`.mapWith(Number),
      p95DurationMs: sql<
        number | null
      >`percentile_cont(0.95) within group (order by ${trDuration}) filter (where ${trDone24h})`.mapWith(Number),
      p99DurationMs: sql<
        number | null
      >`percentile_cont(0.99) within group (order by ${trDuration}) filter (where ${trDone24h})`.mapWith(Number),
      th0: sql<number>`count(*) filter (where ${trDone24h} and ${trDuration} < 50)`.mapWith(Number),
      th1: sql<number>`count(*) filter (where ${trDone24h} and ${trDuration} >= 50 and ${trDuration} < 100)`.mapWith(
        Number,
      ),
      th2: sql<number>`count(*) filter (where ${trDone24h} and ${trDuration} >= 100 and ${trDuration} < 250)`.mapWith(
        Number,
      ),
      th3: sql<number>`count(*) filter (where ${trDone24h} and ${trDuration} >= 250 and ${trDuration} < 500)`.mapWith(
        Number,
      ),
      th4: sql<number>`count(*) filter (where ${trDone24h} and ${trDuration} >= 500 and ${trDuration} < 1000)`.mapWith(
        Number,
      ),
      th5: sql<number>`count(*) filter (where ${trDone24h} and ${trDuration} >= 1000 and ${trDuration} < 5000)`.mapWith(
        Number,
      ),
      th6: sql<number>`count(*) filter (where ${trDone24h} and ${trDuration} >= 5000)`.mapWith(Number),
    })
      .innerJoin(workflowInstances, eq(workflowJobs.instanceId, workflowInstances.id))
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(triggerScopeWhere),
    db
      .select({
        createdLast24h: sql<number>`count(*) filter (where ${gte(workflowInstances.createdAt, since24h)})`.mapWith(
          Number,
        ),
        completedLast24h:
          sql<number>`count(*) filter (where ${and(inArray(workflowInstances.status, [...terminalStatuses]), gte(workflowInstances.completedAt, since24h))})`.mapWith(
            Number,
          ),
        canceledLast24h:
          sql<number>`count(*) filter (where ${and(inArray(workflowInstances.status, [...canceledStatuses]), gte(workflowInstances.completedAt, since24h))})`.mapWith(
            Number,
          ),
        createdPrev24h:
          sql<number>`count(*) filter (where ${and(gte(workflowInstances.createdAt, since48h), lt(workflowInstances.createdAt, since24h))})`.mapWith(
            Number,
          ),
        completedPrev24h:
          sql<number>`count(*) filter (where ${and(inArray(workflowInstances.status, [...terminalStatuses]), gte(workflowInstances.completedAt, since48h), lt(workflowInstances.completedAt, since24h))})`.mapWith(
            Number,
          ),
      })
      .from(workflowInstances)
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(instanceBaseWhere),
    db
      .select({ createdAt: eventOutbox.occurredAt, status: eventConsumerDeliveries.status })
      .from(eventConsumerDeliveries)
      .innerJoin(eventOutbox, eq(eventOutbox.id, eventConsumerDeliveries.eventId))
      .where(buildWhere(outboxScopeWhere, gte(eventOutbox.occurredAt, since24h))),
    db
      .select({
        createdAt: workflowInstances.createdAt,
        updatedAt: workflowInstances.completedAt,
        status: workflowInstances.status,
      })
      .from(workflowInstances)
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(
        buildWhere(
          instanceBaseWhere,
          or(
            gte(workflowInstances.createdAt, since24h),
            and(inArray(workflowInstances.status, [...terminalStatuses]), gte(workflowInstances.completedAt, since24h)),
          )!,
        ),
      ),
  ]);

  const definitionsSnapshot = validateDefinitions(definitions);
  const activeInstanceIds = new Set(activeInstanceRows.map((row) => row.instanceId));
  const runningInstanceIds = runningInstanceRows.map((row) => row.instanceId);
  const activeTokenCount =
    runningInstanceIds.length > 0
      ? await db.$count(
          workflowTokens,
          and(inArray(workflowTokens.instanceId, runningInstanceIds), eq(workflowTokens.status, 'active')),
        )
      : 0;
  const runningWithoutActiveTasks = runningInstanceRows
    .filter((row) => !activeInstanceIds.has(row.instanceId))
    .map((row) => ({
      instanceId: row.instanceId,
      title: row.title,
      serialNo: row.serialNo ?? null,
      definitionId: row.definitionId,
      definitionName: row.definitionName ?? null,
      currentNodeKey: row.currentNodeKey ?? null,
      ageMinutes: ageMinutes(row.createdAt, now) ?? 0,
      createdAt: formatDateTime(row.createdAt),
    }));

  const waitingSubTaskIds = runtimeTaskRows
    .filter((row) => row.nodeType === 'subProcess' && row.status === 'waiting')
    .map((row) => row.taskId);
  const children = waitingSubTaskIds.length
    ? await db
        .select({ parentTaskId: workflowInstances.parentTaskId, status: workflowInstances.status })
        .from(workflowInstances)
        .where(inArray(workflowInstances.parentTaskId, waitingSubTaskIds))
    : [];
  const backgroundSubTaskIds = new Set(
    waitingSubTaskIds.filter((id) => {
      const group = children.filter((child) => child.parentTaskId === id);
      return (
        !group.length ||
        group.every((child) => ['approved', 'rejected', 'cancelled', 'withdrawn'].includes(child.status))
      );
    }),
  );
  const jobRuntime = await getWorkflowJobRuntimeStatus();
  const runtimeTasks: WorkflowEngineRuntimeTask[] = runtimeTaskRows.flatMap((row) => {
    const queues: WorkflowEngineQueueKey[] = [];
    if (row.status === 'pending' && row.nodeType !== 'trigger') queues.push('humanTasks');
    if (row.nodeType === 'delay' && row.status === 'waiting') queues.push('delayWakeups');
    if (row.status === 'pending' && row.timeoutAt && row.timeoutAt <= now) queues.push('timeouts');
    if (row.nodeType === 'trigger') queues.push('triggerDispatch');
    if (row.externalCallbackId || row.externalDispatchStatus) queues.push('externalApprovals');
    if (row.nodeType === 'subProcess' && row.status === 'waiting' && backgroundSubTaskIds.has(row.taskId))
      queues.push('subProcessJoin');
    return queues.map((queue) => mapRuntimeTask({ ...row, queue }, now));
  });
  const triggerExecutions = triggerRows.map((row) => mapTriggerExecution(row));
  const outboxEvents = outboxRows.map((row) => mapOutboxEvent(row, now));
  const eventBus = getWorkflowEventBusIntrospection();
  const scheduler = getSchedulerIntrospection();

  const pendingTasks = runtimeTasks.filter((task) => task.queue === 'humanTasks');
  const delayTasks = runtimeTasks.filter((task) => task.queue === 'delayWakeups');
  const overdueDelayTasks = delayTasks.filter((task) => isDateTimeDue(task.wakeAt, now));
  const timeoutTasks = runtimeTasks.filter((task) => task.queue === 'timeouts');
  const triggerTasks = runtimeTasks.filter((task) => task.queue === 'triggerDispatch');
  const externalTasks = runtimeTasks.filter((task) => task.queue === 'externalApprovals');
  const subProcessTasks = runtimeTasks.filter((task) => task.queue === 'subProcessJoin');
  const pendingOutbox = outboxEvents.filter((event) => event.status === 'pending');
  const retryingOutbox = outboxEvents.filter((event) => event.status === 'retrying' || event.status === 'processing');
  const failedOutbox = outboxEvents.filter((event) => event.status === 'failed');
  const workflowJobsDrainRegistered =
    scheduler.systemRecurringJobs.some((item) => item.name === 'workflow-jobs-drain') ||
    scheduler.systemQueueWorkers.some(
      (item) => item.name === WORKFLOW_JOB_QUEUE || item.name === 'workflow-jobs-drain',
    );

  const queues = [
    queueSnapshot({
      key: 'humanTasks',
      name: '人工任务队列',
      ready: pendingTasks.length,
      oldestAgeMinutes: pendingTasks.length ? Math.max(...pendingTasks.map((task) => task.ageMinutes)) : null,
      details: {
        dueSoon: runtimeTasks.filter((task) => task.queue === 'humanTasks' && isDateTimeDue(task.timeoutAt, dueSoon))
          .length,
      },
    }),
    queueSnapshot({
      key: 'delayWakeups',
      name: '延时唤醒队列',
      delayed: Math.max(0, delayTasks.length - overdueDelayTasks.length),
      ready: overdueDelayTasks.length,
      oldestAgeMinutes: overdueDelayTasks.length ? Math.max(...overdueDelayTasks.map((task) => task.ageMinutes)) : null,
    }),
    queueSnapshot({
      key: 'timeouts',
      name: '超时处理队列',
      ready: timeoutTasks.length,
      oldestAgeMinutes: timeoutTasks.length ? Math.max(...timeoutTasks.map((task) => task.ageMinutes)) : null,
    }),
    queueSnapshot({
      key: 'triggerDispatch',
      name: '触发器调度队列',
      ready: triggerTasks.filter(
        (task) => task.triggerDispatchStatus === null || task.triggerDispatchStatus === 'pending',
      ).length,
      running: triggerTasks.filter((task) => task.triggerDispatchStatus === 'running').length,
      delayed: triggerTasks.filter((task) => task.triggerDispatchStatus === 'retrying').length,
      failed: triggerTasks.filter((task) => task.triggerDispatchStatus === 'failed').length,
      oldestAgeMinutes: triggerTasks.length ? Math.max(...triggerTasks.map((task) => task.ageMinutes)) : null,
    }),
    queueSnapshot({
      key: 'externalApprovals',
      name: '外部审批分派队列',
      ready: externalTasks.filter((task) => task.externalDispatchStatus === 'pending').length,
      running: externalTasks.filter((task) => task.externalDispatchStatus === 'dispatched').length,
      failed: externalTasks.filter(
        (task) => task.externalDispatchStatus === 'failed' || task.externalDispatchStatus === 'fallback',
      ).length,
      oldestAgeMinutes: externalTasks.length ? Math.max(...externalTasks.map((task) => task.ageMinutes)) : null,
    }),
    queueSnapshot({
      key: 'subProcessJoin',
      name: '子流程汇聚队列',
      ready: subProcessTasks.length,
      oldestAgeMinutes: subProcessTasks.length ? Math.max(...subProcessTasks.map((task) => task.ageMinutes)) : null,
    }),
    queueSnapshot({
      key: 'eventOutbox',
      name: '领域事件 Outbox',
      ready: pendingOutbox.length,
      delayed: retryingOutbox.length,
      failed: failedOutbox.length,
      oldestAgeMinutes: outboxEvents.length ? Math.max(...outboxEvents.map((event) => event.ageMinutes)) : null,
    }),
  ];

  const health = await getWorkflowHealthSummary(threshold, { systemWide, allIssues: true });
  const issues: WorkflowEngineRuntimeIssue[] = health.issues.map((issue) => ({
    id: issue.fingerprint ?? issue.id,
    component: issue.type.startsWith('trigger')
      ? 'triggerDispatcher'
      : issue.type.startsWith('external')
        ? 'externalApprover'
        : issue.type.startsWith('subprocess')
          ? 'subProcessRecovery'
          : issue.type.startsWith('workflow_event')
            ? 'outbox'
            : issue.type.startsWith('delay')
              ? 'delayScheduler'
              : issue.type === 'task_timeout_overdue'
                ? 'timeoutProcessor'
                : 'taskMaterializer',
    severity: issue.severity,
    title: issue.title,
    description: issue.description,
    refType: issue.type.startsWith('workflow_event') ? 'outbox' : issue.taskId ? 'task' : 'instance',
    refId: issue.taskId ?? issue.instanceId ?? undefined,
    instanceId: issue.instanceId,
    ageMinutes: issue.ageMinutes,
    createdAt: issue.createdAt,
    metadata: issue.evidence,
  }));

  const componentStatusByIssue = (key: ComponentKey): WorkflowEngineComponentStatus =>
    worstStatus(
      issues
        .filter((issue) => issue.component === key)
        .map((issue) => (issue.severity === 'info' ? 'healthy' : issue.severity)),
    );
  if (
    platform &&
    jobRuntime.backlog > 0 &&
    (jobRuntime.activeWorkers === 0 || (jobRuntime.oldestDueSeconds ?? 0) >= 30)
  ) {
    issues.unshift({
      id: 'scheduler:workflow-ledger-backlog',
      component: 'scheduler',
      refType: 'scheduler',
      severity: jobRuntime.activeWorkers === 0 || (jobRuntime.oldestDueSeconds ?? 0) >= 120 ? 'critical' : 'warning',
      title: jobRuntime.activeWorkers === 0 ? '工作流到期作业没有执行 Worker' : '工作流后台作业领取延迟',
      description: `到期待处理 ${jobRuntime.backlog} 项，最老等待 ${Math.floor(jobRuntime.oldestDueSeconds ?? 0)} 秒；不包含人工审批等待。`,
      metadata: {
        dueCount: jobRuntime.backlog,
        oldestDueSeconds: jobRuntime.oldestDueSeconds,
        queueP95Ms: jobRuntime.queueP95Ms,
      },
    });
  }
  const queueStatus = (key: WorkflowEngineQueueKey) => queues.find((queue) => queue.key === key)?.status ?? 'healthy';

  const components: WorkflowEngineComponent[] = [
    component(
      'dagExecutor',
      componentStatusByIssue('dagExecutor'),
      [
        metric('定义总数', definitionsSnapshot.total),
        metric('已发布', definitionsSnapshot.published),
        metric(
          '校验失败',
          definitionsSnapshot.invalid,
          definitionsSnapshot.invalidPublished > 0
            ? 'critical'
            : definitionsSnapshot.invalid > 0
              ? 'warning'
              : 'healthy',
        ),
        metric(
          '节点数',
          Object.values(definitionsSnapshot.nodeTypeCounts).reduce((sum, value) => sum + value, 0),
        ),
        metric('连线数', definitionsSnapshot.edgeCount),
      ],
      { nodeTypeCounts: definitionsSnapshot.nodeTypeCounts },
    ),
    component('taskMaterializer', componentStatusByIssue('taskMaterializer'), [
      metric('运行实例', runningInstanceRows.length),
      metric(
        '无活动任务实例',
        runningWithoutActiveTasks.length,
        runningWithoutActiveTasks.length > 0 ? 'critical' : 'healthy',
      ),
      metric('活动任务', activeInstanceRows.length),
      metric('活动 Token', activeTokenCount),
    ]),
    component(
      'delayScheduler',
      worstStatus([queueStatus('delayWakeups'), workflowJobsDrainRegistered ? 'healthy' : 'warning']),
      [
        metric('等待唤醒', delayTasks.length),
        metric('已到期', overdueDelayTasks.length, overdueDelayTasks.length > 0 ? 'warning' : 'healthy'),
        metric(
          '队列 worker',
          workflowJobsDrainRegistered ? '已注册' : '未注册',
          workflowJobsDrainRegistered ? 'healthy' : 'warning',
        ),
      ],
    ),
    component(
      'timeoutProcessor',
      worstStatus([queueStatus('timeouts'), workflowJobsDrainRegistered ? 'healthy' : 'warning']),
      [
        metric('待处理超时', timeoutTasks.length, timeoutTasks.length > 0 ? 'warning' : 'healthy'),
        metric('近 24h 到期', pendingTasks.filter((task) => isDateTimeDue(task.timeoutAt, dueSoon)).length),
        metric(
          'Job Drain',
          workflowJobsDrainRegistered ? '已注册' : '未注册',
          workflowJobsDrainRegistered ? 'healthy' : 'warning',
        ),
      ],
    ),
    component(
      'triggerDispatcher',
      worstStatus([queueStatus('triggerDispatch'), componentStatusByIssue('triggerDispatcher')]),
      [
        metric('任务数', triggerTasks.length),
        metric('重试中', triggerTasks.filter((task) => task.triggerDispatchStatus === 'retrying').length),
        metric(
          '失败',
          triggerTasks.filter((task) => task.triggerDispatchStatus === 'failed').length,
          triggerTasks.some((task) => task.triggerDispatchStatus === 'failed') ? 'critical' : 'healthy',
        ),
        metric('失败执行记录', triggerExecutions.filter((item) => item.status === 'failed').length),
      ],
    ),
    component(
      'externalApprover',
      worstStatus([queueStatus('externalApprovals'), componentStatusByIssue('externalApprover')]),
      [
        metric('等待外部回调', externalTasks.filter((task) => task.status === 'waiting').length),
        metric(
          '分派失败',
          externalTasks.filter((task) => task.externalDispatchStatus === 'failed').length,
          externalTasks.some((task) => task.externalDispatchStatus === 'failed') ? 'critical' : 'healthy',
        ),
        metric('fallback', externalTasks.filter((task) => task.externalDispatchStatus === 'fallback').length),
      ],
    ),
    component(
      'subProcessRecovery',
      worstStatus([queueStatus('subProcessJoin'), componentStatusByIssue('subProcessRecovery')]),
      [
        metric('等待汇聚', subProcessTasks.length),
        metric(
          '作业处理器',
          workflowJobsDrainRegistered ? '已注册' : '未注册',
          workflowJobsDrainRegistered ? 'healthy' : 'warning',
        ),
      ],
    ),
    component(
      'eventBus',
      eventBus.totalListenerCount > 0 ? 'healthy' : 'critical',
      [
        metric('监听器总数', eventBus.totalListenerCount, eventBus.totalListenerCount > 0 ? 'healthy' : 'critical'),
        metric('事件类型', eventBus.listeners.length),
      ],
      { listeners: eventBus.listeners },
    ),
    component('outbox', worstStatus([queueStatus('eventOutbox'), componentStatusByIssue('outbox')]), [
      metric('pending', pendingOutbox.length),
      metric('retrying', retryingOutbox.length),
      metric('failed', failedOutbox.length, failedOutbox.length > 0 ? 'critical' : 'healthy'),
    ]),
    component(
      'scheduler',
      worstStatus([scheduler.initialized ? 'healthy' : 'critical', componentStatusByIssue('scheduler')]),
      [
        metric('初始化', scheduler.initialized ? '是' : '否', scheduler.initialized ? 'healthy' : 'critical'),
        metric('运行中 Job', scheduler.runningJobCount),
        metric('系统周期任务', scheduler.systemRecurringJobs.length),
        metric('系统队列 Worker', scheduler.systemQueueWorkers.length),
        metric('到期业务作业', jobRuntime.backlog),
        metric('最老领取等待(秒)', Math.floor(jobRuntime.oldestDueSeconds ?? 0)),
        metric('排队 p95(ms)', jobRuntime.queueP95Ms ?? '—'),
      ],
      { wip: scheduler.wip },
    ),
  ];

  const eventStats = eventStatsRows[0] ?? {
    total1h: 0,
    success1h: 0,
    failed1h: 0,
    total24h: 0,
    success24h: 0,
    failed24h: 0,
    totalPrev24h: 0,
    successPrev24h: 0,
    failedPrev24h: 0,
    pendingRetry: 0,
    avgLatencyMs: null,
    p95LatencyMs: null,
    p99LatencyMs: null,
    h0: 0,
    h1: 0,
    h2: 0,
    h3: 0,
    h4: 0,
    h5: 0,
    h6: 0,
    apdexSatisfied: 0,
    apdexTolerating: 0,
    apdexFrustrated: 0,
  };
  const triggerStats = triggerStatsRows[0] ?? {
    total24h: 0,
    success24h: 0,
    failed24h: 0,
    retrying24h: 0,
    totalPrev24h: 0,
    successPrev24h: 0,
    failedPrev24h: 0,
    retryingPrev24h: 0,
    avgDurationMs: null,
    p95DurationMs: null,
    p99DurationMs: null,
    th0: 0,
    th1: 0,
    th2: 0,
    th3: 0,
    th4: 0,
    th5: 0,
    th6: 0,
  };
  const instanceStats = instanceStatsRows[0] ?? {
    createdLast24h: 0,
    completedLast24h: 0,
    canceledLast24h: 0,
    createdPrev24h: 0,
    completedPrev24h: 0,
  };
  const eventSeries = buildEventSeries(eventSeriesRows, now);
  const instanceSeries = buildInstanceSeries(instanceSeriesRows, now, terminalStatuses);
  const { score: healthScore, breakdown: scoreBreakdown } = computeHealthScore(issues, queues);

  const uniqueEvents24h = await db.$count(
    eventOutbox,
    buildWhere(outboxScopeWhere, gte(eventOutbox.occurredAt, since24h)),
  );
  const [attemptCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(eventConsumerAttempts)
    .innerJoin(eventConsumerDeliveries, eq(eventConsumerAttempts.deliveryId, eventConsumerDeliveries.id))
    .innerJoin(eventOutbox, eq(eventConsumerDeliveries.eventId, eventOutbox.id))
    .where(buildWhere(outboxScopeWhere, gte(eventConsumerAttempts.startedAt, since24h)));
  const telemetry: WorkflowEngineTelemetry = {
    healthScore,
    scoreBreakdown,
    apdex: buildApdex(eventStats.apdexSatisfied, eventStats.apdexTolerating, eventStats.apdexFrustrated, apdexT),
    events: {
      uniqueEvents24h,
      deliveries24h: eventStats.total24h,
      attempts24h: Number(attemptCount?.count ?? 0),
      last1h: { total: eventStats.total1h, success: eventStats.success1h, failed: eventStats.failed1h },
      last24h: { total: eventStats.total24h, success: eventStats.success24h, failed: eventStats.failed24h },
      prev24h: { total: eventStats.totalPrev24h, success: eventStats.successPrev24h, failed: eventStats.failedPrev24h },
      pendingRetry: eventStats.pendingRetry,
      avgLatencyMs: eventStats.avgLatencyMs != null ? Math.round(eventStats.avgLatencyMs) : null,
      p95LatencyMs: eventStats.p95LatencyMs != null ? Math.round(eventStats.p95LatencyMs) : null,
      p99LatencyMs: eventStats.p99LatencyMs != null ? Math.round(eventStats.p99LatencyMs) : null,
      latencyHistogram: buildHistogram([
        eventStats.h0,
        eventStats.h1,
        eventStats.h2,
        eventStats.h3,
        eventStats.h4,
        eventStats.h5,
        eventStats.h6,
      ]),
      series24h: eventSeries,
    },
    triggers: {
      last24h: {
        total: triggerStats.total24h,
        success: triggerStats.success24h,
        failed: triggerStats.failed24h,
        retrying: triggerStats.retrying24h,
      },
      prev24h: {
        total: triggerStats.totalPrev24h,
        success: triggerStats.successPrev24h,
        failed: triggerStats.failedPrev24h,
        retrying: triggerStats.retryingPrev24h,
      },
      avgDurationMs: triggerStats.avgDurationMs != null ? Math.round(triggerStats.avgDurationMs) : null,
      p95DurationMs: triggerStats.p95DurationMs != null ? Math.round(triggerStats.p95DurationMs) : null,
      p99DurationMs: triggerStats.p99DurationMs != null ? Math.round(triggerStats.p99DurationMs) : null,
      durationHistogram: buildHistogram([
        triggerStats.th0,
        triggerStats.th1,
        triggerStats.th2,
        triggerStats.th3,
        triggerStats.th4,
        triggerStats.th5,
        triggerStats.th6,
      ]),
    },
    instances: {
      running: runningInstanceRows.length,
      createdLast24h: instanceStats.createdLast24h,
      completedLast24h: instanceStats.completedLast24h,
      canceledLast24h: instanceStats.canceledLast24h,
      createdPrev24h: instanceStats.createdPrev24h,
      completedPrev24h: instanceStats.completedPrev24h,
      series24h: instanceSeries,
    },
    recurringJobs: (platform ? scheduler.systemRecurringJobs : []).map((job) => ({
      name: job.name,
      cronExpression: job.cronExpression,
      registeredAt: job.registeredAt,
      nextRunAt: nextCronRun(job.cronExpression, now),
    })),
  };

  return {
    scope: platform ? 'platform' : 'business',
    ruleVersion: 'workflow-health-v2',
    completeness: {
      issuesTotal: issues.length,
      criticalTotal: issues.filter((i) => i.severity === 'critical').length,
      warningTotal: issues.filter((i) => i.severity === 'warning').length,
      issuesReturned: Math.min(issues.length, 100),
      tasksTotal: runtimeTasks.length,
      tasksReturned: Math.min(runtimeTasks.length, 300),
      truncated: issues.length > 100 || runtimeTasks.length > 300,
    },
    healthy: issues.length === 0 && healthScore >= thresholds.healthWarn,
    generatedAt: formatDateTime(now),
    thresholdMinutes: threshold,
    thresholds: {
      healthWarn: thresholds.healthWarn,
      healthCritical: thresholds.healthCritical,
      backlogWarn: thresholds.backlogWarn,
      backlogCritical: thresholds.backlogCritical,
      errorRateWarn: thresholds.errorRateWarn,
      errorRateCritical: thresholds.errorRateCritical,
    },
    telemetry,
    components: components.filter((item) => platform || (item.key !== 'scheduler' && item.key !== 'eventBus')),
    queues,
    definitions: definitionsSnapshot,
    eventBus: !platform ? { totalListenerCount: 0, listeners: [] } : eventBus,
    scheduler: !platform
      ? {
          ...scheduler,
          initialized: false,
          runningJobCount: 0,
          node: { id: '', hostname: '', pid: 0, roles: [] },
          registeredHandlers: [],
          warnings: [],
          systemRecurringJobs: [],
          systemQueueWorkers: [],
          wip: [],
        }
      : scheduler,
    runtime: {
      runningInstances: runningInstanceRows.length,
      activeTokens: activeTokenCount,
      runningWithoutActiveTasks,
      taskQueue: runtimeTasks.slice(0, 300),
      triggerExecutions,
      outboxEvents,
    },
    issues: issues.slice(0, 100),
  };
}
