import { describe, expect, it } from 'vitest';
import { asyncTaskDispatchOptions } from './dispatch-policy';
import { registerTaskHandler } from './registry';

describe('asyncTaskDispatchOptions', () => {
  it('binds tenant group, keeps job expiry after the hard handler timeout, and deduplicates by id', () => {
    registerTaskHandler({
      taskType: 'dispatch-policy-long',
      title: 'Long task',
      module: 'test',
      executionTimeoutMs: 20 * 60_000,
      run: async () => undefined,
    });
    const options = asyncTaskDispatchOptions({
      id: 7,
      dispatchToken: 'dispatch-token',
      taskType: 'dispatch-policy-long',
      tenantId: 42,
    });
    expect(options).toMatchObject({
      id: 'dispatch-token',
      singletonKey: 'async-task-7',
      retryLimit: 0,
      retentionSeconds: 86_400,
      expireInSeconds: 1260,
      group: { id: 'tenant:42' },
    });
  });

  it('does not attach a group to platform tasks without a tenant', () => {
    const options = asyncTaskDispatchOptions({ id: 8, dispatchToken: 'token-8', tenantId: null });
    expect(options).not.toHaveProperty('group');
    expect(options.expireInSeconds).toBe(660);
  });
});
