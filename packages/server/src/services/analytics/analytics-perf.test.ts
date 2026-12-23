import { describe, expect, it, vi } from 'vitest';
import { QueryBuilder } from 'drizzle-orm/pg-core';
import { analyticsPerfQuery } from '@zenith/shared/analytics';
import { db } from '../../db';
import { runWithCurrentUser } from '../../lib/context';
import { getPerfStats, perfGroupLabel } from './analytics.service';

describe('perf stats contract', () => {
  it('defaults to LCP grouped by route', () => {
    const parsed = analyticsPerfQuery.parse({ days: 7 });
    expect(parsed.metric).toBe('LCP');
    expect(parsed.groupBy).toBe('route');
  });

  it('renders stable labels for non-route dimensions', () => {
    expect(perfGroupLabel('device', 'mobile')).toBe('移动端');
    expect(perfGroupLabel('environment', 'staging')).toBe('预发环境');
    expect(perfGroupLabel('version', 'unknown')).toBe('未知版本');
    expect(perfGroupLabel('route', '/dashboard')).toBe('/dashboard');
  });

  it('orders filtered groups by the requested percentile before taking the first 30', async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const select = vi.spyOn(db, 'select').mockImplementation((fields) => {
      const builder = new QueryBuilder().select(fields ?? {});
      const from = builder.from.bind(builder);
      return Object.assign(builder, {
        from(table: Parameters<typeof from>[0]) {
          const query = from(table);
          return Object.assign(query, {
            then: (resolve: (rows: never[]) => unknown) => {
              statements.push(query.toSQL());
              return Promise.resolve([]).then(resolve);
            },
          });
        },
      }) as unknown as ReturnType<typeof db.select>;
    });
    try {
      await runWithCurrentUser({ userId: 1, username: 'admin', tenantId: null, roles: ['super_admin'] }, () =>
        getPerfStats(analyticsPerfQuery.parse({ sortBy: 'p99', sortOrder: 'asc', pagePath: '/dashboard' })),
      );
    } finally {
      select.mockRestore();
    }
    const grouped = statements.find((query) => query.params.at(-1) === 30);
    expect(grouped?.params).toContain('/dashboard');
    expect(grouped?.sql).toMatch(/order by ROUND\(\(PERCENTILE_CONT\(0\.99\)[^]* ASC NULLS LAST, [^]* limit \$/i);
    expect(statements).toHaveLength(3);
  });
});
