import { describe, expect, it } from 'vitest';
import type { JobDispatchRun, JobDispatchSchedule } from '@zenith/shared/platform';
import {
  collectDispatchMotion,
  collectDispatchResultSamples,
  collectDispatchStageFlows,
  dispatchEdgeId,
  dispatchRoutes,
  dispatchWorkers,
  groupDispatchSchedules,
  indexDispatchScheduleRuns,
  OTHER_WORKER,
  workerNodeId,
} from './job-dispatch-model';

const at = 20_000;
const run: JobDispatchRun = {
  key: 'cron:4',
  title: '日报汇总',
  source: 'cron',
  scheduleKey: '18',
  queueName: null,
  status: 'success',
  nodeId: 'worker-a',
  startedAt: '2026-12-20 09:00:17',
  startedAtMs: at - 3000,
  observedAt: '2026-12-20 09:00:19',
  observedAtMs: at - 1000,
  elapsedMs: 2000,
  errorMessage: null,
  attempt: 0,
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
    const motion = collectDispatchMotion(
      [{ ...run, nodeId: null, status: 'timeout', startedAtMs: at - 9000 }],
      at,
      new Set(['worker-a']),
    );
    expect([...motion.keys()]).toEqual([dispatchEdgeId(OTHER_WORKER, 'failure')]);
  });

  it('connects the queue to the result and skips the worker animation when execution nodes are hidden', () => {
    const motions = collectDispatchMotion([run], at, null);
    const routes = dispatchRoutes(null);
    expect([...motions.keys()]).toEqual([dispatchEdgeId('cron', 'scheduled'), dispatchEdgeId('scheduled', 'success')]);
    expect(motions.get(dispatchEdgeId('scheduled', 'success'))?.[0].delay).toBe(620);
    expect(routes).toContainEqual({ from: 'scheduled', to: 'success', tone: 'green' });
    expect(routes.some((route) => route.from.startsWith('worker:') || route.to.startsWith('worker:'))).toBe(false);
  });

  it('keeps old completions and deferred jobs from generating activity', () => {
    const old = collectDispatchMotion([run], at + 7000, new Set());
    const deferred = collectDispatchMotion([{ ...run, status: 'deferred', startedAtMs: null }], at, new Set());
    expect(old.size).toBe(0);
    expect(deferred.size).toBe(0);
  });

  it('conserves flow weights from sources through gates to workers', () => {
    const workerA = workerNodeId('worker-a');
    const workerB = workerNodeId('worker-b');
    const stage = collectDispatchStageFlows(
      [
        { ...run, key: 'cron:run', source: 'cron', status: 'running', nodeId: 'worker-a' },
        { ...run, key: 'system:run', source: 'system', status: 'running', nodeId: 'worker-b' },
        { ...run, key: 'queue:run', source: 'queue', status: 'running', nodeId: 'worker-a' },
        { ...run, key: 'async:run', source: 'async', status: 'running', nodeId: null },
        { ...run, key: 'queue:pending', source: 'queue', status: 'pending', nodeId: null },
      ],
      new Set(['worker-a', 'worker-b']),
      {
        system: { running: 1, waiting: 0 },
        cron: { running: 1, waiting: 1 },
        business: { running: 0, waiting: 1 },
        queue: { running: 2, waiting: 5 },
        async: { running: 1, waiting: 0 },
      },
    );
    expect(stage.gates).toEqual({ scheduled: { running: 2, waiting: 2 }, pending: { running: 3, waiting: 5 } });
    const { flows } = stage;
    expect(flows.get(dispatchEdgeId('system', 'scheduled'))).toEqual({ state: 'running', tone: 'blue', count: 1 });
    expect(flows.get(dispatchEdgeId('cron', 'scheduled'))).toEqual({ state: 'running', tone: 'violet', count: 2 });
    expect(flows.get(dispatchEdgeId('business', 'scheduled'))).toEqual({ state: 'queued', tone: 'violet', count: 1 });
    expect(flows.get(dispatchEdgeId('queue', 'pending'))).toEqual({ state: 'running', tone: 'cyan', count: 7 });
    expect(flows.get(dispatchEdgeId('async', 'pending'))).toEqual({ state: 'running', tone: 'cyan', count: 1 });
    expect(flows.get(dispatchEdgeId('scheduled', workerA))).toEqual({ state: 'running', tone: 'violet', count: 1 });
    expect(flows.get(dispatchEdgeId('scheduled', workerB))).toEqual({ state: 'running', tone: 'violet', count: 1 });
    expect(flows.get(dispatchEdgeId('pending', workerA))).toEqual({ state: 'running', tone: 'cyan', count: 1 });
    // 待领取闸门有 3 个在途，运行记录只能归属 2 个；剩余 1 个归入其他执行记录，保证流量守恒
    expect(flows.get(dispatchEdgeId('pending', OTHER_WORKER))).toEqual({ state: 'running', tone: 'cyan', count: 2 });
    expect(stage.workerInbound.size).toBe(3);
    expect(stage.workerInbound.get(workerA)).toBe(2);
    expect(stage.workerInbound.get(workerB)).toBe(1);
    expect(stage.workerInbound.get(OTHER_WORKER)).toBe(2);
  });

  it('skips worker lanes when workers are hidden and scales down excess run attribution', () => {
    const workerA = workerNodeId('worker-a');
    const hidden = collectDispatchStageFlows([{ ...run, status: 'running' }], null, {
      system: { running: 0, waiting: 0 },
      cron: { running: 1, waiting: 0 },
      business: { running: 0, waiting: 0 },
      queue: { running: 0, waiting: 0 },
      async: { running: 0, waiting: 0 },
    });
    expect([...hidden.flows.keys()]).toEqual([dispatchEdgeId('cron', 'scheduled')]);
    expect(hidden.workerInbound.size).toBe(0);

    const scaled = collectDispatchStageFlows(
      [
        { ...run, key: 'a', status: 'running', nodeId: 'worker-a' },
        { ...run, key: 'b', status: 'running', nodeId: 'worker-a' },
        { ...run, key: 'c', status: 'running', nodeId: 'worker-a' },
      ],
      new Set(['worker-a']),
      {
        system: { running: 0, waiting: 0 },
        cron: { running: 1, waiting: 0 },
        business: { running: 0, waiting: 0 },
        queue: { running: 0, waiting: 0 },
        async: { running: 0, waiting: 0 },
      },
    );
    expect(scaled.flows.get(dispatchEdgeId('scheduled', workerA))?.count).toBe(1);
    expect(scaled.workerInbound.get(workerA)).toBe(1);
  });

  it('sums recent result samples per visible worker and falls back to gates when workers are hidden', () => {
    const worker = workerNodeId('worker-a');
    const runs = [
      { ...run, key: 'cron:1', status: 'success' as const },
      { ...run, key: 'cron:2', status: 'timeout' as const, nodeId: null },
      { ...run, key: 'cron:3', status: 'cancelled' as const, nodeId: 'worker-b' },
      { ...run, key: 'cron:4', status: 'failed' as const, source: 'queue' as const, nodeId: 'worker-a' },
      { ...run, key: 'cron:5', status: 'running' as const },
    ];
    const visible = collectDispatchResultSamples(runs, new Set(['worker-a']));
    expect(visible.get(dispatchEdgeId(worker, 'success'))?.count).toBe(1);
    expect(visible.get(dispatchEdgeId(OTHER_WORKER, 'failure'))?.count).toBe(1);
    expect(visible.get(dispatchEdgeId(OTHER_WORKER, 'cancelled'))?.count).toBe(1);
    expect(visible.get(dispatchEdgeId(worker, 'failure'))?.count).toBe(1);

    const hidden = collectDispatchResultSamples(runs, null);
    expect(hidden.get(dispatchEdgeId('scheduled', 'success'))?.count).toBe(1);
    expect(hidden.get(dispatchEdgeId('scheduled', 'failure'))?.count).toBe(1);
    expect(hidden.get(dispatchEdgeId('pending', 'failure'))?.count).toBe(1);
    expect([...hidden.keys()].some((edge) => edge.includes('worker:'))).toBe(false);
  });

  it('orders online workers with more running jobs first and stale nodes last', () => {
    const node = (nodeId: string, stale: boolean, runningJobCount: number) => ({
      nodeId,
      hostname: nodeId,
      pid: 1,
      roles: ['worker' as const],
      version: null,
      lastHeartbeatAt: '',
      runningJobCount,
      stale,
    });
    const workers = dispatchWorkers(
      [node('worker-b', false, 0), node('worker-c', true, 9), node('worker-a', false, 3)],
      [],
    );
    expect(workers.map((worker) => worker.nodeId)).toEqual(['worker-a', 'worker-b', 'worker-c']);
  });
});

it('groups plans by frequency and attributes exceptions by source and plan key', () => {
  const plan: JobDispatchSchedule = {
    key: '18',
    source: 'cron',
    title: '同名计划',
    expression: '* * * * *',
    frequency: { unit: 'minute', interval: 1 },
    enabled: true,
    nextAt: '2026-12-20 09:02:00',
    nextAtMs: 120_000,
  };
  const earlier = { ...plan, key: '19', nextAt: '2026-12-20 09:01:00', nextAtMs: 60_000 };
  const otherSource = {
    ...plan,
    source: 'system' as const,
    expression: '*/5 * * * *',
    frequency: { unit: 'minute' as const, interval: 5 },
  };
  const groups = groupDispatchSchedules(
    [otherSource, plan, earlier],
    indexDispatchScheduleRuns([
      { ...run, source: 'cron', scheduleKey: '18', status: 'timeout' },
      { ...run, source: 'system', scheduleKey: '18', status: 'success' },
      { ...run, source: 'cron', scheduleKey: '99', status: 'failed' },
    ]),
  );
  expect(groups.map((group) => [group.key, group.schedules.length, group.next?.key, group.failures])).toEqual([
    ['minute:1', 2, '19', 1],
    ['minute:5', 1, '18', 0],
  ]);
});
