/**
 * 租户服务单测。
 *
 * listTenants 用一次 GROUP BY 聚合用户数，查询数须与 pageSize 无关，避免占满连接池。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../db', () => {
  const db = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    $count: vi.fn(),
    query: { tenants: { findMany: vi.fn(), findFirst: vi.fn() } },
    transaction: vi.fn(async (callback: (tx: typeof db) => unknown) => callback(db)),
  };
  return { db };
});

// redis 在模块加载时即建连（lib/permissions → lib/redis），单测中隔离掉
vi.mock('../../lib/redis', () => ({
  default: { get: vi.fn(), set: vi.fn(), del: vi.fn(), scan: vi.fn() },
}));

vi.mock('../../lib/session-manager', () => ({
  forceLogoutAllByUsers: vi.fn(async () => []),
}));

vi.mock('../../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { db } from '../../db';
import { runWithCurrentUser } from '../../lib/context';
import { loadRevealValue } from '../../lib/data-mask/reveal';
import { forceLogoutAllByUsers } from '../../lib/session-manager';
import { createTenant, listTenants, updateTenant } from './tenants.service';

const dbMock = vi.mocked(db);
const forceLogoutMock = vi.mocked(forceLogoutAllByUsers);

// oxlint-disable-next-line typescript/no-explicit-any
function createChain(result: unknown[]): any {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'limit', 'orderBy', 'groupBy', 'set', 'values', 'returning']) {
    chain[m] = vi.fn(() => chain);
  }
  chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

function tenantRow(id: number) {
  return {
    id,
    name: `租户${id}`,
    code: `t${id}`,
    status: 'enabled',
    packageId: null,
    expireAt: null as Date | null,
    createdAt: new Date(),
    updatedAt: new Date(),
    package: null,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('listTenants', () => {
  it('pageSize=200 时仍只发一条聚合查询统计用户数', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => tenantRow(i + 1));
    dbMock.$count.mockResolvedValueOnce(200);
    (dbMock.query.tenants.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(rows);
    const countChain = createChain(rows.map((r) => ({ tenantId: r.id, n: 3 })));
    dbMock.select.mockReturnValueOnce(countChain);

    const res = await listTenants({ page: 1, pageSize: 200 });

    // 用户数统计只发 1 条，与 pageSize 无关
    expect(dbMock.select).toHaveBeenCalledTimes(1);
    expect(countChain.groupBy).toHaveBeenCalledTimes(1);
    // $count 只用于 total，不用于逐行统计
    expect(dbMock.$count).toHaveBeenCalledTimes(1);
    expect(res.list).toHaveLength(200);
    expect(res.total).toBe(200);
  });

  it('聚合结果按 tenantId 对号入座，无用户的租户计 0', async () => {
    const rows = [tenantRow(10), tenantRow(20), tenantRow(30)];
    dbMock.$count.mockResolvedValueOnce(3);
    (dbMock.query.tenants.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(rows);
    dbMock.select.mockReturnValueOnce(
      createChain([
        { tenantId: 10, n: 7 },
        { tenantId: 30, n: 1 },
      ]),
    );

    const res = await listTenants({ page: 1, pageSize: 20 });

    expect(res.list.map((t) => [t.id, t.userCount])).toEqual([
      [10, 7],
      [20, 0], // 未出现在聚合结果中 → 兜底 0，而非 undefined
      [30, 1],
    ]);
  });

  it('本页没有租户时不发聚合查询', async () => {
    dbMock.$count.mockResolvedValueOnce(0);
    (dbMock.query.tenants.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);

    const res = await listTenants({ page: 99, pageSize: 20 });

    expect(res.list).toEqual([]);
    expect(dbMock.select).not.toHaveBeenCalled();
  });
});

/**
 * 停用租户必须像禁用用户一样立即吊销在线会话：鉴权主体校验带进程内缓存后，
 * 若只改库不吊销，已签发的 access token 会在缓存窗口内继续通过鉴权。
 */
describe('updateTenant 会话吊销', () => {
  function arrangeUpdate(updatedRow: ReturnType<typeof tenantRow>, tenantUserIds: number[]) {
    dbMock.update.mockReturnValueOnce(createChain([updatedRow]));
    dbMock.select.mockReturnValueOnce(createChain(tenantUserIds.map((id) => ({ id }))));
    (dbMock.query.tenants.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...updatedRow,
      package: null,
    });
  }

  it('status 改为 disabled → 吊销该租户全部用户的会话', async () => {
    arrangeUpdate({ ...tenantRow(9), status: 'disabled' }, [11, 12, 13]);
    forceLogoutMock.mockResolvedValueOnce(['jti-a', 'jti-b']);

    await updateTenant(9, { status: 'disabled' });

    expect(forceLogoutMock).toHaveBeenCalledTimes(1);
    expect(forceLogoutMock).toHaveBeenCalledWith([11, 12, 13]);
  });

  it('expireAt 改到过去 → 同样吊销', async () => {
    const past = new Date(Date.now() - 60_000);
    arrangeUpdate({ ...tenantRow(9), expireAt: past }, [21]);

    await updateTenant(9, { expireAt: past.toISOString() });

    expect(forceLogoutMock).toHaveBeenCalledWith([21]);
  });

  it('仅改名称等无关字段（租户仍可用）→ 不扫描会话', async () => {
    dbMock.update.mockReturnValueOnce(createChain([{ ...tenantRow(9), name: '新名' }]));
    (dbMock.query.tenants.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...tenantRow(9),
      name: '新名',
      package: null,
    });

    await updateTenant(9, { name: '新名' });

    expect(forceLogoutMock).not.toHaveBeenCalled();
    // 没有为查租户用户多发 select
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it('已停用租户改名（status 未传）→ 不重复吊销', async () => {
    dbMock.update.mockReturnValueOnce(createChain([{ ...tenantRow(9), status: 'disabled', name: '新名' }]));
    (dbMock.query.tenants.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...tenantRow(9),
      status: 'disabled',
      name: '新名',
      package: null,
    });

    await updateTenant(9, { name: '新名' });

    expect(forceLogoutMock).not.toHaveBeenCalled();
  });

  it('会话存储故障不阻断停用本身', async () => {
    arrangeUpdate({ ...tenantRow(9), status: 'disabled' }, [11]);
    forceLogoutMock.mockRejectedValueOnce(new Error('redis down'));

    await expect(updateTenant(9, { status: 'disabled' })).resolves.toMatchObject({ id: 9, status: 'disabled' });
  });
});

describe('套餐引用校验', () => {
  it('创建租户时套餐不存在 → 400 套餐不存在，不写入租户', async () => {
    dbMock.select.mockReturnValueOnce(createChain([])).mockReturnValueOnce(createChain([]));

    await expect(
      createTenant({ name: '无效套餐租户', code: 'bad_pkg', status: 'enabled', packageId: 999 }),
    ).rejects.toMatchObject({ status: 400, message: '套餐不存在' });
    expect(dbMock.insert).not.toHaveBeenCalled();
  });

  it('更新租户时套餐不存在 → 400 套餐不存在，不执行更新', async () => {
    dbMock.select.mockReturnValueOnce(createChain([]));

    await expect(updateTenant(9, { packageId: 999 })).rejects.toMatchObject({
      status: 400,
      message: '套餐不存在',
    });
    expect(dbMock.update).not.toHaveBeenCalled();
  });
});

describe('Tenant reveal source', () => {
  it('denies tenant accounts and allows platform admins', async () => {
    const row = { ...tenantRow(9), contactPhone: '13800000000', package: null };
    (dbMock.query.tenants.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(row);

    const tenantUser = { userId: 5, username: 'tenant-admin', roles: ['tenant_admin'], tenantId: 9 };
    await expect(
      runWithCurrentUser(tenantUser, () => loadRevealValue('Tenant', 9, 'contactPhone')),
    ).rejects.toMatchObject({ status: 404 });

    const platformAdmin = { userId: 1, username: 'admin', roles: ['super_admin'], tenantId: null };
    await expect(runWithCurrentUser(platformAdmin, () => loadRevealValue('Tenant', 9, 'contactPhone'))).resolves.toBe(
      '13800000000',
    );
  });
});
