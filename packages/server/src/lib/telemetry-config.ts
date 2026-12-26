export interface OtelConfigInput {
  OTEL_ENABLED?: string;
  OTEL_SERVICE_NAME: string;
  OTEL_SERVICE_VERSION?: string;
  OTEL_DEPLOYMENT_ENVIRONMENT?: string;
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT?: string;
  OTEL_TRACES_EXPORTER?: 'otlp' | 'none';
  OTEL_METRICS_EXPORTER?: 'otlp' | 'none';
  OTEL_LOGS_EXPORTER?: 'otlp' | 'none';
  OTEL_METRIC_EXPORT_INTERVAL: number;
  OTEL_SHUTDOWN_TIMEOUT_MS: number;
  npm_package_version?: string;
  NODE_ENV?: string;
}

export interface OtelConfig {
  enabled: boolean;
  serviceName: string;
  serviceVersion: string;
  deploymentEnvironment: string;
  tracesEnabled: boolean;
  metricsEnabled: boolean;
  logsEnabled: boolean;
  tracesEndpoint?: string;
  metricsEndpoint?: string;
  logsEndpoint?: string;
  metricExportIntervalMs: number;
  shutdownTimeoutMs: number;
}

export function resolveOtelConfig(env: OtelConfigInput): OtelConfig {
  const generalEndpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT || undefined;
  const tracesEndpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || generalEndpoint;
  const metricsEndpoint = env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || generalEndpoint;
  const logsEndpoint = env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT || generalEndpoint;
  const metricsRequested =
    env.OTEL_METRICS_EXPORTER === 'otlp' ||
    (env.OTEL_METRICS_EXPORTER !== 'none' && Boolean(env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT));
  const logsRequested =
    env.OTEL_LOGS_EXPORTER === 'otlp' ||
    (env.OTEL_LOGS_EXPORTER !== 'none' && Boolean(env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT));
  const enabled =
    env.OTEL_ENABLED === 'true' ||
    (env.OTEL_ENABLED !== 'false' &&
      Boolean(
        tracesEndpoint ||
        metricsEndpoint ||
        logsEndpoint ||
        env.OTEL_TRACES_EXPORTER ||
        env.OTEL_METRICS_EXPORTER ||
        env.OTEL_LOGS_EXPORTER,
      ));
  const tracesEnabled =
    enabled &&
    env.OTEL_TRACES_EXPORTER !== 'none' &&
    (env.OTEL_TRACES_EXPORTER === 'otlp' ||
      env.OTEL_ENABLED === 'true' ||
      Boolean(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT) ||
      (!metricsRequested && !logsRequested));
  const metricsEnabled = enabled && metricsRequested;
  const logsEnabled = enabled && logsRequested;
  return {
    enabled: tracesEnabled || metricsEnabled || logsEnabled,
    serviceName: env.OTEL_SERVICE_NAME || 'zenith-admin-server',
    serviceVersion: env.OTEL_SERVICE_VERSION || env.npm_package_version || 'unknown',
    deploymentEnvironment: env.OTEL_DEPLOYMENT_ENVIRONMENT || env.NODE_ENV || 'development',
    tracesEnabled,
    metricsEnabled,
    logsEnabled,
    tracesEndpoint,
    metricsEndpoint,
    logsEndpoint,
    metricExportIntervalMs: env.OTEL_METRIC_EXPORT_INTERVAL,
    shutdownTimeoutMs: env.OTEL_SHUTDOWN_TIMEOUT_MS,
  };
}
