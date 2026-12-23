import { requirePlatformWorkflowAccess, workflowJobScope } from './workflow-access';
import { issueWorkflowPreview, assertWorkflowPreview } from './operation-preview';
import { workflowJobs } from '../../db/schema';
/**
 * 工作流引擎运维：健康快照采集（platform-wide）+ 历史趋势 + 告警指标源 + 运维恢复动作。
 * - 采集由 pg-boss 定时任务调用，写入 workflow_engine_health_snapshots，供趋势图与告警评估器消费。
 * - 告警指标源（getLatestEngineHealthMetrics）被 monitor-alert 评估器读取（workflowHealth / workflowBacklog）。
 * - 运维动作复用现有恢复函数，全部为幂等恢复扫描。
 */
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { eventConsumerDeliveries, eventOutbox, workflowEngineHealthSnapshots } from '../../db/schema';
import { formatDateTime } from '../../lib/datetime';
import { localTrunc } from '../../lib/datetime-sql';
import logger from '../../lib/logger';
import type {
  WorkflowEngineActionFilter,
  WorkflowEngineActionKey,
  WorkflowEngineActionPreview,
  WorkflowEngineActionResult,
  WorkflowEngineComponentStatus,
  WorkflowEngineHealthHistory,
  WorkflowEngineHealthPoint,
  WorkflowJobType,
} from '@zenith/shared/workflow';
import { wakeEventConsumers } from '../../lib/domain-events';
import { currentUser } from '../../lib/context';
import { isPlatformAdmin } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import {
  getWorkflowEngineIntrospection,
  getWorkflowEngineThresholds,
  severityFromHealth,
} from './workflow-engine-introspection.service';

function backlogOf(queues: Array<{ ready: number; running: number; delayed: number; failed: number }>): number {
  return queues.reduce((sum, q) => sum + q.ready + q.running, 0);
}

/**
 * 采集一次平台级引擎健康快照并落库。无请求上下文（systemWide），由定时任务调用。
 * 返回写入的健康分，便于任务日志摘要。
 */
export async function captureWorkflowEngineHealthSnapshot(): Promise<{
  healthScore: number;
  severity: WorkflowEngineComponentStatus;
  backlog: number;
}> {
  const [snapshot, thresholds] = await Promise.all([
    getWorkflowEngineIntrospection(30, { systemWide: true }),
    getWorkflowEngineThresholds(),
  ]);
  const t = snapshot.telemetry;
  const backlog = backlogOf(snapshot.queues.filter((q) => q.key !== 'humanTasks' && q.key !== 'timeouts'));
  const errorRate = t.events.last24h.total > 0 ? t.events.last24h.failed / t.events.last24h.total : 0;
  const severity = severityFromHealth(t.healthScore, thresholds);
  const criticalCount = snapshot.completeness.criticalTotal;
  const warningCount = snapshot.completeness.warningTotal;

  await db.insert(workflowEngineHealthSnapshots).values({
    healthScore: t.healthScore,
    severity,
    backlog,
    errorRate,
    criticalCount,
    warningCount,
    runningInstances: snapshot.runtime.runningInstances,
  });

  return { healthScore: t.healthScore, severity, backlog };
}

/** 定时任务入口：采集引擎健康快照。快照保留由 `data-retention` 任务统一清理。 */
export async function runWorkflowEngineHealthCapture(): Promise<string> {
  const { healthScore, severity, backlog } = await captureWorkflowEngineHealthSnapshot();
  return `引擎健康采集完成：健康分 ${healthScore} / ${severity} / 积压 ${backlog}`;
}

/**
 * 清理终态实例的执行 Token（保留天数由「数据保留策略」workflow_tokens 配置）。
 * Token 随分支执行持续增长，终态实例的 token 仅供保留期内的 Trace / 诊断回放使用；
 * 超期后分批删除（每批 batchLimit），避免长事务锁表。返回删除总数。
 */
export async function cleanupTerminalInstanceTokens(
  retentionDays = 90,
  batchLimit = 5000,
  maxBatches = 20,
): Promise<number> {
  // 原生 SQL 的时刻参数以 ISO 字符串绑定并显式 ::timestamptz
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60_000).toISOString();
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const res = await db.execute(sql`
      DELETE FROM workflow_tokens
      WHERE id IN (
        SELECT wt.id FROM workflow_tokens wt
        JOIN workflow_instances wi ON wi.id = wt.instance_id
        WHERE wi.status IN ('approved', 'rejected', 'withdrawn', 'cancelled')
          AND wi.updated_at < ${cutoff}::timestamptz
        LIMIT ${batchLimit}
      )
    `);
    const deleted = (res as unknown as { count?: number }).count ?? (Array.isArray(res) ? res.length : 0);
    total += deleted;
    if (deleted < batchLimit) break;
  }
  return total;
}

/** 待清理的终态实例 Token 数量（供数据保留策略预览） */
export async function countTerminalInstanceTokens(retentionDays: number): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60_000).toISOString();
  const res = await db.execute(sql`
    SELECT count(*)::int AS pending
    FROM workflow_tokens wt
    JOIN workflow_instances wi ON wi.id = wt.instance_id
    WHERE wi.status IN ('approved', 'rejected', 'withdrawn', 'cancelled')
      AND wi.updated_at < ${cutoff}::timestamptz
  `);
  const rows = res as unknown as Array<{ pending: number }>;
  return Number(rows[0]?.pending ?? 0);
}

/** 读取近 N 小时健康趋势点（时间升序）。 */
export async function getWorkflowEngineHealthHistory(hours = 24): Promise<WorkflowEngineHealthHistory> {
  await requirePlatformWorkflowAccess();
  const safeHours = Math.max(1, Math.min(hours, 24 * 30));
  const since = new Date(Date.now() - safeHours * 60 * 60_000);
  const [rows, thresholds] = await Promise.all([
    db
      .selectDistinctOn([localTrunc('hour', workflowEngineHealthSnapshots.createdAt)])
      .from(workflowEngineHealthSnapshots)
      .where(gte(workflowEngineHealthSnapshots.createdAt, since))
      .orderBy(
        localTrunc('hour', workflowEngineHealthSnapshots.createdAt),
        desc(workflowEngineHealthSnapshots.createdAt),
      ),
    getWorkflowEngineThresholds(),
  ]);
  const points: WorkflowEngineHealthPoint[] = rows.map((row) => ({
    capturedAt: formatDateTime(row.createdAt),
    healthScore: row.healthScore,
    severity: (row.severity as WorkflowEngineComponentStatus) ?? 'healthy',
    backlog: row.backlog,
    errorRate: row.errorRate,
    criticalCount: row.criticalCount,
    warningCount: row.warningCount,
    runningInstances: row.runningInstances,
  }));
  return {
    points,
    thresholds: {
      healthWarn: thresholds.healthWarn,
      healthCritical: thresholds.healthCritical,
      backlogWarn: thresholds.backlogWarn,
      backlogCritical: thresholds.backlogCritical,
      errorRateWarn: thresholds.errorRateWarn,
      errorRateCritical: thresholds.errorRateCritical,
    },
  };
}

/**
 * 告警指标源：返回最新一条健康快照的 workflowHealth / workflowBacklog，
 * 供 monitor-alert 评估器读取。无快照时回退到健康态（100 / 0），避免误报。
 */
export async function getLatestEngineHealthMetrics(): Promise<{ workflowHealth: number; workflowBacklog: number }> {
  const [row] = await db
    .select({
      healthScore: workflowEngineHealthSnapshots.healthScore,
      backlog: workflowEngineHealthSnapshots.backlog,
    })
    .from(workflowEngineHealthSnapshots)
    .orderBy(desc(workflowEngineHealthSnapshots.createdAt))
    .limit(1);
  return { workflowHealth: row?.healthScore ?? 100, workflowBacklog: row?.backlog ?? 0 };
}

/** 各运维动作固定对应的恢复边界；领域事件消费者不属于 workflow_jobs。 */
const ACTION_META: Record<
  WorkflowEngineActionKey,
  { label: string; jobTypes: WorkflowJobType[]; kind: 'event-consumers' | 'workflow-jobs' }
> = {
  'replay-outbox': { label: '领域事件消费者重试', jobTypes: [], kind: 'event-consumers' },
  'recover-delays': { label: '延时任务兜底（作业账本）', jobTypes: ['delay_wake'], kind: 'workflow-jobs' },
  'recover-subprocess': {
    label: '子流程兜底（作业账本）',
    jobTypes: ['subprocess_spawn', 'subprocess_join'],
    kind: 'workflow-jobs',
  },
  'process-timeouts': { label: '超时任务兜底（作业账本）', jobTypes: ['task_timeout'], kind: 'workflow-jobs' },
  'recover-triggers': { label: '触发器兜底（作业账本）', jobTypes: ['trigger_dispatch'], kind: 'workflow-jobs' },
  'recover-webhooks': { label: 'Webhook 投递兜底（作业账本）', jobTypes: ['webhook_delivery'], kind: 'workflow-jobs' },
};

const ACTION_LIMIT_DEFAULT = 200;
const ACTION_LIMIT_MAX = 500;
function clampActionLimit(value?: number): number {
  if (value == null || !Number.isFinite(value) || value <= 0) return ACTION_LIMIT_DEFAULT;
  return Math.min(Math.floor(value), ACTION_LIMIT_MAX);
}

export function isWorkflowEngineActionKey(value: string): value is WorkflowEngineActionKey {
  return value in ACTION_META;
}

function eventConsumerFilter(filter?: WorkflowEngineActionFilter) {
  return buildWhere(
    sql`(${eventConsumerDeliveries.status} in ('retrying', 'dead') or (${eventConsumerDeliveries.status} = 'running' and ${eventConsumerDeliveries.leaseUntil} <= clock_timestamp()))`,
    filter?.instanceId != null ? sql`${eventOutbox.payload}->>'instanceId' = ${String(filter.instanceId)}` : undefined,
    filter?.olderThanMinutes != null && filter.olderThanMinutes > 0
      ? sql`${eventConsumerDeliveries.runAt} <= clock_timestamp() - ${filter.olderThanMinutes} * interval '1 minute'`
      : undefined,
  );
}

function assertPlatformEventConsumerRecovery(): void {
  if (!isPlatformAdmin(currentUser())) {
    throw new HTTPException(403, { message: '仅平台超管可以恢复领域事件消费者' });
  }
}

async function previewEventConsumerRecovery(filter?: WorkflowEngineActionFilter) {
  assertPlatformEventConsumerRecovery();
  const base = eventConsumerFilter(filter);
  const [row] = await db
    .select({
      duePending: sql<number>`count(*) filter (where ${eventConsumerDeliveries.status} in ('dead', 'retrying') and ${eventConsumerDeliveries.runAt} <= clock_timestamp())`,
      stuckRunning: sql<number>`count(*) filter (where ${eventConsumerDeliveries.status} = 'running' and ${eventConsumerDeliveries.leaseUntil} <= clock_timestamp())`,
      scheduledLater: sql<number>`count(*) filter (where ${eventConsumerDeliveries.status} = 'retrying' and ${eventConsumerDeliveries.runAt} > clock_timestamp())`,
    })
    .from(eventConsumerDeliveries)
    .innerJoin(eventOutbox, eq(eventOutbox.id, eventConsumerDeliveries.eventId))
    .where(base);
  return {
    duePending: Number(row?.duePending ?? 0),
    stuckRunning: Number(row?.stuckRunning ?? 0),
    scheduledLater: Number(row?.scheduledLater ?? 0),
  };
}

async function actionObjects(action: WorkflowEngineActionKey, filter?: WorkflowEngineActionFilter) {
  if (ACTION_META[action].kind === 'event-consumers') {
    assertPlatformEventConsumerRecovery();
    return db
      .select({
        id: eventConsumerDeliveries.id,
        generation: eventConsumerDeliveries.generation,
        status: eventConsumerDeliveries.status,
      })
      .from(eventConsumerDeliveries)
      .innerJoin(eventOutbox, eq(eventOutbox.id, eventConsumerDeliveries.eventId))
      .where(eventConsumerFilter(filter))
      .orderBy(asc(eventConsumerDeliveries.id));
  }
  return db
    .select({ id: workflowJobs.id, generation: workflowJobs.generation, status: workflowJobs.status })
    .from(workflowJobs)
    .where(
      buildWhere(
        await workflowJobScope(),
        inArray(workflowJobs.jobType, ACTION_META[action].jobTypes),
        inArray(workflowJobs.status, ['pending', 'running']),
        filter?.instanceId ? eq(workflowJobs.instanceId, filter.instanceId) : undefined,
      ),
    )
    .orderBy(asc(workflowJobs.id));
}

async function recoverEventConsumers(filter?: WorkflowEngineActionFilter) {
  assertPlatformEventConsumerRecovery();
  const base = eventConsumerFilter(filter);
  const result = await db.transaction(async (tx) => {
    const candidates = await tx
      .select({ id: eventConsumerDeliveries.id })
      .from(eventConsumerDeliveries)
      .innerJoin(eventOutbox, eq(eventOutbox.id, eventConsumerDeliveries.eventId))
      .where(base)
      .orderBy(asc(eventConsumerDeliveries.runAt), asc(eventConsumerDeliveries.id))
      .limit(clampActionLimit(filter?.limit));
    const ids = candidates.map((row) => row.id);
    if (ids.length === 0) return { recovered: 0, requeued: 0, dead: 0 };
    const expired = await tx
      .update(eventConsumerDeliveries)
      .set({
        status: 'retrying',
        lastError: 'Consumer lease recovered by operator',
        runAt: sql`clock_timestamp()`,
        leaseToken: null,
        leaseUntil: null,
      })
      .where(and(inArray(eventConsumerDeliveries.id, ids), eq(eventConsumerDeliveries.status, 'running')))
      .returning({ id: eventConsumerDeliveries.id });
    const requeued = await tx
      .update(eventConsumerDeliveries)
      .set({
        status: 'pending',
        attempts: 0,
        generation: sql`${eventConsumerDeliveries.generation} + 1`,
        runAt: sql`clock_timestamp()`,
        finishedAt: null,
        lastError: null,
        leaseToken: null,
        leaseUntil: null,
      })
      .where(
        and(inArray(eventConsumerDeliveries.id, ids), inArray(eventConsumerDeliveries.status, ['dead', 'retrying'])),
      )
      .returning({ id: eventConsumerDeliveries.id });
    return { recovered: expired.length, requeued: expired.length + requeued.length, dead: 0 };
  });
  await wakeEventConsumers();
  return result;
}

/**
 * 运维动作执行前预览：按 jobType（动作固定）+ 实例 / 入库时长筛选，
 * 统计将被处理的作业（到期 pending + 卡死 running）与未到期作业，并返回样本行。
 */
export async function previewWorkflowEngineAction(
  action: WorkflowEngineActionKey,
  filter?: WorkflowEngineActionFilter,
): Promise<WorkflowEngineActionPreview> {
  const meta = ACTION_META[action];
  const previewToken = issueWorkflowPreview(
    action,
    { instanceId: filter?.instanceId, olderThanMinutes: filter?.olderThanMinutes, limit: filter?.limit },
    await actionObjects(action, filter),
  );
  if (meta.kind === 'event-consumers') {
    const counts = await previewEventConsumerRecovery(filter);
    return {
      previewToken,
      action,
      label: meta.label,
      jobTypes: [],
      ...counts,
      matched: counts.duePending + counts.stuckRunning,
      limit: clampActionLimit(filter?.limit),
      sample: [],
    };
  }
  const { previewDrainableJobs } = await import('../../lib/workflow-jobs');
  const preview = await previewDrainableJobs({
    jobTypes: meta.jobTypes,
    instanceId: filter?.instanceId,
    olderThanMinutes: filter?.olderThanMinutes,
    sampleLimit: 10,
    scope: await workflowJobScope(),
  });
  return {
    previewToken,
    action,
    label: meta.label,
    jobTypes: meta.jobTypes,
    duePending: preview.duePending,
    stuckRunning: preview.stuckRunning,
    scheduledLater: preview.scheduledLater,
    matched: preview.duePending + preview.stuckRunning,
    limit: clampActionLimit(filter?.limit),
    sample: preview.sample,
  };
}

/** 执行一项引擎运维恢复动作（幂等扫描，支持按实例 / 入库时长 / 上限筛选），返回统一结果。 */
export async function runWorkflowEngineAction(
  action: WorkflowEngineActionKey,
  filter?: WorkflowEngineActionFilter,
): Promise<WorkflowEngineActionResult> {
  const meta = ACTION_META[action];
  // 授权失败必须置于结果归一化 catch 之外，向调用方返回 HTTP 403，不能变成 HTTP 200 + ok:false。
  if (meta.kind === 'event-consumers') assertPlatformEventConsumerRecovery();
  if (!filter?.reason?.trim()) throw new HTTPException(400, { message: '请填写恢复原因' });
  assertWorkflowPreview(
    filter.previewToken,
    action,
    { instanceId: filter.instanceId, olderThanMinutes: filter.olderThanMinutes, limit: filter.limit },
    await actionObjects(action, filter),
  );
  try {
    if (meta.kind === 'event-consumers') {
      const r = await recoverEventConsumers(filter);
      const detail = { recovered: r.recovered, requeued: r.requeued, dead: r.dead };
      return {
        action,
        ok: true,
        message: `${meta.label}已提交补投 ${r.requeued} 项，回收 ${r.recovered} 项，重试耗尽 ${r.dead} 项`,
        detail,
      };
    }
    const { drainWorkflowJobs } = await import('../../lib/workflow-jobs');
    const r = await drainWorkflowJobs({
      jobTypes: meta.jobTypes,
      instanceId: filter?.instanceId,
      olderThanMinutes: filter?.olderThanMinutes,
      limit: clampActionLimit(filter?.limit),
      scope: await workflowJobScope(),
    });
    const detail = { recovered: r.recovered, requeued: r.requeued, dead: r.dead };
    return {
      action,
      ok: true,
      message: `${meta.label}已提交补投 ${r.requeued} 项，回收 ${r.recovered} 项，重试耗尽 ${r.dead} 项`,
      detail,
    };
  } catch (err) {
    logger.error('工作流引擎运维动作执行失败', { err, action });
    return {
      action,
      ok: false,
      message: `${meta.label}失败：${err instanceof Error ? err.message : String(err)}`,
      detail: {},
    };
  }
}
