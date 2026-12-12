/** 监控指标类型（原 monitor.service.ts）。 */

// ─── 类型 ──────────────────────────────────────────
export interface DiskInfo {
  filesystem: string;
  total: number;
  used: number;
  free: number;
  usagePercent: number;
  mount: string;
}

export interface TopProcessItem {
  pid: number;
  name: string;
  cpu: number;
  memPercent: number;
  memBytes: number;
}

export interface TopProcesses {
  byCpu: TopProcessItem[];
  byMemory: TopProcessItem[];
}

export interface TemperatureSensor {
  label: string;
  celsius: number;
}

export interface TemperatureInfo {
  cpu: number | null;
  sensors: TemperatureSensor[];
}

/** Linux /proc/meminfo 中有意义的字段，单位：字节 */
export interface LinuxMemInfo {
  memTotal: number;
  memFree: number;
  memAvailable: number;
  buffers: number;
  cached: number;
  shared: number;
  swapTotal: number;
  swapFree: number;
  swapCached: number;
  swapUsagePercent: number;
  dirty: number;
  writeback: number;
}

export interface DbConnectionStateBreakdown {
  active: number;
  idle: number;
  idleInTransaction: number;
  other: number;
}
export interface DbCacheHit { blksHit: number; blksRead: number; ratio: number }
export interface DbTxStats { commit: number; rollback: number; deadlocks: number; tempBytes: number }
export interface DbSlowQuery { query: string; calls: number; meanMs: number; totalMs: number }
export interface DbInfo {
  name: string;
  size: number;
  activeConnections: number;
  totalConnections: number;
  tableCount: number;
  connectionStates: DbConnectionStateBreakdown;
  cacheHit: DbCacheHit;
  transactions: DbTxStats;
  slowQueries: DbSlowQuery[] | null;
  slowQueriesAvailable: boolean;
}

export interface RedisSlowEntry { id: number; timestamp: number; durationMs: number; command: string }
export interface RedisCommandStat {
  command: string;
  calls: number;
  usec: number;
  usecPerCall: number;
  rejectedCalls: number;
  failedCalls: number;
}
export interface RedisKeyspace {
  db: string;
  keys: number;
  expires: number;
  avgTtl: number;
}
export interface RedisInfo {
  version: string;
  uptimeSeconds: number;
  mode: string;
  port: number;
  currentDb: number;
  connectedClients: number;
  maxClients: number;
  blockedClients: number;
  rejectedConnections: number;
  usedCpuSeconds: number;
  usedMemory: number;
  usedMemoryHuman: string;
  usedMemoryPeak: number;
  usedMemoryRss: number;
  memFragmentationRatio: number;
  maxMemory: number;
  maxMemoryPolicy: string;
  totalCommandsProcessed: number;
  instantaneousOpsPerSec: number;
  keyspaceHits: number;
  keyspaceMisses: number;
  keyCount: number;
  networkInputKbps: number;
  networkOutputKbps: number;
  role: string;
  rdbLastSaveTime: number;
  rdbLastBgsaveStatus: string;
  rdbLastBgsaveTimeSec: number;
  rdbChangesSinceLastSave: number;
  aofEnabled: boolean;
  aofLastWriteStatus: string;
  aofLastBgrewriteStatus: string;
  aofCurrentSize: number;
  masterLinkStatus: string | null;
  commandStats: RedisCommandStat[];
  keyspace: RedisKeyspace[];
  slowLog: RedisSlowEntry[];
}

// ─── 磁盘信息（多挂载点，异步、非阻塞） ──────────────────────────────
