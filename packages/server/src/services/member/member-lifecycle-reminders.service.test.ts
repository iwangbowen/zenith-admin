import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { memberCheckins, memberCoupons, memberPointBatches, memberPointTransactions, members } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { runMemberLifecycleReminders } from './member-lifecycle-reminders.service';

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  notify: vi.fn(),
  scan: vi.fn(),
  select: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock('../../db', () => ({ db: { select: mocks.scan, transaction: mocks.transaction } }));
vi.mock('../../lib/settings', () => ({ getSettings: mocks.settings }));
vi.mock('../messaging/notification-outbox.service', () => ({ notifyWithin: mocks.notify }));

const tx = { select: mocks.select } as unknown as DbTransaction;
const now = new Date('2026-12-02T03:00:00Z');
const recipient = { id: 21, tenantId: 7 };
const dialect = new PgDialect({ casing: 'snake_case' });

function chain(rows: unknown[] = []) {
  const query = {
    from: vi.fn(() => query),
    where: vi.fn((_condition: SQL | undefined) => query),
    orderBy: vi.fn(() => query),
    groupBy: vi.fn(() => query),
    for: vi.fn(() => query),
    limit: vi.fn(async () => rows),
    getSQL: () => sql`select 1`,
  };
  // Subqueries are SQL wrappers. The separate table assertions verify their source.
  return query;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.scan.mockImplementation(() => chain());
  mocks.select.mockImplementation(() => chain());
  mocks.transaction.mockImplementation((work: (executor: DbTransaction) => Promise<unknown>) => work(tx));
  mocks.notify.mockResolvedValue(1);
});

describe('会员生命周期模板', () => {
  it('所有模板关闭时不扫描或入队', async () => {
    mocks.settings.mockResolvedValue({ onboardingReminderDays: 0, expiryReminderDays: 0 });
    await expect(runMemberLifecycleReminders(now)).resolves.toEqual({
      onboarding: { queued: 0, failed: 0 },
      expiry: { queued: 0, failed: 0 },
    });
    expect(db.select).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('注册窗口使用同一持久键重放，已签到或兑换时复核取消', async () => {
    mocks.settings.mockResolvedValue({ onboardingReminderDays: 2, expiryReminderDays: 0 });
    const createdAt = new Date('2026-11-29T03:00:00Z');
    for (const [index, activated] of [false, false, true].entries()) {
      const sc = chain([recipient]);
      const checkins = chain();
      const exchanges = chain();
      mocks.scan.mockReturnValueOnce(sc).mockReturnValueOnce(chain()).mockReturnValueOnce(chain());
      const lock = chain([{ id: recipient.id, createdAt }]);
      mocks.select
        .mockReturnValueOnce(lock)
        .mockReturnValueOnce(chain(activated ? [] : [recipient]))
        .mockReturnValueOnce(checkins)
        .mockReturnValueOnce(exchanges);
      mocks.notify.mockResolvedValueOnce(index === 0 ? 1 : null);
      const result = await runMemberLifecycleReminders(now);
      expect(result.onboarding).toEqual({ queued: index === 0 ? 1 : 0, failed: 0 });
      expect(lock.for).toHaveBeenCalledWith('update');
      expect(checkins.from).toHaveBeenCalledWith(memberCheckins);
      expect(exchanges.from).toHaveBeenCalledWith(memberPointTransactions);
    }
    const expected = expect.objectContaining({
      tenantId: 7,
      recipients: [{ type: 'member', id: 21 }],
      dedupeKey: 'member-onboarding:21:2026-11-29T03:00:00.000Z',
    });
    expect(mocks.notify).toHaveBeenCalledTimes(2);
    expect(mocks.notify).toHaveBeenNthCalledWith(1, tx, 'member.lifecycle.onboarding', expected);
    expect(mocks.notify).toHaveBeenNthCalledWith(2, tx, 'member.lifecycle.onboarding', expected);
  });

  it('卡券和积分按最近到期日合并，已注销的扫描候选不入队', async () => {
    mocks.settings.mockResolvedValue({ onboardingReminderDays: 0, expiryReminderDays: 7 });
    mocks.scan
      .mockReturnValueOnce(chain([recipient, { id: 22, tenantId: 7 }]))
      .mockReturnValueOnce(chain())
      .mockReturnValueOnce(chain());
    const active = chain([recipient]);
    const points = chain([{ date: '2026-12-06', total: 40 }]);
    const coupons = chain([{ date: '2026-12-06' }]);
    const couponSnapshot = chain([{ id: 8 }, { id: 14 }]);
    mocks.select
      .mockReturnValueOnce(active)
      .mockReturnValueOnce(points)
      .mockReturnValueOnce(coupons)
      .mockReturnValueOnce(couponSnapshot)
      .mockReturnValueOnce(chain());

    expect((await runMemberLifecycleReminders(now)).expiry).toEqual({ queued: 1, failed: 0 });
    expect(active.from).toHaveBeenCalledWith(members);
    expect(points.from).toHaveBeenCalledWith(memberPointBatches);
    expect(coupons.from).toHaveBeenCalledWith(memberCoupons);
    expect(dialect.sqlToQuery(active.where.mock.calls[0][0]!).sql).toContain('"deactivation_requested_at" is null');
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledWith(
      tx,
      'member.lifecycle.expiring',
      expect.objectContaining({
        dedupeKey: 'member-expiry:21:2026-12-06',
        vars: { expiresOn: '2026-12-06', assets: '40 积分及2 张优惠券', couponIds: [8, 14] },
      }),
    );
  });
});
