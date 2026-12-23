import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const state = vi.hoisted(() => ({
  activeNodeIds: [] as string[],
  closedRows: [] as Array<{ id: number }>,
  selectCondition: undefined as unknown,
  updateCondition: undefined as unknown,
  setPatch: undefined as Record<string, unknown> | undefined,
  loggerWarn: vi.fn(),
}));

vi.mock('../logger', () => ({
  default: { info: vi.fn(), warn: state.loggerWarn, error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../config', () => ({
  config: {
    roles: { api: false, worker: true, explicit: true, list: ['worker'], label: 'worker' },
    otel: { serviceVersion: 'test' },
  },
}));
vi.mock('../alert-dispatch', () => ({ dispatchAlertChannels: vi.fn() }));
vi.mock('../error-tracking/reporter', () => ({ captureException: vi.fn() }));
vi.mock('../telemetry-context', () => ({ withAsyncSpan: vi.fn() }));
vi.mock('../registry-digest', () => ({ getRegistryDigest: () => ({ hash: null, modules: null }) }));
vi.mock('../../db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async (condition: unknown) => {
          state.selectCondition = condition;
          return state.activeNodeIds.map((nodeId) => ({ nodeId }));
        },
      }),
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        state.setPatch = patch;
        return {
          where: (condition: unknown) => {
            state.updateCondition = condition;
            return { returning: async () => state.closedRows };
          },
        };
      },
    }),
  },
}));

const { closeOrphanSystemSchedulerRuns } = await import('./system-tasks');

const dialect = new PgDialect({ casing: 'snake_case' });
const render = (query: unknown) => dialect.sqlToQuery(query as never);

describe('closeOrphanSystemSchedulerRuns', () => {
  beforeEach(() => {
    state.activeNodeIds = [];
    state.closedRows = [];
    state.selectCondition = undefined;
    state.updateCondition = undefined;
    state.setPatch = undefined;
    state.loggerWarn.mockClear();
  });

  it('把不在新鲜心跳节点上的 running 记录标为失败并写入中断原因', async () => {
    state.activeNodeIds = ['host:1'];
    state.closedRows = [{ id: 7 }, { id: 8 }];

    await expect(closeOrphanSystemSchedulerRuns()).resolves.toBe(2);

    expect(state.setPatch).toMatchObject({
      status: 'failed',
      durationMs: null,
      errorMessage: '调度节点重启，执行被中断',
    });
    expect(render(state.setPatch?.endedAt).sql).toBe('now()');

    const select = render(state.selectCondition);
    expect(select.sql).toContain('"system_scheduler_nodes"."active" =');
    expect(select.sql).toContain('"system_scheduler_nodes"."last_heartbeat_at" >=');

    const where = render(state.updateCondition);
    expect(where.sql).toContain('"system_scheduler_runs"."status" =');
    expect(where.sql).toContain('"system_scheduler_runs"."node_id" is null');
    expect(where.sql).toContain('"system_scheduler_runs"."node_id" not in');
    expect(where.params).toContain('running');
    expect(where.params).toContain('host:1');
    expect(state.loggerWarn).toHaveBeenCalledWith('[system-scheduler] 已关闭 2 条无归属节点的运行中执行记录');
  });

  it('没有在线节点时只关闭无归属记录，避免空集合 not in 误关全部 running', async () => {
    state.closedRows = [{ id: 1 }];

    await expect(closeOrphanSystemSchedulerRuns()).resolves.toBe(1);

    const where = render(state.updateCondition);
    expect(where.sql).toContain('"system_scheduler_runs"."node_id" is null');
    expect(where.sql).not.toContain('not in');
    expect(where.sql).not.toContain('true');
    expect(where.params).toEqual(['running']);
  });

  it('没有需要关闭的记录时不写告警日志', async () => {
    state.activeNodeIds = ['host:1'];

    await expect(closeOrphanSystemSchedulerRuns()).resolves.toBe(0);
    expect(state.loggerWarn).not.toHaveBeenCalled();
  });
});
