import { describe, expect, it } from 'vitest';
import { and, eq, gte } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { userEvents } from '../../db/schema';
import { dailyUniqueVisitorsSql, rangeUniqueVisitorsSql } from './analytics-unique-visitors';

const dialect = new PgDialect({ casing: 'snake_case' });
const start = new Date('2026-01-01T00:00:00.000Z');
const where = and(
  gte(userEvents.createdAt, start),
  eq(userEvents.siteId, 7),
  eq(userEvents.isTest, false),
)!;

describe('analytics unique visitors SQL', () => {
  it('renders range UV as a DISTINCT hash-aggregate subquery instead of COUNT(DISTINCT (...))', () => {
    const { sql, params } = dialect.sqlToQuery(rangeUniqueVisitorsSql(where));
    expect(sql).toContain('SELECT DISTINCT "user_events"."tenant_id", "user_events"."distinct_id"');
    expect(sql).toContain('COUNT(*)');
    expect(sql).toContain('"user_events"."distinct_id" IS NOT NULL');
    expect(sql).not.toContain('COUNT(DISTINCT (');
    expect(params).toContain(7);
    expect(params).toContain(start.toISOString());
  });

  it('renders daily UV with day/tenant/distinct grouping and a small outer aggregate', () => {
    const { sql, params } = dialect.sqlToQuery(dailyUniqueVisitorsSql(where));
    expect(sql).toContain('GROUP BY 1, 2, 3');
    expect(sql).toContain('GROUP BY day');
    expect(sql).toContain('"user_events"."tenant_id"');
    expect(sql).toContain('"user_events"."distinct_id" IS NOT NULL');
    expect(params).toContain(7);
    expect(params).toContain(start.toISOString());
  });
});
