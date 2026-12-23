import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLedgerRunReporter } from './ledger-runs';

afterEach(() => vi.useRealTimers());

describe('ledger scheduler run summaries', () => {
  it('reports one success window and saves the remaining measurements on stop', async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => undefined);
    const reporter = createLedgerRunReporter(save, vi.fn(), vi.fn());
    await reporter.execute(async () => {
      await vi.advanceTimersByTimeAsync(11);
    });
    await reporter.execute(async () => {
      await vi.advanceTimersByTimeAsync(25);
    });
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ batches: 2, durationMs: 25 }));
    await reporter.execute(async () => undefined);
    await reporter.stop();
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ batches: 1 }));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('records a failed run separately, after the pending successes', async () => {
    vi.useFakeTimers();
    const sequence: string[] = [];
    const error = new Error('failed work');
    const reporter = createLedgerRunReporter(
      async () => {
        sequence.push('success');
      },
      async (_, failure) => {
        expect(failure).toBe(error);
        sequence.push('failed');
      },
      vi.fn(),
    );
    await reporter.execute(async () => undefined);
    await expect(
      reporter.execute(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(sequence).toEqual(['success', 'failed']);
    await reporter.stop();
  });

  it('keeps incoming executions moving while a summary is being saved', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<void>();
    const save = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
    const reporter = createLedgerRunReporter(save, vi.fn(), vi.fn());
    await reporter.execute(async () => undefined);
    await vi.advanceTimersByTimeAsync(2000);
    await reporter.execute(async () => undefined);
    await reporter.execute(async () => undefined);
    expect(save).toHaveBeenCalledTimes(1);
    pending.resolve();
    await reporter.stop();
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ batches: 2 }));
  });
});
