/**
 * 破坏性对账围栏：只让 worker 角色参与版本/摘要比较与 leader 选举，
 * 混版本/异摘要/非 leader 一律跳过删除（宁可晚删，不可误删）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface NodeRow {
  nodeId: string;
  roles: Array<'api' | 'worker'>;
  version: string | null;
  registryHash: string | null;
  startedAt: Date;
}

const state = vi.hoisted(() => ({
  rows: [] as NodeRow[],
  selfId: 'worker-a:1',
  selfVersion: '3.78.0',
  ownHash: null as string | null,
}));

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../config', () => ({
  config: {
    otel: {
      get serviceVersion() {
        return state.selfVersion;
      },
    },
  },
}));
vi.mock('../registry-digest', () => ({ getRegistryDigest: () => ({ hash: state.ownHash, modules: null }) }));
vi.mock('./state', () => ({
  get schedulerNodeId() {
    return state.selfId;
  },
}));
vi.mock('../../db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          // 模拟 `.orderBy(startedAt, nodeId)` 的结果：用例按该顺序提供 rows
          orderBy: async () => state.rows,
        }),
      }),
    }),
  },
}));

const { shouldRunSchedulerReconcile } = await import('./reconcile-gate');

function node(nodeId: string, startedAt: string, extra: Partial<NodeRow> = {}): NodeRow {
  return { nodeId, roles: ['worker'], version: '3.78.0', registryHash: null, startedAt: new Date(startedAt), ...extra };
}

beforeEach(() => {
  state.rows = [];
  state.selfId = 'worker-a:1';
  state.selfVersion = '3.78.0';
  state.ownHash = null;
});

describe('shouldRunSchedulerReconcile', () => {
  it('单节点冷启动（节点表无任何行）放行', async () => {
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(true);
  });

  it('只有 api 角色心跳时不算有副本：api 进程从不执行对账，不参与选举', async () => {
    state.rows = [node('api-a:1', '2026-01-01T00:00:00Z', { roles: ['api'], version: '3.77.0' })];
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(true);
  });

  it('比自己更老的 api 节点不阻塞，也不影响版本比较', async () => {
    state.rows = [
      node('api-a:1', '2026-01-01T00:00:00Z', { roles: ['api'], version: '3.77.0' }),
      node('worker-a:1', '2026-01-02T00:00:00Z'),
    ];
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(true);
  });

  it('其他 worker 副本版本不同时跳过（滚动发布窗口）', async () => {
    state.rows = [
      node('worker-b:1', '2026-01-01T00:00:00Z', { version: '3.77.0' }),
      node('worker-a:1', '2026-01-02T00:00:00Z'),
    ];
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(false);
  });

  it('自身摘要已设置且其他 worker 摘要不同时跳过', async () => {
    state.ownHash = 'h-self';
    state.rows = [
      node('worker-b:1', '2026-01-01T00:00:00Z', { registryHash: 'h-other' }),
      node('worker-a:1', '2026-01-02T00:00:00Z', { registryHash: 'h-self' }),
    ];
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(false);
  });

  it('自身摘要未设置（封印前）时不做摘要比对，仍按版本与 leader 判定', async () => {
    state.ownHash = null;
    state.rows = [
      node('worker-b:1', '2026-01-01T00:00:00Z', { registryHash: 'h-other' }),
      node('worker-a:1', '2026-01-02T00:00:00Z'),
    ];
    // 版本相同、摘要未设置 → 交给 leader：自己更晚启动，跳过
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(false);
  });

  it('自身是最老活跃 worker 时放行', async () => {
    state.ownHash = 'h-self';
    state.rows = [
      node('worker-a:1', '2026-01-01T00:00:00Z', { registryHash: 'h-self' }),
      node('worker-b:1', '2026-01-02T00:00:00Z', { registryHash: 'h-self' }),
    ];
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(true);
  });

  it('自身心跳行尚未落库且存在其他 worker 时不选自己（安全侧跳过）', async () => {
    state.rows = [node('worker-b:1', '2026-01-01T00:00:00Z')];
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(false);
  });

  it('startedAt 相同按 nodeId 排序，两个副本得到一致的唯一 leader', async () => {
    const startedAt = '2026-01-01T00:00:00Z';
    state.rows = [node('worker-a:1', startedAt), node('worker-b:1', startedAt)];
    // 两个副本读到同一顺序：只有 nodeId 排序靠前的 worker-a 对账
    state.selfId = 'worker-a:1';
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(true);
    state.selfId = 'worker-b:1';
    await expect(shouldRunSchedulerReconcile('测试')).resolves.toBe(false);
  });
});
