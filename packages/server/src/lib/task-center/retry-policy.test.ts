import { afterEach, describe, expect, it, vi } from 'vitest';
import { asyncTaskTypeConfigs } from '../../db/schema';

const mocks = vi.hoisted(() => ({ update: vi.fn(), select: vi.fn(), sendAfter: vi.fn(), run: vi.fn() }));
vi.mock('../../db', () => ({
  db: {
    update: mocks.update,
    select: mocks.select,
    transaction: (fn: (tx: unknown) => unknown) => fn({ update: mocks.update, select: mocks.select }),
  },
  withoutDbExecutor: (fn: () => unknown) => fn(),
}));
vi.mock('../pg-boss-scheduler', () => ({
  getSystemJobState: vi.fn(async () => null),
  registerSystemQueueWorker: vi.fn(),
  sendSystemJob: vi.fn(),
  sendSystemJobAfter: mocks.sendAfter,
}));
vi.mock('./map', () => ({ pushTaskProgress: vi.fn() }));
vi.mock('./terminal-events', () => ({
  completeAsyncTasks: (values: unknown, where: unknown) => mocks.update().set(values).where(where).returning(),
}));
vi.mock('./registry', () => ({ getTaskHandler: () => ({ run: mocks.run }) }));
vi.mock('../context', () => ({ runWithParentRef: (_ref: string, fn: () => unknown) => fn() }));

import { runAsyncTask } from './runner';

afterEach(() => vi.useRealTimers());

describe('automatic retry policy snapshots', () => {
  it('schedules retry from the saved snapshot without reading the policy table', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-08T00:00:00Z'));
    const claimed = {
      dispatchToken: '00000000-0000-4000-8000-000000000042',
      id: 42,
      taskType: 'probe',
      title: 'Probe',
      attempts: 2,
      maxAttempts: 5,
      retryDelayMs: 7300,
      createdBy: null,
      correlationId: null,
    };
    const updates: Record<string, unknown>[] = [];
    mocks.update.mockImplementation(() => ({
      set: (patch: Record<string, unknown>) => {
        updates.push(patch);
        return { where: () => ({ returning: async () => [{ ...claimed, ...patch, attempts: 2 }] }) };
      },
    }));
    mocks.select.mockImplementation(() => ({
      from: (table: unknown) => {
        expect(table).not.toBe(asyncTaskTypeConfigs);
        return { where: () => ({ limit: async () => [{ ...claimed, ...updates.at(-1), cancelRequested: false }] }) };
      },
    }));
    mocks.run.mockRejectedValue(new Error('temporary failure'));
    mocks.sendAfter.mockResolvedValue('message');
    await runAsyncTask(42);
    expect(updates.at(-1)).toMatchObject({ status: 'pending', nextRunAt: new Date('2026-09-08T00:00:14.600Z') });
    expect(mocks.select).toHaveBeenCalledTimes(2);
    expect(mocks.sendAfter).toHaveBeenCalledWith(
      'async-tasks.interactive',
      expect.objectContaining({ taskId: 42, dispatchToken: expect.any(String) }),
      new Date('2026-09-08T00:00:14.600Z'),
      expect.any(Object),
    );
  });
});

describe('hard execution timeout', () => {
  const timeoutMs = 600_000;
  const timeoutMessage = `任务执行超过时限（${timeoutMs}ms）`;

  function setupTimeoutTask() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-08T00:00:00Z'));
    const claimed = {
      dispatchToken: '00000000-0000-4000-8000-000000000043',
      id: 43,
      taskType: 'slow-task',
      title: 'Slow',
      status: 'running',
      attempts: 1,
      maxAttempts: 1,
      retryDelayMs: 5000,
      createdBy: null,
      correlationId: null,
      cancelRequested: false,
    };
    const updates: Record<string, unknown>[] = [];
    mocks.update.mockImplementation(() => ({
      set: (patch: Record<string, unknown>) => {
        updates.push(patch);
        return { where: () => ({ returning: async () => [{ ...claimed, ...patch, attempts: 1 }] }) };
      },
    }));
    mocks.select.mockImplementation(() => ({
      from: () => ({
        where: () => ({ limit: async () => [{ ...claimed, ...updates.at(-1), cancelRequested: false }] }),
      }),
    }));
    return { updates };
  }

  it('到期 abort 并以 TaskTimeoutError 终态化，忽略 signal 的 handler 也不会无限占住执行槽', async () => {
    const { updates } = setupTimeoutTask();
    mocks.run.mockReturnValue(new Promise(() => {}));
    const run = runAsyncTask(43);
    const assertion = expect(run).rejects.toThrow(timeoutMessage);
    await vi.advanceTimersByTimeAsync(timeoutMs);
    await assertion;
    expect(updates.at(-1)).toMatchObject({ status: 'failed', errorMessage: timeoutMessage });
  });

  it('定时器被事件循环拖延时，超过 deadline 才完成的 handler 仍按超时处理', async () => {
    const { updates } = setupTimeoutTask();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    mocks.run.mockImplementation(() => {
      started.resolve();
      return finish.promise;
    });
    const run = runAsyncTask(43);
    await started.promise;
    // 模拟事件循环阻塞：墙钟越过 deadline，但 fake timer 还没来得及执行
    vi.setSystemTime(new Date('2026-09-08T00:10:01Z'));
    finish.resolve();
    await expect(run).rejects.toThrow(timeoutMessage);
    expect(updates.at(-1)).toMatchObject({ status: 'failed', errorMessage: timeoutMessage });
  });
});
