import { expect, it } from 'vitest';
import type { JobDispatchRun, JobDispatchSchedule } from '@zenith/shared/platform';
import { buildDispatchTimeline } from './job-dispatch-timeline-model';
import { collectQueueBeltMotion, dispatchEdgeId } from './job-dispatch-model';

const now = 1_000_000;
const plan: JobDispatchSchedule = {
  key: 'p1',
  source: 'cron',
  title: '报表订阅',
  expression: '* * * * *',
  frequency: { unit: 'minute', interval: 1 },
  enabled: true,
  nextAt: '2026-12-20 08:01:00',
  nextAtMs: now + 60_000,
};
const run: JobDispatchRun = {
  key: 'cron:1',
  title: plan.title,
  source: 'cron',
  scheduleKey: plan.key,
  queueName: null,
  status: 'running',
  startedAt: '2026-12-20 08:00:00',
  startedAtMs: now - 1500,
  observedAt: '2026-12-20 08:00:00',
  observedAtMs: now - 1500,
  elapsedMs: null,
  nodeId: 'node-a',
  errorMessage: null,
  attempt: 0,
};

it('places a running job and its next trigger in the same frequency lane without extending the run into the future', () => {
  const timeline = buildDispatchTimeline({
    schedules: [plan],
    runs: [run],
    asOfMs: now,
    futureMinutes: 10,
    grouped: true,
  });
  expect(timeline.lanes).toEqual([{ id: 'minute:1', title: '每分钟执行' }]);
  expect(timeline.events.map((event) => [event.start, event.end])).toEqual([
    [now - 1500, now],
    [now + 60_000, now + 60_000],
  ]);
});

it('uses points for unclaimed work and does not plot disabled or out-of-window schedules', () => {
  const timeline = buildDispatchTimeline({
    schedules: [
      { ...plan, enabled: false },
      { ...plan, key: 'later', nextAtMs: now + 3_600_000 },
    ],
    runs: [{ ...run, status: 'pending', startedAtMs: null }],
    asOfMs: now,
    futureMinutes: 10,
    grouped: false,
  });
  expect(timeline.events.map((event) => [event.id, event.start, event.end])).toEqual([
    ['run:cron:1', now - 1500, now - 1500],
  ]);
  expect(timeline.outsidePlans).toBe(1);
});

it('animates only observed claims for the selected queue', () => {
  const claims = collectQueueBeltMotion(
    [
      { ...run, key: 'q1', source: 'queue', queueName: 'report', scheduleKey: null },
      { ...run, key: 'q2', source: 'queue', queueName: 'export', scheduleKey: null },
      { ...run, key: 'q3', source: 'queue', queueName: 'report', scheduleKey: null, startedAtMs: now - 9000 },
      run,
    ],
    now,
    'report',
  );
  expect(claims.get(dispatchEdgeId('belt:queued', 'belt:active'))?.map((motion) => motion.id)).toEqual([
    'q1:0:queue-claim',
  ]);
});
