import type { NodeSDK } from '@opentelemetry/sdk-node';
import { hostname } from 'node:os';
import { config } from '../config';
import logger from './logger';

let telemetrySdk: NodeSDK | null = null;
let telemetryInitialized = false;
let telemetryError: string | null = null;
let telemetrySignalError: string | null = null;

export type TelemetryStatus = 'disabled' | 'starting' | 'ready' | 'error';
export type TelemetrySignalStatus = 'disabled' | 'starting' | 'ready' | 'error';

export interface TelemetryStatusSnapshot {
  status: TelemetryStatus;
  error: string | null;
  signals: {
    traces: TelemetrySignalStatus;
    metrics: TelemetrySignalStatus;
    logs: TelemetrySignalStatus;
  };
}

function signalStatus(enabled: boolean): TelemetrySignalStatus {
  if (!enabled) return 'disabled';
  if (!config.otel.enabled) return 'disabled';
  if (telemetryInitialized) return 'ready';
  return telemetryError ? 'error' : 'starting';
}

export function getTelemetryStatus(): TelemetryStatusSnapshot {
  const signals = {
    traces: signalStatus(config.otel.tracesEnabled),
    metrics: signalStatus(config.otel.metricsEnabled),
    logs: signalStatus(config.otel.logsEnabled),
  };
  const error = telemetryError ?? telemetrySignalError;
  if (!config.otel.enabled) return { status: 'disabled', error: null, signals };
  if (telemetryInitialized) return { status: 'ready', error: null, signals };
  return { status: error ? 'error' : 'starting', error, signals };
}

function appendResourceAttribute(existing: string, key: string, value: string | number | undefined): string {
  if (value === undefined || value === null) return existing;
  const raw = String(value).trim();
  if (!raw) return existing;
  const prefix = `${key}=`;
  if (existing.split(',').some((part) => part.trim().startsWith(prefix))) return existing;
  const safe = raw.replaceAll(',', '_').replaceAll('=', '_');
  return existing ? `${existing},${prefix}${safe}` : `${prefix}${safe}`;
}

function prepareResourceAttributes(): void {
  let attributes = process.env.OTEL_RESOURCE_ATTRIBUTES?.trim() ?? '';
  attributes = appendResourceAttribute(attributes, 'zenith.process.role', config.roles.label);
  attributes = appendResourceAttribute(attributes, 'service.instance.id', `${hostname()}:${process.pid}`);
  attributes = appendResourceAttribute(attributes, 'deployment.environment.name', config.otel.deploymentEnvironment);
  attributes = appendResourceAttribute(attributes, 'service.version', config.otel.serviceVersion);
  process.env.OTEL_RESOURCE_ATTRIBUTES = attributes;
}

function signalEndpoint(
  signal: 'traces' | 'metrics' | 'logs',
  configValue: string | undefined,
  path: string,
): string | undefined {
  const specific = process.env[`OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_ENDPOINT`]?.trim();
  if (specific) return specific.replace(/\/+$/, '');
  if (!configValue) return undefined;
  const trimmed = configValue.trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  return trimmed.endsWith(path) ? trimmed : `${trimmed}${path}`;
}

function ignoredCollectorUrls(): string[] {
  const urls = [
    config.otel.tracesEndpoint,
    config.otel.metricsEndpoint,
    config.otel.logsEndpoint,
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
    process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT,
    process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT,
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  ].filter((value): value is string => Boolean(value));
  return [...new Set(urls.map((url) => url.replace(/\/+$/, '')))];
}

function isCollectorUrl(url: string, ignored: readonly string[]): boolean {
  if (!url) return false;
  if (/\/v1\/(?:traces|metrics|logs)(?:\?|$)/.test(url)) return true;
  return ignored.some((base) => url === base || url.startsWith(`${base}/`));
}

const SENSITIVE_DB_SPAN_ATTRIBUTES = ['db.query.text', 'db.statement', 'db.postgresql.values'] as const;

export function stripSensitiveDbAttributes<
  T extends {
    attributes: Record<string, unknown>;
    status?: { code?: number; message?: string };
  },
>(span: T): T {
  if (!SENSITIVE_DB_SPAN_ATTRIBUTES.some((key) => key in span.attributes)) return span;
  const attributes = { ...span.attributes };
  for (const key of SENSITIVE_DB_SPAN_ATTRIBUTES) delete attributes[key];
  const rawStatus = span.status;
  const status =
    rawStatus && typeof rawStatus.message === 'string' && rawStatus.message
      ? { ...rawStatus, message: 'database_query_failed' }
      : rawStatus;
  return new Proxy(span, {
    get(target, property, receiver) {
      if (property === 'attributes') return attributes;
      if (property === 'status' && status !== undefined) return status;
      return Reflect.get(target, property, receiver);
    },
  });
}

export const initTelemetry = async (): Promise<boolean> => {
  telemetryError = null;
  telemetrySignalError = null;
  if (!config.otel.enabled) {
    return false;
  }
  if (telemetryInitialized) return true;

  try {
    prepareResourceAttributes();
    const tracesEnabled = config.otel.tracesEnabled;
    const metricsEnabled = config.otel.metricsEnabled;
    const logsEnabled = config.otel.logsEnabled;
    const ignoredUrls = ignoredCollectorUrls();

    const [{ NodeSDK }, { W3CTraceContextPropagator }, traceModule, metricsModule, logsModule, instrumentationModules] =
      await Promise.all([
        import('@opentelemetry/sdk-node'),
        import('@opentelemetry/core'),
        tracesEnabled
          ? import('@opentelemetry/exporter-trace-otlp-http')
          : Promise.resolve({ OTLPTraceExporter: undefined }),
        metricsEnabled
          ? Promise.all([import('@opentelemetry/exporter-metrics-otlp-http'), import('@opentelemetry/sdk-metrics')])
          : Promise.resolve([undefined, undefined] as const),
        logsEnabled
          ? Promise.all([import('@opentelemetry/exporter-logs-otlp-http'), import('@opentelemetry/sdk-logs')])
          : Promise.resolve([undefined, undefined] as const),
        tracesEnabled
          ? Promise.all([import('@opentelemetry/instrumentation-undici'), import('@opentelemetry/instrumentation-pg')])
          : Promise.resolve([undefined, undefined] as const),
      ]);

    const [UndiciModule, PgModule] = Array.isArray(instrumentationModules)
      ? instrumentationModules
      : [undefined, undefined];

    const [metricExporterModule, metricSdkModule] = Array.isArray(metricsModule)
      ? metricsModule
      : [undefined, undefined];
    const [logExporterModule, logSdkModule] = Array.isArray(logsModule) ? logsModule : [undefined, undefined];

    const rawTraceExporter =
      tracesEnabled && traceModule.OTLPTraceExporter
        ? new traceModule.OTLPTraceExporter(
            config.otel.tracesEndpoint
              ? { url: signalEndpoint('traces', config.otel.tracesEndpoint, '/v1/traces') }
              : undefined,
          )
        : undefined;
    const traceExporter = rawTraceExporter
      ? {
          export(
            spans: Parameters<typeof rawTraceExporter.export>[0],
            resultCallback: Parameters<typeof rawTraceExporter.export>[1],
          ) {
            rawTraceExporter.export(
              spans.map((span) => stripSensitiveDbAttributes(span as never)),
              resultCallback,
            );
          },
          shutdown() {
            return rawTraceExporter.shutdown();
          },
          forceFlush() {
            return rawTraceExporter.forceFlush?.() ?? Promise.resolve();
          },
        }
      : undefined;

    const metricReaders =
      metricsEnabled && metricExporterModule?.OTLPMetricExporter && metricSdkModule?.PeriodicExportingMetricReader
        ? [
            new metricSdkModule.PeriodicExportingMetricReader({
              exporter: new metricExporterModule.OTLPMetricExporter(
                config.otel.metricsEndpoint
                  ? { url: signalEndpoint('metrics', config.otel.metricsEndpoint, '/v1/metrics') }
                  : undefined,
              ),
              exportIntervalMillis: config.otel.metricExportIntervalMs,
              exportTimeoutMillis: Math.min(30_000, config.otel.metricExportIntervalMs),
            }),
          ]
        : [];

    const logRecordProcessors =
      logsEnabled && logExporterModule?.OTLPLogExporter && logSdkModule?.BatchLogRecordProcessor
        ? [
            new logSdkModule.BatchLogRecordProcessor({
              exporter: new logExporterModule.OTLPLogExporter(
                config.otel.logsEndpoint
                  ? { url: signalEndpoint('logs', config.otel.logsEndpoint, '/v1/logs') }
                  : undefined,
              ),
            }),
          ]
        : [];

    const instrumentations =
      tracesEnabled && UndiciModule && PgModule
        ? [
            new UndiciModule.UndiciInstrumentation({
              ignoreRequestHook: (request) => {
                const target = request.origin && request.path ? `${request.origin}${request.path}` : request.path;
                return isCollectorUrl(target, ignoredUrls);
              },
            }),
            new PgModule.PgInstrumentation({
              requireParentSpan: true,
              enhancedDatabaseReporting: false,
              ignoreConnectSpans: true,
            }),
          ]
        : [];

    telemetrySdk = new NodeSDK({
      serviceName: config.otel.serviceName,
      textMapPropagator: new W3CTraceContextPropagator(),
      ...(traceExporter ? { traceExporter } : { spanProcessors: [] }),
      metricReaders,
      logRecordProcessors,
      instrumentations,
    });
    telemetrySdk.start();
    telemetryInitialized = true;

    logger.info('OpenTelemetry enabled', {
      serviceName: config.otel.serviceName,
      serviceVersion: config.otel.serviceVersion,
      signals: {
        traces: tracesEnabled,
        metrics: metricsEnabled,
        logs: logsEnabled,
      },
    });

    return true;
  } catch (error) {
    telemetrySdk = null;
    telemetryInitialized = false;
    telemetryError = 'telemetry_initialization_failed';
    logger.error('Failed to initialize OpenTelemetry', error);
    return false;
  }
};

export const shutdownTelemetry = async (): Promise<void> => {
  if (!telemetrySdk || !telemetryInitialized) {
    return;
  }

  try {
    await telemetrySdk.shutdown();
  } catch (error) {
    logger.error('Failed to shutdown OpenTelemetry', error);
  } finally {
    telemetrySdk = null;
    telemetryInitialized = false;
    telemetryError = null;
    telemetrySignalError = null;
  }
};
