import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WSContext } from 'hono/ws';

const mocks = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  /** 覆盖 returning 结果：模拟 RETURNING 行序与输入序不一致 */
  returningRows: null as Array<{ id: number; userId: number }> | null,
  /** 模拟发件箱落库失败 */
  insertError: null as Error | null,
  deletedWhere: [] as unknown[],
  selectRows: [] as Array<Record<string, unknown>>,
  sendToUser: vi.fn(),
  sendRaw: vi.fn(),
  scheduleSendPerUser: vi.fn(),
  scheduleSendToUsers: vi.fn(),
}));

vi.mock('../db', () => ({
  db: {
    insert: () => ({
      values: (rows: Record<string, unknown> | Array<Record<string, unknown>>) => ({
        returning: async () => {
          if (mocks.insertError) throw mocks.insertError;
          const list = Array.isArray(rows) ? rows : [rows];
          mocks.inserted.push(...list);
          return mocks.returningRows ?? list.map((r, i) => ({ id: 100 + i, userId: r.userId as number }));
        },
      }),
    }),
    delete: () => ({
      where: (where: unknown) => {
        mocks.deletedWhere.push(where);
        return Object.assign(Promise.resolve([] as unknown[]), { returning: async () => [] as unknown[] });
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async () => mocks.selectRows,
          }),
        }),
      }),
    }),
  },
}));
vi.mock('./ws-manager', () => ({
  sendToUser: mocks.sendToUser,
  sendRawToSocket: mocks.sendRaw,
  scheduleSendPerUser: mocks.scheduleSendPerUser,
  scheduleSendToUsers: mocks.scheduleSendToUsers,
}));
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  ackWsDelivery,
  cleanupExpiredWsDeliveries,
  replayWsDeliveries,
  scheduleSendPerUserReliable,
  scheduleSendToUsersReliable,
  sendToUserReliable,
  wrapReliableMessage,
} from './ws-outbox';

const msg = { type: 'in-app-message:new', payload: { id: 5 } } as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserted = [];
  mocks.returningRows = null;
  mocks.insertError = null;
  mocks.deletedWhere = [];
  mocks.selectRows = [];
});

describe('ws-outbox reliable delivery', () => {
  it('wrapReliableMessage 保留原帧并带 id/kind', () => {
    expect(wrapReliableMessage(7, 'business', msg)).toEqual({
      type: '__reliable',
      id: 7,
      kind: 'business',
      message: msg,
    });
    expect(wrapReliableMessage(7, 'business', msg, true)).toMatchObject({ replay: true });
  });

  it('sendToUserReliable 先落库再推送包裹帧', async () => {
    const id = await sendToUserReliable(42, msg);
    expect(id).toBe(100);
    expect(mocks.inserted[0]).toMatchObject({ userId: 42, kind: 'business', event: 'in-app-message:new' });
    expect(mocks.sendToUser).toHaveBeenCalledWith(42, expect.objectContaining({ type: '__reliable', id: 100 }));
  });

  it('ackWsDelivery 按 userId+id 删除', async () => {
    await ackWsDelivery(42, 100);
    expect(mocks.deletedWhere).toHaveLength(1);
  });

  it('replayWsDeliveries 按游标后的行序补投包裹帧', async () => {
    mocks.selectRows = [
      { id: 101, kind: 'business', event: 'chat:message', payload: { type: 'chat:message', payload: { id: 1 } } },
      { id: 102, kind: 'business', event: 'chat:message', payload: { type: 'chat:message', payload: { id: 2 } } },
    ];
    const ws = { readyState: 1 } as unknown as WSContext;
    const count = await replayWsDeliveries(ws, 42, 100);
    expect(count).toBe(2);
    expect(
      mocks.sendRaw.mock.calls.map(([w, frame]) => [
        w === ws,
        (frame as { id: number }).id,
        (frame as { replay?: boolean }).replay,
      ]),
    ).toEqual([
      [true, 101, true],
      [true, 102, true],
    ]);
  });

  it('cleanupExpiredWsDeliveries 删除过期行', async () => {
    const n = await cleanupExpiredWsDeliveries(new Date());
    expect(typeof n).toBe('number');
    expect(mocks.deletedWhere).toHaveLength(1);
  });

  it('scheduleSendPerUserReliable 按 userId 配对载荷，不依赖 RETURNING 行序', async () => {
    mocks.returningRows = [
      { id: 201, userId: 2 },
      { id: 200, userId: 1 },
    ];
    const msgA = { type: 'in-app-message:new', payload: { id: 11 } } as never;
    const msgB = { type: 'in-app-message:new', payload: { id: 12 } } as never;
    scheduleSendPerUserReliable([
      { userId: 1, message: msgA },
      { userId: 2, message: msgB },
    ]);
    await vi.waitFor(() => expect(mocks.scheduleSendPerUser).toHaveBeenCalledTimes(1));
    const pushed = mocks.scheduleSendPerUser.mock.calls[0]![0] as Array<{
      userId: number;
      message: { id: number; message: unknown };
    }>;
    expect(pushed.map((entry) => [entry.userId, entry.message.id, entry.message.message])).toEqual([
      [2, 201, msgB],
      [1, 200, msgA],
    ]);
  });

  it('批量落库失败时回退直推，在线用户不丢消息', async () => {
    mocks.insertError = new Error('db down');
    const members = [{ userId: 1 }, { userId: 2 }];
    scheduleSendToUsersReliable(members, msg);
    await vi.waitFor(() => expect(mocks.scheduleSendToUsers).toHaveBeenCalledWith(members, msg));
    expect(mocks.scheduleSendPerUser).not.toHaveBeenCalled();
  });

  it('按人落库失败时回退直推原载荷', async () => {
    mocks.insertError = new Error('db down');
    const entries = [{ userId: 1, message: msg }];
    scheduleSendPerUserReliable(entries);
    await vi.waitFor(() => expect(mocks.scheduleSendPerUser).toHaveBeenCalledWith(entries));
  });
});
