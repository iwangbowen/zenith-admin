/** WS 连接注册与本地/跨进程投递（原 ws-manager.ts）。 */
import { queuePresenceChange } from './presence';
import {
  connections,
  tokenSockets,
  userSockets,
  tenantSockets,
  platformSockets,
  userLastSeen,
  counters,
  nodeId,
  recordWsMessage,
  messageTypeFromWire,
  messageBytes,
  recentDisconnects,
  RECENT_DISCONNECT_MAX,
  trySend,
  addToIndex,
  removeFromIndex,
  nextConnSeq,
} from './state';
import { remoteWsNodes } from './stats';
import { onWsFanout, publishWsFanout } from '../ws-fanout';
import { deferTransactionEffectIfActive } from '../transaction-effects';
import { config } from '../../config';
import { type WsMessage } from '@zenith/shared/platform';
import type { WSContext } from 'hono/ws';

let wsDeferSeq = 0;
const wsDeferKey = (): string => `ws-schedule:${++wsDeferSeq}`;

export interface WsConnectionMeta {
  ip?: string | null;
  userAgent?: string | null;
  /** 有效租户作用域；缺省 null（平台 / 单租户） */
  tenantScopeId?: number | null;
  /** 主体是否平台级账号（JWT tenantId === null）；缺省 false */
  platformScope?: boolean;
}

export function registerConnection(userId: number, tokenId: string, ws: WSContext, meta?: WsConnectionMeta) {
  if (connections.has(ws)) return;
  const now = Date.now();
  connections.set(ws, {
    connId: String(nextConnSeq()),
    nodeId,
    tokenId,
    userId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ? meta.userAgent.slice(0, 512) : null,
    tenantScopeId: meta?.tenantScopeId ?? null,
    platformScope: meta?.platformScope ?? false,
    lastMessageType: null,
    lastMessageAt: null,
    lastDirection: null,
    connectedAt: now,
    lastActivityAt: now,
    sent: 0,
    recv: 0,
    heartbeat: { pingCount: 0, pongCount: 0, failedCount: 0, lastPingAt: null, lastPongAt: null, lastFailureAt: null },
  });
  addToIndex(tokenSockets, tokenId, ws);
  const scopeId = meta?.tenantScopeId ?? null;
  if (scopeId != null) addToIndex(tenantSockets, scopeId, ws);
  if (meta?.platformScope) platformSockets.add(ws);
  const wentOnline = addToIndex(userSockets, userId, ws);
  counters.totalConnects += 1;
  if (wentOnline) {
    userLastSeen.delete(userId);
    queuePresenceChange(userId);
  }
}

/** 移除一条 socket 的登记；未登记 / 已移除的 socket 为空操作（closeTokenConnection 之后 socket 自身的 close 事件） */
export function removeConnection(ws: WSContext, reason = 'close') {
  const meta = connections.get(ws);
  if (!meta) return;
  connections.delete(ws);
  removeFromIndex(tokenSockets, meta.tokenId, ws);
  if (meta.tenantScopeId != null) removeFromIndex(tenantSockets, meta.tenantScopeId, ws);
  if (meta.platformScope) platformSockets.delete(ws);
  const wentOffline = removeFromIndex(userSockets, meta.userId, ws);
  counters.totalDisconnects += 1;
  const now = Date.now();
  recentDisconnects.unshift({
    connId: meta.connId,
    nodeId: meta.nodeId,
    tokenId: meta.tokenId,
    userId: meta.userId,
    ip: meta.ip,
    userAgent: meta.userAgent,
    at: now,
    reason,
    duration: now - meta.connectedAt,
    sent: meta.sent,
    recv: meta.recv,
  });
  if (recentDisconnects.length > RECENT_DISCONNECT_MAX) {
    recentDisconnects.length = RECENT_DISCONNECT_MAX;
  }
  if (wentOffline) {
    userLastSeen.set(meta.userId, now);
    queuePresenceChange(meta.userId);
  }
}

/** Increment recv counter for a socket (called from WS onMessage). */
export function incWsRecv(ws: WSContext, data?: unknown, accepted = true, parseFailure = !accepted) {
  counters.totalRecv += 1;
  const m = connections.get(ws);
  if (m) {
    m.recv += 1;
    m.lastActivityAt = Date.now();
  }
  const type = messageTypeFromWire(data);
  const bytes = messageBytes(data);
  recordWsMessage(
    m,
    'inbound',
    type,
    bytes,
    Boolean(m) && accepted && type !== 'invalid' && type !== 'unknown',
    parseFailure ? 'parse' : null,
  );
}

/** 向单条连接发送任意帧对象（可靠投递重放等控制面帧用；业务帧走 sendToUser 系列） */
export function sendRawToSocket(ws: WSContext, message: unknown): void {
  const data = JSON.stringify(message);
  const meta = connections.get(ws);
  const type = (message as { type?: unknown } | null)?.type;
  recordWsMessage(
    meta,
    'outbound',
    typeof type === 'string' ? type : 'unknown',
    Buffer.byteLength(data, 'utf8'),
    trySend(ws, data),
  );
}

export function sendWsControl(ws: WSContext, message: { type: string }): void {
  const data = JSON.stringify(message);
  const meta = connections.get(ws);
  recordWsMessage(meta, 'outbound', message.type, Buffer.byteLength(data, 'utf8'), trySend(ws, data));
}

export function sendToSockets(sockets: Iterable<WSContext> | undefined, message: WsMessage) {
  if (!sockets) return;
  const data = JSON.stringify(message);
  for (const ws of sockets) {
    const meta = connections.get(ws);
    recordWsMessage(meta, 'outbound', message.type, Buffer.byteLength(data, 'utf8'), trySend(ws, data));
  }
}

// ─── 本地投递（本进程持有的 socket）─────────────────────────────────────
export function deliverToToken(tokenId: string, message: WsMessage) {
  sendToSockets(tokenSockets.get(tokenId), message);
}

export function deliverToUser(userId: number, message: WsMessage) {
  sendToSockets(userSockets.get(userId), message);
}

export const broadcastListeners = new Set<(message: WsMessage) => void>();

/** 在向浏览器投递前应用本进程副作用；本地广播与跨进程广播走同一路径。 */
export function onBroadcastMessage(listener: (message: WsMessage) => void): () => void {
  broadcastListeners.add(listener);
  return () => {
    broadcastListeners.delete(listener);
  };
}

export function deliverBroadcast(message: WsMessage) {
  for (const listener of broadcastListeners) listener(message);
  if (connections.size === 0) return;
  sendToSockets(connections.keys(), message);
}

export function deliverToTenant(tenantId: number, message: WsMessage) {
  sendToSockets(tenantSockets.get(tenantId), message);
}

export function deliverToPlatform(message: WsMessage) {
  if (platformSockets.size === 0) return;
  sendToSockets(platformSockets, message);
}

export function closeSockets(sockets: Set<WSContext> | undefined, reason: string) {
  if (!sockets) return;
  for (const ws of [...sockets]) {
    try {
      ws.close(1000, reason);
    } catch {
      /* ignore */
    }
    removeConnection(ws, reason);
  }
}

onWsFanout('user', (e) => deliverToUser(e.target, e.message));
onWsFanout('users', (e) => {
  for (const userId of e.targets) deliverToUser(userId, e.message);
});
onWsFanout('perUser', (e) => {
  for (const entry of e.entries) deliverToUser(entry.target, entry.message);
});
onWsFanout('token', (e) => deliverToToken(e.target, e.message));
onWsFanout('broadcast', (e) => deliverBroadcast(e.message));
onWsFanout('tenantBroadcast', (e) => deliverToTenant(e.tenantId, e.message));
onWsFanout('platformBroadcast', (e) => deliverToPlatform(e.message));
onWsFanout('closeToken', (e) => closeSockets(tokenSockets.get(e.target), e.reason));
onWsFanout('closeUser', (e) => closeSockets(userSockets.get(e.target), e.reason));
onWsFanout('wsStats', (e) => {
  remoteWsNodes.set(e.from, { stats: e.stats, updatedAt: Date.now() });
});

// ─── 公开发送 / 关闭（本地 + 跨进程）────────────────────────────────────
/** Send a message to every socket of the login session identified by tokenId */
export function sendToToken(tokenId: string, message: WsMessage) {
  deliverToToken(tokenId, message);
  publishWsFanout({ kind: 'token', target: tokenId, message });
}

/** Send a message to all connections of a specific user */
export function sendToUser(userId: number, message: WsMessage) {
  deliverToUser(userId, message);
  publishWsFanout({ kind: 'user', target: userId, message });
}

/** Broadcast a message to all connected sockets（仅限真正全局、无租户数据的事件） */
export function broadcast(message: WsMessage) {
  deliverBroadcast(message);
  publishWsFanout({ kind: 'broadcast', message });
}

/** 广播给指定租户作用域的连接；跨租户连接不会收到该帧 */
export function broadcastToTenant(tenantId: number, message: WsMessage) {
  deliverToTenant(tenantId, message);
  publishWsFanout({ kind: 'tenantBroadcast', tenantId, message });
}

/** 广播给平台级账号连接；多租户模式下不会泄漏到租户账号 */
export function broadcastPlatform(message: WsMessage) {
  if (!config.multiTenantMode) {
    broadcast(message);
    return;
  }
  deliverToPlatform(message);
  publishWsFanout({ kind: 'platformBroadcast', message });
}

/**
 * 按数据归属租户广播：单租户或平台数据走平台广播，具体租户数据只投递该租户作用域连接。
 * 租户业务事件（公告、分析、客服、IoT 等）必须使用本函数而不是全量 broadcast。
 */
export function broadcastScoped(tenantId: number | null | undefined, message: WsMessage) {
  if (!config.multiTenantMode) {
    broadcast(message);
    return;
  }
  if (tenantId == null) {
    broadcastPlatform(message);
    return;
  }
  broadcastToTenant(tenantId, message);
}

/** Close every socket of the login session identified by tokenId */
export function closeTokenConnection(tokenId: string, reason?: string) {
  const why = reason ?? 'force-logout';
  closeSockets(tokenSockets.get(tokenId), why);
  publishWsFanout({ kind: 'closeToken', target: tokenId, reason: why });
}

/** Close all WebSocket connections for a specific user (e.g. account disabled) */
export function closeUserConnections(userId: number, reason?: string) {
  const why = reason ?? 'force-logout';
  closeSockets(userSockets.get(userId), why);
  publishWsFanout({ kind: 'closeUser', target: userId, reason: why });
}

/**
 * Defer WebSocket notifications to a list of users to the next I/O tick,
 * allowing the current HTTP response to flush before WS sends begin.
 * 跨进程只发一封批量信封，而不是每个成员一封。
 */
export function scheduleSendToUsers(members: { userId: number }[], message: WsMessage): void {
  if (members.length === 0) return;
  const run = () => {
    const targets = [...new Set(members.map((m) => m.userId))];
    for (const userId of targets) deliverToUser(userId, message);
    publishWsFanout({ kind: 'users', targets, message });
  };
  if (deferTransactionEffectIfActive(`${wsDeferKey()}:users`, async () => run())) return;
  setImmediate(run);
}

/**
 * 一批推送、每个收件人一份专属载荷（站内信群发：每人的消息 id / 未读数不同）。
 * 与 scheduleSendToUsers 同样延后到下一个 I/O tick，跨进程只发一封信封而不是每人一封。
 */
export function scheduleSendPerUser(entries: Array<{ userId: number; message: WsMessage }>): void {
  if (entries.length === 0) return;
  const run = () => {
    const wire = entries.map((e) => ({ target: e.userId, message: e.message }));
    for (const entry of wire) deliverToUser(entry.target, entry.message);
    publishWsFanout({ kind: 'perUser', entries: wire });
  };
  if (deferTransactionEffectIfActive(`${wsDeferKey()}:per-user`, async () => run())) return;
  setImmediate(run);
}

/** 全量广播的延后版本：先让当前 HTTP 响应落盘，下一个 I/O tick 再推送 */
export function scheduleBroadcast(message: WsMessage): void {
  if (deferTransactionEffectIfActive(`${wsDeferKey()}:broadcast`, async () => broadcast(message))) return;
  setImmediate(() => broadcast(message));
}
