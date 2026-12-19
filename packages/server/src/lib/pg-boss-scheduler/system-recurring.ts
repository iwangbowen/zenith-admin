/**
 * 系统级周期任务与系统队列/账本 worker 注册、sendSystemJob 系列投递入口。
 */
import { and, eq, notInArray } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { JobWithMetadata, SendOptions } from 'pg-boss';
import { toMinuteCron } from '@zenith/shared/platform';
import { db } from '../../db';
import { systemSchedulerRuns, systemSchedulerTaskConfigs } from '../../db/schema';
import { formatDateTime } from '../datetime';
import { createLedgerWorker, type LedgerWorkerRegistration } from '../ledger-worker';
import logger from '../logger';
import { CRON_SCHEDULE_TZ } from './cron';
import {
  SYSTEM_RECURRING_QUEUE, cancelQueuedJobs, ensureScheduledQueue, ensureScheduledWorker,
  reconcileSchedulerQueues, scheduledSendOptions,
} from './queues';
import { shouldRunSchedulerReconcile } from './reconcile-gate';
import {
  assertExecutesJobs, getBoss, ledgerWorkers, normalizeSystemTaskPolicy, schedulerExecutesJobs,
  schedulerNodeHostname, schedulerNodeId, schedulerNodePid, systemQueueWorkers,
  systemRecurringJobHandlers, systemRecurringJobs,
  type SystemQueueWorkerInfo, type SystemQueueWorkerRegistration, type SystemRecurringJobInfo,
  type SystemRecurringJobRegistration, type SystemSchedulerTaskPolicy,
} from './state';
import {
  ensureSystemSchedulerTaskConfig, executeSystemTask, getRuntimeSystemTaskPolicy,
  heartbeatSystemSchedulerNode, loadSystemRecurringPolicies, updateQueueWorkerInfoPolicy, updateRecurringJobInfoPolicy,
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

async function ensureSystemRecurringQueue(): Promise<string | null> {
  await ensureScheduledQueue(SYSTEM_RECURRING_QUEUE);
  return ensureScheduledWorker<SystemRecurringJobPayload>(SYSTEM_RECURRING_QUEUE, runSystemRecurringJob);
}

function recurringSchedule(taskName: string, cronExpression: string) {
  const data: SystemRecurringJobPayload = { taskName, trigger: 'schedule' };
  const options = {
    tz: CRON_SCHEDULE_TZ,
    key: taskName,
    ...systemRecurringSendOptions(taskName),
  };
  return { cron: toMinuteCron(cronExpression), data, options };
}

async function scheduleSystemRecurringJob(taskName: string, cronExpression: string): Promise<void> {
  const { cron, data, options } = recurringSchedule(taskName, cronExpression);
  await getBoss().schedule(SYSTEM_RECURRING_QUEUE, cron, data, options);
}

async function unscheduleSystemRecurringJob(taskName: string): Promise<void> {
  await getBoss().unschedule(SYSTEM_RECURRING_QUEUE, taskName).catch(() => undefined);
  await cancelQueuedJobs(SYSTEM_RECURRING_QUEUE, taskName).catch(() => undefined);
}

/**
 * 注册系统级周期任务（不写入 cron_jobs / cron_job_logs），用于启动时固定注册的内部调度。
 * 每个任务是 system-recurring 队列上 key = 任务名的一条 schedule；运行结果写入 system_scheduler_runs，
 * 并在系统调度页面统一展示。
 */
export async function registerSystemRecurringJob(registration: SystemRecurringJobRegistration): Promise<void> {
  await registerSystemRecurringJobs([registration]);
}

function declareRecurringJob(registration: SystemRecurringJobRegistration, policy: SystemSchedulerTaskPolicy, now: string) {
  const info: SystemRecurringJobInfo = {
    name: registration.name,
    title: registration.title,
    module: registration.module,
    description: registration.description ?? null,
    taskType: 'recurring',
    cronExpression: registration.cronExpression,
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

/** Complete the in-memory catalog before writing schedules and starting this queue's worker. */
export async function registerSystemRecurringJobs(registrations: readonly SystemRecurringJobRegistration[]): Promise<void> {
  if (registrations.length === 0) return;
  const defaults = registrations.map(normalizeSystemTaskPolicy);
  const saved = await loadSystemRecurringPolicies(registrations.map((job, index) => ({ taskName: job.name, ...defaults[index] })));
  const now = formatDateTime(new Date());
  const jobs = registrations.map((job, index) => declareRecurringJob(job, saved.get(job.name) ?? defaults[index], now));

  await ensureScheduledQueue(SYSTEM_RECURRING_QUEUE);
  const boss = getBoss();
  const schedules = new Map((await boss.getSchedules(SYSTEM_RECURRING_QUEUE)).map(schedule => [schedule.key, schedule]));
  for (const job of jobs) {
    if (!job.enabled) {
      await unscheduleSystemRecurringJob(job.name);
      continue;
    }
    const existing = schedules.get(job.name);
    const { cron, data, options } = recurringSchedule(job.name, job.cronExpression);
    if (existing?.cron === cron && existing.timezone === options.tz
      && isDeepStrictEqual(existing.data, data) && isDeepStrictEqual(existing.options, options)) continue;
    await boss.schedule(SYSTEM_RECURRING_QUEUE, cron, data, options);
  }
  await ensureScheduledWorker<SystemRecurringJobPayload>(SYSTEM_RECURRING_QUEUE, runSystemRecurringJob);
  await heartbeatSystemSchedulerNode(true).catch((err) => logger.warn('[system-scheduler] 节点心跳上报失败', err));
}

export async function runSystemRecurringJobNow(name: string, triggeredBy?: number | null): Promise<{ message: string; runId: number | null; jobId: string | null }> {
  const b = getBoss();
  const info = systemRecurringJobs.get(name);
  if (!info || !systemRecurringJobHandlers.has(name)) throw new Error('系统周期任务不存在或尚未注册');
  if (!info.allowManualRun) throw new Error('该系统周期任务不允许手动执行');
  const policy = await getRuntimeSystemTaskPolicy(info);
  if (!policy.enabled) throw new Error('该系统周期任务已停用');
  if (policy.manualSingleton) {
    const running = await db.$count(systemSchedulerRuns, and(eq(systemSchedulerRuns.taskName, name), eq(systemSchedulerRuns.status, 'running')));
    if (running > 0) throw new Error('该系统周期任务已有运行中的实例，请稍后再试');
  }
  const workerId = await ensureSystemRecurringQueue();
  // stately 策略下同一任务只允许一条排队作业：已有排队时本次触发与之合并，不再另记一次运行
  const queued = await b.findJobs(SYSTEM_RECURRING_QUEUE, { key: name, queued: true });
  if (queued.length > 0) {
    return { message: '该任务已有一次待执行的作业，本次手动触发已与其合并', runId: null, jobId: queued[0].id };
  }

  const [run] = await db.insert(systemSchedulerRuns).values({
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
  }).returning({ id: systemSchedulerRuns.id });

  const jobId = await b.send(SYSTEM_RECURRING_QUEUE, {
    taskName: name,
    trigger: 'manual',
    runId: run.id,
    triggeredBy: triggeredBy ?? null,
  } satisfies SystemRecurringJobPayload, systemRecurringSendOptions(name));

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

export async function registerSystemQueueWorker<T extends object>(registration: SystemQueueWorkerRegistration<T>): Promise<void> {
  const b = getBoss();
  const now = formatDateTime(new Date());
  const policy = normalizeSystemTaskPolicy({
    enabled: true,
    logRetentionDays: registration.logRetentionDays,
    logRetentionRuns: registration.logRetentionRuns,
    timeoutMs: registration.timeoutMs,
    failureAlertThreshold: registration.failureAlertThreshold,
    alertEnabled: registration.alertEnabled,
    manualSingleton: false,
  });
  await ensureSystemSchedulerTaskConfig(registration.name, policy);
  const runtimePolicy = await getRuntimeSystemTaskPolicy({ name: registration.name, ...policy });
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
    registeredAt: now,
    allowManualRun: false,
    ...runtimePolicy,
    enabled: true,
    manualSingleton: false,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunMessage: null,
    lastDurationMs: null,
  };

  await b.createQueue(registration.name, registration.queueOptions);
  // 声明到此为止；轮询领取只在执行角色（或显式要求本地执行的节点亲和队列）激活
  if (schedulerExecutesJobs() || registration.forceLocal) {
    await b.work<T>(
      registration.name,
      registration.localConcurrency ? { localConcurrency: registration.localConcurrency } : {},
      async (jobs) => {
        for (const job of jobs) {
          if (registration.lightweight) await registration.handler(job.data);
          else await executeSystemTask(info, 'queue', () => registration.handler(job.data), { jobId: job.id });
        }
      },
    );
  }
  systemQueueWorkers.set(registration.name, info);
  logger.info(`pg-boss: system queue worker "${registration.name}" ${schedulerExecutesJobs() || registration.forceLocal ? 'registered' : 'declared (not executing in this role)'}`);
  await heartbeatSystemSchedulerNode(true).catch((err) => logger.warn('[system-scheduler] 节点心跳上报失败', err));
}

/** Database jobs retain their own leases/retries. The pg-boss queue contains at most one
 * pending coalesced hint, never a second durable message for each business job. */
export async function registerSystemLedgerWorker<T>(
  registration: Omit<SystemQueueWorkerRegistration<object>, 'handler' | 'forceLocal' | 'queueOptions'> & LedgerWorkerRegistration<T>,
): Promise<void> {
  const worker = schedulerExecutesJobs() ? createLedgerWorker({
    ...registration,
    execute: (item) => executeSystemTask(systemQueueWorkers.get(registration.name)!, 'queue', () => registration.execute(item)),
  }) : undefined;
  await registerSystemQueueWorker({
    ...registration,
    // 唤醒提示只调用 worker.wake()；逐条写系统运行日志会让高频入队产生可观写放大，真正领取的任务仍走 executeSystemTask。
    lightweight: true,
    handler: async () => { worker?.wake(); return '账本扫描已唤醒'; },
    queueOptions: { policy: 'short', retryLimit: 0, retentionSeconds: 60 },
  });
  if (!worker) return;
  ledgerWorkers.set(registration.name, worker as ReturnType<typeof createLedgerWorker>);
  worker.start();
  await heartbeatSystemSchedulerNode(true);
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
  if (!await shouldRunSchedulerReconcile('系统任务对账')) return;
  const orphans = await db.delete(systemSchedulerTaskConfigs)
    .where(notInArray(systemSchedulerTaskConfigs.taskName, known))
    .returning({ taskName: systemSchedulerTaskConfigs.taskName });
  if (orphans.length > 0) {
    for (const task of orphans) {
      await unscheduleSystemRecurringJob(task.taskName);
    }
    await db.delete(systemSchedulerRuns).where(notInArray(systemSchedulerRuns.taskName, known));
    logger.warn(
      `[system-scheduler] 已清理 ${orphans.length} 个代码中已移除的系统任务：`
      + orphans.map((task) => task.taskName).join('、'),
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
  return getBoss().sendAfter(name, data, options ?? null, runAt);
}

export async function sendSystemJob<T extends object>(
  name: string,
  data: T,
  options?: SendOptions,
): Promise<string | null> {
  return getBoss().send(name, data, options);
}

export async function deleteSystemJob(name: string, id: string): Promise<void> {
  await getBoss().deleteJob(name, id);
}
/** Read-only dispatch reconciliation; does not consume or mutate a job. */
export async function getSystemJobState(name: string, id: string): Promise<string | null> {
  const [job] = await getBoss().findJobs(name, { id });
  return job?.state ?? null;
}
