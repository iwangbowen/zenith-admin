import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HTTPException } from 'hono/http-exception';

const { select, insert, update, del, count, findMany, hasPermission } = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
  hasPermission: vi.fn(async () => true),
}));

vi.mock('../../db', () => ({
  db: { select, insert, update, delete: del, $count: count, query: { analyticsSites: { findMany } } },
}));

vi.mock('../../lib/tenant', () => ({
  currentCreateTenantId: () => 11,
  tenantScope: () => undefined,
}));

vi.mock('../../lib/context', () => ({ hasPermission }));

const row = {
  id: 1,
  tenantId: 11,
  siteKey: 'zk_existing',
  name: '站点',
  appId: 'admin',
  allowedOrigins: null,
  dailyEventQuota: null,
  status: 'enabled' as const,
  remark: null,
  createdBy: null,
  updatedBy: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

import {
  __resetAnalyticsSiteCacheForTest,
  createSite,
  generateSiteKey,
  listSites,
  resolveSiteByKey,
} from './analytics-sites.service';

describe('analytics sites service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetAnalyticsSiteCacheForTest();
  });

  it('generates zk-prefixed site keys with 32 hex chars', () => {
    expect(generateSiteKey()).toMatch(/^zk_[0-9a-f]{32}$/);
  });

  it('creates a site with generated key and current tenant', async () => {
    insert.mockReturnValue({ values: vi.fn((values) => ({ returning: async () => [{ ...row, ...values }] })) });
    const created = await createSite({ name: '新站点', appId: 'member', status: 'enabled' });
    expect(created.siteKey).toMatch(/^zk_[0-9a-f]{32}$/);
    expect(created.tenantId).toBe(11);
    expect(created.appId).toBe('member');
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
    await expect(createSite({ name: '重复', appId: 'admin', status: 'enabled' })).rejects.toBeInstanceOf(HTTPException);
    await expect(createSite({ name: '重复', appId: 'admin', status: 'enabled' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('caches resolveSiteByKey results and filters disabled rows in SQL', async () => {
    select.mockReturnValue({
      from: () => ({
        where: () => ({
          limit: async () => [
            { id: 2, tenantId: 22, appId: 'member', status: 'enabled', allowedOrigins: [], dailyEventQuota: 1000 },
          ],
        }),
      }),
    });
    await expect(resolveSiteByKey('zk_cache')).resolves.toMatchObject({ id: 2, tenantId: 22, appId: 'member' });
    await expect(resolveSiteByKey('zk_cache')).resolves.toMatchObject({ id: 2, tenantId: 22, appId: 'member' });
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('returns null for disabled or missing site key rows', async () => {
    select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [] }) }) });
    await expect(resolveSiteByKey('zk_disabled')).resolves.toBeNull();
  });

  it('lists sites with tenant scope and paginated count in parallel, filling today usage by site and exact tenant', async () => {
    findMany.mockResolvedValue([{ ...row, tenant: { name: '租户A' } }]);
    count.mockResolvedValue(1);
    // 今日用量实时统计：SELECT app_id, COUNT(*) FROM user_events ... GROUP BY app_id
    const grouped = (rows: unknown[]) => ({ from: () => ({ where: () => ({ groupBy: async () => rows }) }) });
    select
      .mockReturnValueOnce(grouped([{ siteId: row.id, tenantId: row.tenantId, appId: 'admin', n: 7 }]))
      .mockReturnValueOnce(
        grouped([
          { siteId: null, tenantId: row.tenantId, appId: 'admin', n: 5 },
          { siteId: null, tenantId: 999, appId: 'admin', n: 900 },
        ]),
      )
      .mockReturnValueOnce(grouped([{ id: row.id, tenantId: row.tenantId, appId: 'admin' }]));
    await expect(listSites({ page: 1, pageSize: 20, name: '站点' })).resolves.toMatchObject({
      total: 1,
      list: [{ tenantName: '租户A', todayUsage: 12 }],
    });
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(3);
  });

  it('masks site keys in list output for viewers without analytics:manage', async () => {
    hasPermission.mockResolvedValueOnce(false);
    const longKey = 'zk_0123456789abcdef0123456789abcdef';
    findMany.mockResolvedValue([{ ...row, siteKey: longKey, tenant: { name: '租户A' } }]);
    count.mockResolvedValue(1);
    const grouped = (rows: unknown[]) => ({ from: () => ({ where: () => ({ groupBy: async () => rows }) }) });
    select.mockReturnValueOnce(grouped([])).mockReturnValueOnce(grouped([])).mockReturnValueOnce(grouped([]));
    const result = await listSites({ page: 1, pageSize: 20 });
    expect(result.list[0]?.siteKey).toBe('zk_0123****cdef');
    expect(result.list[0]?.siteKey).not.toContain('456789abcdef0123');
  });
});
