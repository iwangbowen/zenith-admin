import { desc, eq, gte, or, sql } from 'drizzle-orm';
import {
  JOB_DISPATCH_RECENT_WINDOW_MS,
  isRecurrenceRule,
  schedulerExpression,
  type JobDispatchRun,
  type JobDispatchSchedule,
  type JobDispatchSnapshot,
  type JobDispatchSource,
} from '@zenith/shared/platform';
import { db } from '../../db';
import { asyncTasks, cronJobLogs, cronJobs, systemSchedulerRuns, systemSchedulerTaskConfigs } from '../../db/schema';
import { APP_TIME_ZONE, formatDateTime, formatNullableDateTime } from '../../lib/datetime';
import { parseCronExpression } from '../../lib/lazy-cron-parser';
import {
  CRON_SCHEDULE_TZ,
  getSchedulerIntrospection,
  getSchedulerQueueRuntime,
  previewCronSchedule,
} from '../../lib/pg-boss-scheduler';
import { section } from '../../lib/probe-section';
import { getTaskTypeMeta } from '../../lib/task-center/registry';
import { collectWorkers, requireJobMonitorPlatformUser } from './job-monitor.service';
import { CUSTOM_DISPATCH_FREQUENCY, getDispatchFrequency } from './job-dispatch-frequency';

const RUN_LIMIT = 50;
const SNAPSHOT_TTL_MS = 1500;

// These are the recurring runners for business dispatch, not individual reservations.
const businessScans = new Set([
  'channel-scheduled-publish',
  'chat-scheduled-dispatch',
  'mp-broadcast-tick',
  'workflow-schedule-tick',
  'directory-sync-tick',
  'cms-scheduled-publish',
  'cms-distribution-schedule',
  'iot-schedule-dispatch',
  'export-preset-dispatch',
]);

function recurringSource(name: string): 'system' | 'business' {
  return businessScans.has(name) ? 'business' : 'system';
}

function schedule(
  key: string,
  title: string,
  expression: string,
  enabled: boolean,
  source: JobDispatchSchedule['source'],
  now: Date,
  precision: 'minute' | 'second' = 'minute',
): JobDispatchSchedule {
  let frequency = CUSTOM_DISPATCH_FREQUENCY;
  let next: Date | null = null;
  try {
    if (!isRecurrenceRule(expression)) {
      const cron = parseCronExpression(schedulerExpression(expression, precision), {
        currentDate: now,
        tz: CRON_SCHEDULE_TZ,
      });
      frequency = getDispatchFrequency(cron.fields);
    }
    if (enabled) {
      [next] = previewCronSchedule(expression, { count: 1, from: now, precision });
    }
  } catch {
    // Invalid or exhausted expressions have no next run.
  }
  return {
    key,
    title,
    expression,
    frequency,
    enabled,
    source,
    nextAt: formatNullableDateTime(next),
    nextAtMs: next?.getTime() ?? null,
  };
}

type RunInput = Omit<JobDispatchRun, 'observedAt' | 'observedAtMs' | 'startedAt' | 'startedAtMs'> & {
  observedAt: Date;
  startedAt: Date | null;
};

function formatRun(row: RunInput): JobDispatchRun {
  return {
    ...row,
    observedAt: formatDateTime(row.observedAt),
    observedAtMs: row.observedAt.getTime(),
    startedAt: formatNullableDateTime(row.startedAt),
    startedAtMs: row.startedAt?.getTime() ?? null,
  };
}

async function readDispatchSnapshot(now: Date): Promise<JobDispatchSnapshot> {
  const since = new Date(now.getTime() - JOB_DISPATCH_RECENT_WINDOW_MS);
  const scheduler = getSchedulerIntrospection();
  const [configs, custom, systemRuns, customRuns, tasks, workers, queues] = await Promise.all([
    db
      .select({ name: systemSchedulerTaskConfigs.taskName, enabled: systemSchedulerTaskConfigs.enabled })
      .from(systemSchedulerTaskConfigs),
    db
      .select({
        id: cronJobs.id,
        name: cronJobs.name,
        cron: cronJobs.cronExpression,
        schedulePrecision: cronJobs.schedulePrecision,
        status: cronJobs.status,
      })
      .from(cronJobs),
    db
      .select({
        id: systemSchedulerRuns.id,
        title: systemSchedulerRuns.taskTitle,
        taskName: systemSchedulerRuns.taskName,
        taskType: systemSchedulerRuns.taskType,
        status: systemSchedulerRuns.status,
        nodeId: systemSchedulerRuns.nodeId,
        startedAt: systemSchedulerRuns.startedAt,
        endedAt: systemSchedulerRuns.endedAt,
        durationMs: systemSchedulerRuns.durationMs,
        triggerType: systemSchedulerRuns.triggerType,
        resultMessage: systemSchedulerRuns.resultMessage,
        errorMessage: sql<string | null>`left(${systemSchedulerRuns.errorMessage}, 512)`,
      })
      .from(systemSchedulerRuns)
      .where(
        or(
          eq(systemSchedulerRuns.status, 'running'),
          gte(systemSchedulerRuns.startedAt, since),
          gte(systemSchedulerRuns.endedAt, since),
        ),
      )
      .orderBy(desc(systemSchedulerRuns.startedAt), desc(systemSchedulerRuns.id))
      .limit(RUN_LIMIT),
    db
      .select({
        id: cronJobLogs.id,
        jobId: cronJobLogs.jobId,
        title: cronJobLogs.jobName,
        status: cronJobLogs.status,
        nodeId: cronJobLogs.nodeId,
        startedAt: cronJobLogs.startedAt,
        endedAt: cronJobLogs.endedAt,
        durationMs: cronJobLogs.durationMs,
        attempt: cronJobLogs.attempt,
        errorMessage: sql<string | null>`left(${cronJobLogs.errorMessage}, 512)`,
      })
      .from(cronJobLogs)
      .where(or(eq(cronJobLogs.status, 'running'), gte(cronJobLogs.startedAt, since), gte(cronJobLogs.endedAt, since)))
      .orderBy(desc(cronJobLogs.startedAt), desc(cronJobLogs.id))
      .limit(RUN_LIMIT),
    db
      .select({
        id: asyncTasks.id,
        taskType: asyncTasks.taskType,
        status: asyncTasks.status,
        attempts: asyncTasks.attempts,
        createdAt: asyncTasks.createdAt,
        startedAt: asyncTasks.startedAt,
        endedAt: asyncTasks.completedAt,
        nextRunAt: asyncTasks.nextRunAt,
        updatedAt: asyncTasks.updatedAt,
        errorMessage: sql<string | null>`left(${asyncTasks.errorMessage}, 512)`,
      })
      .from(asyncTasks)
      .where(or(eq(asyncTasks.status, 'pending'), eq(asyncTasks.status, 'running'), gte(asyncTasks.completedAt, since)))
      .orderBy(desc(asyncTasks.createdAt), desc(asyncTasks.id))
      .limit(RUN_LIMIT),
    section(collectWorkers),
    section(async () => {
      const registered = new Map(scheduler.systemQueueWorkers.map((task) => [task.name, task]));
      const queueNames = [...registered.keys()];
      const [runtime, retryRows] = await Promise.all([
        getSchedulerQueueRuntime(),
        queueNames.length
          ? db.execute<{ name: string; count: number }>(sql`
          select name, count(*)::int as count from pgboss.job
          where state = 'retry' and name in (${sql.join(
            queueNames.map((name) => sql`${name}`),
            sql`, `,
          )})
          group by name
        `)
          : [],
      ]);
      const runtimeByName = new Map(runtime.map((queue) => [queue.name, queue]));
      const retries = new Map(retryRows.map((row) => [row.name, row.count]));
      return runtime
        .flatMap((row) => {
          const task = registered.get(row.name);
          return task
            ? [
                {
                  name: row.name,
                  title: task.title,
                  module: task.module,
                  queued: row.ready,
                  active: row.active,
                  deferred: row.deferred,
                  failed: row.failed,
                  paused: row.paused,
                  deadLetter: row.deadLetter,
                  deadLetterQueued: row.deadLetter ? (runtimeByName.get(row.deadLetter)?.queued ?? 0) : 0,
                  partition: row.partition,
                  notify: row.notify,
                  readyOldestSeconds: row.readyOldestSeconds,
                  waitP95Seconds: row.waitP95Seconds,
                  runP95Seconds: row.runP95Seconds,
                  retry: retries.get(row.name) ?? 0,
                },
              ]
            : [];
        })
        .sort((a, b) => b.queued - a.queued || b.active - a.active || a.name.localeCompare(b.name));
    }),
  ]);
  const enabled = new Map(configs.map((item) => [item.name, item.enabled]));
  const schedules = [
    ...scheduler.systemRecurringJobs.map((row) =>
      schedule(
        row.name,
        row.title,
        row.cronExpression,
        enabled.get(row.name) ?? row.enabled,
        recurringSource(row.name),
        now,
        row.schedulePrecision,
      ),
    ),
    ...custom.map((row) =>
      schedule(String(row.id), row.name, row.cron, row.status === 'enabled', 'cron', now, row.schedulePrecision),
    ),
  ].sort((a, b) => (a.nextAtMs ?? Infinity) - (b.nextAtMs ?? Infinity) || a.title.localeCompare(b.title));

  const runs = [
    ...systemRuns.map((row) => {
      const source: JobDispatchSource = row.taskType === 'queue' ? 'queue' : recurringSource(row.taskName);
      const pending =
        row.status === 'running' &&
        row.triggerType === 'manual' &&
        row.resultMessage === '手动执行已投递，等待后台 worker 处理';
      return formatRun({
        key: `sys:${row.id}`,
        title: row.title,
        source,
        scheduleKey: source === 'queue' ? null : row.taskName,
        status: pending ? 'pending' : row.status,
        queueName: source === 'queue' ? row.taskName : null,
        errorMessage: row.errorMessage,
        nodeId: pending ? null : row.nodeId,
        observedAt: row.endedAt ?? row.startedAt,
        startedAt: pending ? null : row.startedAt,
        elapsedMs: row.durationMs,
        attempt: 0,
      });
    }),
    ...customRuns.map((row) =>
      formatRun({
        key: `cron:${row.id}`,
        title: row.title,
        source: 'cron',
        scheduleKey: String(row.jobId),
        status: row.status === 'fail' ? 'failed' : row.status,
        queueName: null,
        errorMessage: row.errorMessage,
        nodeId: row.nodeId,
        observedAt: row.endedAt ?? row.startedAt,
        startedAt: row.startedAt,
        elapsedMs: row.durationMs,
        attempt: row.attempt,
      }),
    ),
    ...tasks.map((row) => {
      // nodeId on the task ledger is scheduling affinity, not the identity of the executing process.
      const deferred = row.status === 'pending' && row.nextRunAt !== null && row.nextRunAt > now;
      const pending = row.status === 'pending';
      const observedAt = pending ? row.updatedAt : (row.endedAt ?? row.startedAt ?? row.createdAt);
      return formatRun({
        key: `async:${row.id}`,
        title: getTaskTypeMeta(row.taskType)?.title ?? row.taskType,
        source: 'async',
        scheduleKey: null,
        queueName: null,
        errorMessage: row.errorMessage,
        status: deferred ? 'deferred' : row.status,
        nodeId: null,
        observedAt,
        startedAt: pending ? null : row.startedAt,
        elapsedMs: row.endedAt && row.startedAt ? Math.max(0, row.endedAt.getTime() - row.startedAt.getTime()) : null,
        attempt: row.attempts,
      });
    }),
  ].sort((a, b) => b.observedAtMs - a.observedAtMs);
  return { asOfMs: now.getTime(), timeZone: APP_TIME_ZONE, schedules, runs, workers, queues };
}

let snapshot: JobDispatchSnapshot | undefined;
let inFlight: Promise<JobDispatchSnapshot> | undefined;

export async function getJobDispatchSnapshot() {
  requireJobMonitorPlatformUser();
  const now = new Date();
  if (snapshot && now.getTime() - snapshot.asOfMs < SNAPSHOT_TTL_MS) return snapshot;
  inFlight ??= readDispatchSnapshot(now)
    .then((result) => {
      snapshot = result;
      return result;
    })
    .finally(() => {
      inFlight = undefined;
    });
  return inFlight;
}
