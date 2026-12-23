/**
 * 节点亲和任务：只能由提交它的进程执行——投递到该进程独有的队列，目标进程下线后由兜底扫描标记失败。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbTransaction } from '../../db/types';
import { asyncTaskTypeConfigs } from '../../db/schema';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  sendAfter: vi.fn(),
  handler: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
  transaction: vi.fn(),
  push: vi.fn(),
  nodeAlive: vi.fn(),
  registerLocal: vi.fn(),
  ensureLocalQueue: vi.fn(),
  insert: vi.fn(() => ({ values: () => ({ onConflictDoNothing: async () => undefined }) })),
}));
vi.mock('../../db', () => ({
  db: { select: mocks.select, update: mocks.update, transaction: mocks.transaction, insert: mocks.insert },
}));
vi.mock('../context', () => ({
  currentUser: () => ({ userId: 7, username: 'editor', roles: [], tenantId: null }),
  currentCorrelationId: () => undefined,
  currentParentRef: () => undefined,
  runWithCurrentUser: (_u: unknown, fn: () => unknown) => fn(),
  runWithCorrelationId: (_t: unknown, fn: () => unknown) => fn(),
  runWithParentRef: (_r: unknown, fn: () => unknown) => fn(),
}));
vi.mock('../process-identity', () => ({ PROCESS_HOSTNAME: 'node-a', PROCESS_PID: 11, PROCESS_ID: 'node-a:11' }));
vi.mock('../pg-boss-scheduler', () => ({
  registerLocalNodeQueueWorker: mocks.registerLocal,
  isSchedulerNodeAlive: mocks.nodeAlive,
  ensureLocalNodeQueue: mocks.ensureLocalQueue,
  // 与真实实现同判据（pg-boss 的 "does not exist" / schedule 的 "not found" / PG 23503）
  isQueueNotFoundError: (err: unknown) =>
    err instanceof Error &&
    (/queue .* (does not exist|not found)/i.test(err.message) || (err as { code?: string }).code === '23503'),
  nodeQueueName: (base: string, nodeId: string) => `${base}/node/${nodeId.replace(/[^\w.-]+/g, '_')}`,
  getSystemJobState: vi.fn(async () => null),
  sendSystemJob: mocks.send,
  sendSystemJobAfter: mocks.sendAfter,
}));
vi.mock('./registry', async (original) => ({
  ...(await original<typeof import('./registry')>()),
  getTaskHandler: mocks.handler,
  listTaskHandlers: () => (mocks.handler() ? [mocks.handler()] : []),
}));
vi.mock('./map', () => ({ pushTaskProgress: mocks.push }));
vi.mock('./terminal-events', () => ({
  completeAsyncTasks: (values: unknown, where: unknown) => mocks.update().set(values).where(where).returning(),
}));

import { drainAsyncTasks, enqueueAsyncTask, persistAsyncTask, startNodeTaskWorker } from './runner';

const policy = { enabled: true, allowConcurrent: true, maxAttempts: 1, retryDelayMs: 5000, retentionDays: 30 };

function tx(): { tx: DbTransaction; inserted: () => Record<string, unknown> | undefined } {
  let inserted: Record<string, unknown> | undefined;
  const t = {
    execute: async () => undefined,
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({ limit: async () => (table === asyncTaskTypeConfigs ? [policy] : []) }),
      }),
    }),
    insert: () => ({
      values: (input: Record<string, unknown>) => {
        inserted = input;
        return { returning: async () => [{ id: 42, status: 'pending', ...input }] };
      },
    }),
    $count: async () => 0,
  } as unknown as DbTransaction;
  return { tx: t, inserted: () => inserted };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.send.mockResolvedValue('job');
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn({ update: mocks.update, select: mocks.select }),
  );
});

describe('提交', () => {
  it('affinity=node 的任务写入本进程标识；普通任务 nodeId 为 null', async () => {
    mocks.handler.mockReturnValue({
      taskType: 'terminal-file-compress',
      title: '压缩',
      module: '文件',
      affinity: 'node',
      run: vi.fn(),
    });
    const a = tx();
    await persistAsyncTask(a.tx, { taskType: 'terminal-file-compress' });
    expect(a.inserted()).toMatchObject({ nodeId: 'node-a:11' });

    mocks.handler.mockReturnValue({ taskType: 'export', title: '导出', module: '导出', run: vi.fn() });
    const b = tx();
    await persistAsyncTask(b.tx, { taskType: 'export' });
    expect(b.inserted()).toMatchObject({ nodeId: null, queueLane: 'interactive' });

    mocks.handler.mockReturnValue({
      taskType: 'cms-release-build',
      title: '构建',
      module: 'CMS',
      lane: 'batch',
      run: vi.fn(),
    });
    const c = tx();
    await persistAsyncTask(c.tx, { taskType: 'cms-release-build' });
    expect(c.inserted()).toMatchObject({ nodeId: null, queueLane: 'batch' });
  });
});

describe('投递', () => {
  it('按任务行的 nodeId 选择队列：节点亲和 → 该进程的节点队列，其余 → 车道共享队列（默认 interactive）', async () => {
    mocks.select.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 1,
              nodeId: 'node-b:99',
              status: 'pending',
              dispatchToken: '00000000-0000-4000-8000-000000000001',
              nextRunAt: null,
            },
          ],
        }),
      }),
    }));
    await enqueueAsyncTask(1);
    expect(mocks.send).toHaveBeenCalledWith(
      'async-tasks/node/node-b_99',
      expect.objectContaining({ taskId: 1, dispatchToken: expect.any(String) }),
      expect.objectContaining({ singletonKey: 'async-task-1' }),
    );

    mocks.select.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 2,
              nodeId: null,
              status: 'pending',
              dispatchToken: '00000000-0000-4000-8000-000000000002',
              nextRunAt: null,
            },
          ],
        }),
      }),
    }));
    await enqueueAsyncTask(2);
    expect(mocks.send).toHaveBeenLastCalledWith(
      'async-tasks.interactive',
      expect.objectContaining({ taskId: 2, dispatchToken: expect.any(String) }),
      expect.any(Object),
    );

    mocks.select.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 12,
              nodeId: null,
              queueLane: 'batch',
              status: 'pending',
              dispatchToken: '00000000-0000-4000-8000-000000000012',
              nextRunAt: null,
            },
          ],
        }),
      }),
    }));
    await enqueueAsyncTask(12);
    expect(mocks.send).toHaveBeenLastCalledWith(
      'async-tasks.batch',
      expect.objectContaining({ taskId: 12, dispatchToken: expect.any(String) }),
      expect.any(Object),
    );
  });

  it('本进程节点队列被误删（pg-boss "does not exist"）时重建后重试一次；车道共享队列或其他错误直接抛出', async () => {
    mocks.select.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 3,
              nodeId: 'node-a:11',
              status: 'pending',
              dispatchToken: '00000000-0000-4000-8000-000000000003',
              nextRunAt: null,
            },
          ],
        }),
      }),
    }));
    mocks.send
      .mockRejectedValueOnce(new Error('Queue async-tasks/node/node-a_11 does not exist'))
      .mockResolvedValueOnce('job');
    mocks.ensureLocalQueue.mockResolvedValue(true);
    await enqueueAsyncTask(3);
    expect(mocks.ensureLocalQueue).toHaveBeenCalledWith('async-tasks/node/node-a_11');
    expect(mocks.send).toHaveBeenCalledTimes(2);

    mocks.send.mockReset().mockRejectedValue(new Error('connection refused'));
    await expect(enqueueAsyncTask(3)).rejects.toThrow('connection refused');
    expect(mocks.send).toHaveBeenCalledTimes(1);

    mocks.select.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 4,
              nodeId: null,
              status: 'pending',
              dispatchToken: '00000000-0000-4000-8000-000000000004',
              nextRunAt: null,
            },
          ],
        }),
      }),
    }));
    mocks.send.mockReset().mockRejectedValue(new Error('Queue async-tasks.interactive does not exist'));
    await expect(enqueueAsyncTask(4)).rejects.toThrow('does not exist');
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});

describe('兜底扫描', () => {
  function drainFixture(pending: Array<{ id: number; nodeId: string | null }>) {
    // 三次 update：卡死已取消 → []；卡死未取消 → []；标记节点下线失败 → 返回被更新的行
    const failed: number[] = [];
    mocks.update.mockImplementation(() => ({
      set: (input: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            if (String(input.errorMessage).includes('已耗尽执行次数')) return [];
            if (input.status === 'failed') {
              failed.push(1);
              return [{ id: 99, status: 'failed', createdBy: 7 }];
            }
            return [];
          },
        }),
      }),
    }));
    mocks.select.mockImplementation(() => ({
      from: () => ({
        where: (where: SQL) => {
          const id = new PgDialect().sqlToQuery(where).params.find((value) => typeof value === 'number');
          return Object.assign(Promise.resolve(pending), {
            limit: async () =>
              pending
                .filter((row) => row.id === id)
                .map((row) => ({
                  ...row,
                  status: 'pending',
                  dispatchToken: `00000000-0000-4000-8000-${String(row.id).padStart(12, '0')}`,
                  nextRunAt: null,
                })),
          });
        },
      }),
    }));
    return { failed };
  }

  it('目标进程仍在线的节点亲和任务照常重投；已下线的标记失败并推送进度', async () => {
    const f = drainFixture([
      { id: 5, nodeId: 'node-b:1' },
      { id: 6, nodeId: 'node-c:2' },
      { id: 7, nodeId: null },
    ]);
    mocks.nodeAlive.mockImplementation(async (nodeId: string) => nodeId === 'node-b:1');
    const result = await drainAsyncTasks();
    expect(mocks.send.mock.calls.map(([queue, data]) => [queue, data])).toEqual([
      ['async-tasks/node/node-b_1', { taskId: 5, dispatchToken: '00000000-0000-4000-8000-000000000005' }],
      ['async-tasks.interactive', { taskId: 7, dispatchToken: '00000000-0000-4000-8000-000000000007' }],
    ]);
    expect(f.failed).toHaveLength(1);
    expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }), { force: true });
    expect(result).toEqual({ recovered: 0, redispatched: 2, orphaned: 1 });
  });

  it('单条重投失败只记日志，不中断本轮其余任务的补投', async () => {
    drainFixture([
      { id: 8, nodeId: null },
      { id: 9, nodeId: null },
      { id: 10, nodeId: null },
    ]);
    mocks.nodeAlive.mockResolvedValue(true);
    mocks.send
      .mockReset()
      .mockResolvedValueOnce('job')
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce('job');
    const result = await drainAsyncTasks();
    expect(mocks.send).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ recovered: 0, redispatched: 2, orphaned: 0 });
  });
});

describe('注册 worker', () => {
  it('仅在存在节点亲和任务类型时消费本进程的节点队列', async () => {
    mocks.select.mockImplementation(() => ({ from: () => ({ where: () => ({ limit: async () => [policy] }) }) }));
    mocks.handler.mockReturnValue({
      taskType: 'terminal-file-compress',
      title: '压缩',
      module: '文件',
      affinity: 'node',
      run: vi.fn(),
    });
    await startNodeTaskWorker();
    expect(mocks.registerLocal).toHaveBeenCalledWith('async-tasks', expect.any(Function), expect.any(Object));

    vi.clearAllMocks();
    mocks.handler.mockReturnValue({ taskType: 'export', title: '导出', module: '导出', run: vi.fn() });
    await startNodeTaskWorker();
    expect(mocks.registerLocal).not.toHaveBeenCalled();
  });
});
