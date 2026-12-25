/** WS 连接登记状态与监控采样缓冲（原 ws-manager.ts）。 */
import { PROCESS_ID } from '../process-identity';
import {
  isWsControlMessage,
  isWsMessageException,
  WS_BUSINESS_MESSAGE_SAMPLE_LIMIT,
  WS_CONTROL_MESSAGE_SAMPLE_LIMIT,
  WS_EXCEPTION_MESSAGE_SAMPLE_LIMIT,
  type MonitorWsHeartbeat,
  type MonitorWsMessage,
} from '@zenith/shared/platform';
import type { WSContext } from 'hono/ws';

// ─── 连接登记 ──────────────────────────────────────────────────────────
// 每个 socket 独立登记：同一 access token 在多个标签页各开一条连接、断网后新旧连接短暂并存时互不覆盖。
// 连接表只覆盖本进程；跨进程（多 api 副本、worker 产生的推送）经 ws-fanout 信封到达持有连接的进程，
// 因此下方每个公开的发送 / 关闭函数都是「本地投递 + 发布信封」，信封处理器只做本地那一半。
export interface ConnMeta {
  connId: string;
  nodeId: string;
  tokenId: string;
  userId: number;
  /** 握手期采集：客户端 IP（经可信代理链判定） */
  ip: string | null;
  /** 握手期采集：User-Agent 原文（截断 512 字符），展示侧派生浏览器 / 系统 / 端形态 */
  userAgent: string | null;
  /** 当前连接的有效租户作用域（平台管理员切换租户视角时取 viewingTenantId）；null = 平台视角 */
  tenantScopeId: number | null;
  /** 当前连接的主体是否平台级账号（JWT tenantId === null），用于平台级事件广播 */
  platformScope: boolean;
  /** 最近一条非心跳消息画像；ping / pong 只更新保活与心跳摘要。 */
  lastMessageType: string | null;
  lastMessageAt: number | null;
  lastDirection: 'inbound' | 'outbound' | null;
  connectedAt: number;
  lastActivityAt: number;
  sent: number;
  recv: number;
  heartbeat: Omit<MonitorWsHeartbeat, 'nodeId' | 'connId' | 'userId'>;
}
export const connections = new Map<WSContext, ConnMeta>();
// tokenId（jti）→ 该登录会话的全部 socket：按会话精确推送 / 强制下线
export const tokenSockets = new Map<string, Set<WSContext>>();
// userId → 该用户全部 socket（跨会话、跨标签页）
export const userSockets = new Map<number, Set<WSContext>>();
// tenantScopeId → 该租户作用域的全部 socket（租户级广播不得泄漏到其他租户连接）
export const tenantSockets = new Map<number, Set<WSContext>>();
// 平台级账号（tenantId === null）的 socket；平台级事件不广播给租户账号
export const platformSockets = new Set<WSContext>();
// userId → 最近在线时间戳（ms），仅在用户全部连接断开后记录
export const userLastSeen = new Map<number, number>();
export let connSeq = 0;

/** 分配下一个连接序号（connSeq 的唯一写入口：跨模块禁止直接赋值 import 绑定） */
export function nextConnSeq(): number {
  connSeq += 1;
  return connSeq;
}

// ─── 监控指标 ──────────────────────────────────────────────────────────
export const counters = {
  totalConnects: 0,
  totalDisconnects: 0,
  totalSent: 0,
  totalRecv: 0,
  totalSentBytes: 0,
  totalRecvBytes: 0,
  totalWriteFailures: 0,
  totalParseFailures: 0,
  totalHeartbeatFailures: 0,
};
// 节点标识与 fan-out `from` 同源（hostname:pid），跨进程镜像按发送方归档时口径一致
export const nodeId = PROCESS_ID;
export let messageSeq = 0;
export const recentMessages: WsMonitorMessage[] = [];
export const recentControlMessages: WsMonitorMessage[] = [];
export const recentExceptionMessages: WsMonitorMessage[] = [];

export type WsMonitorMessage = MonitorWsMessage;

export function retainWsSample(buffer: WsMonitorMessage[], message: WsMonitorMessage, limit: number): void {
  buffer.unshift(message);
  if (buffer.length > limit) buffer.length = limit;
}

export function collectHeartbeatSummaries(): MonitorWsHeartbeat[] {
  return [...connections.values()].map((meta) => ({
    nodeId: meta.nodeId,
    connId: meta.connId,
    userId: meta.userId,
    ...meta.heartbeat,
  }));
}

export function messageTopic(type: string): string | null {
  const separator = type.indexOf(':');
  return separator > 0 ? type.slice(0, separator) : type || null;
}

export function recordWsMessage(
  meta: ConnMeta | undefined,
  direction: WsMonitorMessage['direction'],
  type: string,
  bytes: number,
  success: boolean,
  failureKind: 'parse' | 'write' | null = direction === 'inbound' ? 'parse' : 'write',
): void {
  messageSeq += 1;
  const now = Date.now();
  const message: WsMonitorMessage = {
    id: `${nodeId}-${now}-${messageSeq}`,
    at: now,
    direction,
    nodeId: meta?.nodeId ?? nodeId,
    connId: meta?.connId ?? null,
    userId: meta?.userId ?? null,
    type,
    topic: messageTopic(type),
    bytes,
    success,
  };
  const control = isWsControlMessage(message);
  retainWsSample(
    control ? recentControlMessages : recentMessages,
    message,
    control ? WS_CONTROL_MESSAGE_SAMPLE_LIMIT : WS_BUSINESS_MESSAGE_SAMPLE_LIMIT,
  );
  if (isWsMessageException(message))
    retainWsSample(recentExceptionMessages, message, WS_EXCEPTION_MESSAGE_SAMPLE_LIMIT);
  if (meta && !control) {
    meta.lastMessageType = type;
    meta.lastMessageAt = now;
    meta.lastDirection = direction;
  }
  if (direction === 'inbound') counters.totalRecvBytes += bytes;
  else if (success) counters.totalSentBytes += bytes;
  if (!success) {
    if (failureKind === 'parse') counters.totalParseFailures += 1;
    if (failureKind === 'write') counters.totalWriteFailures += 1;
    if (control) counters.totalHeartbeatFailures += 1;
  }
  if (meta && control) {
    if (direction === 'inbound' && type === 'ping') {
      meta.heartbeat.pingCount += 1;
      meta.heartbeat.lastPingAt = now;
    }
    if (direction === 'outbound' && type === 'pong' && success) {
      meta.heartbeat.pongCount += 1;
      meta.heartbeat.lastPongAt = now;
    }
    if (!success) {
      meta.heartbeat.failedCount += 1;
      meta.heartbeat.lastFailureAt = now;
    }
  }
}

export function messageTypeFromWire(data: unknown): string {
  try {
    const raw = typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer).toString('utf8');
    const parsed = JSON.parse(raw) as { type?: unknown };
    return typeof parsed.type === 'string' ? parsed.type : 'unknown';
  } catch {
    return 'invalid';
  }
}

export function messageBytes(data: unknown): number {
  if (typeof data === 'string') return Buffer.byteLength(data, 'utf8');
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

export interface RecentDisconnect {
  connId: string;
  nodeId: string;
  tokenId: string;
  userId: number;
  ip: string | null;
  userAgent: string | null;
  at: number;
  reason: string;
  duration: number;
  sent: number;
  recv: number;
}
export const recentDisconnects: RecentDisconnect[] = [];
export const RECENT_DISCONNECT_MAX = 50;

export function trySend(ws: WSContext, data: string): boolean {
  if (ws.readyState !== 1) return false;
  try {
    ws.send(data);
    counters.totalSent += 1;
    const m = connections.get(ws);
    if (m) {
      m.sent += 1;
      m.lastActivityAt = Date.now();
    }
    return true;
  } catch {
    return false;
  }
}

/** 加入索引，返回该 key 此前是否没有任何 socket */
export function addToIndex<K>(index: Map<K, Set<WSContext>>, key: K, ws: WSContext): boolean {
  let set = index.get(key);
  if (!set) {
    set = new Set();
    index.set(key, set);
  }
  const wasEmpty = set.size === 0;
  set.add(ws);
  return wasEmpty;
}

/** 从索引移除，返回该 key 是否因此不再有任何 socket */
export function removeFromIndex<K>(index: Map<K, Set<WSContext>>, key: K, ws: WSContext): boolean {
  const set = index.get(key);
  if (!set || !set.delete(ws)) return false;
  if (set.size > 0) return false;
  index.delete(key);
  return true;
}
