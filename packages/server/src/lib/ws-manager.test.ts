import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WSContext } from 'hono/ws';

type WsManager = typeof import('./ws-manager');

function fakeWs() {
  const send = vi.fn();
  const close = vi.fn();
  return { ws: { send, close, readyState: 1 } as unknown as WSContext, send, close };
}

function framesOf(send: ReturnType<typeof vi.fn>, type: string) {
  return send.mock.calls
    .map(([raw]) => JSON.parse(raw as string) as { type: string; payload: unknown })
    .filter((m) => m.type === type)
    .map((m) => m.payload);
}

const PING: import('@zenith/shared/platform').WsMessage = { type: 'announcement:read-all', payload: {} };

let m: WsManager;

beforeEach(async () => {
  vi.useFakeTimers();
  // 模块级连接表在用例间隔离
  vi.resetModules();
  m = await import('./ws-manager');
});
afterEach(() => vi.useRealTimers());

describe('presence 合并广播', () => {
  it('窗口内多次上线合并为一条批量 chat:presence，并按 flush 时刻的真实状态输出', () => {
    const a = fakeWs();
    const b = fakeWs();
    const c = fakeWs();
    m.registerConnection(1, 'ta', a.ws);
    m.registerConnection(2, 'tb', b.ws);
    m.registerConnection(3, 'tc', c.ws);
    expect(a.send).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);

    for (const conn of [a, b, c]) {
      const frames = framesOf(conn.send, 'chat:presence');
      expect(frames).toHaveLength(1);
      expect(frames[0]).toEqual([
        { userId: 1, online: true, lastSeen: null },
        { userId: 2, online: true, lastSeen: null },
        { userId: 3, online: true, lastSeen: null },
      ]);
    }
  });

  it('窗口内先上线再下线只产生一条离线记录并带 lastSeen', () => {
    const observer = fakeWs();
    m.registerConnection(1, 'obs', observer.ws);
    vi.advanceTimersByTime(1_000);
    observer.send.mockClear();

    const flapper = fakeWs();
    m.registerConnection(2, 'flap', flapper.ws);
    m.removeConnection(flapper.ws);
    vi.advanceTimersByTime(1_000);

    const frames = framesOf(observer.send, 'chat:presence');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual([
      { userId: 2, online: false, lastSeen: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/) },
    ]);
  });

  it('窗口内先下线再重连输出在线，不会把用户误报为离线', () => {
    const observer = fakeWs();
    const first = fakeWs();
    m.registerConnection(1, 'obs', observer.ws);
    m.registerConnection(2, 't2', first.ws);
    vi.advanceTimersByTime(1_000);
    observer.send.mockClear();

    m.removeConnection(first.ws);
    const second = fakeWs();
    m.registerConnection(2, 't2', second.ws);
    vi.advanceTimersByTime(1_000);

    expect(framesOf(observer.send, 'chat:presence')).toEqual([[{ userId: 2, online: true, lastSeen: null }]]);
    expect(m.getUserPresence(2)).toEqual({ userId: 2, online: true, lastSeen: null });
  });

  it('没有任何连接时不做无谓的序列化与广播', () => {
    const a = fakeWs();
    m.registerConnection(1, 'ta', a.ws);
    m.removeConnection(a.ws);
    vi.advanceTimersByTime(1_000);
    expect(a.send).not.toHaveBeenCalled();
  });
});

describe('同一 token 多条连接', () => {
  it('多标签页各自登记，按用户 / 按 token / 全量推送都到达每一条连接', () => {
    const tabA = fakeWs();
    const tabB = fakeWs();
    const other = fakeWs();
    m.registerConnection(1, 'jti-1', tabA.ws);
    m.registerConnection(1, 'jti-1', tabB.ws);
    m.registerConnection(2, 'jti-2', other.ws);

    m.sendToUser(1, PING);
    expect(tabA.send).toHaveBeenCalledTimes(1);
    expect(tabB.send).toHaveBeenCalledTimes(1);
    expect(other.send).not.toHaveBeenCalled();

    m.sendToToken('jti-1', PING);
    expect(tabA.send).toHaveBeenCalledTimes(2);
    expect(tabB.send).toHaveBeenCalledTimes(2);

    m.broadcast(PING);
    expect(tabA.send).toHaveBeenCalledTimes(3);
    expect(tabB.send).toHaveBeenCalledTimes(3);
    expect(other.send).toHaveBeenCalledTimes(1);

    const snap = m.getWsSnapshot();
    expect(snap.currentConnections).toBe(3);
    expect(snap.currentUsers).toBe(2);
    expect(new Set(snap.connections.map((c) => c.connId)).size).toBe(3);
  });

  it('关闭其中一个标签页不影响另一条连接，也不会把用户标为离线', () => {
    const tabA = fakeWs();
    const tabB = fakeWs();
    m.registerConnection(1, 'jti-1', tabA.ws);
    m.registerConnection(1, 'jti-1', tabB.ws);

    m.removeConnection(tabA.ws);
    expect(m.isUserOnline(1)).toBe(true);
    m.sendToUser(1, PING);
    expect(tabB.send).toHaveBeenCalledTimes(1);
    expect(tabA.send).not.toHaveBeenCalled();

    m.removeConnection(tabB.ws);
    expect(m.isUserOnline(1)).toBe(false);
    const snap = m.getWsSnapshot();
    expect(snap.totalConnects).toBe(2);
    expect(snap.totalDisconnects).toBe(2);
    expect(snap.currentConnections).toBe(0);
  });

  it('断网重连：新旧连接并存期间旧 socket 迟到的 close 不影响新连接', () => {
    const stale = fakeWs();
    const fresh = fakeWs();
    m.registerConnection(1, 'jti-1', stale.ws);
    m.registerConnection(1, 'jti-1', fresh.ws);

    m.removeConnection(stale.ws);
    expect(m.isUserOnline(1)).toBe(true);
    m.sendToUser(1, PING);
    expect(fresh.send).toHaveBeenCalledTimes(1);
    expect(stale.send).not.toHaveBeenCalled();
  });

  it('closeTokenConnection 关闭该 token 全部连接，其后 socket 自身的 close 事件是幂等的', () => {
    const tabA = fakeWs();
    const tabB = fakeWs();
    const otherSession = fakeWs();
    m.registerConnection(1, 'jti-1', tabA.ws);
    m.registerConnection(1, 'jti-1', tabB.ws);
    m.registerConnection(1, 'jti-2', otherSession.ws);

    m.closeTokenConnection('jti-1', 'force-logout');
    expect(tabA.close).toHaveBeenCalledWith(1000, 'force-logout');
    expect(tabB.close).toHaveBeenCalledWith(1000, 'force-logout');
    expect(otherSession.close).not.toHaveBeenCalled();
    // 另一登录会话仍在线
    expect(m.isUserOnline(1)).toBe(true);

    m.removeConnection(tabA.ws);
    m.removeConnection(tabB.ws);
    const snap = m.getWsSnapshot();
    expect(snap.currentConnections).toBe(1);
    expect(snap.totalDisconnects).toBe(2);
    expect(snap.recentDisconnects.map((d) => d.reason)).toEqual(['force-logout', 'force-logout']);
  });

  it('closeUserConnections 关闭用户全部会话的全部连接', () => {
    const a = fakeWs();
    const b = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws);
    m.registerConnection(1, 'jti-2', b.ws);
    m.closeUserConnections(1, 'disabled');
    expect(a.close).toHaveBeenCalledWith(1000, 'disabled');
    expect(b.close).toHaveBeenCalledWith(1000, 'disabled');
    expect(m.isUserOnline(1)).toBe(false);
    expect(m.getWsSnapshot().currentConnections).toBe(0);
  });
});

describe('连接元数据与最近消息画像', () => {
  it('心跳洪流不会挤出业务窗口或覆盖最近业务画像，全帧计数与保活仍更新', () => {
    vi.setSystemTime(1000);
    const a = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws);
    for (let i = 0; i < 200; i += 1) m.sendToUser(1, PING);
    const before = m.getWsSnapshot().connections[0];
    for (let i = 0; i < 300; i += 1) {
      vi.setSystemTime(2000 + i);
      m.incWsRecv(a.ws, JSON.stringify({ type: 'ping' }), true);
      m.sendWsControl(a.ws, { type: 'pong' });
    }
    const snap = m.getWsSnapshot();
    expect(snap.messages).toHaveLength(200);
    expect(snap.messages.every((message) => message.type === PING.type)).toBe(true);
    expect(snap.controlMessages).toHaveLength(100);
    expect(snap.exceptionMessages).toEqual([]);
    expect(snap.connections[0]).toMatchObject({
      lastMessageType: before.lastMessageType,
      lastMessageAt: before.lastMessageAt,
      lastDirection: before.lastDirection,
      lastActivityAt: 2299,
      sent: 500,
      recv: 300,
    });
    expect(snap).toMatchObject({ totalSent: 500, totalRecv: 300 });
    expect(snap.heartbeats).toEqual([
      {
        nodeId: before.nodeId,
        connId: before.connId,
        userId: 1,
        pingCount: 300,
        pongCount: 300,
        failedCount: 0,
        lastPingAt: 2299,
        lastPongAt: 2299,
        lastFailureAt: null,
      },
    ]);
    expect(snap.messages[0]).not.toHaveProperty('payload');
  });

  it('失败心跳独立保留，不被成功业务或心跳洪流挤出；断开释放心跳摘要', () => {
    const a = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws);
    a.send.mockImplementationOnce(() => {
      throw new Error('closed transport');
    });
    m.sendWsControl(a.ws, { type: 'pong' });
    const failure = m.getWsSnapshot().exceptionMessages[0];
    expect(failure).toMatchObject({ type: 'pong', success: false, userId: 1 });
    for (let i = 0; i < 250; i += 1) {
      m.sendToUser(1, PING);
      m.incWsRecv(a.ws, JSON.stringify({ type: 'ping' }), true);
      m.sendWsControl(a.ws, { type: 'pong' });
    }
    const snap = m.getWsSnapshot();
    expect(snap.exceptionMessages).toEqual([failure]);
    expect(snap.controlMessages.some((message) => message.id === failure.id)).toBe(false);
    expect(snap.heartbeats[0]).toMatchObject({ pongCount: 250, failedCount: 1, lastFailureAt: failure.at });
    m.removeConnection(a.ws, 'transport-failed');
    expect(m.getWsSnapshot().heartbeats).toEqual([]);
    expect(m.getWsSnapshot().exceptionMessages).toEqual([failure]);
    expect(m.getWsSnapshot().recentDisconnects[0].reason).toBe('transport-failed');
  });

  it('关闭状态与send抛错如实记录失败，仅实际写出增加sent；入站拒绝仍增加recv', () => {
    const a = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws);
    m.sendToUser(1, PING);
    a.send.mockImplementationOnce(() => {
      throw new Error('send failed');
    });
    m.sendToUser(1, PING);
    Object.defineProperty(a.ws, 'readyState', { value: 3 });
    m.sendWsControl(a.ws, { type: 'pong' });
    m.incWsRecv(a.ws, JSON.stringify({ type: 'ping' }), false);
    m.incWsRecv(a.ws, '{}', false);
    m.incWsRecv(a.ws, 'broken-json', false);
    const snap = m.getWsSnapshot();
    expect(a.send).toHaveBeenCalledTimes(2);
    expect(snap).toMatchObject({
      totalSent: 1,
      totalRecv: 3,
      totalSentBytes: Buffer.byteLength(JSON.stringify(PING), 'utf8'),
      totalRecvBytes:
        Buffer.byteLength(JSON.stringify({ type: 'ping' }), 'utf8') +
        Buffer.byteLength('{}', 'utf8') +
        Buffer.byteLength('broken-json', 'utf8'),
      totalWriteFailures: 2,
      totalParseFailures: 3,
      totalHeartbeatFailures: 2,
    });
    expect(snap.messages.map((message) => [message.type, message.success])).toEqual([
      ['invalid', false],
      ['unknown', false],
      [PING.type, false],
      [PING.type, true],
    ]);
    expect(snap.exceptionMessages).toHaveLength(5);
    expect(snap.heartbeats[0]).toMatchObject({ pingCount: 1, pongCount: 0, failedCount: 2 });
    for (let i = 0; i < 125; i += 1) m.incWsRecv(a.ws, 'invalid', false);
    expect(m.getWsSnapshot().exceptionMessages).toHaveLength(100);
  });

  it('握手期采集的 IP / UA 进入快照；收发更新最近消息画像', () => {
    const a = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws, { ip: '203.0.113.7', userAgent: 'test-ua' });

    let snap = m.getWsSnapshot();
    expect(snap.connections).toHaveLength(1);
    expect(snap.connections[0]).toMatchObject({
      ip: '203.0.113.7',
      userAgent: 'test-ua',
      lastMessageType: null,
      lastMessageAt: null,
      lastDirection: null,
    });

    m.incWsRecv(a.ws, JSON.stringify({ type: 'chat:typing' }));
    m.sendToUser(1, PING);
    snap = m.getWsSnapshot();
    expect(snap.connections[0]).toMatchObject({ lastMessageType: 'announcement:read-all', lastDirection: 'outbound' });
    expect(snap.connections[0].lastMessageAt).toEqual(expect.any(Number));
  });

  it('不传元数据时 IP / UA 为 null；断开记录保留来源', () => {
    const a = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws);
    expect(m.getWsSnapshot().connections[0]).toMatchObject({ ip: null, userAgent: null });

    m.removeConnection(a.ws, 'close');
    const [d] = m.getWsSnapshot().recentDisconnects;
    expect(d).toMatchObject({ reason: 'close', ip: null, userAgent: null });
  });

  it('超长 UA 截断到 512 字符，避免连接表内存膨胀', () => {
    const a = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws, { ip: '198.51.100.3', userAgent: `x${'y'.repeat(600)}` });
    expect(m.getWsSnapshot().connections[0].userAgent).toHaveLength(512);
  });
});

describe('租户作用域广播', () => {
  it('broadcastToTenant 只投递匹配租户作用域，跨租户与平台连接均收不到', async () => {
    const tenantA = fakeWs();
    const tenantB = fakeWs();
    const platform = fakeWs();
    m.registerConnection(1, 'ta', tenantA.ws, { tenantScopeId: 1 });
    m.registerConnection(2, 'tb', tenantB.ws, { tenantScopeId: 2 });
    m.registerConnection(3, 'tp', platform.ws, { tenantScopeId: null, platformScope: true });

    m.broadcastToTenant(1, PING);
    expect(tenantA.send).toHaveBeenCalledTimes(1);
    expect(tenantB.send).not.toHaveBeenCalled();
    expect(platform.send).not.toHaveBeenCalled();

    const redis = (await import('./redis')).default as unknown as { publish: ReturnType<typeof vi.fn> };
    const published = JSON.parse(redis.publish.mock.calls.at(-1)?.[1] as string);
    expect(published).toMatchObject({ kind: 'tenantBroadcast', tenantId: 1, message: PING });

    // 跨进程信封同样只投递匹配租户作用域的本地连接
    const { dispatchWsFanout } = await import('./ws-fanout');
    tenantA.send.mockClear();
    tenantB.send.mockClear();
    platform.send.mockClear();
    await dispatchWsFanout(
      JSON.stringify({ v: 1, from: 'other:2', kind: 'tenantBroadcast', tenantId: 2, message: PING }),
    );
    expect(tenantB.send).toHaveBeenCalledTimes(1);
    expect(tenantA.send).not.toHaveBeenCalled();
    expect(platform.send).not.toHaveBeenCalled();
  });

  it('platformBroadcast 只投递平台账号连接，不泄漏给租户连接', async () => {
    const tenant = fakeWs();
    const platform = fakeWs();
    m.registerConnection(1, 'tenant', tenant.ws, { tenantScopeId: 7 });
    m.registerConnection(2, 'platform', platform.ws, { tenantScopeId: null, platformScope: true });
    const { dispatchWsFanout } = await import('./ws-fanout');

    await dispatchWsFanout(JSON.stringify({ v: 1, from: 'other:2', kind: 'platformBroadcast', message: PING }));
    expect(platform.send).toHaveBeenCalledTimes(1);
    expect(tenant.send).not.toHaveBeenCalled();
  });

  it('连接断开后从租户索引移除，后续租户广播不再尝试投递', () => {
    const tenant = fakeWs();
    m.registerConnection(1, 't1', tenant.ws, { tenantScopeId: 9 });
    m.removeConnection(tenant.ws);
    tenant.send.mockClear();

    m.broadcastToTenant(9, PING);
    expect(tenant.send).not.toHaveBeenCalled();
  });
});

describe('scheduleBroadcast', () => {
  it('延后到下一个 I/O tick 才推送给全部连接', () => {
    const a = fakeWs();
    const b = fakeWs();
    m.registerConnection(1, 'ta', a.ws);
    m.registerConnection(2, 'tb', b.ws);

    m.scheduleBroadcast(PING);
    expect(a.send).not.toHaveBeenCalled();

    vi.advanceTimersByTime(0);
    expect(framesOf(a.send, PING.type)).toHaveLength(1);
    expect(framesOf(b.send, PING.type)).toHaveLength(1);
  });
});

describe('跨进程 fan-out', () => {
  type PublishedEnvelope = { v: number; from: string; kind: string } & Record<string, unknown>;

  async function publishedEnvelopes(): Promise<PublishedEnvelope[]> {
    const redis = (await import('./redis')).default as unknown as { publish: ReturnType<typeof vi.fn> };
    return redis.publish.mock.calls.map(([, raw]) => JSON.parse(raw as string) as PublishedEnvelope);
  }

  it('远端偏好策略变更先失效本进程设置副本，再通知浏览器重拉', async () => {
    const { dispatchWsFanout } = await import('./ws-fanout');
    const order: string[] = [];
    const off = m.onBroadcastMessage((message) => {
      if (message.type === 'preferences:policy-updated') order.push('invalidate:ui');
    });
    const client = fakeWs();
    client.send.mockImplementation(() => {
      order.push('send');
    });
    m.registerConnection(7, 'preferences-session', client.ws);

    await dispatchWsFanout(
      JSON.stringify({
        v: 1,
        from: 'another-api-process',
        kind: 'broadcast',
        message: { type: 'preferences:policy-updated', payload: { version: 4 } },
      }),
    );

    expect(order).toEqual(['invalidate:ui', 'send']);
    expect(framesOf(client.send, 'preferences:policy-updated')).toEqual([{ version: 4 }]);
    expect(await publishedEnvelopes()).toEqual([]);
    off();
  });

  it('每个公开的发送 / 关闭函数都在本地投递之外恰好发布一封信封', async () => {
    const a = fakeWs();
    m.registerConnection(1, 'jti-1', a.ws);

    m.sendToUser(1, PING);
    m.sendToToken('jti-1', PING);
    m.broadcast(PING);
    m.closeTokenConnection('jti-1');
    m.closeUserConnections(1, 'disabled');
    m.scheduleSendToUsers([{ userId: 1 }, { userId: 2 }, { userId: 1 }], PING);
    vi.advanceTimersByTime(0);

    expect(framesOf(a.send, PING.type)).toHaveLength(3);
    const envelopes = await publishedEnvelopes();
    expect(envelopes.map((e) => e.kind)).toEqual(['user', 'token', 'broadcast', 'closeToken', 'closeUser', 'users']);
    expect(envelopes[3]).toMatchObject({ target: 'jti-1', reason: 'force-logout' });
    expect(envelopes[4]).toMatchObject({ target: 1, reason: 'disabled' });
    // 批量成员去重后一封信封
    expect(envelopes[5]).toMatchObject({ targets: [1, 2] });
    expect(new Set(envelopes.map((e) => e.from)).size).toBe(1);
  });

  it('scheduleSendPerUser：每人一份载荷本地投递，跨进程仍只发一封 perUser 信封', async () => {
    const a = fakeWs();
    const b = fakeWs();
    m.registerConnection(1, 'ta', a.ws);
    m.registerConnection(2, 'tb', b.ws);
    const forA = { type: 'in-app-message:read', payload: { id: 11 } } as const;
    const forB = { type: 'in-app-message:read', payload: { id: 22 } } as const;

    m.scheduleSendPerUser([
      { userId: 1, message: forA },
      { userId: 2, message: forB },
      { userId: 3, message: forB },
    ]);
    expect(a.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);

    expect(a.send.mock.calls.map(([raw]) => JSON.parse(raw as string))).toEqual([forA]);
    expect(b.send.mock.calls.map(([raw]) => JSON.parse(raw as string))).toEqual([forB]);
    const envelopes = await publishedEnvelopes();
    expect(envelopes.map((e) => e.kind)).toEqual(['perUser']);
    expect(envelopes[0]).toMatchObject({
      entries: [
        { target: 1, message: forA },
        { target: 2, message: forB },
        { target: 3, message: forB },
      ],
    });
  });

  it('本进程没有连接时 presence 变更仍以本地增量发布给其他进程', async () => {
    const a = fakeWs();
    m.registerConnection(1, 'ta', a.ws);
    m.removeConnection(a.ws);
    vi.advanceTimersByTime(1_000);
    expect(a.send).not.toHaveBeenCalled();
    const envelopes = await publishedEnvelopes();
    const presence = envelopes.find((e) => e.kind === 'presence');
    expect(presence).toMatchObject({ changes: [{ userId: 1, online: false, lastSeen: expect.any(Number) }] });
  });

  it('两个进程：worker 侧发出的推送经订阅到达 api 侧持有的 socket，api 自己的信封不重复投递', async () => {
    // 进程 A（api）：持有 socket 并订阅
    const fanoutA = await import('./ws-fanout');
    await fanoutA.startWsFanoutSubscriber();
    const socketOnA = fakeWs();
    m.registerConnection(42, 'jti-42', socketOnA.ws);

    // 进程 B（worker）：隔离加载第二份模块图，进程标识不同，没有任何 socket
    vi.resetModules();
    vi.doMock('./process-identity', () => ({
      PROCESS_HOSTNAME: 'worker-host',
      PROCESS_PID: 2,
      PROCESS_ID: 'worker-host:2',
    }));
    const b = await import('./ws-manager');
    vi.doUnmock('./process-identity');

    b.sendToUser(42, PING);
    b.closeUserConnections(42, 'disabled');
    await vi.waitFor(() => expect(socketOnA.close).toHaveBeenCalledWith(1000, 'disabled'));
    expect(framesOf(socketOnA.send, PING.type)).toHaveLength(1);

    // A 自己发出的信封：本地已投递，订阅端按 from 跳过，不会出现第二帧
    const another = fakeWs();
    m.registerConnection(43, 'jti-43', another.ws);
    m.sendToUser(43, PING);
    await vi.waitFor(() => expect(fanoutA.getWsFanoutCounters().published).toBeGreaterThan(0));
    expect(framesOf(another.send, PING.type)).toHaveLength(1);
    await fanoutA.stopWsFanoutSubscriber();
  });
});

describe('跨进程 WS 监控集群合并', () => {
  /** 加载第二份隔离的 ws-manager（模拟另一 api 进程），节点标识不同 */
  async function loadPeer(nodeId: string): Promise<WsManager> {
    vi.resetModules();
    vi.doMock('./process-identity', () => ({ PROCESS_HOSTNAME: nodeId, PROCESS_PID: 1, PROCESS_ID: `${nodeId}:1` }));
    const peer = await import('./ws-manager');
    vi.doUnmock('./process-identity');
    return peer;
  }

  it('集群分别裁剪三类采样并保留各连接心跳，节点前缀避免同毫秒同序号ID冲突', async () => {
    vi.setSystemTime(1000);
    await (await import('./ws-fanout')).startWsFanoutSubscriber();
    const local = fakeWs();
    m.registerConnection(1, 'local', local.ws);
    m.sendToUser(1, PING);
    const firstLocalId = m.getWsSnapshot().messages[0].id;
    const peer = await loadPeer('node-b');
    const remote = fakeWs();
    peer.registerConnection(20, 'remote', remote.ws);
    peer.sendToUser(20, PING);
    expect(peer.getWsSnapshot().messages[0].id).not.toBe(firstLocalId);
    for (let i = 0; i < 130; i += 1) {
      vi.setSystemTime(1100 + i);
      m.sendToUser(1, PING);
      peer.sendToUser(20, PING);
    }
    local.send.mockImplementation(() => {
      throw new Error('failed local pong');
    });
    remote.send.mockImplementation(() => {
      throw new Error('failed remote pong');
    });
    for (let i = 0; i < 80; i += 1) {
      vi.setSystemTime(2000 + i);
      m.incWsRecv(local.ws, JSON.stringify({ type: 'ping' }), true);
      m.sendWsControl(local.ws, { type: 'pong' });
      peer.incWsRecv(remote.ws, JSON.stringify({ type: 'ping' }), true);
      peer.sendWsControl(remote.ws, { type: 'pong' });
    }
    peer.publishWsStatsSnapshot();
    await vi.waitFor(() => expect(m.getWsClusterSnapshot().heartbeats).toHaveLength(2));
    const snap = m.getWsClusterSnapshot();
    expect(snap.messages).toHaveLength(200);
    expect(snap.controlMessages).toHaveLength(100);
    expect(snap.exceptionMessages).toHaveLength(100);
    expect(snap.heartbeats.map((heartbeat) => heartbeat.failedCount)).toEqual([80, 80]);
    const all = [...snap.messages, ...snap.controlMessages, ...snap.exceptionMessages];
    expect(new Set(all.map((message) => message.id)).size).toBeGreaterThan(snap.messages.length);
    const scoped = m.filterWsClusterSnapshot(snap, new Set([20]));
    expect(scoped.messages.every((message) => message.userId === 20)).toBe(true);
    expect(scoped.controlMessages.length).toBeGreaterThan(0);
    expect(scoped.exceptionMessages.length).toBeGreaterThan(0);
    expect(scoped.controlMessages.every((message) => message.userId === 20)).toBe(true);
    expect(scoped.exceptionMessages.every((message) => message.userId === 20)).toBe(true);
    expect(scoped.heartbeats.map((heartbeat) => heartbeat.userId)).toEqual([20]);
    const none = m.filterWsClusterSnapshot(snap, new Set());
    expect(none).toMatchObject({ messages: [], controlMessages: [], exceptionMessages: [], heartbeats: [] });
  });

  it('远端快照合并为集群视图：连接相加、用户去重、计数求和；本进程快照不受影响', async () => {
    await (await import('./ws-fanout')).startWsFanoutSubscriber();
    const local = fakeWs();
    m.registerConnection(1, 'jti-local', local.ws);

    const b = await loadPeer('node-b');
    b.registerConnection(1, 'jti-remote', fakeWs().ws);
    b.registerConnection(2, 'jti-remote-2', fakeWs().ws);
    b.publishWsStatsSnapshot();

    await vi.waitFor(() => {
      expect(m.getWsClusterSnapshot().currentConnections).toBe(3);
    });
    const cluster = m.getWsClusterSnapshot();
    // user 1 在两边都有，去重后为 2 人
    expect(cluster.currentUsers).toBe(2);
    expect(cluster.totalConnects).toBe(3);
    expect(cluster.nodes.map((n) => n.nodeId).sort()).toHaveLength(2);
    // Prometheus 用的本进程快照不受合并影响
    expect(m.getWsSnapshot().currentConnections).toBe(1);
    expect(m.getWsSnapshot().nodes).toHaveLength(1);
  });

  it('远端镜像超 TTL 后被淘汰，集群视图回退为本进程', async () => {
    await (await import('./ws-fanout')).startWsFanoutSubscriber();
    const b = await loadPeer('node-b');
    b.registerConnection(5, 'jti-5', fakeWs().ws);
    b.publishWsStatsSnapshot();
    await vi.waitFor(() => {
      expect(m.getWsClusterSnapshot().currentConnections).toBe(1);
    });

    m.startPresenceSync();
    vi.advanceTimersByTime(120_000);
    expect(m.getWsClusterSnapshot().currentConnections).toBe(0);
    m.stopPresenceSync();
  });

  it('退出时发布空快照，对端立即清零该节点镜像', async () => {
    await (await import('./ws-fanout')).startWsFanoutSubscriber();
    const b = await loadPeer('node-b');
    b.registerConnection(8, 'jti-8', fakeWs().ws);
    b.publishWsStatsSnapshot();
    await vi.waitFor(() => {
      expect(m.getWsClusterSnapshot().currentConnections).toBe(1);
    });

    b.startPresenceSync();
    b.stopPresenceSync();
    await vi.waitFor(() => {
      expect(m.getWsClusterSnapshot().currentConnections).toBe(0);
    });
  });
});

describe('集群快照按可见用户裁剪', () => {
  it('明细只保留可见用户，派生统计重算，累计计数器保持平台级', () => {
    const a = fakeWs();
    const b = fakeWs();
    const c = fakeWs();
    m.registerConnection(1, 't1', a.ws);
    m.registerConnection(2, 't2', b.ws);
    m.registerConnection(3, 't3', c.ws);
    m.incWsRecv(a.ws, JSON.stringify({ type: 'chat:message' }));
    m.incWsRecv(c.ws, JSON.stringify({ type: 'payment:paid' }));

    const full = m.getWsClusterSnapshot();
    expect(full.currentConnections).toBe(3);
    expect(full.topics.map((t) => t.topic).sort()).toEqual(['chat', 'payment']);

    const scoped = m.filterWsClusterSnapshot(full, new Set([1]));
    expect(scoped.connections.map((x) => x.userId)).toEqual([1]);
    expect(scoped.currentConnections).toBe(1);
    expect(scoped.currentUsers).toBe(1);
    expect(scoped.messages.every((x) => x.userId === 1)).toBe(true);
    expect(scoped.topics.map((t) => t.topic)).toEqual(['chat']);
    expect(scoped.nodes.map((n) => n.connections)).toEqual([1]);
    // 累计计数器是进程级计数，没有按用户的历史可回溯 → 保持平台级原值
    expect(scoped.totalConnects).toBe(full.totalConnects);
    expect(scoped.totalDisconnects).toBe(full.totalDisconnects);
    expect(scoped.totalSent).toBe(full.totalSent);
    expect(scoped.totalRecv).toBe(full.totalRecv);
  });

  it('裁剪后的断开明细只保留可见用户，可见集合为空时各项归零', () => {
    const visible = fakeWs();
    const hidden = fakeWs();
    m.registerConnection(9, 't9', visible.ws);
    m.registerConnection(8, 't8', hidden.ws);
    m.removeConnection(visible.ws, 'client-close');
    m.removeConnection(hidden.ws, 'force-logout');

    const full = m.getWsClusterSnapshot();
    expect(full.recentDisconnects).toHaveLength(2);

    const scoped = m.filterWsClusterSnapshot(full, new Set([9]));
    expect(scoped.recentDisconnects.map((d) => d.reason)).toEqual(['client-close']);
    expect(scoped.connections).toEqual([]);

    const none = m.filterWsClusterSnapshot(full, new Set<number>());
    expect(none.connections).toEqual([]);
    expect(none.messages).toEqual([]);
    expect(none.recentDisconnects).toEqual([]);
    expect(none.nodes).toEqual([]);
    expect(none.currentConnections).toBe(0);
    expect(none.currentUsers).toBe(0);
  });

  it('不带用户身份的消息对受限视角一并丢弃（避免采样数混入他租户流量）', () => {
    const ws = fakeWs();
    m.registerConnection(1, 't1', ws.ws);
    // 未登记 socket 的收包：userId 为空
    m.incWsRecv(fakeWs().ws, JSON.stringify({ type: 'chat:message' }));
    m.incWsRecv(fakeWs().ws, JSON.stringify({ type: 'ping' }), false);

    const full = m.getWsClusterSnapshot();
    expect(full.messages.some((x) => x.userId === null)).toBe(true);
    expect(m.filterWsClusterSnapshot(full, new Set([1])).messages).toEqual([]);
    expect(full.controlMessages.some((x) => x.userId === null)).toBe(true);
    expect(full.exceptionMessages.some((x) => x.userId === null)).toBe(true);
    expect(m.filterWsClusterSnapshot(full, new Set([1]))).toMatchObject({ controlMessages: [], exceptionMessages: [] });
  });
});

describe('跨进程 presence 合并视图', () => {
  /** 加载第二份隔离的 ws-manager（模拟另一进程），进程标识不同；可选让它也订阅 fan-out */
  async function loadPeer(nodeId: string, subscribe = true): Promise<WsManager> {
    vi.resetModules();
    vi.doMock('./process-identity', () => ({ PROCESS_HOSTNAME: nodeId, PROCESS_PID: 1, PROCESS_ID: `${nodeId}:1` }));
    const peer = await import('./ws-manager');
    if (subscribe) await (await import('./ws-fanout')).startWsFanoutSubscriber();
    vi.doUnmock('./process-identity');
    return peer;
  }

  it('另一进程上的连接算在线；它下线后本进程拿到带 lastSeen 的离线状态', async () => {
    await (await import('./ws-fanout')).startWsFanoutSubscriber();
    const observer = fakeWs();
    m.registerConnection(1, 'obs', observer.ws);

    const b = await loadPeer('node-b');
    const remoteUser = fakeWs();
    b.registerConnection(7, 'jti-7', remoteUser.ws);
    vi.advanceTimersByTime(1_000); // B 的合并窗口到期 → 发布本地增量

    expect(m.isUserOnline(7)).toBe(true);
    expect(m.getOnlineUserIds()).toEqual(expect.arrayContaining([1, 7]));
    expect(framesOf(observer.send, 'chat:presence').at(-1)).toEqual([{ userId: 7, online: true, lastSeen: null }]);

    b.removeConnection(remoteUser.ws);
    vi.advanceTimersByTime(1_000);
    expect(m.isUserOnline(7)).toBe(false);
    expect(m.getUserPresence(7)).toEqual({
      userId: 7,
      online: false,
      lastSeen: expect.stringMatching(/^\d{4}-\d{2}-\d{2} /),
    });
  });

  it('同一用户在两个进程都在线时，一边断开不会被误报为离线', async () => {
    await (await import('./ws-fanout')).startWsFanoutSubscriber();
    const local = fakeWs();
    m.registerConnection(9, 'jti-a', local.ws);
    vi.advanceTimersByTime(1_000);

    const b = await loadPeer('node-b');
    m.startPresenceSync(); // A 立即发快照，B 据此知道 9 在 A 上
    const remote = fakeWs();
    b.registerConnection(9, 'jti-b', remote.ws);
    vi.advanceTimersByTime(1_000);

    b.removeConnection(remote.ws);
    vi.advanceTimersByTime(1_000);
    expect(m.isUserOnline(9)).toBe(true);
    expect(b.isUserOnline(9)).toBe(true);
    m.stopPresenceSync();
  });

  it('远端进程失联（不再有增量与快照）超过 TTL 后其用户视为离线并保留 lastSeen', async () => {
    await (await import('./ws-fanout')).startWsFanoutSubscriber();
    const b = await loadPeer('node-b', false);
    b.registerConnection(5, 'jti-5', fakeWs().ws);
    vi.advanceTimersByTime(1_000);
    expect(m.isUserOnline(5)).toBe(true);

    m.startPresenceSync(); // 周期任务负责淘汰失联镜像
    vi.advanceTimersByTime(120_000);
    expect(m.isUserOnline(5)).toBe(false);
    expect(m.getUserLastSeen(5)).toEqual(expect.any(Number));
    m.stopPresenceSync();
  });

  it('错过增量的进程可由对方的周期快照自愈；对方有序停机时主动宣告离线', async () => {
    const fanoutA = await import('./ws-fanout'); // 须在加载对端前拿到 A 自己的模块实例（resetModules 会换注册表）
    const b = await loadPeer('node-b', false);
    b.registerConnection(8, 'jti-8', fakeWs().ws);
    vi.advanceTimersByTime(1_000); // 此时 A 尚未订阅，增量丢失
    await fanoutA.startWsFanoutSubscriber();
    expect(m.isUserOnline(8)).toBe(false);

    b.startPresenceSync(); // 立即发一次全量快照
    expect(m.isUserOnline(8)).toBe(true);

    b.stopPresenceSync(); // 宣告本进程用户离线
    expect(m.isUserOnline(8)).toBe(false);
  });
});
