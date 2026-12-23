import dayjs from 'dayjs';
import type { MetricMeterTone } from '@/components/data-viz/MetricMeter';
import type {
  MonitorDbInfo,
  MonitorHistoryPoint,
  MonitorHistoryRange,
  MonitorHttpStats,
  MonitorRedisInfo,
  MonitorSnapshot,
  MonitorTimeseriesPoint,
  MonitorTopProcessItem,
  MonitorTopProcesses,
  MonitorWsConnection,
  MonitorWsDisconnect,
} from '@zenith/shared/platform';

/** 监控页类型别名、格式化助手与偏好持久化（原 MonitorPage.tsx 内嵌）。 */
export type MonitorData = MonitorSnapshot;
export type TimeseriesPoint = MonitorTimeseriesPoint;
export type HistoryPoint = MonitorHistoryPoint;
export type WsConnection = MonitorWsConnection;
export type WsDisconnect = MonitorWsDisconnect;
export type HttpStats = MonitorHttpStats;
export type TopProcesses = MonitorTopProcesses;
export type TopProcessItem = MonitorTopProcessItem;
export type DbSlowQuery = NonNullable<MonitorDbInfo['slowQueries']>[number];
export type RedisSlowEntry = MonitorRedisInfo['slowLog'][number];

export const HISTORY_RANGES: { label: string; value: MonitorHistoryRange }[] = [
  { label: '近 1 小时', value: '1h' },
  { label: '近 6 小时', value: '6h' },
  { label: '近 24 小时', value: '24h' },
  { label: '近 7 天', value: '7d' },
  { label: '近 30 天', value: '30d' },
];

const numberFormatter = new Intl.NumberFormat('zh-CN');

export function formatNumber(value: number): string {
  return numberFormatter.format(value);
}

export function getProgressClass(percent: number): string {
  if (percent >= 90) return 'monitor-progress-danger';
  if (percent >= 70) return 'monitor-progress-warning';
  return '';
}

export function getMeterTone(percent: number): MetricMeterTone {
  if (percent >= 90) return 'danger';
  if (percent >= 70) return 'warning';
  return 'primary';
}

export function formatTimestamp(ms: number): string {
  return dayjs(ms).format('HH:mm:ss');
}

/** 监控页偏好（Tab / 刷新间隔 / 历史范围 / 统计口径）localStorage 持久化 */
export const MONITOR_PREFS_KEY = 'zenith_monitor_prefs';
export interface MonitorPrefs {
  activeTab?: string;
  refreshInterval?: number;
  historyRefreshInterval?: number;
  historyRange?: MonitorHistoryRange;
  historyStat?: 'avg' | 'max';
}
export function loadPrefs(): MonitorPrefs {
  try {
    const raw = localStorage.getItem(MONITOR_PREFS_KEY);
    return raw ? (JSON.parse(raw) as MonitorPrefs) : {};
  } catch {
    return {};
  }
}

export const SKELETON_ROW_KEYS = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11'] as const;

export function formatBitrate(bps: number): string {
  if (!Number.isFinite(bps) || bps < 0) return '0 B/s';
  if (bps < 1024) return `${bps} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  if (bps < 1024 * 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(2)} MB/s`;
  return `${(bps / 1024 / 1024 / 1024).toFixed(2)} GB/s`;
}

/** 页面级 Tab 全集（URL ?tab= 定位与偏好记忆共用） */
export const MONITOR_TABS = [
  'overview',
  'observability',
  'history',
  'cpu',
  'mem',
  'disk',
  'net',
  'node',
  'http',
  'db',
  'redis',
  'ws',
] as const;
export type MonitorTab = (typeof MONITOR_TABS)[number];
