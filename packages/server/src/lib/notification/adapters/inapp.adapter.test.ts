import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getNotificationEvent } from '@zenith/shared/messaging';
import type { DeliveryContext } from '../types';

const mocks = vi.hoisted(() => ({
  values: vi.fn(),
  push: vi.fn(),
  transaction: vi.fn(),
  memberInbox: vi.fn(),
  rows: [{ id: 9, createdAt: new Date('2026-11-18T07:00:00Z') }] as object[],
}));
vi.mock('../../../db', () => ({
  db: {
    insert: () => ({
      values: (value: object) => {
        mocks.values(value);
        return { onConflictDoNothing: () => ({ returning: async () => mocks.rows }) };
      },
    }),
    transaction: mocks.transaction,
  },
}));
vi.mock('../../ws-manager', () => ({ scheduleSendToUsers: mocks.push }));
// 可靠投递层隔离：委托到同一 push mock，断言面不变
vi.mock('../../ws-outbox', () => ({
  scheduleSendToUsersReliable: (members: unknown, message: unknown) => mocks.push(members, message),
}));
vi.mock('../../../services/member/member-notifications.service', () => ({
  createMemberNotification: mocks.memberInbox,
}));
import { inAppAdapter } from './inapp.adapter';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows = [{ id: 9, createdAt: new Date('2026-11-18T07:00:00Z') }];
});
describe('in-app delivery event identity', () => {
  it.each(['workflow.task.created', 'ops.monitor.alert'] as const)(
    'persists and pushes the exact %s event key regardless of content or link',
    async (eventKey) => {
      const ctx: DeliveryContext = {
        eventKey,
        event: getNotificationEvent(eventKey),
        target: { recipient: { type: 'user', id: 7 }, subjectId: 7, address: '7' },
        title: '相同标题',
        content: '相同内容',
        vars: {},
        link: '/business/custom-page',
        tenantId: 23,
        dedupeKey: 'test:7',
        channelLocked: false,
        options: null,
      };
      await inAppAdapter.send(ctx);
      expect(mocks.values).toHaveBeenCalledWith(expect.objectContaining({ eventKey, userId: 7, tenantId: 23 }));
      expect(mocks.push).toHaveBeenCalledWith(
        [{ userId: 7 }],
        expect.objectContaining({ payload: expect.objectContaining({ eventKey }) }),
      );
      mocks.rows = [];
      await inAppAdapter.send(ctx);
      expect(mocks.push).toHaveBeenCalledTimes(1);
    },
  );
});

describe('member lifecycle in-app delivery', () => {
  it.each([false, true])('checks the locked member state before writing the inbox (active: %s)', async (active) => {
    const tx = { select: () => query };
    const query = {
      from: () => query,
      where: () => query,
      for: vi.fn(() => query),
      limit: async () => (active ? [{ id: 7 }] : []),
    };
    mocks.transaction.mockImplementation((work: (executor: typeof tx) => Promise<unknown>) => work(tx));
    const eventKey = 'member.lifecycle.onboarding';
    const ctx: DeliveryContext = {
      eventKey,
      event: getNotificationEvent(eventKey),
      target: { recipient: { type: 'member', id: 7 }, subjectId: 7, address: 'm:7' },
      title: '新人激活提醒',
      content: '邀请首次签到',
      vars: {},
      link: null,
      tenantId: 23,
      dedupeKey: 'onboarding:7',
      channelLocked: false,
      options: null,
    };
    const result = await inAppAdapter.send(ctx);
    expect(query.for).toHaveBeenCalledWith('update');
    if (active) {
      expect(mocks.memberInbox).toHaveBeenCalledWith(
        expect.objectContaining({ memberId: 7, bizId: expect.any(String) }),
        tx,
      );
      expect(result).toEqual({});
    } else {
      expect(mocks.memberInbox).not.toHaveBeenCalled();
      expect(result).toEqual({ suppressed: 'source_unavailable' });
    }
  });
});
