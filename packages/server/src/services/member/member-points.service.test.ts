/**
 * 积分记账纯计算逻辑单测（纯函数，无 DB 依赖）。
 *
 * 测试 `computePointChange`，覆盖：增加、扣减、恰好扣完、超扣防护、累计统计方向。
 * 另测试 `changePoints`：事务提交后按交易类型触发对应服务端权威事件（member.points.*），
 * 失败（透支）时不触发；properties 仅含标量业务字段。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HTTPException } from 'hono/http-exception';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

vi.mock('../../db', () => {
  const db = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    $count: vi.fn(),
    transaction: vi.fn(async (callback: (tx: typeof db) => unknown) => callback(db)),
    query: {
      memberPointTransactions: { findMany: vi.fn() },
    },
  };
  return { db };
});

vi.mock('../../lib/member-context', () => ({
  currentMemberId: vi.fn().mockReturnValue(7),
}));

// 服务端权威事件为 best-effort 异步旁路，unit test 中整体 mock 掉。
vi.mock('../analytics/analytics-server-events.service', () => ({
  publishAnalyticsFactWithin: vi.fn(),
}));

vi.mock('../../lib/settings', () => ({
  loadSettingsEntry: vi.fn(async () => ({ effective: { pointExpireDays: 30 } })),
}));

import { db } from '../../db';
import { publishAnalyticsFactWithin } from '../analytics/analytics-server-events.service';
import { computePointChange, changePoints, expireMemberPointBatches, getPointAccount } from './member-points.service';

const dbMock = vi.mocked(db);
const publishAnalyticsFactWithinMock = vi.mocked(publishAnalyticsFactWithin);

// oxlint-disable-next-line typescript/no-explicit-any
function createChain(result: unknown[]): any {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'limit', 'set', 'values', 'returning', 'for', 'orderBy', 'onConflictDoNothing']) {
    chain[m] = vi.fn(() => chain);
  }
  chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

describe('computePointChange', () => {
  const acc = { balance: 100, totalEarned: 100, totalSpent: 0 };

  it('增加积分：余额与累计获得同步增加，累计消耗不变', () => {
    expect(computePointChange(acc, 50)).toEqual({ newBalance: 150, newTotalEarned: 150, newTotalSpent: 0 });
  });

  it('扣减积分：余额减少，累计消耗增加（取绝对值），累计获得不变', () => {
    expect(computePointChange(acc, -30)).toEqual({ newBalance: 70, newTotalEarned: 100, newTotalSpent: 30 });
  });

  it('恰好扣完：余额为 0（边界允许）', () => {
    expect(computePointChange(acc, -100)).toEqual({ newBalance: 0, newTotalEarned: 100, newTotalSpent: 100 });
  });

  it('超扣 1 分：抛 400 防止透支', () => {
    expect(() => computePointChange(acc, -101)).toThrow(HTTPException);
  });

  it('从 0 余额扣减：抛错', () => {
    expect(() => computePointChange({ balance: 0, totalEarned: 0, totalSpent: 0 }, -1)).toThrow();
  });

  it('大额累计正确累加', () => {
    expect(computePointChange({ balance: 1000, totalEarned: 5000, totalSpent: 4000 }, 2000)).toEqual({
      newBalance: 3000,
      newTotalEarned: 7000,
      newTotalSpent: 4000,
    });
  });
});

describe('getPointAccount - 下一批到期', () => {
  it('同一账户快照排除已到期额度，按期效归并并返回最近批次', async () => {
    const query = createChain([
      {
        memberId: 7,
        balance: 75,
        frozen: 0,
        totalEarned: 100,
        totalSpent: 0,
        nextExpiry: { amount: 25, expiresAt: '2026-12-28T00:00:00+00:00' },
      },
    ]);
    dbMock.select.mockReturnValueOnce(query);
    await expect(getPointAccount(7)).resolves.toMatchObject({
      balance: 75,
      nextExpiry: { amount: 25, expiresAt: expect.stringContaining('2026-12-28') },
    });

    const projections = dbMock.select.mock.lastCall?.[0] as { balance: SQL; nextExpiry: SQL };
    const dialect = new PgDialect({ casing: 'snake_case' });
    const balance = dialect.sqlToQuery(projections.balance);
    const next = dialect.sqlToQuery(projections.nextExpiry);
    expect(balance.sql).toContain('"member_point_batches"."expires_at" <= ');
    expect(next.sql).toContain('"member_point_batches"."expires_at" > ');
    expect(next.sql).toMatch(/group by .*expires_at.*\s+order by .*expires_at.*\s+limit 1/);
    expect(next.params).toEqual(balance.params);
  });
});

// ─── changePoints：服务端权威事件按交易类型映射 ───────────────────────────────
describe('changePoints - 服务端权威事件', () => {
  const acc = { id: 1, memberId: 7, balance: 100, totalEarned: 100, totalSpent: 0, version: 3 };
  const member = { id: 7, tenantId: null };

  beforeEach(() => {
    vi.resetAllMocks();
    dbMock.transaction.mockImplementation(async (work) => work(db as never));
    dbMock.insert.mockImplementation(() => createChain([]));
  });

  it('earn 成功 → 触发 member.points.earned，properties 仅含标量字段', async () => {
    dbMock.select
      .mockReturnValueOnce(createChain([member]))
      .mockReturnValueOnce(createChain([acc]))
      .mockReturnValueOnce(createChain([]))
      .mockReturnValueOnce(createChain([]));
    dbMock.update.mockReturnValueOnce(createChain([{ ...acc, balance: 150, totalEarned: 150, version: 4 }]));
    const batchInsert = createChain([]);
    dbMock.insert
      .mockReturnValueOnce(createChain([]))
      .mockReturnValueOnce(createChain([{ id: 101 }]))
      .mockReturnValueOnce(batchInsert);

    const result = await changePoints({
      memberId: 7,
      type: 'earn',
      amount: 50,
      bizType: 'checkin',
      bizId: '2026-07-05',
    });

    expect(result.balance).toBe(150);
    expect(batchInsert.values).toHaveBeenCalledWith(
      expect.objectContaining({ memberId: 7, grantTransactionId: 101, remaining: 50, expiresAt: expect.any(Date) }),
    );
    expect(publishAnalyticsFactWithinMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        eventName: 'member.points.earned',
        memberId: 7,
        tenantId: null,
        properties: { memberId: 7, amount: 50, balanceAfter: 150, bizType: 'checkin', bizId: '2026-07-05' },
      }),
      expect.objectContaining({ type: 'member.member' }),
      expect.any(String),
    );
  });

  it('redeem 成功 → 触发 member.points.redeemed', async () => {
    dbMock.select
      .mockReturnValueOnce(createChain([member]))
      .mockReturnValueOnce(createChain([acc]))
      .mockReturnValueOnce(createChain([]))
      .mockReturnValueOnce(
        createChain([
          { id: 2, remaining: 20 },
          { id: 4, remaining: 80 },
        ]),
      );
    const batch1 = createChain([]);
    const batch2 = createChain([]);
    dbMock.update
      .mockReturnValueOnce(batch1)
      .mockReturnValueOnce(batch2)
      .mockReturnValueOnce(createChain([{ ...acc, balance: 70, totalSpent: 30, version: 4 }]));
    const fact = createChain([{ id: 101 }]);
    dbMock.insert.mockReturnValueOnce(createChain([])).mockReturnValueOnce(fact);

    await changePoints({ memberId: 7, type: 'redeem', amount: -30, bizType: 'coupon_exchange' });

    expect(batch1.set).toHaveBeenCalledWith({ remaining: 0 });
    expect(batch2.set).toHaveBeenCalledWith({ remaining: 70 });
    expect(fact.values).toHaveBeenCalledWith(
      expect.objectContaining({
        allocations: [
          { batchId: 2, amount: 20 },
          { batchId: 4, amount: 10 },
        ],
      }),
    );

    expect(publishAnalyticsFactWithinMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        eventName: 'member.points.redeemed',
        properties: expect.objectContaining({ amount: -30 }),
      }),
      expect.objectContaining({ type: 'member.member' }),
      expect.any(String),
    );
  });

  it('adjust 成功 → 触发 member.points.adjusted', async () => {
    dbMock.select
      .mockReturnValueOnce(createChain([member]))
      .mockReturnValueOnce(createChain([acc]))
      .mockReturnValueOnce(createChain([]));
    dbMock.update.mockReturnValueOnce(createChain([{ ...acc, balance: 120, version: 4 }]));
    dbMock.insert.mockReturnValueOnce(createChain([])).mockReturnValueOnce(createChain([{ id: 101 }]));

    await changePoints({ memberId: 7, type: 'adjust', amount: 20, operatorId: 1 });

    expect(publishAnalyticsFactWithinMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ eventName: 'member.points.adjusted' }),
      expect.anything(),
      '101',
    );
  });

  it('账户不存在（404）→ 不触发事件', async () => {
    dbMock.select.mockReturnValueOnce(createChain([]));
    await expect(changePoints({ memberId: 7, type: 'earn', amount: 10 })).rejects.toMatchObject({ status: 404 });
    expect(publishAnalyticsFactWithinMock).not.toHaveBeenCalled();
  });

  it('余额不足透支（400）→ 不触发事件', async () => {
    dbMock.select
      .mockReturnValueOnce(createChain([member]))
      .mockReturnValueOnce(createChain([{ ...acc, balance: 5 }]))
      .mockReturnValueOnce(createChain([]));
    await expect(changePoints({ memberId: 7, type: 'redeem', amount: -10 })).rejects.toMatchObject({ status: 400 });
    expect(publishAnalyticsFactWithinMock).not.toHaveBeenCalled();
  });

  it('重复来源返回当前账户并且不再次发放，金额变化返回冲突', async () => {
    for (const amount of [50, 51]) {
      dbMock.select
        .mockReturnValueOnce(createChain([member]))
        .mockReturnValueOnce(createChain([acc]))
        .mockReturnValueOnce(createChain([{ amount: 50 }]));
      const request = changePoints({ memberId: 7, type: 'earn', amount, bizType: 'checkin', bizId: '2026-07-05' });
      if (amount === 50) await expect(request).resolves.toEqual(acc);
      else await expect(request).rejects.toMatchObject({ status: 409 });
    }
    expect(dbMock.update).not.toHaveBeenCalled();
    expect(publishAnalyticsFactWithinMock).not.toHaveBeenCalled();
  });

  it('到期只扣除过期批次的剩余数量，重试无重复流水', async () => {
    const expiredBatch = { id: 12, remaining: 25 };
    const fact = createChain([{ id: 101 }]);
    dbMock.select
      .mockReturnValueOnce(createChain([member]))
      .mockReturnValueOnce(createChain([acc]))
      .mockReturnValueOnce(createChain([expiredBatch]));
    const clearBatch = createChain([]);
    dbMock.update.mockReturnValueOnce(clearBatch).mockReturnValueOnce(createChain([{ ...acc, balance: 75 }]));
    dbMock.insert.mockReturnValueOnce(createChain([])).mockReturnValueOnce(fact);
    const now = new Date('2026-07-05T09:00:00Z');

    await expect(expireMemberPointBatches(7, now)).resolves.toBe(1);
    expect(clearBatch.set).toHaveBeenCalledWith({ remaining: 0 });
    expect(fact.values).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'expire',
        amount: -25,
        balanceAfter: 75,
        bizId: '12',
        allocations: [{ batchId: 12, amount: 25 }],
      }),
    );

    dbMock.select
      .mockReturnValueOnce(createChain([member]))
      .mockReturnValueOnce(createChain([{ ...acc, balance: 75 }]))
      .mockReturnValueOnce(createChain([]));
    await expect(expireMemberPointBatches(7, now)).resolves.toBe(0);
    expect(publishAnalyticsFactWithinMock).toHaveBeenCalledTimes(1);
  });
});
