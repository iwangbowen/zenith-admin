import { tenantCondition } from '../../lib/tenant';
import { currentUser } from '../../lib/context';
import { workflowJobScope } from './workflow-access';
import { HTTPException } from 'hono/http-exception';
import { assertWorkflowPreview, issueWorkflowPreview } from './operation-preview';
import { workflowEngineContract, type WorkflowJobRuntimeStatus } from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { JobStuckItem } from '@zenith/shared/platform';
import { percentOf } from '@zenith/shared/core';
import { WORKFLOW_JOB_TYPES, summarizeWorkflowJobChain, workflowJobCapabilities } from '@zenith/shared/workflow';
import {
  and,
  asc,
  avg,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  min,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../db';
import {
  workflowJobs,
  workflowJobExecutions,
  workflowInstances,
  workflowDefinitions,
  systemSchedulerNodes,
} from '../../db/schema';
import type { WorkflowJobRow, WorkflowJobExecutionRow } from '../../db/schema';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import { formatDateTime, formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { retryJob, skipJob } from '../../lib/workflow-jobs/engine';
import { expiredWorkflowJobCondition } from '../../lib/workflow-jobs/engine';
import { buildListResult } from '../../lib/list-query';
import { requireRow } from '../../lib/db-assert';
import { WORKFLOW_JOB_QUEUES } from '../../lib/workflow-jobs/types';
import type { JobSourceRawSummary } from '../../lib/job-monitor/registry';

export const WORKFLOW_JOB_STUCK_GRACE_MS = 60_000;

/** 租约 / 执行截止到期后再给回收器一分钟，避免正常回收被判卡死。 */
export function stuckWorkflowJobCondition(asOf = new Date()) {
  const cutoff = new Date(asOf.getTime() - WORKFLOW_JOB_STUCK_GRACE_MS);
  return and(
    eq(workflowJobs.status, 'running'),
    or(
      lt(workflowJobs.leaseUntil, cutoff),
      lt(workflowJobs.executionDeadline, cutoff),
      and(
        isNull(workflowJobs.leaseUntil),
        lt(
          sql`coalesce(${workflowJobs.lockedAt}, ${workflowJobs.updatedAt})`,
          sql.param(cutoff, workflowJobs.updatedAt),
        ),
      ),
    ),
  );
}

/** 成败按执行尝试结束时间统计，账本的 updatedAt 会被重试和人工操作修改。 */
export async function getWorkflowJobHealth(): Promise<JobSourceRawSummary> {
  const now = new Date();
  const since = new Date(now.getTime() - 86_400_000);
  const hour = new Date(now.getTime() - 3_600_000);
  const due = and(eq(workflowJobs.status, 'pending'), lte(workflowJobs.runAt, now));
  const [[jobs], [executions]] = await Promise.all([
    db
      .select({
        pending: sql<number>`count(*) filter (where ${due})::int`,
        running: sql<number>`count(*) filter (where ${workflowJobs.status} = 'running')::int`,
        stuck: sql<number>`count(*) filter (where ${stuckWorkflowJobCondition(now)})::int`,
        dead: sql<number>`count(*) filter (where ${workflowJobs.status} = 'dead')::int`,
        oldestPendingAgeSec: sql<
          number | null
        >`floor(extract(epoch from (${sql.param(now, workflowJobs.runAt)}::timestamptz - min(${workflowJobs.runAt}) filter (where ${due}))))::int`,
      })
      .from(workflowJobs)
      .where(inArray(workflowJobs.status, ['pending', 'running', 'dead'])),
    db
      .select({
        failed24h: sql<number>`count(*) filter (where ${workflowJobExecutions.status} = 'failed')::int`,
        succeeded24h: sql<number>`count(*) filter (where ${workflowJobExecutions.status} = 'succeeded')::int`,
        failed1h: sql<number>`count(*) filter (where ${workflowJobExecutions.status} = 'failed' and ${workflowJobExecutions.finishedAt} >= ${sql.param(hour, workflowJobs.runAt)})::int`,
      })
      .from(workflowJobExecutions)
      .where(
        and(
          inArray(workflowJobExecutions.status, ['failed', 'succeeded']),
          gte(workflowJobExecutions.finishedAt, since),
        ),
      ),
  ]);
  return {
    counts: {
      pending: jobs?.pending ?? 0,
      running: jobs?.running ?? 0,
      stuck: jobs?.stuck ?? 0,
      dead: jobs?.dead ?? 0,
      failed24h: executions?.failed24h ?? 0,
      succeeded24h: executions?.succeeded24h ?? 0,
    },
    oldestPendingAgeSec: jobs?.oldestPendingAgeSec ?? null,
    failed1h: executions?.failed1h ?? 0,
    issues: [],
  };
}

export async function listStuckWorkflowJobs(limit: number): Promise<JobStuckItem[]> {
  const now = new Date();
  const rows = await db
    .select({
      id: workflowJobs.id,
      jobType: workflowJobs.jobType,
      status: workflowJobs.status,
      lockedAt: workflowJobs.lockedAt,
      updatedAt: workflowJobs.updatedAt,
      createdAt: workflowJobs.createdAt,
      lockedBy: workflowJobs.lockedBy,
      lastError: workflowJobs.lastError,
      nodeKey: workflowJobs.nodeKey,
      instanceTitle: workflowInstances.title,
    })
    .from(workflowJobs)
    .leftJoin(workflowInstances, eq(workflowInstances.id, workflowJobs.instanceId))
    .where(stuckWorkflowJobCondition(now))
    .orderBy(workflowJobs.lockedAt, workflowJobs.id)
    .limit(limit);
  return rows.map((row) => ({
    source: 'workflow-job',
    refId: String(row.id),
    title: row.instanceTitle ? `${row.instanceTitle} / ${row.jobType}` : row.jobType,
    status: row.status,
    startedAt: formatNullableDateTime(row.lockedAt),
    lastSeenAt: formatDateTime(row.updatedAt),
    ageSec: Math.max(0, Math.floor((now.getTime() - (row.lockedAt ?? row.createdAt).getTime()) / 1000)),
    nodeId: row.lockedBy,
    detail: row.lastError ?? row.nodeKey,
    drillDown: { path: '/workflow/monitor?tab=jobs&status=running', label: '查看流程作业' },
  }));
}

function mapJob(row: WorkflowJobRow, extra?: { instanceTitle?: string | null; definitionName?: string | null }) {
  return {
    id: row.id,
    jobType: row.jobType,
    status: row.status,
    instanceId: row.instanceId ?? null,
    instanceTitle: extra?.instanceTitle ?? null,
    definitionName: extra?.definitionName ?? null,
    taskId: row.taskId ?? null,
    nodeKey: row.nodeKey ?? null,
    idempotencyKey: row.idempotencyKey ?? null,
    correlationId: row.correlationId ?? null,
    payload: (row.payload ?? {}) as Record<string, unknown>,
    priority: row.priority,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    generation: row.generation,
    executionTimeoutMs: row.executionTimeoutMs,
    runAt: formatDateTime(row.runAt),
    lockedAt: formatNullableDateTime(row.lockedAt),
    lockedBy: row.lockedBy ?? null,
    leaseUntil: formatNullableDateTime(row.leaseUntil),
    executionDeadline: formatNullableDateTime(row.executionDeadline),
    effectStatus: row.effectStatus,
    effectEvidence: row.effectEvidence ?? null,
    capabilities: workflowJobCapabilities(row),
    lastError: row.lastError ?? null,
    result: (row.result ?? null) as Record<string, unknown> | null,
    tenantId: row.tenantId ?? null,
    ...formatTimestamps(row),
  };
}

function mapExecution(row: WorkflowJobExecutionRow) {
  return {
    id: row.id,
    jobId: row.jobId,
    jobType: row.jobType,
    attempt: row.attempt,
    generation: row.generation,
    status: row.status,
    requestUrl: row.requestUrl ?? null,
    requestMethod: row.requestMethod ?? null,
    requestBody: row.requestBody ?? null,
    responseStatus: row.responseStatus ?? null,
    responseBody: row.responseBody ?? null,
    errorMessage: row.errorMessage ?? null,
    durationMs: row.durationMs ?? null,
    startedAt: formatNullableDateTime(row.startedAt),
    finishedAt: formatNullableDateTime(row.finishedAt),
    createdAt: formatDateTime(row.createdAt),
  };
}

export async function listWorkflowJobs(query: QueryOutputOf<typeof workflowEngineContract.jobs>) {
  const { page, pageSize } = query;
  const where = buildWhere(
    await workflowJobScope(),
    query.jobType ? eq(workflowJobs.jobType, query.jobType) : undefined,
    query.status ? eq(workflowJobs.status, query.status) : undefined,
    query.instanceId != null ? eq(workflowJobs.instanceId, query.instanceId) : undefined,
    keywordCondition(
      query.keyword,
      [workflowJobs.idempotencyKey, workflowJobs.correlationId, workflowJobs.nodeKey],
      'ilike',
    ),
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(workflowJobs, where),
    rows: () =>
      withPagination(
        db
          .select({
            job: workflowJobs,
            instanceTitle: workflowInstances.title,
            definitionName: workflowDefinitions.name,
          })
          .from(workflowJobs)
          .leftJoin(workflowInstances, eq(workflowJobs.instanceId, workflowInstances.id))
          .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
          .where(where)
          .orderBy(
            query.sortBy
              ? query.sortOrder === 'asc'
                ? asc(workflowJobs.createdAt)
                : desc(workflowJobs.createdAt)
              : desc(workflowJobs.id),
          )
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => mapJob(r.job, { instanceTitle: r.instanceTitle, definitionName: r.definitionName }),
  });
}

export async function getWorkflowJobDetail(id: number) {
  const [row] = await db
    .select({ job: workflowJobs, instanceTitle: workflowInstances.title, definitionName: workflowDefinitions.name })
    .from(workflowJobs)
    .leftJoin(workflowInstances, eq(workflowJobs.instanceId, workflowInstances.id))
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .where(buildWhere(eq(workflowJobs.id, id), await workflowJobScope()))
    .limit(1);
  requireRow(row, '作业不存在');
  const execs = await db
    .select()
    .from(workflowJobExecutions)
    .where(eq(workflowJobExecutions.jobId, id))
    .orderBy(desc(workflowJobExecutions.id));
  return {
    ...mapJob(row.job, { instanceTitle: row.instanceTitle, definitionName: row.definitionName }),
    executions: execs.map(mapExecution),
  };
}

/**
 * 链路视图：返回同一 correlationId 关联的全部作业（按创建时间升序，即一次操作触发的完整异步 fan-out，
 * 含跨实例/子流程串联）+ 每个作业的执行明细 + 状态统计。
 */
export async function getWorkflowJobChain(correlationId: string) {
  const rows = await db
    .select({ job: workflowJobs, instanceTitle: workflowInstances.title, definitionName: workflowDefinitions.name })
    .from(workflowJobs)
    .leftJoin(workflowInstances, eq(workflowJobs.instanceId, workflowInstances.id))
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .where(buildWhere(eq(workflowJobs.correlationId, correlationId), await workflowJobScope()))
    .orderBy(asc(workflowJobs.createdAt), asc(workflowJobs.id));
  const jobIds = rows.map((r) => r.job.id);
  const execs =
    jobIds.length > 0
      ? await db
          .select()
          .from(workflowJobExecutions)
          .where(inArray(workflowJobExecutions.jobId, jobIds))
          .orderBy(asc(workflowJobExecutions.id))
      : [];
  const execByJob = new Map<number, WorkflowJobExecutionRow[]>();
  for (const e of execs) {
    const list = execByJob.get(e.jobId) ?? [];
    list.push(e);
    execByJob.set(e.jobId, list);
  }
  const jobs = rows.map((r) => ({
    ...mapJob(r.job, { instanceTitle: r.instanceTitle, definitionName: r.definitionName }),
    executions: (execByJob.get(r.job.id) ?? []).map(mapExecution),
  }));
  return { correlationId, jobs, stats: summarizeWorkflowJobChain(jobs) };
}

export async function retryWorkflowJob(id: number, payload?: Record<string, unknown>) {
  await getWorkflowJobDetail(id);
  const row = await retryJob(id, payload ? { payload } : undefined);
  return mapJob(requireRow(row, '仅失败 / 死信 / 已取消的作业可重试', 400));
}

export async function skipWorkflowJob(id: number) {
  const detail = await getWorkflowJobDetail(id);
  if (!detail.capabilities.cancel) throw new HTTPException(409, { message: '当前作业不可取消，请先核对外部结果' });
  const row = await skipJob(id);
  return mapJob(requireRow(row, '仅待处理 / 运行中 / 已暂停 / 失败 / 死信的作业可跳过', 400));
}

export async function confirmWorkflowExternalResult(
  id: number,
  input: { generation: number; outcome: 'success' | 'failure'; evidence: string },
) {
  const detail = await getWorkflowJobDetail(id);
  if (!['trigger_dispatch', 'external_dispatch', 'webhook_delivery', 'node_listener_delivery'].includes(detail.jobType))
    throw new HTTPException(409, { message: '此类作业需在所属业务中核对，不能通用确认' });
  const [row] = await db
    .update(workflowJobs)
    .set({
      effectStatus: input.outcome === 'success' ? 'confirmed_success' : 'confirmed_failure',
      effectEvidence: input.evidence,
      ...(input.outcome === 'success'
        ? { status: 'pending' as const, generation: input.generation + 1, attempts: 0, runAt: new Date() }
        : {}),
    })
    .where(
      and(
        tenantCondition(workflowJobs, currentUser()),
        await workflowJobScope(),
        eq(workflowJobs.id, id),
        eq(workflowJobs.generation, input.generation),
        eq(workflowJobs.effectStatus, 'sent_unknown'),
        inArray(workflowJobs.status, ['dead', 'failed']),
      ),
    )
    .returning();
  if (!row) throw new HTTPException(409, { message: '执行轮次或外部效果状态已变化，请刷新' });
  return mapJob(row);
}

export interface WorkflowJobBatchResult {
  total: number;
  /** 成功提交操作的数量，不表示作业已执行完成 */
  success: number;
  /** 因状态不满足而跳过的数量 */
  skipped: number;
}

/** 重放限流默认值：默认 20 条/秒错峰入队，单次最多 500 条，避免瞬时涌入压垮连接器/DB。 */
export const REPLAY_DEFAULTS = { ratePerSecond: 20, maxBatch: 500, maxRatePerSecond: 200 } as const;

export function clampRate(v?: number): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return REPLAY_DEFAULTS.ratePerSecond;
  return Math.min(Math.max(n, 1), REPLAY_DEFAULTS.maxRatePerSecond);
}

export function clampLimit(v?: number): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return REPLAY_DEFAULTS.maxBatch;
  return Math.min(Math.max(n, 1), REPLAY_DEFAULTS.maxBatch);
}

/** 错峰入队时间：第 index 个作业延后 floor(index / ratePerSecond) 秒（纯函数，便于测试）。 */
export function staggeredRunAt(index: number, ratePerSecond: number, fromMs: number): Date {
  return new Date(fromMs + Math.floor(index / Math.max(1, ratePerSecond)) * 1000);
}

/**
 * 按速率错峰重试一批作业：第 i 个作业的 runAt = now + floor(i / ratePerSecond) 秒，
 * 让 pg-boss pickup 与下游连接器/DB 压力平摊到时间窗内，而非全部立即入队。
 */
async function throttledRetry(ids: number[], ratePerSecond: number): Promise<number> {
  const details = await Promise.all(ids.map((id) => getWorkflowJobDetail(id)));
  if (details.some((detail) => detail.effectStatus === 'sent_unknown'))
    throw new HTTPException(409, { message: '选中作业包含外部结果未知项，请先核对' });
  const from = Date.now();
  let success = 0;
  for (let i = 0; i < ids.length; i += 1) {
    if (await retryJob(ids[i], { runAt: staggeredRunAt(i, ratePerSecond, from) })) success += 1;
  }
  return success;
}

export interface WorkflowJobBatchRetryOptions {
  ratePerSecond?: number;
}

/** 批量重试：按速率错峰逐个 retryJob，不满足条件（非 failed/dead/canceled）计入 skipped。 */
export async function batchRetryWorkflowJobs(
  ids: number[],
  opts?: WorkflowJobBatchRetryOptions,
): Promise<WorkflowJobBatchResult> {
  const success = await throttledRetry(ids, clampRate(opts?.ratePerSecond));
  return { total: ids.length, success, skipped: ids.length - success };
}

/** 批量跳过：逐个调用 skipJob，不满足条件（非 pending/failed/dead）计入 skipped。 */
export async function batchSkipWorkflowJobs(ids: number[]): Promise<WorkflowJobBatchResult> {
  const details = await Promise.all(ids.map((id) => getWorkflowJobDetail(id)));
  if (details.some((detail) => detail.effectStatus === 'sent_unknown'))
    throw new HTTPException(409, { message: '选中作业包含外部结果未知项，请先核对' });
  let success = 0;
  for (const id of ids) {
    const row = await skipJob(id);
    if (row) success += 1;
  }
  return { total: ids.length, success, skipped: ids.length - success };
}

interface WorkflowJobSummaryItem {
  jobType: WorkflowJobRow['jobType'];
  total: number;
  pending: number;
  running: number;
  paused: number;
  succeeded: number;
  failed: number;
  dead: number;
  canceled: number;
}

/** 按作业类型 + 状态聚合计数，零填充全部注册类型，供作业账本 Tab 徽标使用。 */
export async function getWorkflowJobsSummary(): Promise<WorkflowJobSummaryItem[]> {
  const rows = await db
    .select({ jobType: workflowJobs.jobType, status: workflowJobs.status, c: count() })
    .from(workflowJobs)
    .where(await workflowJobScope())
    .groupBy(workflowJobs.jobType, workflowJobs.status);

  const map = new Map<WorkflowJobRow['jobType'], WorkflowJobSummaryItem>();
  for (const t of WORKFLOW_JOB_TYPES) {
    map.set(t, {
      jobType: t,
      total: 0,
      pending: 0,
      running: 0,
      paused: 0,
      succeeded: 0,
      failed: 0,
      dead: 0,
      canceled: 0,
    });
  }
  for (const r of rows) {
    const item = map.get(r.jobType);
    if (!item) continue;
    const n = Number(r.c);
    item.total += n;
    item[r.status] += n;
  }
  return WORKFLOW_JOB_TYPES.map((t) => map.get(t)!);
}

/** 死信重放过滤条件：多维（jobType/实例/correlationId/错误原因/入库时长）精准圈定要重放的作业。 */
export interface WorkflowJobReplayFilter {
  /** 目标状态，默认 dead（死信），也可重放 failed */
  status?: 'dead' | 'failed';
  jobType?: WorkflowJobRow['jobType'];
  instanceId?: number;
  correlationId?: string;
  /** 错误原因关键字，对 lastError 模糊匹配（用于对某聚类簇重放） */
  reasonKeyword?: string;
  /** 仅重放入库超过 N 分钟的作业，避免把刚失败还在退避窗内的一并冲入 */
  olderThanMinutes?: number;
}

/** 死信重放的圈定条件（预览与执行共用同一口径） */
async function replayJobsWhere(filter: WorkflowJobReplayFilter) {
  return buildWhere(
    await workflowJobScope(),
    eq(workflowJobs.status, filter.status ?? 'dead'),
    sql`${workflowJobs.effectStatus} <> 'sent_unknown'`,
    filter.jobType ? eq(workflowJobs.jobType, filter.jobType) : undefined,
    filter.instanceId != null ? eq(workflowJobs.instanceId, filter.instanceId) : undefined,
    filter.correlationId ? eq(workflowJobs.correlationId, filter.correlationId) : undefined,
    keywordCondition(filter.reasonKeyword, [workflowJobs.lastError], 'ilike'),
    filter.olderThanMinutes != null && filter.olderThanMinutes > 0
      ? lte(workflowJobs.createdAt, new Date(Date.now() - filter.olderThanMinutes * 60_000))
      : undefined,
  );
}

/** 条件重放预览：仅统计匹配的死信/失败作业数量，不执行，供前端展示"将重放约 N 条"。 */
export async function previewReplayJobs(filter: WorkflowJobReplayFilter) {
  const matched = await db.$count(workflowJobs, await replayJobsWhere(filter));
  const objects = await replayObjects(filter);
  return {
    matched,
    previewToken: issueWorkflowPreview('replay', filter, objects),
    sampleIds: objects.slice(0, 20).map((row) => row.id),
  };
}
async function replayObjects(filter: WorkflowJobReplayFilter) {
  return db
    .select({
      id: workflowJobs.id,
      generation: workflowJobs.generation,
      status: workflowJobs.status,
      effectStatus: workflowJobs.effectStatus,
    })
    .from(workflowJobs)
    .where(await replayJobsWhere(filter))
    .orderBy(asc(workflowJobs.id));
}

export interface WorkflowJobReplayResult extends WorkflowJobBatchResult {
  /** 条件匹配到的总数（可能超过本次上限 limit） */
  matched: number;
  /** 实际生效的错峰速率（条/秒） */
  ratePerSecond: number;
  /** 本次重放上限 */
  limit: number;
}

/**
 * 死信中心：按条件 + 限流重放死信/失败作业。
 * 通过 {@link throttledRetry} 错峰入队，并以 limit 限制单次重放规模，避免瞬时压垮连接器/DB。
 */
export async function replayDeadJobs(
  opts?: WorkflowJobReplayFilter & { ratePerSecond?: number; limit?: number; previewToken?: string; reason?: string },
): Promise<WorkflowJobReplayResult> {
  const rate = clampRate(opts?.ratePerSecond);
  const limit = clampLimit(opts?.limit);
  const { ratePerSecond: _rate, limit: _limit, previewToken, reason, ...filter } = opts ?? {};
  if (!reason?.trim()) throw new HTTPException(400, { message: '请填写重放原因' });
  const objects = await replayObjects(filter);
  assertWorkflowPreview(previewToken, 'replay', filter, objects);
  const matched = objects.length;
  const rows = objects.slice(0, limit);
  const success = await throttledRetry(
    rows.map((r) => r.id),
    rate,
  );
  return { total: rows.length, success, skipped: rows.length - success, matched, ratePerSecond: rate, limit };
}

export type JobClusterDimension = 'reason' | 'jobType' | 'instance' | 'trace';

/** 每簇随响应携带的成员作业明细上限（按最近失败时间倒序取前 N 条） */
export const CLUSTER_MEMBER_LIMIT = 10;

/** 聚类簇内的成员作业明细：回答「哪个作业 / 哪个流程实例 / 哪个进程 / 何时失败 / 完整原因」 */
export interface JobFailureClusterMember {
  id: number;
  jobType: string;
  status: string;
  instanceId: number | null;
  instanceTitle: string | null;
  definitionName: string | null;
  nodeKey: string | null;
  attempts: number;
  maxAttempts: number;
  /** 最后领取该作业的 worker 节点（hostname:pid），失败后保留 */
  lockedBy: string | null;
  correlationId: string | null;
  /** 完整原始错误（未归一） */
  lastError: string | null;
  /** 最近一次失败时间（最后一次尝试写入 lastError 的时刻） */
  failedAt: string;
  createdAt: string;
}

export interface JobFailureCluster {
  dimension: JobClusterDimension;
  /** 归一后的聚类键（reason 归一前缀 / jobType / 实例 id / correlationId） */
  key: string;
  label: string;
  count: number;
  jobTypes: string[];
  /** instance 维度下的实例 id，供"重放该簇" */
  instanceId: number | null;
  /** trace 维度下的 correlationId，供"重放该簇" */
  correlationId: string | null;
  /** reason 维度下的错误关键字，供"重放该簇"（模糊匹配） */
  reasonKeyword: string | null;
  firstAt: string | null;
  lastAt: string | null;
  instanceCount: number;
  /** 成员作业明细（最多 CLUSTER_MEMBER_LIMIT 条，按最近失败倒序） */
  jobs: JobFailureClusterMember[];
}

/** 从原始 lastError 提取一个可用于 ilike 的字面关键字（取首个数字前的字面前缀，不足则回退取前 40 字符）。 */
export function reasonKeywordOf(lastError: string | null): string | null {
  const raw = (lastError ?? '').trim();
  if (!raw) return null;
  const lead = raw.split(/\d/)[0]!.trim();
  const kw = (lead.length >= 4 ? lead : raw).slice(0, 40).trim();
  return kw.length >= 2 ? kw : null;
}

export interface ClusterInputRow {
  id: number;
  jobType: string;
  status: string;
  lastError: string | null;
  instanceId: number | null;
  instanceTitle: string | null;
  definitionName: string | null;
  nodeKey: string | null;
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  correlationId: string | null;
  /** 最近失败时间（updatedAt：失败收口时写入 lastError 的时刻） */
  failedAt: Date;
  createdAt: Date;
}

/** 纯聚合逻辑：按维度对 dead/failed 行分组（无 DB 依赖，便于单测）。入参需按 failedAt 倒序，成员取每簇前 N 条即最近失败。 */
export function clusterFailureRows(rows: ClusterInputRow[], dimension: JobClusterDimension): JobFailureCluster[] {
  type Acc = JobFailureCluster & { _types: Set<string>; _instances: Set<number>; _first: number; _last: number };
  const map = new Map<string, Acc>();
  const bump = (
    key: string,
    base: Pick<JobFailureCluster, 'dimension' | 'key' | 'label' | 'instanceId' | 'correlationId' | 'reasonKeyword'>,
    row: ClusterInputRow,
  ) => {
    let e = map.get(key);
    if (!e) {
      e = {
        ...base,
        count: 0,
        jobTypes: [],
        firstAt: null,
        lastAt: null,
        instanceCount: 0,
        jobs: [],
        _types: new Set<string>(),
        _instances: new Set<number>(),
        _first: Number.POSITIVE_INFINITY,
        _last: Number.NEGATIVE_INFINITY,
      };
      map.set(key, e);
    }
    e.count += 1;
    e._types.add(row.jobType);
    if (row.instanceId != null) e._instances.add(row.instanceId);
    const at = row.failedAt.getTime();
    if (at < e._first) e._first = at;
    if (at > e._last) e._last = at;
    if (e.jobs.length < CLUSTER_MEMBER_LIMIT) {
      e.jobs.push({
        id: row.id,
        jobType: row.jobType,
        status: row.status,
        instanceId: row.instanceId,
        instanceTitle: row.instanceTitle,
        definitionName: row.definitionName,
        nodeKey: row.nodeKey,
        attempts: row.attempts,
        maxAttempts: row.maxAttempts,
        lockedBy: row.lockedBy,
        correlationId: row.correlationId,
        lastError: row.lastError,
        failedAt: formatDateTime(row.failedAt),
        createdAt: formatDateTime(row.createdAt),
      });
    }
  };

  for (const r of rows) {
    if (dimension === 'jobType') {
      bump(
        r.jobType,
        { dimension, key: r.jobType, label: r.jobType, instanceId: null, correlationId: null, reasonKeyword: null },
        r,
      );
    } else if (dimension === 'instance') {
      if (r.instanceId == null) continue;
      const key = String(r.instanceId);
      bump(
        key,
        {
          dimension,
          key,
          label: r.instanceTitle ? `${r.instanceTitle} (#${r.instanceId})` : `实例 #${r.instanceId}`,
          instanceId: r.instanceId,
          correlationId: null,
          reasonKeyword: null,
        },
        r,
      );
    } else if (dimension === 'trace') {
      if (!r.correlationId) continue;
      bump(
        r.correlationId,
        {
          dimension,
          key: r.correlationId,
          label: r.correlationId,
          instanceId: null,
          correlationId: r.correlationId,
          reasonKeyword: null,
        },
        r,
      );
    } else {
      const reason = (r.lastError ?? '未知错误').replace(/\d+/g, 'N').slice(0, 60);
      bump(
        reason,
        {
          dimension,
          key: reason,
          label: reason,
          instanceId: null,
          correlationId: null,
          reasonKeyword: reasonKeywordOf(r.lastError),
        },
        r,
      );
    }
  }

  return [...map.values()]
    .map(({ _types, _instances, _first, _last, ...c }) => ({
      ...c,
      jobTypes: [..._types],
      instanceCount: _instances.size,
      firstAt: Number.isFinite(_first) ? formatDateTime(new Date(_first)) : null,
      lastAt: Number.isFinite(_last) ? formatDateTime(new Date(_last)) : null,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);
}

/**
 * 失败原因聚类（多维）：dead/failed 作业按指定维度聚合，便于定位高频故障并直接对某簇重放。
 * - reason：按 lastError 归一前缀（数字→N，截断 60 字）
 * - jobType：按作业类型
 * - instance：按流程实例
 * - trace：按 correlationId
 * 每簇附带首次/最近失败时间、涉及实例数与成员作业明细（哪个作业、哪个进程、完整错误）。
 */
export async function getJobFailureClusters(dimension: JobClusterDimension = 'reason'): Promise<JobFailureCluster[]> {
  const rows = await db
    .select({
      id: workflowJobs.id,
      jobType: workflowJobs.jobType,
      status: workflowJobs.status,
      lastError: workflowJobs.lastError,
      instanceId: workflowJobs.instanceId,
      instanceTitle: workflowInstances.title,
      definitionName: workflowDefinitions.name,
      nodeKey: workflowJobs.nodeKey,
      attempts: workflowJobs.attempts,
      maxAttempts: workflowJobs.maxAttempts,
      lockedBy: workflowJobs.lockedBy,
      correlationId: workflowJobs.correlationId,
      failedAt: workflowJobs.updatedAt,
      createdAt: workflowJobs.createdAt,
    })
    .from(workflowJobs)
    .leftJoin(workflowInstances, eq(workflowJobs.instanceId, workflowInstances.id))
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .where(buildWhere(inArray(workflowJobs.status, ['dead', 'failed']), await workflowJobScope()))
    .orderBy(desc(workflowJobs.updatedAt))
    .limit(2000);

  return clusterFailureRows(rows, dimension);
}

/** 心跳新鲜阈值（与 system-scheduler.service.ts mapNode 的 90s 一致） */
const HEARTBEAT_FRESH_MS = 90_000;
/**
 * 运行状态栏节点可见窗口：只统计近 10 分钟内有心跳的节点。
 * nodeId=hostname:pid，进程每次重启都会注册新行——窗口过宽会让分母持续膨胀
 * （看起来像大量 Worker 宕机）；10 分钟窗口既能暴露「刚失联」的节点，又不累积历史行。
 */
const WORKER_VISIBLE_WINDOW_MS = 10 * 60_000;

/**
 * 作业平台运行状态：复用 system_scheduler_nodes 心跳 + workflow_jobs/executions 派生指标。
 * 只计已注册工作流账本执行器的 Worker，普通调度节点/API 节点不能证明作业有人执行。
 * totalWorkers 只统计近 10 分钟有心跳的节点（历史重启行不计入分母）。
 */
export async function getWorkflowJobRuntimeStatus(): Promise<WorkflowJobRuntimeStatus> {
  const now = Date.now();
  const execCutoff = new Date(now - 60 * 60_000);

  const [
    nodes,
    runningJobs,
    stuckRunningJobs,
    backlog,
    deadLetter,
    lastClaimedRow,
    recentExecutions,
    recentFailed,
    durationRow,
    dueRow,
    queueLatency,
  ] = await Promise.all([
    db
      .select({
        nodeId: systemSchedulerNodes.nodeId,
        hostname: systemSchedulerNodes.hostname,
        metadata: systemSchedulerNodes.metadata,
        lastHeartbeatAt: systemSchedulerNodes.lastHeartbeatAt,
        active: systemSchedulerNodes.active,
      })
      .from(systemSchedulerNodes)
      .where(
        and(
          gte(systemSchedulerNodes.lastHeartbeatAt, new Date(now - WORKER_VISIBLE_WINDOW_MS)),
          sql`${systemSchedulerNodes.roles} @> ARRAY['worker']::process_role[]`,
        ),
      )
      .orderBy(desc(systemSchedulerNodes.lastHeartbeatAt)),
    db.$count(workflowJobs, eq(workflowJobs.status, 'running')),
    db.$count(workflowJobs, expiredWorkflowJobCondition()),
    db.$count(workflowJobs, and(eq(workflowJobs.status, 'pending'), lte(workflowJobs.runAt, new Date(now)))),
    db.$count(workflowJobs, eq(workflowJobs.status, 'dead')),
    db.select({ v: max(workflowJobExecutions.startedAt) }).from(workflowJobExecutions),
    db.$count(workflowJobExecutions, gte(workflowJobExecutions.createdAt, execCutoff)),
    db.$count(
      workflowJobExecutions,
      and(gte(workflowJobExecutions.createdAt, execCutoff), eq(workflowJobExecutions.status, 'failed')),
    ),
    db
      .select({ v: avg(workflowJobExecutions.durationMs) })
      .from(workflowJobExecutions)
      .where(and(gte(workflowJobExecutions.createdAt, execCutoff), isNotNull(workflowJobExecutions.durationMs))),
    db
      .select({ at: min(workflowJobs.runAt) })
      .from(workflowJobs)
      .where(and(eq(workflowJobs.status, 'pending'), lte(workflowJobs.runAt, new Date(now)))),
    db
      .select({
        p95: sql<
          number | null
        >`percentile_cont(0.95) within group (order by greatest(0, extract(epoch from (${workflowJobExecutions.startedAt} - ${workflowJobExecutions.scheduledAt})) * 1000))`.mapWith(
          Number,
        ),
        p99: sql<
          number | null
        >`percentile_cont(0.99) within group (order by greatest(0, extract(epoch from (${workflowJobExecutions.startedAt} - ${workflowJobExecutions.scheduledAt})) * 1000))`.mapWith(
          Number,
        ),
      })
      .from(workflowJobExecutions)
      .where(gte(workflowJobExecutions.startedAt, execCutoff)),
  ]);

  const workersWithSlots = nodes.flatMap((n) => {
    const slots = workflowLedgerSlots(n.metadata);
    if (!slots.capacity) return [];
    const fresh = n.active && now - n.lastHeartbeatAt.getTime() <= HEARTBEAT_FRESH_MS;
    return [
      {
        nodeId: n.nodeId,
        hostname: n.hostname,
        runningJobCount: slots.active,
        lastHeartbeatAt: formatNullableDateTime(n.lastHeartbeatAt),
        fresh,
        capacity: slots.capacity,
      },
    ];
  });
  const workers = workersWithSlots.map(({ capacity: _capacity, ...worker }) => worker);
  const avgRaw = durationRow[0]?.v;

  return {
    activeWorkers: workers.filter((w) => w.fresh).length,
    totalWorkers: workers.length,
    totalSlots: workersWithSlots.filter((worker) => worker.fresh).reduce((sum, worker) => sum + worker.capacity, 0),
    activeSlots: workers.filter((worker) => worker.fresh).reduce((sum, worker) => sum + worker.runningJobCount, 0),
    workers,
    runningJobs,
    stuckRunningJobs,
    backlog,
    oldestDueSeconds: dueRow[0]?.at ? Math.max(0, (now - new Date(dueRow[0].at).getTime()) / 1000) : null,
    queueP95Ms: queueLatency[0]?.p95 != null ? Math.round(queueLatency[0].p95) : null,
    queueP99Ms: queueLatency[0]?.p99 != null ? Math.round(queueLatency[0].p99) : null,
    deadLetter,
    lastClaimedAt: formatNullableDateTime(lastClaimedRow[0]?.v ?? null),
    failureRate: percentOf(recentFailed, recentExecutions) ?? 0,
    avgDurationMs: avgRaw != null ? Math.round(Number(avgRaw)) : null,
    recentExecutions,
  };
}

/** Heartbeat metadata is untrusted JSON; count only explicitly registered workflow pools. */
export function workflowLedgerSlots(metadata: unknown): { capacity: number; active: number } {
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    !('ledgerWorkers' in metadata) ||
    !Array.isArray(metadata.ledgerWorkers)
  )
    return { capacity: 0, active: 0 };
  return metadata.ledgerWorkers.reduce(
    (slots: { capacity: number; active: number }, worker: unknown) => {
      if (
        !worker ||
        typeof worker !== 'object' ||
        !('name' in worker) ||
        !('concurrency' in worker) ||
        !('active' in worker) ||
        !WORKFLOW_JOB_QUEUES.includes(String(worker.name)) ||
        typeof worker.concurrency !== 'number' ||
        !Number.isInteger(worker.concurrency) ||
        worker.concurrency <= 0 ||
        typeof worker.active !== 'number' ||
        !Number.isInteger(worker.active) ||
        worker.active < 0
      )
        return slots;
      return {
        capacity: slots.capacity + worker.concurrency,
        active: slots.active + Math.min(worker.active, worker.concurrency),
      };
    },
    { capacity: 0, active: 0 },
  );
}

export interface WorkflowJobAlertMetrics {
  workflowDeadLetter: number;
  /** 近 60 分钟执行失败率（%） */
  workflowFailureRate: number;
  /** 租约失效或超过执行截止时间的 running 作业数 */
  workflowStuckRunning: number;
}

/** 供监控告警评估器采集的作业平台派生指标（死信数 / 失败率 / 卡死数），实时轻量查询。 */
export async function getWorkflowJobAlertMetrics(): Promise<WorkflowJobAlertMetrics> {
  const now = Date.now();
  const execCutoff = new Date(now - 60 * 60_000);
  const [deadLetter, stuckRunning, recentTotal, recentFailed] = await Promise.all([
    db.$count(workflowJobs, eq(workflowJobs.status, 'dead')),
    db.$count(workflowJobs, expiredWorkflowJobCondition()),
    db.$count(workflowJobExecutions, gte(workflowJobExecutions.createdAt, execCutoff)),
    db.$count(
      workflowJobExecutions,
      and(gte(workflowJobExecutions.createdAt, execCutoff), eq(workflowJobExecutions.status, 'failed')),
    ),
  ]);
  return {
    workflowDeadLetter: deadLetter,
    workflowFailureRate: percentOf(recentFailed, recentTotal) ?? 0,
    workflowStuckRunning: stuckRunning,
  };
}
