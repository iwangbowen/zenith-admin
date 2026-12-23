import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ tenantId: null as number | null, sources: [] as unknown[] }));
vi.mock('../../lib/context', () => ({ currentUser: () => ({ tenantId: state.tenantId }) }));
vi.mock('./monitor-history.service', () => ({
  getMonitorHistory: vi.fn(async () => ({
    points: [{ t: '2026-10-03T08:00:00Z', jobsBacklog: null, jobsStuck: 1, jobsDead: 2, jobsFailed1h: 3 }],
  })),
}));
vi.mock('../../lib/job-monitor/registry', () => ({
  listJobSources: () => state.sources,
  getJobSource: (key: string) => (state.sources as JobSourceRegistration[]).find((s) => s.key === key),
}));
vi.mock('../tasks/system-scheduler.service', () => ({
  listSystemSchedulerNodes: vi.fn(async () => ({
    list: [
      {
        nodeId: 'node',
        hostname: 'host',
        pid: 1,
        roles: ['worker'],
        version: null,
        lastHeartbeatAt: '2026-10-03T00:00:00Z',
        runningJobCount: 0,
        stale: false,
        active: true,
      },
    ],
    total: 1,
  })),
  listSystemSchedulerTasks: vi.fn(async () => []),
}));
import {
  collectJobSource,
  getJobMonitorOverview,
  listJobMonitorStuck,
  getJobMonitorTrend,
} from './job-monitor.service';
import type { JobSourceRegistration } from '../../lib/job-monitor/registry';
const source = (collect: JobSourceRegistration['collect']): JobSourceRegistration => ({
  key: 'async-task',
  title: 'tasks',
  module: 'tasks',
  order: 1,
  collect,
});
beforeEach(() => {
  state.tenantId = null;
  state.sources = [];
});
it('isolates failed sources and excludes them from totals', async () => {
  state.sources = [
    source(async () => {
      throw new Error('offline');
    }),
    {
      ...source(async () => ({
        counts: { pending: 3, running: 2, stuck: 0, dead: null, failed24h: 1, succeeded24h: 2 },
        oldestPendingAgeSec: 5,
        issues: [],
      })),
      key: 'export-job',
    },
  ];
  const overview = await getJobMonitorOverview();
  expect(overview.sources[0]).toMatchObject({ health: 'unavailable', reason: 'offline' });
  expect(overview.totals).toEqual({ backlog: 3, running: 2, stuck: 0, dead: 0, failed24h: 1 });
});
it('turns a hung source into unavailable after the probe deadline', async () => {
  vi.useFakeTimers();
  try {
    const pending = collectJobSource(source(() => new Promise(() => {})));
    await vi.advanceTimersByTimeAsync(8001);
    expect(await pending).toMatchObject({ health: 'unavailable', reason: '探测超时' });
  } finally {
    vi.useRealTimers();
  }
});
it('rejects tenant users before probing platform data', async () => {
  state.tenantId = 1;
  await expect(getJobMonitorOverview()).rejects.toMatchObject({ status: 403 });
});
it('rejects unsupported stuck lists and passes a bounded request to the source', async () => {
  state.sources = [
    source(async () => ({
      counts: { pending: 0, running: 0, stuck: 0, dead: null, failed24h: 0, succeeded24h: 0 },
      oldestPendingAgeSec: null,
      issues: [],
    })),
  ];
  await expect(listJobMonitorStuck('async-task', 50)).rejects.toMatchObject({ status: 400 });
  const listStuck = vi.fn(async () => []);
  state.sources = [{ ...(state.sources[0] as JobSourceRegistration), listStuck }];
  expect(await listJobMonitorStuck('async-task', 20)).toEqual([]);
  expect(listStuck).toHaveBeenCalledWith(20);
  state.tenantId = 2;
  await expect(listJobMonitorStuck('async-task', 20)).rejects.toMatchObject({ status: 403 });
});
it('keeps missing history as missing and enforces the platform boundary on trends', async () => {
  expect(await getJobMonitorTrend('24h')).toEqual({
    points: [{ time: '2026-10-03T08:00:00Z', backlog: null, stuck: 1, dead: 2, failed1h: 3 }],
  });
  state.tenantId = 3;
  await expect(getJobMonitorTrend('24h')).rejects.toMatchObject({ status: 403 });
});
it('counts only stuck records from a business mirror to avoid duplicate execution totals', async () => {
  state.sources = [
    {
      ...source(async () => ({
        counts: { pending: 50, running: 20, stuck: 2, dead: 3, failed24h: 9, succeeded24h: 1 },
        oldestPendingAgeSec: 0,
        issues: [],
      })),
      totalsMode: 'stuck-only',
      category: 'business',
    },
  ];
  const overview = await getJobMonitorOverview();
  expect(overview.totals).toEqual({ backlog: 0, running: 0, stuck: 2, dead: 0, failed24h: 0 });
  expect(overview.sources[0].category).toBe('business');
});
it('collects a bounded incident list for stuck sources in the overview', async () => {
  const listStuck = vi.fn(async (limit: number) =>
    Array.from({ length: limit + 2 }, (_, index) => ({
      source: 'async-task' as const,
      refId: String(index),
      title: `task-${index}`,
      status: 'running',
      startedAt: '2026-10-03T00:00:00Z',
      lastSeenAt: '2026-10-03T00:00:00Z',
      ageSec: index,
      nodeId: 'node',
      detail: null,
      drillDown: null,
    })),
  );
  state.sources = [
    {
      ...source(async () => ({
        counts: { pending: 0, running: 2, stuck: 2, dead: null, failed24h: 0, succeeded24h: 1 },
        oldestPendingAgeSec: null,
        issues: [],
      })),
      listStuck,
    },
  ];
  const overview = await getJobMonitorOverview();
  expect(overview.incidents).toHaveLength(4);
  expect(overview.incidents[0].title).toBe('task-3');
  expect(listStuck).toHaveBeenCalledWith(2);
});
