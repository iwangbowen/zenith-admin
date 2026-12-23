import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMemberStats } from './member-stats.service';

const mocks = vi.hoisted(() => {
  vi.stubEnv('APP_TIME_ZONE', 'Asia/Shanghai');
  return {
    count: vi.fn(),
    aggregateWhere: vi.fn(async (_condition: SQL) => [{ v: 0 }]),
    execute: vi.fn<(query: SQL) => Promise<Record<string, number | boolean>[]>>(),
  };
});
vi.mock('../../db', () => ({
  db: {
    $count: mocks.count,
    execute: mocks.execute,
    select: () => ({
      from: () => ({
        innerJoin: () => ({ where: mocks.aggregateWhere }),
      }),
    }),
  },
}));

beforeEach(() => {
  mocks.execute
    .mockResolvedValueOnce([{ eligible: 15, activated: 9, checkedIn: 7, exchanged: 5 }])
    .mockResolvedValueOnce([{ retained: true, reminded: 3, redeemed: 2 }]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('会员统计业务月边界', () => {
  it.each(['UTC', 'America/New_York'])('月首统计排除上月、今日统计排除次日（TZ=%s）', async (processZone) => {
    vi.stubEnv('TZ', processZone);
    vi.stubEnv('APP_TIME_ZONE', 'Asia/Shanghai');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T17:30:00Z'));
    const dialect = new PgDialect();
    const createdTimes = [
      '2026-09-15T12:00:00Z',
      '2026-09-30T15:59:59Z',
      '2026-09-30T16:00:00Z',
      '2026-09-30T17:00:00Z',
      '2026-10-01T16:00:00Z',
    ].map(Date.parse);
    mocks.count.mockImplementation((_table: unknown, condition: SQL) => {
      const bounds = dialect
        .sqlToQuery(condition)
        .params.filter((value): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value))
        .map(Date.parse);
      return Promise.resolve(
        createdTimes.filter((at) => (!bounds[0] || at >= bounds[0]) && (!bounds[1] || at < bounds[1])).length,
      );
    });
    const stats = await getMemberStats();
    expect(stats.monthNewMembers).toBe(3);
    expect(stats.todayNewMembers).toBe(2);
  });

  it('includes unused permanent coupons and excludes unused coupons whose expiry has elapsed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T17:30:00Z'));
    await getMemberStats();
    const couponConditions = mocks.aggregateWhere.mock.calls.at(-1)?.[0];
    expect(couponConditions).toBeDefined();
    const { sql, params } = new PgDialect({ casing: 'snake_case' }).sqlToQuery(couponConditions!);
    expect(sql).toContain('"member_coupons"."expire_at" is null or "member_coupons"."expire_at" >');
    expect(params).toContain('unused');
    expect(params).toContain('2026-09-30T17:30:00.000Z');
  });

  it('uses a mature registration cohort and records success without double counting', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T17:30:00Z'));
    const stats = await getMemberStats();
    expect(stats.activation7d).toEqual({ eligible: 15, activated: 9, checkedIn: 7, exchanged: 5 });
    expect(stats.expiryReminderCouponRedemption).toEqual({ reminded: 3, redeemed: 2 });
    const [query] = mocks.execute.mock.calls[0];
    const { sql, params } = new PgDialect({ casing: 'snake_case' }).sqlToQuery(query);
    expect(params).toEqual(['2026-08-31T17:30:00.000Z', '2026-09-23T17:30:00.000Z']);
    expect(sql).toContain("interval '168 hours'");
    expect(sql).toContain('"member_checkins"."is_makeup" = false');
    expect(sql).toContain('"member_point_transactions"."biz_type" = \'coupon_exchange\'');
    expect(sql).toContain('count(*) FILTER (WHERE checked_in OR exchanged)');
  });
});
