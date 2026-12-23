import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HTTPException } from 'hono/http-exception';

const { select, insert, update, del, execute, count, findMany } = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
  execute: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock('../../db', () => ({
  db: {
    select,
    insert,
    update,
    delete: del,
    execute,
    $count: count,
    query: { analyticsExperiments: { findMany, findFirst: vi.fn() } },
  },
}));

vi.mock('../../lib/tenant', async () => {
  const { eq, isNull } = await import('drizzle-orm');
  return {
    currentCreateTenantId: () => null,
    tenantScope: () => undefined,
    exactTenantCondition: (column: Parameters<typeof eq>[0], tenantId: number | null) =>
      tenantId == null ? isNull(column) : eq(column, tenantId),
  };
});

const row = {
  id: 1,
  tenantId: null,
  expKey: 'checkout_test',
  name: '结算实验',
  description: null,
  status: 'draft' as const,
  trafficAllocation: 100,
  variants: [
    { key: 'control', name: '对照组', weight: 50 },
    { key: 'treatment', name: '实验组', weight: 50 },
  ],
  metricEventName: 'order_submit',
  startAt: null,
  endAt: null,
  createdBy: null,
  updatedBy: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

import {
  __resetAnalyticsExperimentCacheForTest,
  bucketFor,
  createExperiment,
  getAssignments,
  pickVariant,
  updateExperiment,
} from './analytics-experiments.service';

describe('analytics experiments service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetAnalyticsExperimentCacheForTest();
  });

  it('keeps deterministic buckets and maps weight intervals', () => {
    expect(bucketFor('exp_a', 'u:1')).toBe(bucketFor('exp_a', 'u:1'));
    expect(pickVariant(row.variants, 0)).toBe('control');
    expect(pickVariant(row.variants, 49)).toBe('control');
    expect(pickVariant(row.variants, 50)).toBe('treatment');
    expect(pickVariant(row.variants, 99)).toBe('treatment');
  });

  it('excludes users outside traffic allocation', async () => {
    select.mockReturnValue({
      from: () => ({ where: async () => [{ expKey: 'exp_a', trafficAllocation: 0, variants: row.variants }] }),
    });
    await expect(getAssignments('u:1', null)).resolves.toEqual([]);
  });

  it('distributes 1% of traffic across both equally weighted variants', async () => {
    select.mockReturnValue({
      from: () => ({
        where: async () => [{ id: 1, expKey: 'exp_low_traffic', trafficAllocation: 1, variants: row.variants }],
      }),
    });
    const counts = new Map<string, number>();
    for (let i = 0; i < 10_000; i++) {
      const [assignment] = await getAssignments(`qa:${i}`, null);
      const key = assignment?.variantKey ?? 'excluded';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect(counts.get('excluded')).toBeGreaterThan(9_850);
    expect(counts.get('control')).toBeGreaterThan(20);
    expect(counts.get('treatment')).toBeGreaterThan(20);
  });

  it('maps unique conflicts to HTTP 400', async () => {
    const err = Object.assign(new Error('duplicate'), { code: '23505' });
    insert.mockReturnValue({
      values: () => ({
        returning: async () => {
          throw err;
        },
      }),
    });
    await expect(
      createExperiment({
        expKey: 'dup',
        name: '重复实验',
        variants: row.variants,
        metricEventName: 'order_submit',
        trafficAllocation: 100,
        status: 'draft',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('guards running experiments from variant drift', async () => {
    select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [{ ...row, status: 'running' }] }) }) });
    await expect(updateExperiment(1, { trafficAllocation: 80 })).rejects.toBeInstanceOf(HTTPException);
    await expect(updateExperiment(1, { variants: row.variants })).rejects.toMatchObject({ status: 400 });
    select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [{ ...row, status: 'paused' }] }) }) });
    await expect(updateExperiment(1, { metricEventName: 'another_goal' })).rejects.toMatchObject({ status: 400 });
    expect(update).not.toHaveBeenCalled();
  });
});
