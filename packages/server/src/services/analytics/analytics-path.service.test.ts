import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const { execute, tenantScope } = vi.hoisted(() => ({
  execute: vi.fn(async (_query: SQL): Promise<unknown[]> => []),
  tenantScope: vi.fn(() => undefined as unknown),
}));

vi.mock('../../db', () => ({ db: { execute } }));
vi.mock('../../lib/tenant', () => ({ tenantScope }));

import { getPathAnalysis } from './analytics.service';

describe('getPathAnalysis — 起点筛选统计口径', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    execute.mockResolvedValue([
      { source: '/a', target: '/b', value: 5 },
      { source: '/b', target: '/c', value: 3 },
      { source: '/c', target: '$exit', value: 2 },
      { source: '/other', target: '/unrelated', value: 7 },
    ]);
  });

  it('uses the reachable subgraph total when a start page is selected', async () => {
    const result = await getPathAnalysis({ days: 7, startPage: '/a', limit: 30 });

    expect(result.totalTransitions).toBe(10);
    expect(result.links.every((link) => ['/a', '/b', '/c', '$exit'].includes(link.source))).toBe(true);
  });

  it('preserves the full transition total when PostgreSQL returns only the displayed edges', async () => {
    execute.mockResolvedValueOnce([{ source: '/a', target: '/b', value: 5, total: '17' }]);
    const result = await getPathAnalysis({ days: 7, limit: 1 });
    expect(result.links).toHaveLength(1);
    expect(result.totalTransitions).toBe(17);
  });

  it('scopes the input events before ordering session paths', async () => {
    await getPathAnalysis({ siteId: 17, appId: 'admin', environment: 'production' });
    const query = new PgDialect({ casing: 'snake_case' }).sqlToQuery(execute.mock.calls[0][0]);
    expect(query.params).toEqual(expect.arrayContaining([17, 'admin', 'production']));
    expect(query.sql).toMatch(/WHERE[^\n]+site_id[^\n]+app_id[^\n]+environment/);
  });
});
