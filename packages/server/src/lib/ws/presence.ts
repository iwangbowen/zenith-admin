/** WS 在线状态 presence 同步（原 ws-manager.ts）。 */
import { deliverBroadcast } from './connection';
import { formatDateTime } from '../datetime';
import { userSockets, userLastSeen } from './state';
import { remoteWsNodes, emptyWsNodeStats, publishWsStatsSnapshot } from './stats';
import { onWsFanout, publishWsFanout } from '../ws-fanout';
import { ChatPresence } from '@zenith/shared/chat';

// ─── 在线状态（presence）─────────────────────────────────────────────────
// 在线 = 在**任一**进程上有活跃连接。本进程只知道自己的连接表，其他进程的持有情况经 fan-out 以
// 「本地增量 + 周期全量快照」同步过来，按发送方节点归档成镜像；镜像超过 TTL 未刷新（进程崩溃 / 网络分区）
// 即视为该节点全部离线。对外的 isUserOnline / getUserPresence 返回合并视图，调用方不感知多进程。

/** presence 变更合并窗口（ms）：窗口内的上下线折叠为一条批量广播，重连风暴下从 O(N²) 条消息降为 O(N) */
export const PRESENCE_FLUSH_DELAY_MS = 1_000;
/** 远端节点快照的有效期：超过即认为该节点已消失（快照周期的 3 倍，容忍两次丢包） */
export const REMOTE_PRESENCE_TTL_MS = 90_000;
export const PRESENCE_SNAPSHOT_INTERVAL_MS = 30_000;
export const pendingPresenceUserIds = new Set<number>();
export let presenceFlushTimer: ReturnType<typeof setTimeout> | null = null;
export let presenceSnapshotTimer: ReturnType<typeof setInterval> | null = null;

export interface RemoteNodePresence {
  online: Set<number>;
  lastSeen: Map<number, number>;
  updatedAt: number;
}
export const remoteNodes = new Map<string, RemoteNodePresence>();

export function liveRemoteNodes(): RemoteNodePresence[] {
  const cutoff = Date.now() - REMOTE_PRESENCE_TTL_MS;
  return [...remoteNodes.values()].filter((node) => node.updatedAt >= cutoff);
}

export function remoteNode(nodeId: string): RemoteNodePresence {
  let node = remoteNodes.get(nodeId);
  if (!node) {
    node = { online: new Set(), lastSeen: new Map(), updatedAt: 0 };
    remoteNodes.set(nodeId, node);
  }
  node.updatedAt = Date.now();
  return node;
}

/** 用户是否在线（本进程或任一存活的远端进程上至少有一个活跃连接） */
export function isUserOnline(userId: number): boolean {
  if (userSockets.has(userId)) return true;
  return liveRemoteNodes().some((node) => node.online.has(userId));
}

/** 当前所有在线用户 ID（集群合并视图） */
export function getOnlineUserIds(): number[] {
  const ids = new Set(userSockets.keys());
  for (const node of liveRemoteNodes()) for (const id of node.online) ids.add(id);
  return [...ids];
}

/** 用户最近在线时间（ms 时间戳，取各进程中最近的一次）；在线或无记录时返回 null */
export function getUserLastSeen(userId: number): number | null {
  if (isUserOnline(userId)) return null;
  let latest = userLastSeen.get(userId) ?? null;
  for (const node of liveRemoteNodes()) {
    const seen = node.lastSeen.get(userId);
    if (seen !== undefined && (latest === null || seen > latest)) latest = seen;
  }
  return latest;
}

/** 单个用户的在线状态快照（WS 推送与 GET /api/chat/presence 同一口径） */
export function getUserPresence(userId: number): ChatPresence {
  const lastSeenMs = getUserLastSeen(userId);
  return {
    userId,
    online: isUserOnline(userId),
    lastSeen: lastSeenMs === null ? null : formatDateTime(new Date(lastSeenMs)),
  };
}

/** 上下线变更进入合并窗口；到期按 flush 时刻的真实连接状态一次性广播 */
export function queuePresenceChange(userId: number): void {
  pendingPresenceUserIds.add(userId);
  if (presenceFlushTimer) return;
  presenceFlushTimer = setTimeout(flushPresenceChanges, PRESENCE_FLUSH_DELAY_MS);
}

export function flushPresenceChanges(): void {
  presenceFlushTimer = null;
  if (pendingPresenceUserIds.size === 0) return;
  const userIds = [...pendingPresenceUserIds];
  pendingPresenceUserIds.clear();
  // 本地客户端收合并视图；其他进程收的是本进程的**本地**增量（它们各自合并后再推给自己的客户端）
  deliverBroadcast({ type: 'chat:presence', payload: userIds.map(getUserPresence) });
  publishWsFanout({
    kind: 'presence',
    changes: userIds.map((userId) => ({
      userId,
      online: userSockets.has(userId),
      lastSeen: userSockets.has(userId) ? null : (userLastSeen.get(userId) ?? null),
    })),
  });
}

/** 收到远端节点的本地增量：更新该节点镜像，再把本进程的合并视图推给本地客户端 */
onWsFanout('presence', (e) => {
  const node = remoteNode(e.from);
  for (const change of e.changes) {
    if (change.online) {
      node.online.add(change.userId);
      node.lastSeen.delete(change.userId);
    } else {
      node.online.delete(change.userId);
      if (change.lastSeen !== null) node.lastSeen.set(change.userId, change.lastSeen);
    }
  }
  deliverBroadcast({ type: 'chat:presence', payload: e.changes.map((change) => getUserPresence(change.userId)) });
});

/** 收到远端节点的全量快照：整体替换镜像；快照与旧镜像的差集用户推合并视图给本地客户端 */
onWsFanout('presenceSnapshot', (e) => {
  const previous = remoteNodes.get(e.from);
  const node = remoteNode(e.from);
  const nextOnline = new Set(e.online);
  const changed = new Set<number>();
  for (const id of nextOnline) if (!previous?.online.has(id)) changed.add(id);
  if (previous) for (const id of previous.online) if (!nextOnline.has(id)) changed.add(id);
  node.online = nextOnline;
  node.lastSeen = new Map(e.lastSeen);
  if (changed.size > 0) {
    deliverBroadcast({ type: 'chat:presence', payload: [...changed].map(getUserPresence) });
  }
});

export function publishPresenceSnapshot(): void {
  publishWsFanout({
    kind: 'presenceSnapshot',
    online: [...userSockets.keys()],
    lastSeen: [...userLastSeen.entries()],
  });
}

/** 淘汰长期未刷新的远端镜像：该进程上的用户此刻已不可达，其最后心跳时刻并入本地 lastSeen 供展示 */
export function pruneRemotePresence(): void {
  const cutoff = Date.now() - REMOTE_PRESENCE_TTL_MS;
  for (const [nodeId, node] of remoteNodes) {
    if (node.updatedAt >= cutoff) continue;
    remoteNodes.delete(nodeId);
    const absorb = (userId: number, seenAt: number) => {
      if (userSockets.has(userId)) return;
      userLastSeen.set(userId, Math.max(userLastSeen.get(userId) ?? 0, seenAt));
    };
    for (const [userId, seenAt] of node.lastSeen) absorb(userId, seenAt);
    for (const userId of node.online) absorb(userId, node.updatedAt);
    if (node.online.size > 0) {
      deliverBroadcast({ type: 'chat:presence', payload: [...node.online].map(getUserPresence) });
    }
  }
  // WS 监控镜像同 TTL 淘汰：失联节点的连接明细不再计入集群视图
  for (const [nodeId, entry] of remoteWsNodes) {
    if (entry.updatedAt >= cutoff) continue;
    remoteWsNodes.delete(nodeId);
  }
}

/**
 * 启动 presence 同步：立即发一次快照（重启后其他进程立刻拿到本进程的持有情况），
 * 之后周期发送并淘汰失联节点的镜像。持有 WS 连接的进程（api 角色）调用。
 */
export function startPresenceSync(): void {
  if (presenceSnapshotTimer) return;
  publishPresenceSnapshot();
  publishWsStatsSnapshot();
  presenceSnapshotTimer = setInterval(() => {
    pruneRemotePresence();
    publishPresenceSnapshot();
    publishWsStatsSnapshot();
  }, PRESENCE_SNAPSHOT_INTERVAL_MS);
  presenceSnapshotTimer.unref?.();
}

export function stopPresenceSync(): void {
  if (!presenceSnapshotTimer) return;
  clearInterval(presenceSnapshotTimer);
  presenceSnapshotTimer = null;
  // 本进程即将退出：主动宣告自己持有的用户已离线，其他进程不必等 TTL 过期
  const now = Date.now();
  publishWsFanout({
    kind: 'presence',
    changes: [...userSockets.keys()].map((userId) => ({ userId, online: false, lastSeen: now })),
  });
  // 监控镜像同样主动清零，避免其他节点的集群视图残留本进程的连接
  publishWsFanout({ kind: 'wsStats', stats: emptyWsNodeStats() });
}

// ─── 监控查询 ──────────────────────────────────────────────────────────
export interface WsConnectionSnapshot {
  connId: string;
  nodeId: string;
  tokenId: string;
  userId: number;
  ip: string | null;
  userAgent: string | null;
  lastMessageType: string | null;
  lastMessageAt: number | null;
  lastDirection: 'inbound' | 'outbound' | null;
  connectedAt: number;
  lastActivityAt: number;
  sent: number;
  recv: number;
}

