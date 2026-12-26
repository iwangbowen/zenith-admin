/**
 * 系统级周期任务与系统队列/账本 worker 注册、sendSystemJob 系列投递入口。
 */
import { and, eq, notInArray } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { JobWithMetadata, Queue, SendOptions, UpdateQueueOptions } from 'pg-boss';
import { withQueueProducerSpan } from '../telemetry-context';
import { isRecurrenceRule, schedulerExpression } from '@zenith/shared/platform';
import { db } from '../../db';
import { withSystemDbScope } from '../../db/scope';
import { systemSchedulerRuns, systemSchedulerTaskConfigs } from '../../db/schema';
import { formatDateTime } from '../datetime';
import { createLedgerWorker, type LedgerWorkerRegistration } from '../ledger-worker';
import { withAsyncSpan } from '../telemetry-context';
import { createLedgerRunReporter } from './ledger-runs';
import logger from '../logger';
import { bindCronWorker } from './cron';
import { CRON_SCHEDULE_TZ } from './cron-schedule';
import {
  CRON_JOBS_QUEUE,
  SYSTEM_RECURRING_QUEUE,
  cancelQueuedJobs,
  ensureScheduledWorker,
  provisionScheduledQueue,
  reconcileSchedulerQueues,
  scheduledQueueWorkerIds,
  scheduledSendOptions,
  SCHEDULED_QUEUE_POLICY,
} from './queues';
import { shouldRunSchedulerReconcile } from './reconcile-gate';
import {
  assertExecutesJobs,
  getBoss,
  ledgerWorkers,
  normalizeSystemTaskPolicy,
  schedulerExecutesJobs,
  schedulerNodeHostname,
  schedulerNodeId,
  schedulerNodePid,
  supportQueues,
  systemQueueWorkers,
  systemRecurringJobHandlers,
  systemRecurringJobs,
  type SystemQueueWorkerInfo,
  type SystemQueueWorkerRegistration,
  type SystemRecurringJobInfo,
  type SystemRecurringJobRegistration,
  type SystemSchedulerTaskPolicy,
} from './state';
import {
  closeOrphanSystemSchedulerRuns,
  executeSystemTask,
  getRuntimeSystemTaskPolicy,
  heartbeatSystemSchedulerNode,
  loadSystemRecurringPolicies,
  updateQueueWorkerInfoPolicy,
  updateRecurringJobInfoPolicy,
} from './system-tasks';

interface SystemRecurringJobPayload {
  taskName: string;
  trigger: 'schedule' | 'manual';
  runId?: number;
  triggeredBy?: number | null;
}

// ─── 系统级周期任务在调度队列上的映射 ──────────────────────────────────────────

/** 系统周期任务都是幂等扫描：失败不重试，等下一个周期；超时只作为告警阈值，不打断执行 */
function systemRecurringSendOptions(taskName: string): SendOptions {
  return scheduledSendOptions(taskName, { retryLimit: 0 }, null);
}

/** 在调度队列上执行一条系统周期任务作业 */
async function runSystemRecurringJob(job: JobWithMetadata<SystemRecurringJobPayload>): Promise<void> {
  const { taskName, trigger, runId, triggeredBy } = job.data;
  const info = systemRecurringJobs.get(taskName);
  const run = systemRecurringJobHandlers.get(taskName);
  if (!info || !run) {
    throw new Error(`系统周期任务 "${taskName}" 未在本节点注册`);
  }
  await executeSystemTask(info, trigger, run, { runId, triggeredBy: triggeredBy ?? null, jobId: job.id });
}

function recurringSchedule(
  taskName: string,
  cronExpression: string,
  options?: { missedPolicy?: 'skip' | 'once'; schedulePrecision?: 'minute' | 'second' },
) {
  const data: SystemRecurringJobPayload = { taskName, trigger: 'schedule' };
  const precision = options?.schedulePrecision ?? 'minute';
  const scheduleOptions = {
    tz: CRON_SCHEDULE_TZ,
    key: taskName,
    missed: options?.missedPolicy ?? 'skip',
    ...(isRecurrenceRule(cronExpression) ? {} : { precision }),
    ...systemRecurringSendOptions(taskName),
  };
  return { cron: schedulerExpression(cronExpression, precision), data, options: scheduleOptions };
}

async function scheduleSystemRecurringJob(taskName: string, cronExpression: string): Promise<void> {
  const info = systemRecurringJobs.get(taskName);
  const { cron, data, options } = recurringSchedule(taskName, cronExpression, info);
  await getBoss().schedule(SYSTEM_RECURRING_QUEUE, cron, data, options);
}

async function unscheduleSystemRecurringJob(taskName: string): Promise<void> {
  await getBoss()
    .unschedule(SYSTEM_RECURRING_QUEUE, taskName)
    .catch(() => undefined);
  await cancelQueuedJobs(SYSTEM_RECURRING_QUEUE, taskName).catch(() => undefined);
}

/**
 * 注册系统级周期任务（不写入 cron_jobs / cron_job_logs），用于启动时固定注册的内部调度。
 * 每个任务是 system-recurring 队列上 key = 任务名的一条 schedule；运行结果写入 system_scheduler_runs，
 * 并在系统调度页面统一展示。
 */
const recurringDefaults = new Map<string, SystemSchedulerTaskPolicy>();
const queueOptions = new Map<string, Omit<Queue, 'name'> | undefined>();
const queueBindings = new Map<string, () => Promise<void>>();
const ledgerBindings = new Map<string, () => void>();
let catalogSealed = false;
let catalogPrepared = false;

function assertCatalogMutable(name: string): void {
  if (catalogSealed) throw new Error(`调度目录已冻结：${name}`);
  if (systemRecurringJobs.has(name) || systemQueueWorkers.has(name) || supportQueues.has(name))
    throw new Error(`重复的调度任务：${name}`);
}

/** 声明随目录预置、不注册 Worker 的支撑队列（如死信队列）。 */
export function declareSchedulerSupportQueue(name: string, options?: Omit<Queue, 'name'>): void {
  assertCatalogMutable(name);
  supportQueues.set(name, options);
}

/** 提取可热更新的队列选项；policy / partition 创建后不可修改。 */
function queueUpdateOptions(options: Omit<Queue, 'name'> | undefined): UpdateQueueOptions {
  if (!options) return {};
  const { policy: _policy, partition: _partition, ...rest } = options;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) as UpdateQueueOptions;
}

export function registerSystemRecurringJob(registration: SystemRecurringJobRegistration): void {
  assertCatalogMutable(registration.name);
  const policy = normalizeSystemTaskPolicy(registration);
  recurringDefaults.set(registration.name, policy);
  declareRecurringJob(registration, policy, formatDateTime(new Date()));
}

function declareRecurringJob(
  registration: SystemRecurringJobRegistration,
  policy: SystemSchedulerTaskPolicy,
  now: string,
) {
  const info: SystemRecurringJobInfo = {
    name: registration.name,
    title: registration.title,
    module: registration.module,
    description: registration.description ?? null,
    taskType: 'recurring',
    cronExpression: registration.cronExpression,
    missedPolicy: registration.missedPolicy ?? 'skip',
    schedulePrecision: registration.schedulePrecision ?? 'minute',
    registeredAt: now,
    registeredNodeId: schedulerNodeId,
    registeredHostname: schedulerNodeHostname,
    registeredPid: schedulerNodePid,
    allowManualRun: registration.allowManualRun ?? false,
    ...policy,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunMessage: null,
    lastDurationMs: null,
  };

  systemRecurringJobs.set(registration.name, info);
  systemRecurringJobHandlers.set(registration.name, registration.run);
  return info;
}

export function registerSystemRecurringJobs(registrations: readonly SystemRecurringJobRegistration[]): void {
  for (const registration of registrations) registerSystemRecurringJob(registration);
}

function schedulerDefaults() {
  return [
    ...[...recurringDefaults].map(([taskName, policy]) => ({ taskName, ...policy })),
    ...[...systemQueueWorkers].map(([taskName, job]) => ({ taskName, ...normalizeSystemTaskPolicy(job) })),
  ];
}

async function refreshCatalogPolicies(provision = false) {
  const saved = await loadSystemRecurringPolicies(schedulerDefaults(), provision);
  for (const [name, policy] of saved) {
    updateRecurringJobInfoPolicy(name, policy);
    updateQueueWorkerInfoPolicy(name, policy);
  }
}

async function applyRecurringSchedules() {
  const boss = getBoss();
  const schedules = new Map(
    (await boss.getSchedules(SYSTEM_RECURRING_QUEUE)).map((schedule) => [schedule.key, schedule]),
  );
  for (const job of systemRecurringJobs.values()) {
    const existing = schedules.get(job.name);
    if (!job.enabled) {
      if (existing) await unscheduleSystemRecurringJob(job.name);
      continue;
    }
    const { cron, data, options } = recurringSchedule(job.name, job.cronExpression, job);
    if (
      existing?.cron === cron &&
      existing.timezone === options.tz &&
      isDeepStrictEqual(existing.data, data) &&
      isDeepStrictEqual(existing.options, options)
    )
      continue;
    await boss.schedule(SYSTEM_RECURRING_QUEUE, cron, data, options);
  }
}

export async function provisionSchedulerCatalog(): Promise<void> {
  catalogSealed = true;
  const boss = getBoss();
  await provisionScheduledQueue(CRON_JOBS_QUEUE);
  await provisionScheduledQueue(SYSTEM_RECURRING_QUEUE);
  for (const [name, options] of [...supportQueues, ...queueOptions]) {
    const existing = await boss.getQueue(name);
    if (existing && options?.policy && existing.policy !== options.policy) {
      throw new Error(`pg-boss 队列 ${name} 的策略为 ${existing.policy}，预期 ${options.policy}`);
    }
    if (existing && Boolean(existing.partition) !== Boolean(options?.partition)) {
      throw new Error(`pg-boss 队列 ${name} 的分区配置与声明不一致，partition 不可变更，请重建队列`);
    }
    if (!existing) {
      await boss.createQueue(name, options);
      continue;
    }
    const updates = queueUpdateOptions(options);
    if (Object.keys(updates).length > 0) await boss.updateQueue(name, updates);
  }
  await refreshCatalogPolicies(true);
  await applyRecurringSchedules();
}

/** API and Worker both validate the producer catalog prepared by the deployment. */
export async function prepareSchedulerCatalog(): Promise<void> {
  catalogSealed = true;
  const actual = new Map((await getBoss().getQueues()).map((queue) => [queue.name, queue]));
  const scheduled = [CRON_JOBS_QUEUE, SYSTEM_RECURRING_QUEUE] as const;
  const declared = new Map<string, { policy?: string; partition?: boolean; notify?: boolean; deadLetter?: string }>();
  for (const name of scheduled) declared.set(name, { policy: SCHEDULED_QUEUE_POLICY, notify: true });
  for (const [name, options] of supportQueues) declared.set(name, options ?? {});
  for (const [name, options] of queueOptions) declared.set(name, options ?? {});
  const missing = [...declared.keys()].filter((name) => !actual.has(name));
  const mismatched = [...declared.entries()].flatMap(([name, expected]) => {
    const queue = actual.get(name);
    if (!queue) return [];
    const issues: string[] = [];
    if (expected.policy && queue.policy !== expected.policy) issues.push(`policy=${queue.policy}`);
    if (Boolean(queue.partition) !== Boolean(expected.partition)) issues.push(`partition=${Boolean(queue.partition)}`);
    if (Boolean(queue.notify) !== Boolean(expected.notify)) issues.push(`notify=${Boolean(queue.notify)}`);
    if ((queue.deadLetter ?? null) !== (expected.deadLetter ?? null))
      issues.push(`deadLetter=${queue.deadLetter ?? 'null'}`);
    return issues.length ? [`${name}(${issues.join(',')})`] : [];
  });
  if (missing.length || mismatched.length) {
    throw new Error(`调度队列尚未完成迁移：${[...missing, ...mismatched].join(', ')}。请先执行 pnpm run db:migrate`);
  }
  await refreshCatalogPolicies();
  catalogPrepared = true;
}

export async function bindSchedulerWorkers(): Promise<void> {
  if (!catalogPrepared) throw new Error('必须完成调度声明与队列检查后才能启动执行器');
  if (schedulerExecutesJobs()) {
    await bindCronWorker();
    await ensureScheduledWorker<SystemRecurringJobPayload>(SYSTEM_RECURRING_QUEUE, runSystemRecurringJob);
  }
  for (const start of queueBindings.values()) await start();
  for (const start of ledgerBindings.values()) start();
}

export async function reconcileSystemSchedules(): Promise<void> {
  // 无归属节点的运行中记录清理是幂等的，不受对账 leader 门控阻塞；否则热重启后旧节点心跳尚未过期会跳过启动收尾
  await closeOrphanSystemSchedulerRuns().catch((err) => logger.warn('pg-boss: 关闭无归属运行中系统调度记录失败', err));
  if (!(await shouldRunSchedulerReconcile('系统周期任务调度'))) return;
  await refreshCatalogPolicies();
  await applyRecurringSchedules();
}

export async function runSystemRecurringJobNow(
  name: string,
  triggeredBy?: number | null,
): Promise<{ message: string; runId: number | null; jobId: string | null }> {
  const b = getBoss();
  const info = systemRecurringJobs.get(name);
  if (!info || !systemRecurringJobHandlers.has(name)) throw new Error('系统周期任务不存在或尚未注册');
  if (!info.allowManualRun) throw new Error('该系统周期任务不允许手动执行');
  const policy = await getRuntimeSystemTaskPolicy(info);
  if (!policy.enabled) throw new Error('该系统周期任务已停用');
  if (policy.manualSingleton) {
    const running = await db.$count(
      systemSchedulerRuns,
      and(eq(systemSchedulerRuns.taskName, name), eq(systemSchedulerRuns.status, 'running')),
    );
    if (running > 0) throw new Error('该系统周期任务已有运行中的实例，请稍后再试');
  }
  const workerId = scheduledQueueWorkerIds.get(SYSTEM_RECURRING_QUEUE);
  // stately 策略下同一任务只允许一条排队作业：已有排队时本次触发与之合并，不再另记一次运行
  const queued = await b.findJobs(SYSTEM_RECURRING_QUEUE, { key: name, queued: true });
  if (queued.length > 0) {
    return { message: '该任务已有一次待执行的作业，本次手动触发已与其合并', runId: null, jobId: queued[0].id };
  }

  const [run] = await db
    .insert(systemSchedulerRuns)
    .values({
      taskName: info.name,
      taskTitle: info.title,
      taskType: info.taskType,
      module: info.module,
      triggerType: 'manual',
      status: 'running',
      startedAt: new Date(),
      resultMessage: '手动执行已投递，等待后台 worker 处理',
      nodeId: schedulerNodeId,
      nodeHostname: schedulerNodeHostname,
      nodePid: schedulerNodePid,
      triggeredBy: triggeredBy ?? null,
    })
    .returning({ id: systemSchedulerRuns.id });

  const jobId = await withQueueProducerSpan(SYSTEM_RECURRING_QUEUE, () =>
    b.send(
      SYSTEM_RECURRING_QUEUE,
      {
        taskName: name,
        trigger: 'manual',
        runId: run.id,
        triggeredBy: triggeredBy ?? null,
      } satisfies SystemRecurringJobPayload,
      systemRecurringSendOptions(name),
    ),
  );

  if (!jobId) {
    // 与上面的排队检查之间恰好有计划作业入队：本次触发合并到它
    await db.delete(systemSchedulerRuns).where(eq(systemSchedulerRuns.id, run.id));
    return { message: '该任务已有一次待执行的作业，本次手动触发已与其合并', runId: null, jobId: null };
  }

  await db.update(systemSchedulerRuns).set({ jobId }).where(eq(systemSchedulerRuns.id, run.id));
  // 跳过本轮轮询间隔，让 worker 立刻去取；api 角色没有本地 worker，由 worker 进程按轮询间隔领取
  if (workerId) b.notifyWorker(workerId);
  return { message: `任务已投递后台执行，运行日志 #${run.id} 可跟踪结果`, runId: run.id, jobId };
}

export async function updateSystemTaskRuntimePolicy(name: string, policy: SystemSchedulerTaskPolicy): Promise<void> {
  const recurring = systemRecurringJobs.get(name);
  if (recurring) {
    updateRecurringJobInfoPolicy(name, policy);
    if (policy.enabled) {
      await scheduleSystemRecurringJob(name, recurring.cronExpression);
    } else {
      await unscheduleSystemRecurringJob(name);
    }
    await heartbeatSystemSchedulerNode(true).catch((err) => logger.warn('[system-scheduler] 节点心跳上报失败', err));
    return;
  }
  if (systemQueueWorkers.has(name)) {
    updateQueueWorkerInfoPolicy(name, policy);
    await heartbeatSystemSchedulerNode(true).catch((err) => logger.warn('[system-scheduler] 节点心跳上报失败', err));
  }
}

export function registerSystemQueueWorker<T extends object>(registration: SystemQueueWorkerRegistration<T>): void {
  assertCatalogMutable(registration.name);
  const info: SystemQueueWorkerInfo = {
    name: registration.name,
    title: registration.title,
    module: registration.module,
    description: registration.description ?? null,
    taskType: 'queue',
    cronExpression: null,
    registeredNodeId: schedulerNodeId,
    registeredHostname: schedulerNodeHostname,
    registeredPid: schedulerNodePid,
    registeredAt: formatDateTime(new Date()),
    allowManualRun: false,
    ...normalizeSystemTaskPolicy(registration),
    enabled: true,
    manualSingleton: false,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunMessage: null,
    lastDurationMs: null,
  };
  systemQueueWorkers.set(info.name, info);
  queueOptions.set(info.name, registration.queueOptions);
  queueBindings.set(info.name, async () => {
    if (!schedulerExecutesJobs() && !registration.forceLocal) return;
    await getBoss().work<T>(
      info.name,
      {
        ...(registration.localConcurrency ? { localConcurrency: registration.localConcurrency } : {}),
        ...(registration.groupConcurrency ? { groupConcurrency: registration.groupConcurrency } : {}),
        burstWhenBatchFull: registration.burstWhenBatchFull ?? true,
      },
      async (jobs) => {
        for (const job of jobs) {
          if (registration.lightweight) {
            await withSystemDbScope(`system-queue:${info.name}`, () => registration.handler(job.data));
          } else {
            await executeSystemTask(info, 'queue', () => registration.handler(job.data), { jobId: job.id });
          }
        }
      },
    );
  });
}

/** Bind the wake-up queue and start ledger polling only after all registrations are validated. */
export function registerSystemLedgerWorker<T>(
  registration: Omit<SystemQueueWorkerRegistration<object>, 'handler' | 'forceLocal' | 'queueOptions'> &
    LedgerWorkerRegistration<T> & { summarizeSuccessfulRuns?: boolean },
): void {
  registerSystemQueueWorker({
    ...registration,
    lightweight: true,
    handler: async () => {
      ledgerWorkers.get(registration.name)?.wake();
    },
    queueOptions: {
      policy: 'short',
      retryLimit: 0,
      retentionSeconds: 60,
      deleteAfterSeconds: 300,
      warningQueueSize: 200,
      notify: true,
    },
  });
  ledgerBindings.set(registration.name, () => {
    if (!schedulerExecutesJobs()) return;
    const task = () => systemQueueWorkers.get(registration.name)!;
    const reporter = registration.summarizeSuccessfulRuns
      ? createLedgerRunReporter(
          ({ batches, ...measured }) =>
            executeSystemTask(task(), 'queue', async () => `已处理 ${batches} 批，最长耗时 ${measured.durationMs} ms`, {
              measured,
            }),
          (measured, error) =>
            executeSystemTask(
              task(),
              'queue',
              async () => {
                throw error;
              },
              { measured },
            ),
          (error) => logger.warn('[scheduler] ledger run summary write failed', { name: registration.name, error }),
        )
      : undefined;
    const worker = createLedgerWorker({
      ...registration,
      execute: (item) => {
        const run = () => registration.execute(item);
        if (!reporter) return executeSystemTask(task(), 'queue', run);
        return reporter.execute(() =>
          withAsyncSpan('zenith.scheduler.task', run, {
            'zenith.async.kind': 'system_scheduler',
            'zenith.scheduler.task': registration.name,
            'zenith.scheduler.trigger': 'queue',
          }),
        );
      },
      afterDrain: reporter?.stop ?? registration.afterDrain,
    });
    ledgerWorkers.set(registration.name, worker as ReturnType<typeof createLedgerWorker>);
    worker.start();
  });
}

/**
 * 系统任务对账（全部系统任务注册完成后调用一次）：
 * 删除代码中已移除任务的配置、运行日志与 schedule，并让 pg-boss 里的队列 / schedule 与代码声明一致。
 */
export async function purgeOrphanSystemTasks(): Promise<void> {
  assertExecutesJobs('系统任务对账');
  const known = [...systemRecurringJobs.keys(), ...systemQueueWorkers.keys()];
  // 一个任务都没注册说明注册流程异常中断，此时对账会误删全部配置
  if (known.length === 0) return;
  // 对账围栏：混版本/异注册表/非 leader 时跳过破坏性删除（见 reconcile-gate.ts）
  if (!(await shouldRunSchedulerReconcile('系统任务对账'))) return;
  const orphans = await db
    .delete(systemSchedulerTaskConfigs)
    .where(notInArray(systemSchedulerTaskConfigs.taskName, known))
    .returning({ taskName: systemSchedulerTaskConfigs.taskName });
  if (orphans.length > 0) {
    for (const task of orphans) {
      await unscheduleSystemRecurringJob(task.taskName);
    }
    await db.delete(systemSchedulerRuns).where(notInArray(systemSchedulerRuns.taskName, known));
    logger.warn(
      `[system-scheduler] 已清理 ${orphans.length} 个代码中已移除的系统任务：` +
        orphans.map((task) => task.taskName).join('、'),
    );
  }
  await reconcileSchedulerQueues().catch((err) => logger.warn('pg-boss: 队列对账失败', err));
}

export async function sendSystemJobAfter<T extends object>(
  name: string,
  data: T,
  runAt: Date,
  options?: SendOptions,
): Promise<string | null> {
  return withQueueProducerSpan(name, () => getBoss().sendAfter(name, data, options ?? null, runAt));
}

export async function sendSystemJob<T extends object>(
  name: string,
  data: T,
  options?: SendOptions,
): Promise<string | null> {
  return withQueueProducerSpan(name, () => getBoss().send(name, data, options));
}

export async function deleteSystemJob(name: string, id: string): Promise<void> {
  await getBoss().deleteJob(name, id);
}
/** Read-only dispatch reconciliation; does not consume or mutate a job. */
export async function getSystemJobState(name: string, id: string): Promise<string | null> {
  const [job] = await getBoss().findJobs(name, { id });
  return job?.state ?? null;
}
