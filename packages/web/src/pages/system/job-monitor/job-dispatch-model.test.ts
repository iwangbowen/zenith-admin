import { describe, expect, it } from 'vitest';
import type { JobDispatchRun, JobDispatchSchedule } from '@zenith/shared/platform';
import { collectDispatchMotion, dispatchEdgeId, dispatchRoutes, groupDispatchSchedules, indexDispatchScheduleRuns, OTHER_WORKER, workerNodeId } from './job-dispatch-model';

const at = 20_000;
const run: JobDispatchRun = {
  key: 'cron:4', title: '日报汇总', source: 'cron', scheduleKey: '18', queueName: null, status: 'success', nodeId: 'worker-a',
  startedAt: '2026-12-20 09:00:17', startedAtMs: at - 3000,
  observedAt: '2026-12-20 09:00:19', observedAtMs: at - 1000, elapsedMs: 2000, errorMessage: null, attempt: 0,
};

describe('dispatch topology motion', () => {
  it('shows the claim and completion in order when a run finishes between snapshots', () => {
    const worker = workerNodeId('worker-a');
    const motion = collectDispatchMotion([run], at, new Set(['worker-a']));
    expect(motion.get(dispatchEdgeId('cron', 'scheduled'))?.[0].delay).toBe(0);
    expect(motion.get(dispatchEdgeId('scheduled', worker))?.[0].delay).toBe(620);
    expect(motion.get(dispatchEdgeId(worker, 'success'))?.[0].delay).toBe(1240);
  });

  it('routes a terminal run without an execution node to the unmatched lane', () => {
    const motion = collectDispatchMotion([{ ...run, nodeId: null, status: 'timeout', startedAtMs: at - 9000 }], at, new Set(['worker-a']));
    expect([...motion.keys()]).toEqual([dispatchEdgeId(OTHER_WORKER, 'failure')]);
  });

  it('connects the queue to the result and skips the worker animation when execution nodes are hidden', () => {
    const motions = collectDispatchMotion([run], at, null);
    const routes = dispatchRoutes(null);
    expect([...motions.keys()]).toEqual([dispatchEdgeId('cron', 'scheduled'), dispatchEdgeId('scheduled', 'success')]);
    expect(motions.get(dispatchEdgeId('scheduled', 'success'))?.[0].delay).toBe(620);
    expect(routes).toContainEqual({ from: 'scheduled', to: 'success', tone: 'green' });
    expect(routes.some(route => route.from.startsWith('worker:') || route.to.startsWith('worker:'))).toBe(false);
  });

  it('keeps old completions and deferred jobs from generating activity', () => {
    const old = collectDispatchMotion([run], at + 7000, new Set());
    const deferred = collectDispatchMotion([{ ...run, status: 'deferred', startedAtMs: null }], at, new Set());
    expect(old.size).toBe(0);
    expect(deferred.size).toBe(0);
  });
});

it('groups plans by frequency and attributes exceptions by source and plan key', () => {
  const plan: JobDispatchSchedule = {
    key: '18', source: 'cron', title: '同名计划', expression: '* * * * *', frequency: { unit: 'minute', interval: 1 },
    enabled: true, nextAt: '2026-12-20 09:02:00', nextAtMs: 120_000,
  };
  const earlier = { ...plan, key: '19', nextAt: '2026-12-20 09:01:00', nextAtMs: 60_000 };
  const otherSource = { ...plan, source: 'system' as const, expression: '*/5 * * * *', frequency: { unit: 'minute' as const, interval: 5 } };
  const groups = groupDispatchSchedules([otherSource, plan, earlier], indexDispatchScheduleRuns([
    { ...run, source: 'cron', scheduleKey: '18', status: 'timeout' },
    { ...run, source: 'system', scheduleKey: '18', status: 'success' },
    { ...run, source: 'cron', scheduleKey: '99', status: 'failed' },
  ]));
  expect(groups.map(group => [group.key, group.schedules.length, group.next?.key, group.failures]))
    .toEqual([['minute:1', 2, '19', 1], ['minute:5', 1, '18', 0]]);
});
