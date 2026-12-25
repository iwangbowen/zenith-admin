import { describe, expect, it } from 'vitest';
import {
  getCommandMetricsSnapshot,
  recordCommandCleanupDeleted,
  recordCommandEffectOutcome,
  recordCommandOutcome,
  recordCommandRejection,
} from './metrics';

describe('Command Kernel metrics', () => {
  it('aggregates outcomes, rejections, effects and cleanup counters', () => {
    const before = getCommandMetricsSnapshot();

    recordCommandOutcome({
      commandType: 'probe.sync',
      mode: 'sync',
      status: 'succeeded',
      replayed: true,
      durationMs: 120,
    });
    recordCommandOutcome({
      commandType: 'probe.sync',
      mode: 'sync',
      status: 'succeeded',
      replayed: false,
      durationMs: 80,
    });
    recordCommandRejection('idempotency_key_conflict');
    recordCommandRejection('idempotency_in_progress');
    recordCommandRejection('command_timeout');
    recordCommandEffectOutcome('dead');
    recordCommandCleanupDeleted(3);

    const after = getCommandMetricsSnapshot();
    expect(after.replayed).toBe(before.replayed + 1);
    expect(after.conflict).toBe(before.conflict + 1);
    expect(after.inProgressRejected).toBe(before.inProgressRejected + 1);
    expect(after.timeout).toBe(before.timeout + 1);
    expect(after.cleanupDeleted).toBe(before.cleanupDeleted + 3);
    expect(after.totals.find((row) => row.type === 'probe.sync')).toMatchObject({
      mode: 'sync',
      status: 'succeeded',
      total: (before.totals.find((row) => row.type === 'probe.sync')?.total ?? 0) + 2,
    });
    expect(after.syncDurations.find((row) => row.type === 'probe.sync')).toMatchObject({ count: 2, max: 120 });
    expect(after.effects.find((row) => row.status === 'dead')?.total).toBe(
      (before.effects.find((row) => row.status === 'dead')?.total ?? 0) + 1,
    );
  });
});
