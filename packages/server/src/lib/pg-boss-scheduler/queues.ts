/**
 * 调度队列基础设施：stately 调度队列、节点亲和队列、队列深度快照、死节点队列回收与队列对账。
 */
import { and, eq, gte, sql, type SQL } from 'drizzle-orm';
import type {
  FindJobsOptions,
  GetWarningsOptions,
  Instance,
  JobWithMetadata,
  ListOptions,
  PersistedWarning,
  Queue,
  QueueResult,
  QueueStats,
  QueueStatsOptions,
  RedriveOptions,
  RedrivePreview,
  RedrivePreviewOptions,
  SendOptions,
  UpdateQueueOptions,
} from 'pg-boss';
import { CRON_HEALTH_RULES } from '@zenith/shared/platform';
import { db } from '../../db';
import { systemSchedulerNodes } from '../../db/schema';
import type { DbExecutor } from '../../db/types';
import { withSystemDbScope } from '../../db/scope';
import logger from '../logger';
import { PROCESS_ID } from '../process-identity';
import {
  assertExecutesJobs,
  getBoss,
  getBossOrNull,
  schedulerExecutesJobs,
  supportQueues,
  systemQueueWorkers,
  systemRecurringJobs,
  type SystemSchedulerQueueMetrics,
} from './state';
import { shouldRunSchedulerReconcile } from './reconcile-gate';

// ─── 调度队列：业务定时任务与系统周期任务各占一条 stately 队列 ──────────────────
// pg-boss 的 work() 每调用一次就多一个轮询 worker，队列参数只在建队列时生效。
// 因此同类任务共用一条队列，每个进程只注册一次 worker（localConcurrency 决定并发）；
// 每个任务是该队列上的一条 keyed schedule，作业带 singletonKey=key，stately 策略保证同一任务
// 最多「1 条排队 + 1 条执行中」：不重叠执行，执行超过周期时也只补跑一次而不是无限积压。

export const CRON_JOBS_QUEUE = 'cron-jobs';
export const SYSTEM_RECURRING_QUEUE = 'system-recurring';
export const SCHEDULED_QUEUE_POLICY = 'stately';
const SCHEDULED_WORKER_LOCAL_CONCURRENCY = 8;
/** worker 崩溃后多久判定该次执行失联并按重试策略处理（文档建议 ≥ monitorIntervalSeconds） */
const SCHEDULED_QUEUE_HEARTBEAT_SECONDS = 60;
/** pg-boss 允许的 expireInSeconds 上限（14 天） */
const MAX_EXPIRE_SECONDS = 1_209_600;
export const SCHEDULED_QUEUE_OPTIONS: Omit<Queue, 'name' | 'policy' | 'partition' | 'deadLetter'> = {
  heartbeatSeconds: SCHEDULED_QUEUE_HEARTBEAT_SECONDS,
  // 排队作业最多保留 7 天；执行记录以 cron_job_logs / system_scheduler_runs 为准，pg-boss 侧完成的作业 1 天后清理
  retentionSeconds: 60 * 60 * 24 * 7,
  deleteAfterSeconds: 60 * 60 * 24,
  warningQueueSize: 200,
  notify: true,
};

export const scheduledQueueWorkerIds = new Map<string, string>();

/** pg-boss 内部队列（如 __pgboss__send-it）不参与对账 */
function isPgBossInternalQueue(name: string): boolean {
  return name.startsWith('__pgboss__');
}

/** Queue provisioning belongs to the database migration command. */
export async function provisionScheduledQueue(name: string): Promise<void> {
  const b = getBoss();
  const existing = await b.getQueue(name);
  if (existing && existing.policy !== SCHEDULED_QUEUE_POLICY) {
    throw new Error(`pg-boss 队列 ${name} 的策略为 ${existing.policy}，预期 ${SCHEDULED_QUEUE_POLICY}`);
  }
  await b.createQueue(name, { policy: SCHEDULED_QUEUE_POLICY, ...SCHEDULED_QUEUE_OPTIONS });
  if (existing) await b.updateQueue(name, SCHEDULED_QUEUE_OPTIONS);
}

/**
 * 每个进程对同一队列只注册一次 worker，返回 workerId 供 notifyWorker 唤醒。
 * 非执行角色（api）返回 null：队列已声明，作业由 worker 进程轮询领取。
 */
export async function ensureScheduledWorker<T extends object>(
  name: string,
  handler: (job: JobWithMetadata<T>) => Promise<void>,
): Promise<string | null> {
  if (!schedulerExecutesJobs()) return null;
  const existing = scheduledQueueWorkerIds.get(name);
  if (existing) return existing;
  const workerId = await getBoss().work<
    T,
    void,
    { includeMetadata: true; localConcurrency: number; burstWhenBatchFull: true }
  >(
    name,
    { includeMetadata: true, localConcurrency: SCHEDULED_WORKER_LOCAL_CONCURRENCY, burstWhenBatchFull: true },
    // batchSize 为 1，每次回调只有一条作业
    async (jobs) => withSystemDbScope(`scheduled-worker:${name}`, () => handler(jobs[0])),
  );
  scheduledQueueWorkerIds.set(name, workerId);
  return workerId;
}

/**
 * 作业级参数显式下发，不依赖队列默认值（默认会重试 2 次、15 分钟过期）。
 * 超时判定由 worker 内的计时器负责，pg-boss 的过期只作兜底：比业务超时多留 30 秒，未配置超时时取上限，
 * 否则默认过期会把仍在正常执行的作业判死、释放 stately 锁而导致重叠执行；进程崩溃由队列心跳兜底。
 */
export function scheduledSendOptions(
  key: string,
  retry: { retryLimit: number; retryDelay?: number; retryBackoff?: boolean },
  timeoutSeconds: number | null,
): SendOptions {
  return {
    singletonKey: key,
    retryLimit: Math.max(retry.retryLimit, 0),
    retryDelay: Math.max(retry.retryDelay ?? 0, 0),
    retryBackoff: retry.retryBackoff ?? false,
    expireInSeconds: timeoutSeconds
      ? Math.min(Math.max(timeoutSeconds, 1) + 30, MAX_EXPIRE_SECONDS)
      : MAX_EXPIRE_SECONDS,
  };
}

/** 取消某个 key 尚未开始的排队作业（停用 / 删除任务时调用） */
export async function cancelQueuedJobs(queue: string, key: string): Promise<void> {
  const b = getBoss();
  const queued = await b.findJobs(queue, { key, queued: true });
  if (queued.length > 0)
    await b.cancel(
      queue,
      queued.map((j) => j.id),
    );
}

/** 队列上的 schedule 必须与声明的 key 集合一致：多余的删除，返回删掉的 key */
export async function pruneSchedules(queue: string, declaredKeys: ReadonlySet<string>): Promise<string[]> {
  const b = getBoss();
  const schedules = await b.getSchedules(queue);
  const orphans = schedules.map((s) => s.key ?? '').filter((key) => !declaredKeys.has(key));
  for (const key of orphans) {
    await b
      .unschedule(queue, key || undefined)
      .catch((err) => logger.warn(`pg-boss: 删除多余 schedule ${queue}/${key} 失败`, err));
    if (key) await cancelQueuedJobs(queue, key).catch(() => undefined);
  }
  return orphans;
}

/** 代码声明的队列集合：两条调度队列 + 支撑队列 + 已注册的系统队列 worker */
function declaredQueueNames(): Set<string> {
  return new Set([CRON_JOBS_QUEUE, SYSTEM_RECURRING_QUEUE, ...supportQueues.keys(), ...systemQueueWorkers.keys()]);
}

// ─── 节点亲和队列：只由创建它的进程消费 ──────────────────────────────────────
// 名称形如 `<base>/node/<hostname_pid>`，不进系统任务注册表（每个进程独有，worker 对账不能把别的进程的队列当孤儿删掉）；
// 进程下线后由 worker 启动对账按节点心跳回收。

const NODE_QUEUE_MARKER = '/node/';
export const localNodeQueues = new Set<string>();

function nodeQueueSuffix(nodeId: string): string {
  // pg-boss 队列名只允许 [\w.-/]，hostname:pid 里的冒号等一律折成下划线
  return nodeId.replace(/[^\w.-]+/g, '_');
}

/** 某进程独有的节点亲和队列名 */
export function nodeQueueName(base: string, nodeId: string = PROCESS_ID): string {
  return `${base}${NODE_QUEUE_MARKER}${nodeQueueSuffix(nodeId)}`;
}

function isNodeQueue(name: string): boolean {
  return name.includes(NODE_QUEUE_MARKER);
}

/** 最近仍在上报心跳的节点 ID 集合（任何角色都上报心跳） */
async function activeSchedulerNodeIds(): Promise<Set<string>> {
  const staleBefore = new Date(Date.now() - CRON_HEALTH_RULES.schedulerHeartbeatStaleMs);
  const rows = await db
    .select({ nodeId: systemSchedulerNodes.nodeId })
    .from(systemSchedulerNodes)
    .where(and(eq(systemSchedulerNodes.active, true), gte(systemSchedulerNodes.lastHeartbeatAt, staleBefore)));
  return new Set(rows.map((r) => r.nodeId));
}

/** 目标进程是否仍在线（节点亲和任务能否被执行的判据） */
export async function isSchedulerNodeAlive(nodeId: string): Promise<boolean> {
  if (nodeId === PROCESS_ID) return true;
  return (await activeSchedulerNodeIds()).has(nodeId);
}

/**
 * 近期仍有心跳的 worker 角色进程数——「投递的作业有没有人执行」的判据。
 * 供 /api/health 的 workers 检查、监控指标 schedulerWorkerNodes 与 api 侧 watchdog 共用。
 */
export async function countActiveWorkerNodes(executor: DbExecutor = db): Promise<number> {
  const staleBefore = new Date(Date.now() - CRON_HEALTH_RULES.schedulerHeartbeatStaleMs);
  return executor.$count(
    systemSchedulerNodes,
    and(
      eq(systemSchedulerNodes.active, true),
      gte(systemSchedulerNodes.lastHeartbeatAt, staleBefore),
      sql`${systemSchedulerNodes.roles} @> ARRAY['worker']::process_role[]`,
    ),
  );
}

export interface QueueDepth {
  queue: string;
  /** 已到执行时间、等待领取的作业（真实积压） */
  ready: number;
  /** 延后执行（start_after 在未来）的作业 */
  deferred: number;
  active: number;
  /** 保留期内的失败作业（滚动计数，非累计） */
  failed: number;
  total: number;
}

export interface QueueDepthSnapshot {
  status: 'ok' | 'unavailable' | 'error';
  generatedAt: string | null;
  queues: QueueDepth[] | null;
  error: string | null;
}

const QUEUE_DEPTH_CACHE_MS = 10_000;
let queueDepthCache: { at: number; value: QueueDepth[] } | null = null;
let queueDepthSnapshot: QueueDepthSnapshot = {
  status: 'unavailable',
  generatedAt: null,
  queues: null,
  error: 'scheduler_not_initialized',
};

export function resetQueueDepthCache(): void {
  queueDepthCache = null;
}

async function readQueueDepthSnapshot(): Promise<QueueDepthSnapshot> {
  const b = getBossOrNull();
  if (!b) {
    return { status: 'unavailable', generatedAt: null, queues: null, error: 'scheduler_not_initialized' };
  }
  const now = Date.now();
  if (queueDepthCache && now - queueDepthCache.at < QUEUE_DEPTH_CACHE_MS) {
    return {
      status: 'ok',
      generatedAt: new Date(queueDepthCache.at).toISOString(),
      queues: queueDepthCache.value,
      error: null,
    };
  }
  try {
    const queues = await b.getQueues();
    const value = queues
      .filter((q) => !isPgBossInternalQueue(q.name))
      .map((q) => ({
        queue: q.name,
        ready: q.readyCount ?? Math.max((q.queuedCount ?? 0) - (q.deferredCount ?? 0), 0),
        deferred: q.deferredCount ?? 0,
        active: q.activeCount ?? 0,
        failed: q.failedCount ?? 0,
        total: q.totalCount ?? 0,
      }));
    const at = Date.now();
    queueDepthCache = { at, value };
    queueDepthSnapshot = { status: 'ok', generatedAt: new Date(at).toISOString(), queues: value, error: null };
    return queueDepthSnapshot;
  } catch {
    const failure: QueueDepthSnapshot = {
      status: 'error',
      generatedAt: null,
      queues: null,
      error: 'queue_read_error',
    };
    queueDepthSnapshot = failure;
    return failure;
  }
}

/**
 * 带可用性和真实采样时间的队列读数。观测汇总使用此接口，避免把未初始化/读取失败伪装为空队列。
 */
export async function getQueueDepthSnapshot(): Promise<QueueDepthSnapshot> {
  return readQueueDepthSnapshot();
}

/**
 * 各队列的作业积压读数（不含 pg-boss 内部队列）。
 * 只有成功读取才返回数组；scheduler 未初始化或读取失败均抛出受控错误，
 * 避免调用方把不可用误判成真实的零队列。
 */
export async function getQueueDepths(): Promise<QueueDepth[]> {
  const snapshot = await readQueueDepthSnapshot();
  if (snapshot.status !== 'ok' || snapshot.queues === null) {
    throw new Error(snapshot.error ?? 'queue_unavailable');
  }
  return snapshot.queues;
}

/** 全部队列可立即领取的作业总数（监控指标 schedulerQueueBacklog）。不可用时返回 null，不能伪装成零积压。 */
export async function getQueueBacklog(): Promise<number | null> {
  const snapshot = await readQueueDepthSnapshot();
  if (snapshot.status !== 'ok' || snapshot.queues === null) return null;
  return snapshot.queues.reduce((sum, d) => sum + d.ready, 0);
}

export const localNodeQueueOptions = new Map<string, Omit<Queue, 'name'> | undefined>();

/**
 * 注册本进程独有的节点亲和队列并立即消费——无论角色。这是 api 角色唯一允许执行作业的地方：
 * 队列里只有本进程自己提交、且必须在本机执行的任务（见 task-center 的 affinity: 'node'）。
 */
export async function registerLocalNodeQueueWorker<T extends object>(
  base: string,
  handler: (data: T) => Promise<void>,
  queueOptions?: Omit<Queue, 'name'>,
): Promise<string> {
  const b = getBoss();
  const name = nodeQueueName(base);
  if (localNodeQueues.has(name)) return name;
  const resolvedOptions = { notify: true, ...queueOptions };
  const existing = await b.getQueue(name);
  await b.createQueue(name, resolvedOptions);
  if (existing) {
    const updateOptions: UpdateQueueOptions = {
      ...(resolvedOptions.notify !== undefined ? { notify: resolvedOptions.notify } : {}),
      ...(resolvedOptions.expireInSeconds !== undefined ? { expireInSeconds: resolvedOptions.expireInSeconds } : {}),
      ...(resolvedOptions.retentionSeconds !== undefined ? { retentionSeconds: resolvedOptions.retentionSeconds } : {}),
      ...(resolvedOptions.deleteAfterSeconds !== undefined
        ? { deleteAfterSeconds: resolvedOptions.deleteAfterSeconds }
        : {}),
      ...(resolvedOptions.retryLimit !== undefined ? { retryLimit: resolvedOptions.retryLimit } : {}),
      ...(resolvedOptions.retryDelay !== undefined ? { retryDelay: resolvedOptions.retryDelay } : {}),
      ...(resolvedOptions.retryBackoff !== undefined ? { retryBackoff: resolvedOptions.retryBackoff } : {}),
      ...(resolvedOptions.warningQueueSize !== undefined ? { warningQueueSize: resolvedOptions.warningQueueSize } : {}),
    };
    await b.updateQueue(name, updateOptions);
  }
  await b.work<T>(name, { burstWhenBatchFull: true }, async (jobs) => {
    for (const job of jobs) await withSystemDbScope(`local-node-queue:${name}`, () => handler(job.data));
  });
  localNodeQueues.add(name);
  localNodeQueueOptions.set(name, resolvedOptions);
  logger.info(`pg-boss: local node queue "${name}" registered`);
  return name;
}

/**
 * 本进程节点队列被别的 worker 当作「下线节点」误删（心跳因 GC 暂停 / 数据库抖动迟到超过阈值）时的自愈：
 * 按原参数重建队列；已注册的轮询 worker 继续对该名字生效。返回是否重建。
 */
export async function ensureLocalNodeQueue(name: string): Promise<boolean> {
  const b = getBossOrNull();
  if (!b || !localNodeQueues.has(name)) return false;
  if (await b.getQueue(name)) return false;
  await b.createQueue(name, localNodeQueueOptions.get(name));
  logger.warn(`pg-boss: 本进程节点队列 ${name} 已不存在（可能被对账误删），已按原参数重建`);
  return true;
}

/**
 * 队列已被删除时 pg-boss 的三种表现：
 * - manager.getQueueCache（send / sendAfter 等）：`Queue <name> does not exist`；
 * - 队列缓存（60s）仍命中、INSERT 撞外键：PG 23503 `violates foreign key constraint "q_fkey"`；
 * - timekeeper.schedule 的外键改写：`Queue <name> not found`。
 */
export function isQueueNotFoundError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (/queue .* (does not exist|not found)/i.test(err.message)) return true;
  const code = (err as { code?: unknown }).code;
  return code === '23503' || /q_fkey/.test(err.message);
}

/**
 * 回收已下线进程遗留的节点亲和队列（其作业已无人能执行；对应任务由任务中心兜底扫描标记失败）。
 * 判活阈值取心跳过期时间的 2 倍：误删代价（该节点须重建队列、期间提交失败一次）高于晚删代价（残留一个空队列）。
 * 返回回收的队列数。
 */
async function purgeDeadNodeQueues(queues: Array<{ name: string }>): Promise<number> {
  const nodeQueues = queues.filter((q) => isNodeQueue(q.name));
  if (nodeQueues.length === 0) return 0;
  const staleBefore = new Date(Date.now() - CRON_HEALTH_RULES.schedulerHeartbeatStaleMs * 2);
  const recent = await db
    .select({ nodeId: systemSchedulerNodes.nodeId })
    .from(systemSchedulerNodes)
    .where(gte(systemSchedulerNodes.lastHeartbeatAt, staleBefore));
  const alive = new Set(recent.map((r) => nodeQueueSuffix(r.nodeId)));
  const b = getBoss();
  let purged = 0;
  for (const queue of nodeQueues) {
    const suffix = queue.name.slice(queue.name.indexOf(NODE_QUEUE_MARKER) + NODE_QUEUE_MARKER.length);
    if (alive.has(suffix) || localNodeQueues.has(queue.name)) continue;
    try {
      await b.deleteQueue(queue.name);
      purged += 1;
      logger.info(`pg-boss: 已回收下线节点的队列 ${queue.name}`);
    } catch (err) {
      logger.warn(`pg-boss: 删除下线节点队列 ${queue.name} 失败`, err);
    }
  }
  return purged;
}

/**
 * 周期回收下线进程的节点队列（系统周期任务 `scheduler-node-queue-gc`，worker 执行）。
 * 进程被 SIGKILL / 崩溃时不会走优雅停机的队列删除，只靠 worker 启动对账会让残留一直累积到下一次重启。
 */
export async function gcDeadNodeQueues(): Promise<number> {
  assertExecutesJobs('节点队列回收');
  const b = getBoss();
  queueDepthCache = null;
  return purgeDeadNodeQueues(await b.getQueues());
}

/**
 * 队列对账：告警仍有调度或作业的未声明队列，队列退役由部署显式处理。
 * 节点亲和队列不在声明集合里（每个进程独有），只按节点心跳回收已下线进程的。
 */
export async function reconcileSchedulerQueues(): Promise<void> {
  assertExecutesJobs('队列对账');
  // 对账围栏：混版本/异注册表/非 leader 时跳过（删除未声明队列属破坏性操作，见 reconcile-gate.ts）
  if (!(await shouldRunSchedulerReconcile('队列对账'))) return;
  const b = getBoss();
  const declared = declaredQueueNames();
  const queues = await b.getQueues();
  const undeclared = queues.filter(
    (q) => !declared.has(q.name) && !isPgBossInternalQueue(q.name) && !isNodeQueue(q.name),
  );
  for (const queue of undeclared) {
    const schedules = await b.getSchedules(queue.name).catch(() => []);
    if (schedules.length || queue.queuedCount > 0 || queue.activeCount > 0) {
      logger.warn('pg-boss: 未声明队列仍有调度或作业，保留直到明确退役', { queue: queue.name });
    }
  }
  const orphanSystemSchedules = await pruneSchedules(SYSTEM_RECURRING_QUEUE, new Set(systemRecurringJobs.keys()));
  if (orphanSystemSchedules.length > 0) {
    logger.warn(
      `pg-boss: 已删除 ${orphanSystemSchedules.length} 条无对应系统任务的 schedule：${orphanSystemSchedules.join('、')}`,
    );
  }
  await purgeDeadNodeQueues(queues).catch((err) => logger.warn('pg-boss: 回收下线节点队列失败', err));
}

/**
 * 系统任务的 pg-boss 作业读数：周期任务是 system-recurring 队列上 singletonKey = 任务名的作业，
 * 队列型任务则拥有以任务名命名的独立队列；两类一次 SQL 一起统计。
 */
export async function getSystemQueueMetrics(names: string[]): Promise<Record<string, SystemSchedulerQueueMetrics>> {
  const emptyMetrics = (): SystemSchedulerQueueMetrics => ({
    queuedCount: 0,
    activeCount: 0,
    deferredCount: 0,
    totalCount: 0,
    failedCount: 0,
    completedCount: 0,
    stateCounts: {},
  });
  const result: Record<string, SystemSchedulerQueueMetrics> = Object.fromEntries(
    names.map((name) => [name, emptyMetrics()]),
  );
  if (names.length === 0) return result;
  const recurringNames = names.filter((name) => systemRecurringJobs.has(name));
  const queueNames = names.filter((name) => !systemRecurringJobs.has(name));
  const conditions = [
    recurringNames.length > 0
      ? sql`(name = ${SYSTEM_RECURRING_QUEUE} and singleton_key in (${sql.join(
          recurringNames.map((n) => sql`${n}`),
          sql`, `,
        )}))`
      : null,
    queueNames.length > 0
      ? sql`name in (${sql.join(
          queueNames.map((n) => sql`${n}`),
          sql`, `,
        )})`
      : null,
  ].filter((c): c is SQL => c !== null);
  let rows: Array<{ task: string; state: string; count: number; deferred: number }> = [];
  try {
    rows = (await db.execute(sql`
      select case when name = ${SYSTEM_RECURRING_QUEUE} then singleton_key else name end as task,
             state::text as state,
             count(*)::int as count,
             count(*) filter (where state = 'created' and start_after > now())::int as deferred
      from pgboss.job
      where ${sql.join(conditions, sql` or `)}
      group by 1, 2
    `)) as unknown as typeof rows;
  } catch (err) {
    logger.warn('pg-boss: failed to load job state counts', err);
    return result;
  }
  for (const row of rows) {
    const metrics = result[row.task];
    if (!metrics) continue;
    const count = Number(row.count) || 0;
    metrics.stateCounts[row.state] = count;
    metrics.totalCount += count;
    if (row.state === 'created' || row.state === 'retry') metrics.queuedCount += count;
    if (row.state === 'created') metrics.deferredCount += Number(row.deferred) || 0;
    if (row.state === 'active') metrics.activeCount += count;
    if (row.state === 'failed') metrics.failedCount += count;
    if (row.state === 'completed') metrics.completedCount += count;
  }
  return result;
}

// ─── 队列运行时观测与运维（12.40+ 队列暂停 / 死信重放 / 统计 / 实例）──────────────────

export interface SchedulerQueueRuntime {
  name: string;
  paused: boolean;
  pausedOn: string | null;
  deadLetter: string | null;
  partition: boolean;
  notify: boolean;
  queued: number;
  ready: number;
  deferred: number;
  active: number;
  failed: number;
  total: number;
  createdDelta: number;
  completedDelta: number;
  failedDelta: number;
  deltaSeconds: number | null;
  readyOldestSeconds: number | null;
  waitP95Seconds: number | null;
  runP95Seconds: number | null;
  createdOn: string | null;
  updatedOn: string | null;
}

let percentileLoader: Promise<((bins: number[] | null | undefined, p: number) => number | null) | null> | null = null;

function loadPercentileHelper(): Promise<((bins: number[] | null | undefined, p: number) => number | null) | null> {
  percentileLoader ??= import('pg-boss')
    .then((module) =>
      typeof module.percentile === 'function'
        ? (bins: number[] | null | undefined, p: number) => module.percentile(bins ?? null, p)
        : null,
    )
    .catch(() => null);
  return percentileLoader;
}

function mapSchedulerQueueRuntime(
  queue: QueueResult,
  percentile: ((bins: number[] | null | undefined, p: number) => number | null) | null,
): SchedulerQueueRuntime {
  return {
    name: queue.name,
    paused: Boolean(queue.paused),
    pausedOn: queue.pausedOn ? queue.pausedOn.toISOString() : null,
    deadLetter: queue.deadLetter ?? null,
    partition: Boolean(queue.partition),
    notify: Boolean(queue.notify),
    queued: queue.queuedCount ?? 0,
    ready: queue.readyCount ?? Math.max((queue.queuedCount ?? 0) - (queue.deferredCount ?? 0), 0),
    deferred: queue.deferredCount ?? 0,
    active: queue.activeCount ?? 0,
    failed: queue.failedCount ?? 0,
    total: queue.totalCount ?? 0,
    createdDelta: queue.createdDelta ?? 0,
    completedDelta: queue.completedDelta ?? 0,
    failedDelta: queue.failedDelta ?? 0,
    deltaSeconds: queue.deltaSeconds ?? null,
    readyOldestSeconds: queue.readyOldestSeconds ?? null,
    waitP95Seconds: percentile ? percentile(queue.waitBins, 95) : null,
    runP95Seconds: percentile ? percentile(queue.runBins, 95) : null,
    createdOn: queue.createdOn ? queue.createdOn.toISOString() : null,
    updatedOn: queue.updatedOn ? queue.updatedOn.toISOString() : null,
  };
}

/** 当前 pg-boss 队列的运行时快照（含暂停态、死信配置、持久化统计与 95 分位延迟）。 */
export async function getSchedulerQueueRuntime(names?: string[]): Promise<SchedulerQueueRuntime[]> {
  const boss = getBoss();
  const [queues, percentile] = await Promise.all([boss.getQueues(names), loadPercentileHelper()]);
  return queues
    .map((queue) => mapSchedulerQueueRuntime(queue, percentile))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getSchedulerQueueStats(name: string, options?: QueueStatsOptions): Promise<QueueStats[]> {
  return getBoss().getQueueStats(name, options);
}

export async function getSchedulerWarnings(options?: GetWarningsOptions): Promise<PersistedWarning[]> {
  return getBoss().getWarnings(options);
}

export async function getSchedulerInstances(options?: ListOptions): Promise<Instance[]> {
  return getBoss().getInstances(options);
}

export async function pauseSchedulerQueue(name: string): Promise<void> {
  await getBoss().pauseQueue(name);
}

export async function resumeSchedulerQueue(name: string): Promise<void> {
  await getBoss().resumeQueue(name);
}

export async function redriveSchedulerQueue(name: string, options?: RedriveOptions): Promise<number> {
  return getBoss().redrive(name, options);
}

export async function previewRedriveSchedulerQueue(
  name: string,
  options?: RedrivePreviewOptions,
): Promise<RedrivePreview> {
  return getBoss().previewRedrive(name, options);
}

/** 使用 12.43 的 findJobs(where/orderBy) 做服务端筛选排序，避免拉全量再过滤。 */
export async function findSchedulerJobs<T = object>(
  name: string,
  options?: FindJobsOptions,
): Promise<JobWithMetadata<T>[]> {
  return getBoss().findJobs<T>(name, options);
}
