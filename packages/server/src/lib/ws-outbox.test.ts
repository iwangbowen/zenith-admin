import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WSContext } from 'hono/ws';

const mocks = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  insertReturning: [] as Array<{ id: number; userId: number }>,
  deletedWhere: [] as unknown[],
  selectRows: [] as Array<Record<string, unknown>>,
  sendToUser: vi.fn(),
  sendRaw: vi.fn(),
  scheduleSendPerUser: vi.fn(),
}));

vi.mock('../db', () => ({
  db: {
    insert: () => ({
      values: (rows: Record<string, unknown> | Array<Record<string, unknown>>) => ({
        returning: async () => {
          const list = Array.isArray(rows) ? rows : [rows];
          mocks.inserted.push(...list);
          return list.map((r, i) => ({ id: 100 + i, userId: r.userId as number }));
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
  scheduleSendToUsers: vi.fn(),
}));
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { ackWsDelivery, cleanupExpiredWsDeliveries, replayWsDeliveries, sendToUserReliable, wrapReliableMessage } from './ws-outbox';

const msg = { type: 'in-app-message:new', payload: { id: 5 } } as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserted = [];
  mocks.deletedWhere = [];
  mocks.selectRows = [];
});

describe('ws-outbox reliable delivery', () => {
  it('wrapReliableMessage 保留原帧并带 id/kind', () => {
    expect(wrapReliableMessage(7, 'business', msg)).toEqual({ type: '__reliable', id: 7, kind: 'business', message: msg });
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
    expect(mocks.sendRaw.mock.calls.map(([w, frame]) => [w === ws, (frame as { id: number }).id, (frame as { replay?: boolean }).replay])).toEqual([
      [true, 101, true],
      [true, 102, true],
    ]);
  });

  it('cleanupExpiredWsDeliveries 删除过期行', async () => {
    const n = await cleanupExpiredWsDeliveries(new Date());
    expect(typeof n).toBe('number');
    expect(mocks.deletedWhere).toHaveLength(1);
  });
});
