import { HttpResponse } from 'msw';
import {
  MONITOR_HISTORY_RANGE_CONFIG,
  monitorContract,
  isWsMessageException,
  statWsTopicDirections,
  type MonitorHistory,
  type MonitorHistoryRange,
  type MonitorSnapshot,
  type MonitorTimeseriesPoint,
  type MonitorWsMetrics,
  type MonitorWsMessage,
  type MonitorWsTrend,
  type MonitorWsTrendHistory,
  type MonitorWsTrendPoint,
} from '@zenith/shared/platform';
import { mock } from '@/mocks/utils/contract';
import dayjs from 'dayjs';

const baseStatus: MonitorSnapshot = {
  os: {
    platform: 'linux',
    arch: 'x64',
    hostname: 'zenith-demo',
    release: '5.15.0',
    uptimeSeconds: 86400,
  },
  cpu: {
    model: 'Intel(R) Core(TM) i7-10700K CPU @ 3.80GHz',
    cores: 8,
    speed: 3800,
    loadAvg: [0.42, 0.51, 0.6],
    usage: 12,
    perCore: [
      { index: 0, usage: 18, user: 12, system: 6, idle: 82 },
      { index: 1, usage: 9, user: 5, system: 4, idle: 91 },
      { index: 2, usage: 22, user: 16, system: 6, idle: 78 },
      { index: 3, usage: 7, user: 4, system: 3, idle: 93 },
      { index: 4, usage: 14, user: 10, system: 4, idle: 86 },
      { index: 5, usage: 11, user: 7, system: 4, idle: 89 },
      { index: 6, usage: 19, user: 13, system: 6, idle: 81 },
      { index: 7, usage: 6, user: 3, system: 3, idle: 94 },
    ],
  },
  memory: {
    total: 16 * 1024 * 1024 * 1024,
    used: 6 * 1024 * 1024 * 1024,
    free: 10 * 1024 * 1024 * 1024,
    usagePercent: 38,
    detail: {
      memTotal: 16 * 1024 * 1024 * 1024,
      memFree: 10 * 1024 * 1024 * 1024,
      memAvailable: 12 * 1024 * 1024 * 1024,
      buffers: 256 * 1024 * 1024,
      cached: 3 * 1024 * 1024 * 1024,
      shared: 64 * 1024 * 1024,
      swapTotal: 4 * 1024 * 1024 * 1024,
      swapFree: 4 * 1024 * 1024 * 1024,
      swapCached: 0,
      swapUsagePercent: 0,
      dirty: 12 * 1024 * 1024,
      writeback: 0,
    },
  },
  disk: {
    total: 512 * 1024 * 1024 * 1024,
    used: 128 * 1024 * 1024 * 1024,
    free: 384 * 1024 * 1024 * 1024,
    usagePercent: 25,
    mount: '/',
  },
  disks: [
    {
      filesystem: '/dev/nvme0n1p2',
      mount: '/',
      total: 512 * 1024 * 1024 * 1024,
      used: 128 * 1024 * 1024 * 1024,
      free: 384 * 1024 * 1024 * 1024,
      usagePercent: 25,
    },
    {
      filesystem: '/dev/nvme0n1p1',
      mount: '/boot',
      total: 1024 * 1024 * 1024,
      used: 320 * 1024 * 1024,
      free: 704 * 1024 * 1024,
      usagePercent: 31,
    },
    {
      filesystem: '/dev/sda1',
      mount: '/data',
      total: 2 * 1024 * 1024 * 1024 * 1024,
      used: 1.6 * 1024 * 1024 * 1024 * 1024,
      free: 0.4 * 1024 * 1024 * 1024 * 1024,
      usagePercent: 80,
    },
  ],
  network: [
    {
      name: 'eth0',
      rxBytes: 12_345_678_901,
      txBytes: 3_456_789_012,
      rxBps: 1_240_000,
      txBps: 320_000,
      rxPackets: 12_345_678,
      txPackets: 3_456_789,
      rxErrors: 0,
      txErrors: 0,
    },
    {
      name: 'docker0',
      rxBytes: 84_312_001,
      txBytes: 73_212_000,
      rxBps: 32_000,
      txBps: 28_000,
      rxPackets: 432_100,
      txPackets: 421_000,
      rxErrors: 0,
      txErrors: 0,
    },
  ],
  diskIo: { readBps: 4_700_000, writeBps: 1_800_000 },
  topProcesses: {
    byCpu: [
      { pid: 12345, name: 'node', cpu: 24.5, memPercent: 3.2, memBytes: 512 * 1024 * 1024 },
      { pid: 980, name: 'postgres', cpu: 12.1, memPercent: 2.1, memBytes: 340 * 1024 * 1024 },
      { pid: 651, name: 'redis-server', cpu: 6.4, memPercent: 0.6, memBytes: 96 * 1024 * 1024 },
      { pid: 1502, name: 'chrome', cpu: 4.2, memPercent: 5.4, memBytes: 870 * 1024 * 1024 },
      { pid: 222, name: 'systemd', cpu: 1.1, memPercent: 0.3, memBytes: 48 * 1024 * 1024 },
    ],
    byMemory: [
      { pid: 1502, name: 'chrome', cpu: 4.2, memPercent: 5.4, memBytes: 870 * 1024 * 1024 },
      { pid: 12345, name: 'node', cpu: 24.5, memPercent: 3.2, memBytes: 512 * 1024 * 1024 },
      { pid: 980, name: 'postgres', cpu: 12.1, memPercent: 2.1, memBytes: 340 * 1024 * 1024 },
      { pid: 651, name: 'redis-server', cpu: 6.4, memPercent: 0.6, memBytes: 96 * 1024 * 1024 },
      { pid: 222, name: 'systemd', cpu: 1.1, memPercent: 0.3, memBytes: 48 * 1024 * 1024 },
    ],
  },
  temperature: {
    cpu: 52.4,
    sensors: [
      { label: 'x86_pkg_temp', celsius: 52.4 },
      { label: 'Core 0', celsius: 50.1 },
      { label: 'Core 1', celsius: 49.8 },
      { label: 'acpitz', celsius: 45.0 },
    ],
  },
  node: {
    version: 'v20.0.0',
    pid: 12345,
    uptime: 3600,
    memoryUsage: {
      rss: 64 * 1024 * 1024,
      heapTotal: 48 * 1024 * 1024,
      heapUsed: 32 * 1024 * 1024,
      external: 1 * 1024 * 1024,
      arrayBuffers: 256 * 1024,
    },
    cpuUsagePercent: 4.5,
    eventLoop: { meanMs: 0.42, p50Ms: 0.36, p95Ms: 1.2, p99Ms: 2.4, maxMs: 8.6, stddevMs: 0.5 },
    gc: {
      totalCount: 124,
      totalDurationMs: 86.5,
      byKind: {
        minor: { count: 110, durationMs: 32.4 },
        major: { count: 8, durationMs: 38.6 },
        incremental: { count: 6, durationMs: 15.5 },
      },
    },
    heapSpaces: [
      { name: 'new_space', size: 16 * 1024 * 1024, used: 6 * 1024 * 1024, available: 10 * 1024 * 1024 },
      { name: 'old_space', size: 32 * 1024 * 1024, used: 22 * 1024 * 1024, available: 10 * 1024 * 1024 },
    ],
    resourceUsage: {
      userCPUMicros: 4_200_000,
      systemCPUMicros: 1_100_000,
      maxRssBytes: 70 * 1024 * 1024,
      fsRead: 1024,
      fsWrite: 2048,
      voluntaryContextSwitches: 32_000,
      involuntaryContextSwitches: 1_200,
    },
  },
  http: {
    qps: 8.7,
    currentQps: 12,
    total: 522,
    errors: 4,
    errorRate: 0.77,
    total4xx: 18,
    total5xx: 2,
    p50: 24.3,
    p95: 89.2,
    p99: 154.6,
    max: 421.8,
  },
  database: {
    name: 'zenith_admin',
    size: 8 * 1024 * 1024,
    activeConnections: 3,
    totalConnections: 10,
    tableCount: 12,
    connectionStates: { active: 3, idle: 6, idleInTransaction: 1, other: 0 },
    cacheHit: { blksHit: 88_421, blksRead: 1_023, ratio: 98.86 },
    transactions: { commit: 12_345, rollback: 87, deadlocks: 0, tempBytes: 0 },
    slowQueries: null,
    slowQueriesAvailable: false,
  },
  redis: {
    version: '7.2.4',
    uptimeSeconds: 14_112_000,
    mode: 'standalone',
    port: 6379,
    currentDb: 0,
    connectedClients: 25,
    maxClients: 10_000,
    blockedClients: 0,
    rejectedConnections: 0,
    usedCpuSeconds: 5858.56,
    usedMemory: 20_845_000,
    usedMemoryHuman: '19.88M',
    usedMemoryPeak: 26 * 1024 * 1024,
    usedMemoryRss: 26 * 1024 * 1024,
    memFragmentationRatio: 1.31,
    maxMemory: 0,
    maxMemoryPolicy: 'noeviction',
    totalCommandsProcessed: 1_234_567,
    instantaneousOpsPerSec: 42,
    keyspaceHits: 987_654,
    keyspaceMisses: 12_345,
    keyCount: 41_694,
    networkInputKbps: 0.12,
    networkOutputKbps: 0.08,
    role: 'master',
    rdbLastSaveTime: Math.floor(Date.now() / 1000) - 600,
    rdbLastBgsaveStatus: 'ok',
    rdbLastBgsaveTimeSec: 0,
    rdbChangesSinceLastSave: 12,
    aofEnabled: false,
    aofLastWriteStatus: 'ok',
    aofLastBgrewriteStatus: 'ok',
    aofCurrentSize: 0,
    masterLinkStatus: null,
    commandStats: [
      { command: 'get', calls: 18_420, usec: 12_400, usecPerCall: 0.67, rejectedCalls: 0, failedCalls: 0 },
      { command: 'set', calls: 9_320, usec: 15_200, usecPerCall: 1.63, rejectedCalls: 0, failedCalls: 0 },
      { command: 'hgetall', calls: 6_210, usec: 18_600, usecPerCall: 3, rejectedCalls: 0, failedCalls: 0 },
      { command: 'expire', calls: 4_100, usec: 4_900, usecPerCall: 1.2, rejectedCalls: 0, failedCalls: 0 },
      { command: 'del', calls: 3_200, usec: 5_600, usecPerCall: 1.75, rejectedCalls: 0, failedCalls: 0 },
      { command: 'incr', calls: 2_100, usec: 2_300, usecPerCall: 1.1, rejectedCalls: 0, failedCalls: 0 },
      { command: 'lpush', calls: 1_500, usec: 2_800, usecPerCall: 1.87, rejectedCalls: 0, failedCalls: 0 },
      { command: 'publish', calls: 900, usec: 1_400, usecPerCall: 1.56, rejectedCalls: 0, failedCalls: 0 },
      { command: 'scan', calls: 500, usec: 3_600, usecPerCall: 7.2, rejectedCalls: 0, failedCalls: 0 },
      { command: 'ping', calls: 200, usec: 120, usecPerCall: 0.6, rejectedCalls: 0, failedCalls: 0 },
    ],
    keyspace: [
      { db: 'db0', keys: 41_000, expires: 1_200, avgTtl: 3_600_000 },
      { db: 'db1', keys: 694, expires: 0, avgTtl: 0 },
    ],
    slowLog: [
      { id: 1, timestamp: Math.floor(Date.now() / 1000) - 120, durationMs: 12.5, command: 'HGETALL session:demo' },
    ],
  },
};

function buildSeries(): MonitorTimeseriesPoint[] {
  const now = Date.now();
  const points: MonitorTimeseriesPoint[] = [];
  for (let i = 359; i >= 0; i -= 1) {
    const t = now - i * 10_000;
    const wave = Math.sin(i / 12);
    points.push({
      t,
      cpu: Math.max(0, Math.round(15 + wave * 8 + Math.random() * 5)),
      mem: 38 + Math.round(wave * 2),
      procCpu: Math.max(0, Math.round(4 + wave * 2 + Math.random() * 2)),
      heap: 60 + Math.round(wave * 5),
      loopLagMean: 0.4 + Math.random() * 0.3,
      loopLagP99: 1 + Math.random() * 1.5,
      loopLagMax: 3 + Math.random() * 6,
      qps: Math.max(0, Math.round(8 + wave * 4 + Math.random() * 3)),
      errorRate: Math.max(0, +(Math.random() * 1.2).toFixed(2)),
      netRxBps: Math.max(0, Math.round(1_200_000 + wave * 600_000 + Math.random() * 300_000)),
      netTxBps: Math.max(0, Math.round(320_000 + wave * 160_000 + Math.random() * 80_000)),
      diskReadBps: Math.max(0, Math.round(4_000_000 + wave * 2_000_000 + Math.random() * 1_000_000)),
      diskWriteBps: Math.max(0, Math.round(1_500_000 + wave * 800_000 + Math.random() * 400_000)),
      dbConnections: Math.max(1, Math.round(12 + wave * 4 + Math.random() * 3)),
      redisMemBytes: Math.max(0, Math.round(18_000_000 + wave * 2_500_000 + Math.random() * 1_000_000)),
      redisHitRate: Math.min(100, Math.round((92 + wave * 4 + Math.random() * 3) * 10) / 10),
      redisCpuPercent: Math.max(0, Math.round((0.6 + wave * 0.2 + Math.random() * 0.1) * 10) / 10),
      redisOpsPerSec: Math.max(0, Math.round(40 + wave * 12 + Math.random() * 8)),
      redisNetRxBps: Math.max(0, Math.round(120_000 + wave * 40_000 + Math.random() * 20_000)),
      redisNetTxBps: Math.max(0, Math.round(80_000 + wave * 25_000 + Math.random() * 15_000)),
    });
  }
  return points;
}

function fmtHistoryTime(d: Date): string {
  return dayjs(d).format('YYYY-MM-DD HH:mm:ss');
}

function buildHistory(range: MonitorHistoryRange): MonitorHistory {
  const cfg = MONITOR_HISTORY_RANGE_CONFIG[range];
  const count = Math.floor(cfg.windowSec / cfg.bucketSec);
  const now = Date.now();
  const points: MonitorHistory['points'] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const t = new Date(now - i * cfg.bucketSec * 1000);
    const wave = Math.sin(i / 14);
    const base = {
      cpu: Math.max(0, Math.round((18 + wave * 12 + Math.random() * 6) * 10) / 10),
      memory: Math.max(0, Math.round((40 + wave * 6 + Math.random() * 3) * 10) / 10),
      disk: Math.max(0, Math.round((25 + (i / count) * 8) * 10) / 10),
      swap: 0,
      load1: Math.round((0.5 + Math.abs(wave) * 0.8) * 100) / 100,
      procCpu: Math.max(0, Math.round((5 + wave * 3 + Math.random() * 2) * 10) / 10),
      heap: Math.max(0, Math.round((58 + wave * 6) * 10) / 10),
      loopLag: Math.round((0.5 + Math.random() * 0.5) * 100) / 100,
      qps: Math.round((9 + wave * 5 + Math.random() * 3) * 100) / 100,
      errorRate: Math.round(Math.random() * 1.5 * 10) / 10,
      netRxBps: Math.max(0, Math.round(1_200_000 + wave * 700_000 + Math.random() * 300_000)),
      netTxBps: Math.max(0, Math.round(320_000 + wave * 180_000 + Math.random() * 90_000)),
      diskReadBps: Math.max(0, Math.round(4_000_000 + wave * 2_000_000 + Math.random() * 800_000)),
      diskWriteBps: Math.max(0, Math.round(1_500_000 + wave * 900_000 + Math.random() * 400_000)),
    };
    // 峰值 ≈ 均值 × 1.2~1.6（模拟桶内毛刺）
    const spike = 1.2 + Math.random() * 0.4;
    points.push({
      t: fmtHistoryTime(t),
      ...base,
      cpuMax: Math.min(100, Math.round(base.cpu * spike * 10) / 10),
      memoryMax: Math.min(100, Math.round(base.memory * (1 + Math.random() * 0.1) * 10) / 10),
      diskMax: Math.min(100, Math.round(base.disk * 1.02 * 10) / 10),
      swapMax: 0,
      load1Max: Math.round(base.load1 * spike * 100) / 100,
      procCpuMax: Math.round(base.procCpu * spike * 10) / 10,
      heapMax: Math.min(100, Math.round(base.heap * (1 + Math.random() * 0.15) * 10) / 10),
      loopLagMax: Math.round(base.loopLag * (2 + Math.random() * 2) * 100) / 100,
      qpsMax: Math.round(base.qps * spike * 100) / 100,
      errorRateMax: Math.round(base.errorRate * spike * 10) / 10,
      netRxBpsMax: Math.round(base.netRxBps * spike),
      netTxBpsMax: Math.round(base.netTxBps * spike),
      diskReadBpsMax: Math.round(base.diskReadBps * spike),
      diskWriteBpsMax: Math.round(base.diskWriteBps * spike),
    });
  }
  return { range, bucketSec: cfg.bucketSec, points };
}

function buildWsMetrics(): MonitorWsMetrics {
  const now = Date.now();
  const messages: MonitorWsMessage[] = [
    {
      id: 'm-1',
      at: now - 1200,
      direction: 'outbound',
      nodeId: 'demo-node',
      connId: '101',
      userId: 1,
      type: 'in-app-message:new',
      topic: 'in-app-message',
      bytes: 482,
      success: true,
    },
    {
      id: 'm-2',
      at: now - 2600,
      direction: 'inbound',
      nodeId: 'demo-node',
      connId: '102',
      userId: 1,
      type: 'chat:typing',
      topic: 'chat',
      bytes: 96,
      success: true,
    },
    {
      id: 'm-3',
      at: now - 5400,
      direction: 'outbound',
      nodeId: 'demo-node',
      connId: '103',
      userId: 2,
      type: 'chat:presence',
      topic: 'chat',
      bytes: 72,
      success: false,
    },
  ];
  const controlMessages: MonitorWsMessage[] = [
    {
      id: 'h-1',
      at: now - 500,
      direction: 'outbound',
      nodeId: 'demo-node',
      connId: '101',
      userId: 1,
      type: 'pong',
      topic: null,
      bytes: 15,
      success: true,
    },
    {
      id: 'h-2',
      at: now - 510,
      direction: 'inbound',
      nodeId: 'demo-node',
      connId: '101',
      userId: 1,
      type: 'ping',
      topic: null,
      bytes: 15,
      success: true,
    },
    {
      id: 'h-3',
      at: now - 800,
      direction: 'outbound',
      nodeId: 'demo-node',
      connId: '103',
      userId: 2,
      type: 'pong',
      topic: null,
      bytes: 15,
      success: false,
    },
    {
      id: 'h-4',
      at: now - 810,
      direction: 'inbound',
      nodeId: 'demo-node',
      connId: '103',
      userId: 2,
      type: 'ping',
      topic: null,
      bytes: 15,
      success: true,
    },
  ];
  return {
    currentConnections: 3,
    currentUsers: 2,
    totalConnects: 128,
    totalDisconnects: 125,
    sampledAt: now,
    totalSent: 4521,
    totalRecv: 1023,
    totalSentBytes: 1_942_120,
    totalRecvBytes: 482_640,
    totalWriteFailures: 3,
    totalParseFailures: 5,
    totalHeartbeatFailures: 1,
    messages,
    controlMessages,
    exceptionMessages: [...messages, ...controlMessages].filter(isWsMessageException),
    heartbeats: [
      {
        nodeId: 'demo-node',
        connId: '101',
        userId: 1,
        pingCount: 40,
        pongCount: 40,
        failedCount: 0,
        lastPingAt: now - 510,
        lastPongAt: now - 500,
        lastFailureAt: null,
      },
      {
        nodeId: 'demo-node',
        connId: '102',
        userId: 1,
        pingCount: 10,
        pongCount: 10,
        failedCount: 0,
        lastPingAt: now - 1000,
        lastPongAt: now - 990,
        lastFailureAt: null,
      },
      {
        nodeId: 'demo-node',
        connId: '103',
        userId: 2,
        pingCount: 2,
        pongCount: 1,
        failedCount: 1,
        lastPingAt: now - 810,
        lastPongAt: now - 30_000,
        lastFailureAt: now - 800,
      },
    ],
    nodes: [{ nodeId: 'demo-node', connections: 3, users: 2, sent: 4521, recv: 1023 }],
    // 扇出：演示单节点部署下订阅正常、有一封被丢弃的远端信封
    fanout: {
      published: 386,
      publishFailed: 0,
      delivered: 12,
      dropped: 1,
      subscribedNodes: 1,
      degradedNodes: 0,
      nodes: [
        { nodeId: 'demo-node', state: 'subscribed', published: 386, publishFailed: 0, delivered: 12, dropped: 1 },
      ],
    },
    topics: statWsTopicDirections(messages).map((s) => ({
      topic: s.topic,
      messages: s.inbound + s.outbound,
      bytes: s.bytes,
    })),
    connections: [
      {
        connId: '101',
        nodeId: 'demo-node',
        tokenId: 'a1b2c3d4e5f6',
        userId: 1,
        tenantId: null,
        username: 'admin',
        nickname: '超级管理员',
        ip: '203.0.113.10',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        lastMessageType: 'in-app-message:new',
        lastMessageAt: now - 5_000,
        lastDirection: 'outbound',
        connectedAt: now - 1_200_000,
        lastActivityAt: now - 5_000,
        sent: 42,
        recv: 18,
      },
      {
        connId: '102',
        nodeId: 'demo-node',
        tokenId: 'a1b2c3d4e5f6',
        userId: 1,
        tenantId: null,
        username: 'admin',
        nickname: '超级管理员',
        ip: '203.0.113.10',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        lastMessageType: 'chat:typing',
        lastMessageAt: now - 1_200,
        lastDirection: 'inbound',
        connectedAt: now - 320_000,
        lastActivityAt: now - 1_200,
        sent: 11,
        recv: 3,
      },
      {
        connId: '103',
        nodeId: 'demo-node',
        tokenId: '0123456789ab',
        userId: 2,
        tenantId: 1,
        username: 'demo',
        nickname: '演示账号',
        ip: '198.51.100.23',
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        lastMessageType: 'chat:presence',
        lastMessageAt: now - 800,
        lastDirection: 'outbound',
        connectedAt: now - 60_000,
        lastActivityAt: now - 800,
        sent: 6,
        recv: 2,
      },
    ],
    // 租户分布：平台侧（tenantId 为空）与「示例租户A」各一组
    tenants: [
      { tenantId: null, tenantName: null, connections: 2, users: 1, sent: 53, recv: 21, idle: 0 },
      { tenantId: 1, tenantName: '示例租户A', connections: 1, users: 1, sent: 6, recv: 2, idle: 0 },
    ],
    recentDisconnects: [
      {
        connId: '99',
        nodeId: 'demo-node',
        tokenId: 'aaa11122233',
        userId: 2,
        username: 'demo',
        nickname: '演示账号',
        ip: '198.51.100.23',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
        at: now - 30_000,
        reason: 'client-close',
        duration: 240_000,
        sent: 8,
        recv: 4,
      },
      {
        connId: '87',
        nodeId: 'demo-node',
        tokenId: 'bbb44455566',
        userId: 1,
        username: 'admin',
        nickname: '超级管理员',
        ip: '203.0.113.10',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
        at: now - 600_000,
        reason: 'force-logout',
        duration: 3_600_000,
        sent: 96,
        recv: 31,
      },
    ],
  };
}

/** 趋势演示数据：10 秒/点、1 小时窗口，用平滑波形模拟连接态与吞吐的日间起伏 */
function buildWsTrend(): MonitorWsTrend {
  const now = Date.now();
  const intervalSec = 10;
  const capacity = 360;
  const points: MonitorWsTrendPoint[] = [];
  for (let i = capacity - 1; i >= 0; i -= 1) {
    const phase = (capacity - i) / 18;
    const connections = 6 + Math.round(Math.sin(phase) * 3) + (i % 7 === 0 ? 2 : 0);
    const users = Math.max(1, connections - 2 - (i % 5 === 0 ? 1 : 0));
    points.push({
      t: now - i * intervalSec * 1000,
      connections,
      users,
      idle: i % 11 === 0 ? 2 : i % 6 === 0 ? 1 : 0,
      connects: i % 9 === 0 ? 2 : i % 4 === 0 ? 1 : 0,
      disconnects: i % 13 === 0 ? 2 : i % 5 === 0 ? 1 : 0,
      sent: 20 + Math.round(Math.abs(Math.sin(phase * 1.7)) * 60),
      recv: 6 + Math.round(Math.abs(Math.cos(phase * 1.3)) * 18),
      failed: i % 23 === 0 ? 1 : 0,
    });
  }
  return { intervalSec, capacity, points };
}

/**
 * 落库趋势的演示数据：按范围分桶，瞬时列走波形、增量列按桶宽换算，
 * 与真实实现的聚合口径一致（因而「1 小时」能看出与实时曲线同量级的形状）。
 */
function buildWsTrendHistory(range: MonitorHistoryRange): MonitorWsTrendHistory {
  const cfg = MONITOR_HISTORY_RANGE_CONFIG[range];
  const count = Math.floor(cfg.windowSec / cfg.bucketSec);
  const now = Date.now();
  const points: MonitorWsTrendHistory['points'] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const phase = (count - i) / 18;
    const connections = 6 + Math.round(Math.sin(phase) * 3) + (i % 7 === 0 ? 2 : 0);
    const users = Math.max(1, connections - 2 - (i % 5 === 0 ? 1 : 0));
    const perBucket = cfg.bucketSec / 10;
    points.push({
      t: fmtHistoryTime(new Date(now - i * cfg.bucketSec * 1000)),
      connections,
      users,
      idle: i % 11 === 0 ? 2 : i % 6 === 0 ? 1 : 0,
      connects: Math.round((i % 9 === 0 ? 2 : i % 4 === 0 ? 1 : 0) * perBucket),
      disconnects: Math.round((i % 13 === 0 ? 2 : i % 5 === 0 ? 1 : 0) * perBucket),
      sent: Math.round((20 + Math.abs(Math.sin(phase * 1.7)) * 60) * perBucket),
      recv: Math.round((6 + Math.abs(Math.cos(phase * 1.3)) * 18) * perBucket),
      failed: i % 23 === 0 ? 1 : 0,
    });
  }
  return { range: range as string, bucketSec: cfg.bucketSec, points };
}

export const monitorHandlers = [
  mock(monitorContract.snapshot, ({ ok }) => ok(baseStatus, 'success')),
  mock(monitorContract.timeseries, ({ ok }) =>
    ok({ intervalSec: 10, capacity: 360, points: buildSeries() }, 'success'),
  ),
  mock(monitorContract.history, ({ query, ok }) => ok(buildHistory(query.range ?? '1h'), 'success')),
  mock(monitorContract.ws, ({ ok }) => ok(buildWsMetrics(), 'success')),
  mock(monitorContract.wsTrend, ({ ok }) => ok(buildWsTrend(), 'success')),
  mock(monitorContract.wsTrendHistory, ({ query, ok }) => ok(buildWsTrendHistory(query.range ?? '1h'), 'success')),
  // SSE 推送：首帧发送 metrics/series/ws 全量；后续每 10s 发送 metrics:diff + series:point + ws
  mock(monitorContract.stream, () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        // 首帧：完整 snapshot + 全量时序 + WS 指标
        controller.enqueue(encoder.encode(`event: metrics\ndata: ${JSON.stringify(baseStatus)}\n\n`));
        controller.enqueue(
          encoder.encode(
            `event: series\ndata: ${JSON.stringify({ intervalSec: 10, capacity: 360, points: buildSeries() })}\n\n`,
          ),
        );
        controller.enqueue(encoder.encode(`event: ws\ndata: ${JSON.stringify(buildWsMetrics())}\n\n`));
        // 后续：仅推送 cpu.usage / memory.usagePercent / http.currentQps 等少量抖动字段 + 最新时序点
        const timer = setInterval(() => {
          const wave = Math.sin(Date.now() / 12_000);
          const cpuVal = Math.max(0, Math.round(15 + wave * 8 + Math.random() * 5));
          const memVal = 38 + Math.round(wave * 2);
          const qpsVal = Math.max(0, Math.round(8 + wave * 4 + Math.random() * 3));
          const patch = {
            cpu: {
              usage: cpuVal,
              perCore: baseStatus.cpu.perCore.map((c) => ({
                ...c,
                usage: Math.max(0, Math.min(100, c.usage + Math.round((Math.random() - 0.5) * 10))),
              })),
            },
            memory: { usagePercent: memVal },
            http: {
              currentQps: qpsVal,
              qps: +(8 + wave * 2).toFixed(2),
            },
          };
          controller.enqueue(encoder.encode(`event: metrics:diff\ndata: ${JSON.stringify(patch)}\n\n`));
          const point = {
            t: Date.now(),
            cpu: cpuVal,
            mem: memVal,
            procCpu: Math.max(0, Math.round(4 + wave * 2 + Math.random() * 2)),
            heap: 60 + Math.round(wave * 5),
            loopLagMean: 0.4 + Math.random() * 0.3,
            loopLagP99: 1 + Math.random() * 1.5,
            loopLagMax: 3 + Math.random() * 6,
            qps: qpsVal,
            errorRate: Math.max(0, +(Math.random() * 1.2).toFixed(2)),
            netRxBps: Math.max(0, Math.round(1_200_000 + wave * 600_000 + Math.random() * 300_000)),
            netTxBps: Math.max(0, Math.round(320_000 + wave * 160_000 + Math.random() * 80_000)),
            diskReadBps: Math.max(0, Math.round(4_000_000 + wave * 2_000_000 + Math.random() * 1_000_000)),
            diskWriteBps: Math.max(0, Math.round(1_500_000 + wave * 800_000 + Math.random() * 400_000)),
            dbConnections: Math.max(1, Math.round(12 + wave * 4 + Math.random() * 3)),
            redisMemBytes: Math.max(0, Math.round(18_000_000 + wave * 2_500_000 + Math.random() * 1_000_000)),
            redisHitRate: Math.min(100, Math.round((92 + wave * 4 + Math.random() * 3) * 10) / 10),
            redisCpuPercent: Math.max(0, Math.round((0.6 + wave * 0.2 + Math.random() * 0.1) * 10) / 10),
            redisOpsPerSec: Math.max(0, Math.round(40 + wave * 12 + Math.random() * 8)),
            redisNetRxBps: Math.max(0, Math.round(120_000 + wave * 40_000 + Math.random() * 20_000)),
            redisNetTxBps: Math.max(0, Math.round(80_000 + wave * 25_000 + Math.random() * 15_000)),
          };
          controller.enqueue(encoder.encode(`event: series:point\ndata: ${JSON.stringify(point)}\n\n`));
          controller.enqueue(encoder.encode(`event: ws\ndata: ${JSON.stringify(buildWsMetrics())}\n\n`));
        }, 10_000);
        return () => clearInterval(timer);
      },
    });
    return new HttpResponse(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  }),
];
