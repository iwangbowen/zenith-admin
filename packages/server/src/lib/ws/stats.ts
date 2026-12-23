/** WS 集群监控快照与聚合（原 ws-manager.ts）。 */
import { REMOTE_PRESENCE_TTL_MS } from './presence';
import {
  connections,
  userSockets,
  counters,
  nodeId,
  recentMessages,
  recentControlMessages,
  recentExceptionMessages,
  type WsMonitorMessage,
  collectHeartbeatSummaries,
  type RecentDisconnect,
  recentDisconnects,
  RECENT_DISCONNECT_MAX,
} from './state';
import { getWsFanoutCounters, publishWsFanout, wsFanoutState, type WsFanoutState } from '../ws-fanout';
import {
  isWsControlMessage,
  WS_BUSINESS_MESSAGE_SAMPLE_LIMIT,
  WS_CONTROL_MESSAGE_SAMPLE_LIMIT,
  WS_EXCEPTION_MESSAGE_SAMPLE_LIMIT,
  type MonitorWsHeartbeat,
} from '@zenith/shared/platform';

// ─── 跨进程监控快照镜像 ────────────────────────────────────────────────
// presence 合并的是在线状态；监控页要看的是连接明细与计数，因此各节点周期
// 发布本地快照（wsStats 信封），本进程按发送方归档成镜像后合并展示。
// 镜像超过 TTL 未刷新（进程崩溃 / 网络分区）即丢弃，回退为本进程视图。
export interface RemoteWsNodeStats {
  stats: WsNodeStats;
  updatedAt: number;
}
export const remoteWsNodes = new Map<string, RemoteWsNodeStats>();

export function liveRemoteWsNodes(): RemoteWsNodeStats[] {
  const cutoff = Date.now() - REMOTE_PRESENCE_TTL_MS;
  return [...remoteWsNodes.values()].filter((node) => node.updatedAt >= cutoff);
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

export function getWsSnapshot() {
  const snapshot: WsConnectionSnapshot[] = [];
  for (const m of connections.values()) {
    snapshot.push({
      connId: m.connId,
      nodeId: m.nodeId,
      tokenId: m.tokenId,
      userId: m.userId,
      ip: m.ip,
      userAgent: m.userAgent,
      lastMessageType: m.lastMessageType,
      lastMessageAt: m.lastMessageAt,
      lastDirection: m.lastDirection,
      connectedAt: m.connectedAt,
      lastActivityAt: m.lastActivityAt,
      sent: m.sent,
      recv: m.recv,
    });
  }
  const { nodes, topics } = buildWsAggregates(snapshot, recentMessages);
  return {
    sampledAt: Date.now(),
    currentConnections: connections.size,
    currentUsers: userSockets.size,
    totalConnects: counters.totalConnects,
    totalDisconnects: counters.totalDisconnects,
    totalSent: counters.totalSent,
    totalRecv: counters.totalRecv,
    totalSentBytes: counters.totalSentBytes,
    totalRecvBytes: counters.totalRecvBytes,
    totalWriteFailures: counters.totalWriteFailures,
    totalParseFailures: counters.totalParseFailures,
    totalHeartbeatFailures: counters.totalHeartbeatFailures,
    messages: [...recentMessages],
    controlMessages: [...recentControlMessages],
    exceptionMessages: [...recentExceptionMessages],
    heartbeats: collectHeartbeatSummaries(),
    nodes,
    topics,
    connections: snapshot,
    recentDisconnects: [...recentDisconnects],
  };
}

/** 由连接明细与消息采样现算节点 / Topic 聚合：本进程快照与集群合并共用同一口径 */
export function buildWsAggregates(
  conns: WsConnectionSnapshot[],
  sampled: WsMonitorMessage[],
): {
  nodes: Array<{ nodeId: string; connections: number; users: number; sent: number; recv: number }>;
  topics: Array<{ topic: string; messages: number; bytes: number }>;
} {
  const topicMap = new Map<string, { messages: number; bytes: number }>();
  for (const message of sampled) {
    if (!message.topic || isWsControlMessage(message)) continue;
    const current = topicMap.get(message.topic) ?? { messages: 0, bytes: 0 };
    current.messages += 1;
    current.bytes += message.bytes;
    topicMap.set(message.topic, current);
  }
  const nodeStats = new Map<string, { connections: number; users: Set<number>; sent: number; recv: number }>();
  for (const m of conns) {
    const current = nodeStats.get(m.nodeId) ?? { connections: 0, users: new Set<number>(), sent: 0, recv: 0 };
    current.connections += 1;
    current.users.add(m.userId);
    current.sent += m.sent;
    current.recv += m.recv;
    nodeStats.set(m.nodeId, current);
  }
  return {
    nodes: [...nodeStats.entries()].map(([id, value]) => ({
      nodeId: id,
      connections: value.connections,
      users: value.users.size,
      sent: value.sent,
      recv: value.recv,
    })),
    topics: [...topicMap.entries()].map(([topic, value]) => ({ topic, ...value })),
  };
}

/**
 * 本进程的 Redis 扇出投递画像：
 * `state` 是本进程到扇出频道的订阅状态，计数是发布 / 投递 / 丢弃的累计值。
 * 跨进程推送是 at-most-once，订阅降级期间的推送**不会补发**，所以 `dropped`
 * 与 `state !== 'subscribed'` 是「跨节点丢消息」在监控页上唯一的可见证据。
 */
export interface WsFanoutNodeStats {
  state: WsFanoutState;
  published: number;
  publishFailed: number;
  delivered: number;
  dropped: number;
}

export function collectWsFanoutStats(): WsFanoutNodeStats {
  const counters = getWsFanoutCounters();
  return {
    state: wsFanoutState(),
    published: counters.published,
    publishFailed: counters.publishFailed,
    delivered: counters.delivered,
    dropped: counters.dropped,
  };
}

/** 跨进程 WS 监控快照的单节点载荷（本进程发布、远端镜像存储的都是它） */
export interface WsNodeStats {
  nodeId: string;
  at: number;
  currentConnections: number;
  currentUsers: number;
  totalConnects: number;
  totalDisconnects: number;
  totalSent: number;
  totalRecv: number;
  totalSentBytes: number;
  totalRecvBytes: number;
  totalWriteFailures: number;
  totalParseFailures: number;
  totalHeartbeatFailures: number;
  fanout: WsFanoutNodeStats;
  connections: WsConnectionSnapshot[];
  recentDisconnects: RecentDisconnect[];
  messages: WsMonitorMessage[];
  controlMessages: WsMonitorMessage[];
  exceptionMessages: WsMonitorMessage[];
  heartbeats: MonitorWsHeartbeat[];
}

export function collectWsNodeStats(): WsNodeStats {
  const snapshot: WsConnectionSnapshot[] = [];
  for (const m of connections.values()) {
    snapshot.push({
      connId: m.connId,
      nodeId: m.nodeId,
      tokenId: m.tokenId,
      userId: m.userId,
      ip: m.ip,
      userAgent: m.userAgent,
      lastMessageType: m.lastMessageType,
      lastMessageAt: m.lastMessageAt,
      lastDirection: m.lastDirection,
      connectedAt: m.connectedAt,
      lastActivityAt: m.lastActivityAt,
      sent: m.sent,
      recv: m.recv,
    });
  }
  return {
    nodeId,
    at: Date.now(),
    currentConnections: connections.size,
    currentUsers: userSockets.size,
    totalConnects: counters.totalConnects,
    totalDisconnects: counters.totalDisconnects,
    totalSent: counters.totalSent,
    totalRecv: counters.totalRecv,
    totalSentBytes: counters.totalSentBytes,
    totalRecvBytes: counters.totalRecvBytes,
    totalWriteFailures: counters.totalWriteFailures,
    totalParseFailures: counters.totalParseFailures,
    totalHeartbeatFailures: counters.totalHeartbeatFailures,
    fanout: collectWsFanoutStats(),
    connections: snapshot,
    recentDisconnects: [...recentDisconnects],
    messages: [...recentMessages],
    controlMessages: [...recentControlMessages],
    exceptionMessages: [...recentExceptionMessages],
    heartbeats: collectHeartbeatSummaries(),
  };
}

export function emptyWsNodeStats(): WsNodeStats {
  return {
    nodeId,
    at: Date.now(),
    currentConnections: 0,
    currentUsers: 0,
    totalConnects: counters.totalConnects,
    totalDisconnects: counters.totalDisconnects,
    totalSent: counters.totalSent,
    totalRecv: counters.totalRecv,
    totalSentBytes: counters.totalSentBytes,
    totalRecvBytes: counters.totalRecvBytes,
    totalWriteFailures: counters.totalWriteFailures,
    totalParseFailures: counters.totalParseFailures,
    totalHeartbeatFailures: counters.totalHeartbeatFailures,
    // 进程退出后的空快照：本节点不再持有连接也不再订阅，扇出计数按 0 上报，
    // 否则其他节点的集群视图会一直保留一个已下线节点的历史计数
    fanout: { state: 'idle', published: 0, publishFailed: 0, delivered: 0, dropped: 0 },
    connections: [],
    recentDisconnects: [],
    messages: [],
    controlMessages: [],
    exceptionMessages: [],
    heartbeats: [],
  };
}

/** 发布本进程 WS 监控快照：presence 同步节拍顺带调用，退出时发空快照主动清零 */
export function publishWsStatsSnapshot(): void {
  publishWsFanout({ kind: 'wsStats', stats: collectWsNodeStats() });
}

/**
 * 集群合并视图：本进程快照 + 存活远端镜像。
 * 计数器按节点求和，在线用户按 userId 去重，明细（连接 / 断开 / 消息）按时间倒序截断
 * （与单进程快照同样的 50 / 200 上限），节点 / Topic 聚合由合并后的明细重算。
 * 单进程部署时退化为与 getWsSnapshot 等价的结果。
 */
export function getWsClusterSnapshot() {
  const local = collectWsNodeStats();
  const remotes = liveRemoteWsNodes().map((entry) => entry.stats);
  const userIds = new Set<number>(local.connections.map((c) => c.userId));
  let totalConnects = local.totalConnects;
  let totalDisconnects = local.totalDisconnects;
  let totalSent = local.totalSent;
  let totalRecv = local.totalRecv;
  let totalSentBytes = local.totalSentBytes;
  let totalRecvBytes = local.totalRecvBytes;
  let totalWriteFailures = local.totalWriteFailures;
  let totalParseFailures = local.totalParseFailures;
  let totalHeartbeatFailures = local.totalHeartbeatFailures;
  const fanoutNodes = [
    { nodeId: local.nodeId, ...local.fanout },
    ...remotes.map((remote) => ({ nodeId: remote.nodeId, ...remote.fanout })),
  ];
  const connections = [...local.connections];
  const disconnects = [...local.recentDisconnects];
  const sampled = [...local.messages];
  const controlMessages = [...local.controlMessages];
  const exceptionMessages = [...local.exceptionMessages];
  const heartbeats = [...local.heartbeats];
  for (const remote of remotes) {
    totalConnects += remote.totalConnects;
    totalDisconnects += remote.totalDisconnects;
    totalSent += remote.totalSent;
    totalRecv += remote.totalRecv;
    totalSentBytes += remote.totalSentBytes;
    totalRecvBytes += remote.totalRecvBytes;
    totalWriteFailures += remote.totalWriteFailures;
    totalParseFailures += remote.totalParseFailures;
    totalHeartbeatFailures += remote.totalHeartbeatFailures;
    for (const c of remote.connections) {
      connections.push(c);
      userIds.add(c.userId);
    }
    disconnects.push(...remote.recentDisconnects);
    sampled.push(...remote.messages);
    controlMessages.push(...remote.controlMessages);
    exceptionMessages.push(...remote.exceptionMessages);
    heartbeats.push(...remote.heartbeats);
  }
  disconnects.sort((a, b) => b.at - a.at);
  if (disconnects.length > RECENT_DISCONNECT_MAX) disconnects.length = RECENT_DISCONNECT_MAX;
  sampled.sort((a, b) => b.at - a.at);
  if (sampled.length > WS_BUSINESS_MESSAGE_SAMPLE_LIMIT) sampled.length = WS_BUSINESS_MESSAGE_SAMPLE_LIMIT;
  controlMessages.sort((a, b) => b.at - a.at);
  if (controlMessages.length > WS_CONTROL_MESSAGE_SAMPLE_LIMIT)
    controlMessages.length = WS_CONTROL_MESSAGE_SAMPLE_LIMIT;
  exceptionMessages.sort((a, b) => b.at - a.at);
  if (exceptionMessages.length > WS_EXCEPTION_MESSAGE_SAMPLE_LIMIT)
    exceptionMessages.length = WS_EXCEPTION_MESSAGE_SAMPLE_LIMIT;
  const { nodes, topics } = buildWsAggregates(connections, sampled);
  return {
    sampledAt: Math.max(local.at, ...remotes.map((remote) => remote.at)),
    currentConnections: connections.length,
    currentUsers: userIds.size,
    totalConnects,
    totalDisconnects,
    totalSent,
    totalRecv,
    totalSentBytes,
    totalRecvBytes,
    totalWriteFailures,
    totalParseFailures,
    totalHeartbeatFailures,
    fanout: {
      published: fanoutNodes.reduce((total, node) => total + node.published, 0),
      publishFailed: fanoutNodes.reduce((total, node) => total + node.publishFailed, 0),
      delivered: fanoutNodes.reduce((total, node) => total + node.delivered, 0),
      dropped: fanoutNodes.reduce((total, node) => total + node.dropped, 0),
      subscribedNodes: fanoutNodes.filter((node) => node.state === 'subscribed').length,
      degradedNodes: fanoutNodes.filter((node) => node.state === 'degraded').length,
      nodes: fanoutNodes,
    },
    messages: sampled,
    controlMessages,
    exceptionMessages,
    heartbeats,
    nodes,
    topics,
    connections,
    recentDisconnects: disconnects,
  };
}

/**
 * 按可见用户裁剪集群快照（租户可见范围，见 monitor.service 的 resolveVisibleWsUserIds）。
 *
 * 连接 / 断开 / 消息明细只保留可见用户，派生项（当前连接数、在线用户数、节点与 Topic 聚合）
 * 由裁剪后的明细重算，保证明细列表与统计卡片同口径；不带用户身份的消息（`userId` 为空，
 * 实际只有 ping / pong 之类控制帧）对受限视角一并丢弃，避免「采样消息数」混入他租户流量。
 *
 * 累计计数器（totalConnects / totalDisconnects / totalSent / totalRecv）是进程级计数，
 * 没有按用户的历史可回溯，保持平台级原值 —— 契约上已标注该口径。
 * 裁剪结果必然是原子集，无需再套 50 / 200 上限。
 */
export function filterWsClusterSnapshot(
  snap: ReturnType<typeof getWsClusterSnapshot>,
  visibleUserIds: ReadonlySet<number>,
): ReturnType<typeof getWsClusterSnapshot> {
  const connections = snap.connections.filter((c) => visibleUserIds.has(c.userId));
  const messages = snap.messages.filter((m) => m.userId !== null && visibleUserIds.has(m.userId));
  const controlMessages = snap.controlMessages.filter((m) => m.userId !== null && visibleUserIds.has(m.userId));
  const exceptionMessages = snap.exceptionMessages.filter((m) => m.userId !== null && visibleUserIds.has(m.userId));
  const heartbeats = snap.heartbeats.filter((heartbeat) => visibleUserIds.has(heartbeat.userId));
  const recentDisconnects = snap.recentDisconnects.filter((d) => visibleUserIds.has(d.userId));
  const { nodes, topics } = buildWsAggregates(connections, messages);
  return {
    sampledAt: snap.sampledAt,
    currentConnections: connections.length,
    currentUsers: new Set(connections.map((c) => c.userId)).size,
    totalConnects: snap.totalConnects,
    totalDisconnects: snap.totalDisconnects,
    totalSent: snap.totalSent,
    totalRecv: snap.totalRecv,
    totalSentBytes: snap.totalSentBytes,
    totalRecvBytes: snap.totalRecvBytes,
    totalWriteFailures: snap.totalWriteFailures,
    totalParseFailures: snap.totalParseFailures,
    totalHeartbeatFailures: snap.totalHeartbeatFailures,
    // 扇出投递是平台级进程指标，没有按用户的历史可回溯，与累计计数器同样不随可见范围裁剪
    fanout: snap.fanout,
    messages,
    controlMessages,
    exceptionMessages,
    heartbeats,
    nodes,
    topics,
    connections,
    recentDisconnects,
  };
}
