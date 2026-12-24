/** 监控状态采样、时序与 WS 指标（原 monitor.service.ts）。 */
import os from 'node:os';
import { sql, inArray } from 'drizzle-orm';
import { isWsConnectionActive } from '@zenith/shared/platform';
import { db } from '../../../db';
import { withSystemDbScope } from '../../../db/scope';
import { tenants, users } from '../../../db/schema';
import { currentUser } from '../../../lib/context';
import { metricsSampler } from '../../../lib/metrics-sampler';
import redis from '../../../lib/redis';
import { getTenantScopeId, isPlatformAdmin } from '../../../lib/tenant';
import { filterWsClusterSnapshot, getWsClusterSnapshot } from '../../../lib/ws-manager';
import { listPlatformSuperUserIds } from '../../identity/role-grant';
import { getDbInfo } from './db-info';
import { EMPTY_USER_IDS, cache } from './monitor-cache';
import { parseRedisInfo, getRedisInfo } from './redis-info';
import { getDisks, getLinuxMemInfo, getTopProcesses, getCpuTemperature } from './system-info';

// ─── 主入口 ────────────────────────────────────────────────────────────
export function getMonitorSampleState(): { generatedAt: number | null; error: string | null } {
  const entries = [cache.db, cache.redis];
  const sampledAt = entries.map((entry) => entry?.at).filter((at): at is number => at !== undefined);
  const generatedAt = sampledAt.length > 0 ? Math.min(...sampledAt) : null;
  const missing = entries.some((entry) => entry?.value === null);
  return {
    generatedAt,
    error: missing ? 'monitor_dependency_unavailable' : null,
  };
}

export async function getMonitorStatus() {
  const [dbInfo, redisInfo, disks, memInfo, topProcesses, temperature] = await Promise.all([
    getDbInfo(),
    getRedisInfo(),
    getDisks(),
    getLinuxMemInfo(),
    getTopProcesses(),
    getCpuTemperature(),
  ]);
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const cpus = os.cpus();
  const sample = metricsSampler.getLatest();
  const cpuUsage = sample?.cpu ?? 0;
  const procCpu = sample?.procCpu ?? 0;
  const perCore = metricsSampler.getPerCore();
  const network = metricsSampler.getNetwork();

  const httpWindow = metricsSampler.http.windowStats();
  const httpPercentiles = metricsSampler.http.percentiles();
  const httpTotals = metricsSampler.http.totals();

  // 以"总容量最大"那个磁盘作为兜底"主磁盘"字段，保证总览进度条仍可用
  const primaryDisk = disks && disks.length > 0 ? disks[0] : null;

  return {
    os: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      hostname: os.hostname(),
      uptimeSeconds: Math.floor(os.uptime()),
    },
    cpu: {
      model: cpus[0]?.model ?? 'Unknown',
      cores: cpus.length,
      speed: cpus[0]?.speed ?? 0,
      loadAvg: os.loadavg(),
      usage: cpuUsage,
      perCore,
    },
    memory: {
      total: totalMem,
      used: usedMem,
      free: freeMem,
      usagePercent: Math.round((usedMem / totalMem) * 100),
      detail: memInfo,
    },
    disk: primaryDisk
      ? {
          total: primaryDisk.total,
          used: primaryDisk.used,
          free: primaryDisk.free,
          usagePercent: primaryDisk.usagePercent,
          mount: primaryDisk.mount,
        }
      : null,
    disks: disks ?? [],
    diskIo: metricsSampler.getDiskIo(),
    network,
    topProcesses,
    temperature,
    node: {
      version: process.version,
      uptime: Math.floor(process.uptime()),
      pid: process.pid,
      memoryUsage: process.memoryUsage(),
      cpuUsagePercent: procCpu,
      eventLoop: metricsSampler.eventLoopStats(),
      gc: metricsSampler.gcStats(),
      heapSpaces: metricsSampler.heapSpaces(),
      resourceUsage: metricsSampler.resourceUsage(),
    },
    http: {
      ...httpWindow,
      ...httpPercentiles,
      ...httpTotals,
      currentQps: metricsSampler.http.currentQps(),
    },
    database: dbInfo,
    redis: redisInfo,
  };
}

/**
 * 时序数据：返回采样器中的环形缓冲（默认最近 1h）。
 */
export function getMonitorTimeseries() {
  const series = metricsSampler.getSeries();
  return {
    intervalSec: 10,
    capacity: 360,
    points: series,
  };
}

/**
 * WS 连接明细的可见用户集合，与「在线用户」页 `visibleSessions()` 同口径：
 * - 平台管理员在平台视角看全部（返回 `null` 表示不过滤）；切到租户视角只看该租户；
 * - 其它用户只看自身租户（`scope` 为 `null` 表示无租户范围）；
 * - 非平台管理员看不到绑定平台超管角色用户的连接，避免租户侧看到 / 操作平台会话。
 *
 * 连接明细携带 userId / 昵称 / IP / UA，可见范围必须与在线会话一致，
 * 否则租户管理员会经本接口看到其它租户与平台超管的连接画像。
 */
export function resolveVisibleWsUserIds(
  candidates: ReadonlyArray<{ id: number; tenantId: number | null }>,
  options: {
    /** 当前视角租户：`undefined` = 全平台，`null` = 无租户范围，数字 = 该租户 */
    scope: number | null | undefined;
    platformAdmin: boolean;
    platformSuperUserIds: ReadonlySet<number>;
  },
): Set<number> | null {
  const { scope, platformAdmin, platformSuperUserIds } = options;
  if (platformAdmin && scope === undefined) return null;
  const inScope = scope === undefined ? candidates : candidates.filter((row) => (row.tenantId ?? null) === scope);
  const visible = platformAdmin ? inScope : inScope.filter((row) => !platformSuperUserIds.has(row.id));
  return new Set(visible.map((row) => row.id));
}

/**
 * WebSocket 监控数据：集群合并视图（本进程 + 存活远端节点的快照镜像）。
 * 单进程部署时退化为本进程快照；多 api 副本下各节点的连接、计数与采样按 TTL 镜像合并。
 * 自动关联 users 表查询用户昵称，并按当前操作者的可见范围裁剪明细
 * （范围判定与昵称解析共用同一次查询；累计计数器为平台级，见契约说明）。
 */
export async function getWsMetrics() {
  const snap = getWsClusterSnapshot();
  const userIds = new Set<number>();
  for (const c of snap.connections) userIds.add(c.userId);
  for (const d of snap.recentDisconnects) userIds.add(d.userId);
  // 消息明细也带 userId：当前无连接、无断开记录的用户仍可能出现在采样里，不纳入就无从判断其租户
  for (const m of snap.messages) if (m.userId !== null) userIds.add(m.userId);
  for (const m of snap.controlMessages) if (m.userId !== null) userIds.add(m.userId);
  for (const m of snap.exceptionMessages) if (m.userId !== null) userIds.add(m.userId);
  for (const heartbeat of snap.heartbeats) userIds.add(heartbeat.userId);

  const userMap = new Map<number, { username: string | null; nickname: string | null; tenantId: number | null }>();
  const userScopes: Array<{ id: number; tenantId: number | null }> = [];
  if (userIds.size > 0) {
    const rows = await db
      .select({ id: users.id, username: users.username, nickname: users.nickname, tenantId: users.tenantId })
      .from(users)
      .where(inArray(users.id, [...userIds]));
    for (const r of rows) {
      userMap.set(r.id, { username: r.username ?? null, nickname: r.nickname ?? null, tenantId: r.tenantId ?? null });
      userScopes.push({ id: r.id, tenantId: r.tenantId ?? null });
    }
  }

  const operator = currentUser();
  const platformAdmin = isPlatformAdmin(operator);
  const visibleUserIds = resolveVisibleWsUserIds(userScopes, {
    scope: getTenantScopeId(operator),
    platformAdmin,
    // 平台管理员不需要超管名单；无候选用户时也不必查
    platformSuperUserIds: platformAdmin || userScopes.length === 0 ? EMPTY_USER_IDS : await listPlatformSuperUserIds(),
  });
  const visible = visibleUserIds ? filterWsClusterSnapshot(snap, visibleUserIds) : snap;

  const connections = visible.connections.map((c) => ({
    ...c,
    tenantId: userMap.get(c.userId)?.tenantId ?? null,
    username: userMap.get(c.userId)?.username ?? null,
    nickname: userMap.get(c.userId)?.nickname ?? null,
  }));

  return {
    sampledAt: visible.sampledAt,
    currentConnections: visible.currentConnections,
    currentUsers: visible.currentUsers,
    totalConnects: visible.totalConnects,
    totalDisconnects: visible.totalDisconnects,
    totalSent: visible.totalSent,
    totalRecv: visible.totalRecv,
    totalSentBytes: visible.totalSentBytes,
    totalRecvBytes: visible.totalRecvBytes,
    totalWriteFailures: visible.totalWriteFailures,
    totalParseFailures: visible.totalParseFailures,
    totalHeartbeatFailures: visible.totalHeartbeatFailures,
    messages: visible.messages,
    controlMessages: visible.controlMessages,
    exceptionMessages: visible.exceptionMessages,
    heartbeats: visible.heartbeats,
    nodes: visible.nodes,
    topics: visible.topics,
    connections,
    recentDisconnects: visible.recentDisconnects.map((d) => ({
      ...d,
      username: userMap.get(d.userId)?.username ?? null,
      nickname: userMap.get(d.userId)?.nickname ?? null,
    })),
    tenants: await summarizeWsTenants(connections, Date.now()),
    fanout: visible.fanout,
  };
}

/**
 * 按租户聚合可见连接：连接态（连接数 / 在线用户 / 空闲）与累计收发。
 *
 * 平台侧用户（`tenantId` 为空）归入同一组并以 `tenantId: null` 展示；
 * 租户名称只在确有跨租户连接需要区分时才查库，单租户部署下多一次查询没有收益。
 */
async function summarizeWsTenants(
  connections: ReadonlyArray<{
    userId: number;
    tenantId: number | null;
    sent: number;
    recv: number;
    lastActivityAt: number;
  }>,
  now: number,
) {
  const groups = new Map<
    number | null,
    { users: Set<number>; connections: number; sent: number; recv: number; idle: number }
  >();
  for (const c of connections) {
    const group = groups.get(c.tenantId) ?? { users: new Set<number>(), connections: 0, sent: 0, recv: 0, idle: 0 };
    group.users.add(c.userId);
    group.connections += 1;
    group.sent += c.sent;
    group.recv += c.recv;
    if (!isWsConnectionActive(c.lastActivityAt, now)) group.idle += 1;
    groups.set(c.tenantId, group);
  }

  const tenantIds = [...groups.keys()].filter((id): id is number => id !== null);
  const names = new Map<number, string>();
  if (tenantIds.length > 0) {
    const rows = await db
      .select({ id: tenants.id, name: tenants.name })
      .from(tenants)
      .where(inArray(tenants.id, tenantIds));
    for (const row of rows) names.set(row.id, row.name);
  }

  return [...groups.entries()]
    .map(([tenantId, group]) => ({
      tenantId,
      tenantName: tenantId === null ? null : (names.get(tenantId) ?? null),
      connections: group.connections,
      users: group.users.size,
      sent: group.sent,
      recv: group.recv,
      idle: group.idle,
    }))
    .sort((a, b) => b.connections - a.connections);
}

// ─── 外部慢指标采集器（DB / Redis 时序） ─────────────────────────────
/**
 * 注册轻量 DB / Redis 指标采集器到 metricsSampler：
 * 每个采样 tick 异步执行一次（pg_stat_activity 计数 + redis INFO 两个 section），
 * 结果并入下一帧时序点。Redis 命中率使用两次采样间的 delta（窗口命中率）。
 */
export function registerMonitorExtCollector(): void {
  let lastHits = 0;
  let lastMisses = 0;
  let lastCpu = 0;
  let lastCpuAt = 0;
  let primed = false;
  metricsSampler.registerExtCollector(() =>
    withSystemDbScope('monitor:ext-collector', async () => {
    const [connRows, redisInfoRaw] = await Promise.all([
      db
        .execute(sql`SELECT count(*)::int AS c FROM pg_stat_activity WHERE datname = current_database()`)
        .catch(() => null),
      redis.info().catch(() => null),
    ]);
    const dbConnections = connRows
      ? Number((connRows as unknown as Array<{ c: number | string }>)[0]?.c ?? 0)
      : undefined;
    let redisMemBytes: number | undefined;
    let redisHitRate: number | undefined;
    let redisCpuPercent: number | undefined;
    let redisOpsPerSec: number | undefined;
    let redisNetRxBps: number | undefined;
    let redisNetTxBps: number | undefined;
    if (redisInfoRaw) {
      const info = parseRedisInfo(redisInfoRaw);
      const now = Date.now();
      redisMemBytes = Number(info.used_memory ?? 0);
      redisOpsPerSec = Number(info.instantaneous_ops_per_sec ?? 0);
      redisNetRxBps = Number(info.instantaneous_input_kbps ?? 0) * 1024;
      redisNetTxBps = Number(info.instantaneous_output_kbps ?? 0) * 1024;
      const hits = Number(info.keyspace_hits ?? 0);
      const misses = Number(info.keyspace_misses ?? 0);
      const cpu = Number(info.used_cpu_sys ?? 0) + Number(info.used_cpu_user ?? 0);
      if (primed) {
        const dh = Math.max(0, hits - lastHits);
        const dm = Math.max(0, misses - lastMisses);
        redisHitRate = dh + dm > 0 ? Math.round((dh / (dh + dm)) * 1000) / 10 : 100;
        if (lastCpuAt > 0 && now > lastCpuAt) {
          const deltaCpu = Math.max(0, cpu - lastCpu);
          redisCpuPercent = Math.round((deltaCpu / ((now - lastCpuAt) / 1000)) * 1000) / 10;
        }
      }
      lastHits = hits;
      lastMisses = misses;
      lastCpu = cpu;
      lastCpuAt = now;
      primed = true;
    }
    if (dbConnections === undefined && redisInfoRaw === null) return null;
    return {
      dbConnections,
      redisMemBytes,
      redisHitRate,
      redisCpuPercent,
      redisOpsPerSec,
      redisNetRxBps,
      redisNetTxBps,
    };
    }),
  );
}
