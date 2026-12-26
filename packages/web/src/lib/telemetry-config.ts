import { config } from '@/config';

export type TelemetryEntry = 'admin' | 'member' | 'approval';
export type TelemetryRuntimeKind = 'web' | 'electron';

export interface WebTelemetryConfig {
  enabled: boolean;
  tracesEnabled: boolean;
  metricsEnabled: boolean;
  logsEnabled: boolean;
  serviceName: string;
  serviceVersion: string;
  environment: string;
  deploymentId: string;
  tracesUrl: string;
  metricsUrl: string;
  logsUrl: string;
  metricExportIntervalMs: number;
  logFlushDelayMs: number;
  traceSampleRate: number;
}

type EnvRecord = Record<string, unknown>;

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  const raw = asString(value)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === 'off') return false;
  return fallback;
}

function asNumber(value: unknown, fallback: number): number {
  const raw = asString(value);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function resolveBaseEndpoint(env: EnvRecord): string {
  const explicit = asString(env.VITE_OTEL_ENDPOINT);
  if (explicit) return trimTrailingSlash(explicit);
  const apiBase = trimTrailingSlash(asString(env.VITE_API_BASE_URL) ?? '');
  const protocol = typeof globalThis.location !== 'undefined' ? globalThis.location.protocol : '';
  // Electron 生产包从 file:// 加载，默认同源 /otel 无宿主可访问，回退到 API 源。
  if (protocol === 'file:' && /^https?:\/\//i.test(apiBase)) return `${apiBase}/otel`;
  return '/otel';
}

function signalUrl(base: string, signal: 'traces' | 'metrics' | 'logs'): string {
  const path = `/v1/${signal}`;
  return base.endsWith(path) ? base : `${trimTrailingSlash(base)}${path}`;
}

/**
 * 解析构建时注入的 VITE_OTEL_* 配置。默认关闭；显式开启后默认启用 Trace、Metrics、Logs 三信号，
 * 可按信号单独关闭。浏览器始终通过同源 `/otel`（或显式 VITE_OTEL_ENDPOINT）上报。
 */
export function resolveWebTelemetryConfig(env: EnvRecord = import.meta.env as EnvRecord): WebTelemetryConfig {
  const enabled = asBoolean(env.VITE_OTEL_ENABLED, false);
  const tracesEnabled = enabled && asBoolean(env.VITE_OTEL_TRACES_ENABLED, true);
  const metricsEnabled = enabled && asBoolean(env.VITE_OTEL_METRICS_ENABLED, true);
  const logsEnabled = enabled && asBoolean(env.VITE_OTEL_LOGS_ENABLED, true);
  const base = resolveBaseEndpoint(env);
  const environment =
    asString(env.VITE_OTEL_DEPLOYMENT_ENVIRONMENT) ??
    asString(env.VITE_ANALYTICS_ENVIRONMENT) ??
    (asString(env.MODE) === 'production' ? 'production' : 'development');
  const deploymentId = asString(env.VITE_DEPLOYMENT_ID) ?? config.deploymentId;
  return {
    enabled: tracesEnabled || metricsEnabled || logsEnabled,
    tracesEnabled,
    metricsEnabled,
    logsEnabled,
    serviceName: asString(env.VITE_OTEL_SERVICE_NAME) ?? 'zenith-web',
    serviceVersion: asString(env.VITE_OTEL_SERVICE_VERSION) ?? asString(env.VITE_APP_VERSION) ?? '0.0.0',
    environment,
    deploymentId,
    tracesUrl: signalUrl(base, 'traces'),
    metricsUrl: signalUrl(base, 'metrics'),
    logsUrl: signalUrl(base, 'logs'),
    metricExportIntervalMs: clamp(asNumber(env.VITE_OTEL_METRIC_EXPORT_INTERVAL, 10_000), 1_000, 300_000),
    logFlushDelayMs: clamp(asNumber(env.VITE_OTEL_LOG_FLUSH_DELAY, 2_000), 250, 30_000),
    traceSampleRate: clamp(asNumber(env.VITE_OTEL_TRACE_SAMPLE_RATE, 1), 0, 1),
  };
}
