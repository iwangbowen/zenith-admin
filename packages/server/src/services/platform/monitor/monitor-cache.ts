/** 监控慢指标缓存（原 monitor.service.ts）。 */
import { DiskInfo, TopProcesses, TemperatureInfo, LinuxMemInfo, DbInfo, RedisInfo } from './types';

/** 平台管理员视角 / 无候选用户时的空超管名单，避免为此额外查库 */
export const EMPTY_USER_IDS: ReadonlySet<number> = new Set<number>();

// ─── 慢指标缓存（DB / Redis / 磁盘） ─────────────────────────────────
export const SLOW_TTL_MS = 10_000;
export type CacheEntry<T> = { at: number; value: T };
export const cache: {
  db?: CacheEntry<DbInfo | null>;
  redis?: CacheEntry<RedisInfo | null>;
  disks?: CacheEntry<DiskInfo[] | null>;
  meminfo?: CacheEntry<LinuxMemInfo | null>;
  topProcs?: CacheEntry<TopProcesses | null>;
  temperature?: CacheEntry<TemperatureInfo | null>;
} = {};

export function fresh<T>(entry: CacheEntry<T> | undefined): T | undefined {
  if (entry && Date.now() - entry.at < SLOW_TTL_MS) return entry.value;
  return undefined;
}
