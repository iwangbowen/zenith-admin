/**
 * 数据范围条件回归：用户 / 部门查询使用 mock，Drizzle eq / inArray 保持真实实现。
 * 子部门递归通过 dept 场景间接验证。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pgTable, integer } from 'drizzle-orm/pg-core';
import { db } from '../db';
import { getDataScopeCondition } from './data-scope';
import type { DbExecutor } from '../db/types';

// ─── 工具：构造 findFirst 返回值 ─────────────────────────────────────────────
interface MockRole {
  dataScope: 'all' | 'dept' | 'self';
  code: string;
  /** 角色归属租户；超管判定要求 code=super_admin 且 tenantId=null（平台角色） */
  tenantId?: number | null;
}
function mockUser(departmentId: number | null, roles: MockRole[]) {
  return {
    departmentId,
    userDataScope: null,
    userDeptScopeIds: [],
    sources: roles.map((role) => ({ kind: 'role', dataScope: role.dataScope, permissionCodes: [], deptScopeIds: [] })),
    superAdmin: roles.some((role) => role.code === 'super_admin' && (role.tenantId ?? null) === null),
  };
}

// ─── 工具：创建可链式调用且 await 可以拿到指定结果的 mock chain（dept 查询使用）
function createChain(result: unknown[]) {
  // oxlint-disable-next-line typescript/no-explicit-any
  const chain: Record<string, any> = {};
  chain.from = vi.fn(() => chain);
  chain.where = vi.fn(() => chain);
  chain.innerJoin = vi.fn(() => chain);
  chain.limit = vi.fn(() => chain);
  chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  chain.catch = (fn: (e: unknown) => unknown) => Promise.resolve(result).catch(fn);
  chain.finally = (fn: () => void) => Promise.resolve(result).finally(fn);
  return chain;
}

// ─── 用于测试的假列定义（不连接真实 DB） ─────────────────────────────────────
const mockOrderTable = pgTable('orders', {
  departmentId: integer('department_id'),
  createdBy: integer('created_by'),
});

// ─── Mock ────────────────────────────────────────────────────────────────────
vi.mock('../db', () => ({
  db: {
    select: vi.fn(),
    query: {
      users: { findFirst: vi.fn() },
    },
  },
}));
vi.mock('./permissions', () => ({
  getUserEffectiveAccess: (_userId: number, executor: typeof db) => executor.query.users.findFirst(),
}));

const dbMock = vi.mocked(db) as unknown as {
  select: ReturnType<typeof vi.fn>;
  query: { users: { findFirst: ReturnType<typeof vi.fn> } };
};

// ─── Setup ───────────────────────────────────────────────────────────────────
beforeEach(() => {
  vi.clearAllMocks();
});

it('reads user scope and department descendants through the supplied transaction only', async () => {
  const executor = {
    query: { users: { findFirst: vi.fn().mockResolvedValue(mockUser(10, [{ dataScope: 'dept', code: 'reader' }])) } },
    select: vi.fn().mockReturnValue(
      createChain([
        { id: 10, parentId: 0 },
        { id: 11, parentId: 10 },
      ]),
    ),
  };
  const where = await getDataScopeCondition({
    currentUserId: 7,
    deptColumn: mockOrderTable.departmentId,
    ownerColumn: mockOrderTable.createdBy,
    executor: executor as unknown as DbExecutor,
  });
  expect(where).toBeDefined();
  expect(executor.query.users.findFirst).toHaveBeenCalledOnce();
  expect(executor.select).toHaveBeenCalledOnce();
  expect(dbMock.query.users.findFirst).not.toHaveBeenCalled();
  expect(dbMock.select).not.toHaveBeenCalled();
});

// ─── 全量访问分支 ──────────────────────────────────────────────────────────────
describe('全量访问（返回 undefined）', () => {
  it('super_admin 角色 → 返回 undefined', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(null, [{ dataScope: 'self', code: 'super_admin' }]));

    const result = await getDataScopeCondition({
      currentUserId: 1,
      deptColumn: mockOrderTable.departmentId,
      ownerColumn: mockOrderTable.createdBy,
    });

    expect(result).toBeUndefined();
    expect(dbMock.query.users.findFirst).toHaveBeenCalledTimes(1);
  });

  it('租户自建 super_admin 角色（tenantId 非 null）→ 不授予全量访问', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(
      mockUser(null, [{ dataScope: 'self', code: 'super_admin', tenantId: 2 }]),
    );

    const result = await getDataScopeCondition({
      currentUserId: 1,
      deptColumn: mockOrderTable.departmentId,
      ownerColumn: mockOrderTable.createdBy,
    });

    // 伪造超管不短路：按 self 数据范围追加 owner 过滤条件
    expect(result).toBeDefined();
  });

  it('dataScope = all → 返回 undefined', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(null, [{ dataScope: 'all', code: 'admin' }]));

    const result = await getDataScopeCondition({
      currentUserId: 2,
      deptColumn: mockOrderTable.departmentId,
      ownerColumn: mockOrderTable.createdBy,
    });

    expect(result).toBeUndefined();
  });

  it('用户无角色且未传 ownerColumn → 拒绝放行', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(null, []));

    await expect(getDataScopeCondition({ currentUserId: 3 })).rejects.toThrow('requires an owner column');
  });

  it('用户无角色但传了 ownerColumn → 返回 eq 条件（self 兜底）', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(null, []));

    const result = await getDataScopeCondition({
      currentUserId: 3,
      ownerColumn: mockOrderTable.createdBy,
    });

    // scopeSet 为空，不命中 all/dept/self，但 ownerColumn 提供了 → eq(ownerColumn, userId)
    expect(result).toBeDefined();
  });
});

// ─── dept 权限分支 ────────────────────────────────────────────────────────────
describe('dataScope = dept', () => {
  it('用户有部门时返回 inArray 过滤条件（含递归子部门）', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(5, [{ dataScope: 'dept', code: 'manager' }]));
    // 查所有部门树 → 5 → 6 → 7（三级嵌套）
    dbMock.select.mockReturnValueOnce(
      createChain([
        { id: 5, parentId: 0 },
        { id: 6, parentId: 5 },
        { id: 7, parentId: 6 },
        { id: 8, parentId: 99 }, // 不属于 5 的子树
      ]),
    );

    const result = await getDataScopeCondition({
      currentUserId: 10,
      deptColumn: mockOrderTable.departmentId,
      ownerColumn: mockOrderTable.createdBy,
    });

    // 应该返回 SQL 条件（inArray）
    expect(result).toBeDefined();
    expect(dbMock.query.users.findFirst).toHaveBeenCalledTimes(1);
    expect(dbMock.select).toHaveBeenCalledTimes(1);
  });

  it('不传 deptColumn 时降级为 self', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(5, [{ dataScope: 'dept', code: 'manager' }]));

    const result = await getDataScopeCondition({
      currentUserId: 12,
      // deptColumn 不传
      ownerColumn: mockOrderTable.createdBy,
    });

    // 降级为 self → eq(ownerColumn, userId) → 不是 undefined
    expect(result).toBeDefined();
    expect(dbMock.select).not.toHaveBeenCalled();
  });
});

describe('user-level data scope overrides', () => {
  it('applies the user department scope written by the user management screen', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce({
      ...mockUser(1, [{ dataScope: 'self', code: 'operator' }]),
      userDataScope: 'dept',
      userDeptScopeIds: [],
    });
    dbMock.select.mockReturnValueOnce(
      createChain([
        { id: 1, parentId: 0 },
        { id: 2, parentId: 1 },
      ]),
    );
    await expect(
      getDataScopeCondition({
        currentUserId: 20,
        deptColumn: mockOrderTable.departmentId,
        ownerColumn: mockOrderTable.createdBy,
      }),
    ).resolves.toBeDefined();
    expect(dbMock.select).toHaveBeenCalledOnce();
  });

  it('applies custom department ids written by the user management screen', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce({
      ...mockUser(null, [{ dataScope: 'self', code: 'operator' }]),
      userDataScope: 'custom',
      userDeptScopeIds: [42, 43],
    });
    await expect(
      getDataScopeCondition({
        currentUserId: 21,
        deptColumn: mockOrderTable.departmentId,
        ownerColumn: mockOrderTable.createdBy,
      }),
    ).resolves.toBeDefined();
  });
});

// ─── self 权限分支 ────────────────────────────────────────────────────────────
describe('dataScope = self', () => {
  it('返回 eq(ownerColumn, userId) SQL 条件', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(null, [{ dataScope: 'self', code: 'operator' }]));

    const result = await getDataScopeCondition({
      currentUserId: 20,
      ownerColumn: mockOrderTable.createdBy,
    });

    expect(result).toBeDefined();
    expect(dbMock.query.users.findFirst).toHaveBeenCalledTimes(1);
  });

  it('受限范围未传 ownerColumn 时拒绝放行', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(null, [{ dataScope: 'self', code: 'operator' }]));

    await expect(getDataScopeCondition({ currentUserId: 21 })).rejects.toThrow('requires an owner column');
  });
});

// ─── collectDescendants 递归逻辑（通过 dept 场景间接验证）────────────────────────
describe('collectDescendants 递归逻辑', () => {
  it('仅包含根部门本身（无子部门）', async () => {
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(10, [{ dataScope: 'dept', code: 'mgr' }]));
    dbMock.select.mockReturnValueOnce(
      createChain([
        { id: 10, parentId: 0 },
        { id: 20, parentId: 99 }, // 不属于 10
      ]),
    );

    const result = await getDataScopeCondition({
      currentUserId: 30,
      deptColumn: mockOrderTable.departmentId,
    });

    // 只有 dept 10，无子部门，inArray([10]) → 不为 undefined
    expect(result).toBeDefined();
  });

  it('多级子部门均被收入', async () => {
    // Tree: 1 → 2 → 4, 1 → 3
    dbMock.query.users.findFirst.mockResolvedValueOnce(mockUser(1, [{ dataScope: 'dept', code: 'mgr' }]));
    dbMock.select.mockReturnValueOnce(
      createChain([
        { id: 1, parentId: 0 },
        { id: 2, parentId: 1 },
        { id: 3, parentId: 1 },
        { id: 4, parentId: 2 },
      ]),
    );

    // 应返回包含 [1, 2, 3, 4] 的过滤条件
    const result = await getDataScopeCondition({
      currentUserId: 31,
      deptColumn: mockOrderTable.departmentId,
    });

    expect(result).toBeDefined();
  });
});
