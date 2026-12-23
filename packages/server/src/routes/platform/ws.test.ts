import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import { WSContext, type SendOptions, type UpgradeWebSocket, type WSEvents } from 'hono/ws';

const identity = vi.hoisted(() => ({ memberIds: [1, 2], passage: true, members: vi.fn() }));
const outbox = vi.hoisted(() => ({ replay: vi.fn(async () => 0), ack: vi.fn(async () => {}) }));
vi.mock('../../lib/maintenance-realtime', () => ({ maintenanceRealtimeAllowed: async () => identity.passage }));
vi.mock('../../lib/ws-auth', () => ({
  authenticateAdminWs: async () => ({ payload: { userId: 1, jti: 'ws-test' }, nickname: '测试用户' }),
}));
vi.mock('../../lib/request-helpers', () => ({ getClientIp: () => '127.0.0.1' }));
vi.mock('../../lib/chat-member-cache', () => ({ getConversationMemberIds: identity.members }));
vi.mock('../../lib/rtc-manager', () => ({
  getCallConversation: () => null,
  joinRoom: () => null,
  leaveAllRooms: () => [],
  leaveRoom: vi.fn(),
}));
// 可靠投递的 DB 读写由 ws-outbox 自身测试覆盖；路由测试只关心帧路由 / 身份绑定
vi.mock('../../lib/ws-outbox', () => ({
  WS_REPLAY_LIMIT: 200,
  replayWsDeliveries: outbox.replay,
  ackWsDelivery: outbox.ack,
}));

type WsSend = (data: string | ArrayBuffer | Uint8Array<ArrayBuffer>, options: SendOptions) => void;

let events: WSEvents;
let manager: typeof import('../../lib/ws-manager');
let socket: WSContext;
let send: ReturnType<typeof vi.fn<WsSend>>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  vi.resetModules();
  identity.memberIds = [1, 2];
  identity.passage = true;
  identity.members.mockReset().mockImplementation(async () => identity.memberIds);
  outbox.replay.mockClear();
  outbox.ack.mockClear();
  manager = await import('../../lib/ws-manager');
  const { createWsRoute } = await import('./ws');
  const upgrade = ((createEvents: (c: Context) => WSEvents | Promise<WSEvents>) => async (c: Context) => {
    events = await createEvents(c);
    return c.text('upgraded');
  }) as unknown as UpgradeWebSocket;
  await createWsRoute(upgrade).request('/');
  send = vi.fn<WsSend>();
  socket = new WSContext({ readyState: 1, send, close: vi.fn() });
  events.onOpen?.(new Event('open'), socket);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

const receive = async (data: string) => events.onMessage?.({ data } as MessageEvent, socket);

describe('WS 入站协议采样', () => {
  it('维护门禁拒绝业务帧，同时保留控制心跳', async () => {
    identity.passage = false;
    await receive(JSON.stringify({ type: 'chat:typing', payload: { conversationId: 10 } }));
    expect(identity.members).not.toHaveBeenCalled();
    await receive(JSON.stringify({ type: 'ping' }));
    expect(send.mock.calls[0]?.[0]).toBe(JSON.stringify({ type: 'pong' }));
    identity.passage = true;
    await receive(JSON.stringify({ type: 'chat:typing', payload: { conversationId: 10 } }));
    expect(identity.members).toHaveBeenCalledWith(10);
  });
  it('ping / pong 保活成功，畸形JSON、未知类型与非法业务payload如实标记拒绝', async () => {
    await receive('{broken-json');
    await receive('{}');
    await receive(JSON.stringify({ type: 'unregistered' }));
    await receive(JSON.stringify({ type: 'chat:typing', payload: { conversationId: -1 } }));
    await receive(JSON.stringify({ type: 'ping' }));
    const snap = manager.getWsSnapshot();
    expect(snap).toMatchObject({ totalRecv: 5, totalSent: 1 });
    expect(snap.messages).toHaveLength(4);
    expect(snap.messages.every((message) => !message.success)).toBe(true);
    expect(snap.exceptionMessages).toHaveLength(4);
    expect(snap.controlMessages.map((message) => [message.type, message.success])).toEqual([
      ['pong', true],
      ['ping', true],
    ]);
    expect(snap.heartbeats[0]).toMatchObject({ pingCount: 1, pongCount: 1, failedCount: 0 });
  });

  it('限速丢帧仍记recv、保活和心跳失败，不发送多余pong', async () => {
    for (let i = 0; i < 121; i += 1) await receive(JSON.stringify({ type: 'ping' }));
    const snap = manager.getWsSnapshot();
    expect(snap).toMatchObject({ totalRecv: 121, totalSent: 120 });
    expect(snap.messages).toEqual([]);
    expect(snap.exceptionMessages).toHaveLength(1);
    expect(snap.exceptionMessages[0]).toMatchObject({ type: 'ping', success: false });
    expect(snap.heartbeats[0]).toMatchObject({ pingCount: 121, pongCount: 120, failedCount: 1 });
  });

  it('hello / __ack 不受维护门禁阻挡，ack 身份取自连接而非帧内声明', async () => {
    identity.passage = false;
    await receive(JSON.stringify({ type: 'hello', lastAckedId: 12 }));
    expect(outbox.replay).toHaveBeenCalledWith(socket, 1, 12);
    await receive(JSON.stringify({ type: '__ack', id: 99, userId: 2 }));
    expect(outbox.ack).toHaveBeenCalledWith(1, 99);
  });

  it('一页补投后的 ack 超出业务令牌桶容量仍被处理', async () => {
    for (let i = 0; i < 130; i += 1) await receive(JSON.stringify({ type: 'ping' }));
    await receive(JSON.stringify({ type: '__ack', id: 7 }));
    expect(outbox.ack).toHaveBeenCalledWith(1, 7);
  });

  it('pong写出失败只算异常，不冒充成功发送；协议通过不等于业务成员校验通过', async () => {
    send.mockImplementationOnce(() => {
      throw new Error('socket write failed');
    });
    await receive(JSON.stringify({ type: 'ping' }));
    identity.memberIds = [];
    await receive(JSON.stringify({ type: 'chat:typing', payload: { conversationId: 10 } }));
    const snap = manager.getWsSnapshot();
    expect(snap).toMatchObject({ totalRecv: 2, totalSent: 0 });
    expect(snap.exceptionMessages).toHaveLength(1);
    expect(snap.exceptionMessages[0]).toMatchObject({ type: 'pong', success: false });
    expect(snap.heartbeats[0]).toMatchObject({ pingCount: 1, pongCount: 0, failedCount: 1 });
    expect(snap.messages[0]).toMatchObject({ type: 'chat:typing', success: true });
  });
});
