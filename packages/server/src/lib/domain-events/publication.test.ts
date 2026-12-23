import { afterEach, expect, it, vi } from 'vitest';
import type { DbExecutor } from '../../db/types';
import { flushTransactionEffects } from '../transaction-effects';
import { rememberEventPickup } from './publication';

const { send } = vi.hoisted(() => ({ send: vi.fn(async () => 'wake') }));
vi.mock('../pg-boss-scheduler', () => ({ sendSystemJob: send }));

afterEach(() => {
  vi.useRealTimers();
});

it('coalesces committed batches and keeps a later batch eligible for another wake', async () => {
  vi.useFakeTimers();
  const first = {} as DbExecutor;
  const second = {} as DbExecutor;
  rememberEventPickup(first, 'batch');
  rememberEventPickup(second, 'batch');
  await vi.advanceTimersByTimeAsync(200);
  expect(send).not.toHaveBeenCalled();
  await Promise.all([flushTransactionEffects(first), flushTransactionEffects(second)]);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(send).toHaveBeenCalledTimes(2);
  rememberEventPickup(second, 'batch');
  await flushTransactionEffects(second);
  await vi.advanceTimersByTimeAsync(100);
  expect(send).toHaveBeenCalledTimes(4);
});
