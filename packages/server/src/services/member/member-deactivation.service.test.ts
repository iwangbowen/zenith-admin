import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { forceLogoutAllByMember } from '../../lib/member-session-manager';
import { closeMemberAccountFromAdmin, requestMemberDeactivation } from './member-deactivation.service';

vi.mock('../../db', () => ({ db: { select: vi.fn(), update: vi.fn(), execute: vi.fn(), transaction: vi.fn() } }));
vi.mock('../../lib/member-session-manager', () => ({ forceLogoutAllByMember: vi.fn() }));

function query(result: unknown[]) {
  const builder = {
    from: vi.fn(() => builder),
    where: vi.fn(() => builder),
    for: vi.fn(() => builder),
    limit: vi.fn(async () => result),
  };
  return builder as unknown as ReturnType<typeof db.select>;
}

const dbMock = vi.mocked(db);
const identity = { password: 'fixture', phone: null };

function setup(blocked: boolean, requested: boolean) {
  dbMock.select
    .mockReturnValueOnce(
      query([{ id: 7, ...identity, tenantId: null, deactivationRequestedAt: requested ? new Date() : null }]),
    )
    // The payment builder is created before its two subqueries within where().
    .mockReturnValueOnce(query([]))
    .mockReturnValueOnce(query(blocked ? [{ id: 13 }] : []))
    .mockReturnValueOnce(query([]))
    .mockReturnValueOnce(query([]))
    .mockReturnValueOnce(query([]));
}

beforeEach(() => {
  vi.resetAllMocks();
  dbMock.transaction.mockImplementation(async (callback) => callback(db as never));
  const update = { set: vi.fn(() => update), where: vi.fn(async () => []) };
  dbMock.update.mockReturnValue(update as unknown as ReturnType<typeof db.update>);
});

describe('会员注销', () => {
  it('已提交支付仍在结算时记录申请并保留会话', async () => {
    setup(true, false);
    await expect(requestMemberDeactivation(7, identity)).resolves.toEqual({
      status: 'pending',
      blockers: ['payment_in_flight'],
    });
    expect(dbMock.update).toHaveBeenCalledTimes(1);
    expect(forceLogoutAllByMember).not.toHaveBeenCalled();
  });

  it('申请结清后关闭账户并吊销会话', async () => {
    setup(false, true);
    await expect(requestMemberDeactivation(7, identity)).resolves.toEqual({ status: 'closed', blockers: [] });
    expect(dbMock.update).toHaveBeenCalledTimes(1);
    expect(forceLogoutAllByMember).toHaveBeenCalledWith(7);
  });

  it('管理员不能跳过在途支付直接关闭账户', async () => {
    setup(true, false);
    await expect(closeMemberAccountFromAdmin(7)).rejects.toMatchObject({ status: 409 });
    expect(dbMock.update).not.toHaveBeenCalled();
    expect(forceLogoutAllByMember).not.toHaveBeenCalled();
  });
});
