import type { CronJobUpcomingRun } from '@zenith/shared/platform';
import { CRON_HEALTH_RULES, isRecurrenceRule, schedulerExpression } from '@zenith/shared/platform';
import type { cronJobs } from '../../db/schema';
import { formatDateTime } from '../../lib/datetime';
import { parseCronExpression } from '../../lib/lazy-cron-parser';
import { CRON_SCHEDULE_TZ, previewCronSchedule } from '../../lib/pg-boss-scheduler';

export type JobRow = Pick<
  typeof cronJobs.$inferSelect,
  | 'id'
  | 'name'
  | 'handler'
  | 'cronExpression'
  | 'missedPolicy'
  | 'schedulePrecision'
  | 'status'
  | 'monitorTimeout'
  | 'lastRunAt'
  | 'lastRunStatus'
  | 'createdAt'
  | 'updatedAt'
>;

const UPCOMING_WINDOW_MS = 24 * 60 * 60_000;

export function nextRunAtFor(
  row: Pick<typeof cronJobs.$inferSelect, 'status' | 'cronExpression' | 'schedulePrecision'>,
) {
  if (row.status !== 'enabled') return null;
  try {
    const [next] = previewCronSchedule(row.cronExpression, {
      count: 1,
      precision: row.schedulePrecision,
    });
    return next ? formatDateTime(next) : null;
  } catch {
    return null;
  }
}

/** 与 pg-boss 同一口径：去掉秒位后按调度时区求值，否则「下次执行」会与实际触发对不上 */
function parseCron(expression: string, precision: 'minute' | 'second' = 'minute', currentDate?: Date) {
  if (isRecurrenceRule(expression)) return null;
  try {
    return parseCronExpression(schedulerExpression(expression, precision), {
      tz: CRON_SCHEDULE_TZ,
      ...(currentDate ? { currentDate } : {}),
    });
  } catch {
    return null;
  }
}

/** 每个启用任务在未来 24 小时内的下一次执行；日频次按相邻两次触发间隔估算，避免逐分钟任务迭代上千次 */
export function calcUpcomingRuns(jobs: JobRow[], now: Date): CronJobUpcomingRun[] {
  const deadline = now.getTime() + UPCOMING_WINDOW_MS;
  const runs: Array<{ jobId: number; jobName: string; cronExpression: string; at: Date; runsPerDay: number | null }> =
    [];
  for (const job of jobs) {
    if (job.status !== 'enabled') continue;
    let first: Date | null = null;
    let second: Date | null = null;
    try {
      const [a, b] = previewCronSchedule(job.cronExpression, {
        count: 2,
        from: now,
        precision: job.schedulePrecision,
      });
      first = a ?? null;
      second = b ?? null;
    } catch {
      continue;
    }
    if (!first || first.getTime() > deadline) continue;
    const gapMs = second ? second.getTime() - first.getTime() : 0;
    runs.push({
      jobId: job.id,
      jobName: job.name,
      cronExpression: job.cronExpression,
      at: first,
      runsPerDay: gapMs > 0 ? Math.max(1, Math.round(UPCOMING_WINDOW_MS / gapMs)) : null,
    });
  }
  return runs
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((r) => ({
      jobId: r.jobId,
      jobName: r.jobName,
      cronExpression: r.cronExpression,
      runAt: formatDateTime(r.at),
      runsPerDay: r.runsPerDay,
    }));
}

/**
 * 未按计划执行：启用中的任务，按表达式在「now - 容差」之前应有一次执行，
 * 但最近执行时刻早于该应执行时刻（或从未执行），且任务在该时刻之前就已存在并保持当前配置。
 */
export function detectMissedRun(job: JobRow, now: Date): Date | null {
  if (job.status !== 'enabled') return null;
  const interval = parseCron(
    job.cronExpression,
    job.schedulePrecision,
    new Date(now.getTime() - CRON_HEALTH_RULES.missedRunGraceMs),
  );
  if (!interval) return null;
  let expected: Date;
  try {
    expected = interval.prev().toDate();
  } catch {
    return null;
  }
  // 任务在应执行时刻之后才创建 / 修改（含启停切换），本轮不评估
  const configuredAt = Math.max(job.createdAt.getTime(), job.updatedAt.getTime());
  if (expected.getTime() <= configuredAt) return null;
  if (job.lastRunAt && job.lastRunAt.getTime() >= expected.getTime()) return null;
  return expected;
}
