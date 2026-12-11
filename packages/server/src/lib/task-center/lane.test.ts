import { describe, expect, it } from 'vitest';
import { ASYNC_TASK_LANES, asyncTaskQueueName, isAsyncTaskLane, resolveTaskLane } from './types';

describe('async task lanes', () => {
  it('三条车道路由到独立队列', () => {
    expect(ASYNC_TASK_LANES.map(asyncTaskQueueName)).toEqual([
      'async-tasks.interactive',
      'async-tasks.batch',
      'async-tasks.maintenance',
    ]);
  });

  it('队列名符合 pg-boss 对象名约束（仅字母数字下划线连字符点与斜杠）', () => {
    for (const lane of ASYNC_TASK_LANES) {
      expect(asyncTaskQueueName(lane)).toMatch(/^[\w.\-/]+$/);
    }
  });

  it('存量/异常车道值回落 interactive', () => {
    expect(resolveTaskLane('batch')).toBe('batch');
    expect(resolveTaskLane(undefined)).toBe('interactive');
    expect(resolveTaskLane('bogus')).toBe('interactive');
    expect(isAsyncTaskLane('maintenance')).toBe(true);
    expect(isAsyncTaskLane('other')).toBe(false);
  });
});
