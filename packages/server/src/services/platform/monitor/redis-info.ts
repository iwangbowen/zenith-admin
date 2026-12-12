/** Redis 信息解析与采集（原 monitor.service.ts）。 */
import logger from '../../../lib/logger';
import redis from '../../../lib/redis';
import { cache, fresh } from './monitor-cache';
import { RedisSlowEntry, RedisCommandStat, RedisKeyspace, RedisInfo } from './types';

export function parseRedisInfo(info: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of info.split(/\r?\n/)) {
    if (line && !line.startsWith('#')) {
      const colonIdx = line.indexOf(':');
      if (colonIdx !== -1) {
        result[line.slice(0, colonIdx)] = line.slice(colonIdx + 1);
      }
    }
  }
  return result;
}

export function parseRedisFieldList(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx)] = part.slice(idx + 1);
  }
  return out;
}

export function toRedisNumber(value: string | undefined): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

export function parseRedisCommandStats(info: string): RedisCommandStat[] {
  return Object.entries(parseRedisInfo(info))
    .filter(([key]) => key.startsWith('cmdstat_'))
    .map(([key, raw]) => {
      const fields = parseRedisFieldList(raw);
      return {
        command: key.slice('cmdstat_'.length),
        calls: toRedisNumber(fields.calls),
        usec: toRedisNumber(fields.usec),
        usecPerCall: toRedisNumber(fields.usec_per_call),
        rejectedCalls: toRedisNumber(fields.rejected_calls),
        failedCalls: toRedisNumber(fields.failed_calls),
      };
    })
    .filter((stat) => stat.calls > 0)
    .sort((a, b) => b.calls - a.calls);
}

export function parseRedisKeyspace(info: string): RedisKeyspace[] {
  return Object.entries(parseRedisInfo(info))
    .filter(([key]) => /^db\d+$/.test(key))
    .map(([db, raw]) => {
      const fields = parseRedisFieldList(raw);
      return {
        db,
        keys: toRedisNumber(fields.keys),
        expires: toRedisNumber(fields.expires),
        avgTtl: toRedisNumber(fields.avg_ttl),
      };
    })
    .filter((entry) => entry.keys > 0)
    .sort((a, b) => a.db.localeCompare(b.db, undefined, { numeric: true }));
}

export async function getRedisInfo(): Promise<RedisInfo | null> {
  const cached = fresh(cache.redis);
  if (cached !== undefined) return cached;
  try {
    const [infoStr, commandInfoStr, keyspaceInfoStr, dbSize, slowRaw] = await Promise.all([
      redis.info(),
      redis.info('commandstats').catch(() => ''),
      redis.info('keyspace').catch(() => ''),
      redis.dbsize(),
      redis.slowlog('GET', 10).catch(() => []),
    ]);
    const info = parseRedisInfo(infoStr);
    const commandStats = parseRedisCommandStats(commandInfoStr || infoStr);
    const keyspace = parseRedisKeyspace(keyspaceInfoStr || infoStr);
    const keyCount = keyspace.length > 0
      ? keyspace.reduce((sum, entry) => sum + entry.keys, 0)
      : dbSize;
    const slowLog: RedisSlowEntry[] = Array.isArray(slowRaw)
      ? (slowRaw as Array<[number, number, number, string[]]>).map((entry) => ({
          id: Number(entry[0] ?? 0),
          timestamp: Number(entry[1] ?? 0),
          durationMs: Math.round((Number(entry[2] ?? 0) / 1000) * 100) / 100,
          command: Array.isArray(entry[3]) ? entry[3].join(' ') : String(entry[3] ?? ''),
        }))
      : [];
    const value: RedisInfo = {
      version: info.redis_version ?? 'Unknown',
      uptimeSeconds: toRedisNumber(info.uptime_in_seconds),
      mode: info.redis_mode ?? 'standalone',
      port: toRedisNumber(info.tcp_port),
      currentDb: Number(redis.options.db ?? 0),
      connectedClients: toRedisNumber(info.connected_clients),
      maxClients: toRedisNumber(info.maxclients),
      blockedClients: toRedisNumber(info.blocked_clients),
      rejectedConnections: toRedisNumber(info.rejected_connections),
      usedCpuSeconds: toRedisNumber(info.used_cpu_sys) + toRedisNumber(info.used_cpu_user),
      usedMemory: toRedisNumber(info.used_memory),
      usedMemoryHuman: info.used_memory_human ?? '',
      usedMemoryPeak: toRedisNumber(info.used_memory_peak),
      usedMemoryRss: toRedisNumber(info.used_memory_rss),
      memFragmentationRatio: toRedisNumber(info.mem_fragmentation_ratio),
      maxMemory: toRedisNumber(info.maxmemory),
      maxMemoryPolicy: info.maxmemory_policy ?? 'noeviction',
      totalCommandsProcessed: toRedisNumber(info.total_commands_processed),
      instantaneousOpsPerSec: toRedisNumber(info.instantaneous_ops_per_sec),
      keyspaceHits: toRedisNumber(info.keyspace_hits),
      keyspaceMisses: toRedisNumber(info.keyspace_misses),
      keyCount,
      networkInputKbps: toRedisNumber(info.instantaneous_input_kbps),
      networkOutputKbps: toRedisNumber(info.instantaneous_output_kbps),
      role: info.role ?? 'Unknown',
      rdbLastSaveTime: toRedisNumber(info.rdb_last_save_time),
      rdbLastBgsaveStatus: info.rdb_last_bgsave_status ?? 'unknown',
      rdbLastBgsaveTimeSec: toRedisNumber(info.rdb_last_bgsave_time_sec),
      rdbChangesSinceLastSave: toRedisNumber(info.rdb_changes_since_last_save),
      aofEnabled: info.aof_enabled === '1',
      aofLastWriteStatus: info.aof_last_write_status ?? 'unknown',
      aofLastBgrewriteStatus: info.aof_last_bgrewrite_status ?? 'unknown',
      aofCurrentSize: toRedisNumber(info.aof_current_size),
      masterLinkStatus: info.master_link_status ?? null,
      commandStats,
      keyspace,
      slowLog,
    };
    cache.redis = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn('[monitor] getRedisInfo failed', { err: String(err) });
    cache.redis = { at: Date.now(), value: null };
    return null;
  }
}

// ─── 数据库 ────────────────────────────────────────────────────────────
