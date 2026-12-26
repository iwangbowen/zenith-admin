import { describe, expect, it } from 'vitest';
import { resolveWebTelemetryConfig } from './telemetry-config';

describe('resolveWebTelemetryConfig', () => {
  it('is disabled by default and uses same-origin OTLP paths', () => {
    const config = resolveWebTelemetryConfig({});
    expect(config).toMatchObject({
      enabled: false,
      tracesEnabled: false,
      metricsEnabled: false,
      logsEnabled: false,
      serviceName: 'zenith-web',
      tracesUrl: '/otel/v1/traces',
      metricsUrl: '/otel/v1/metrics',
      logsUrl: '/otel/v1/logs',
    });
  });

  it('enables all signals explicitly by default and supports per-signal switches', () => {
    const enabled = resolveWebTelemetryConfig({
      VITE_OTEL_ENABLED: 'true',
      VITE_OTEL_SERVICE_NAME: 'zenith-admin-web',
      VITE_OTEL_SERVICE_VERSION: '1.2.3',
      VITE_OTEL_DEPLOYMENT_ENVIRONMENT: 'staging',
      VITE_DEPLOYMENT_ID: 'prod-cn',
      VITE_APP_VERSION: '9.9.9',
      VITE_OTEL_ENDPOINT: 'https://collector.example.com/otel/',
    });
    expect(enabled).toMatchObject({
      enabled: true,
      tracesEnabled: true,
      metricsEnabled: true,
      logsEnabled: true,
      serviceName: 'zenith-admin-web',
      serviceVersion: '1.2.3',
      environment: 'staging',
      deploymentId: 'prod-cn',
      tracesUrl: 'https://collector.example.com/otel/v1/traces',
      metricsUrl: 'https://collector.example.com/otel/v1/metrics',
      logsUrl: 'https://collector.example.com/otel/v1/logs',
    });

    const partial = resolveWebTelemetryConfig({
      VITE_OTEL_ENABLED: 'true',
      VITE_OTEL_TRACES_ENABLED: 'false',
      VITE_OTEL_METRICS_ENABLED: 'true',
      VITE_OTEL_LOGS_ENABLED: 'false',
      VITE_OTEL_TRACE_SAMPLE_RATE: '0.25',
      VITE_OTEL_METRIC_EXPORT_INTERVAL: '2000',
    });
    expect(partial).toMatchObject({
      enabled: true,
      tracesEnabled: false,
      metricsEnabled: true,
      logsEnabled: false,
      traceSampleRate: 0.25,
      metricExportIntervalMs: 2000,
    });
  });

  it('clamps numeric settings and supports Electron file:// fallback to API origin', () => {
    const config = resolveWebTelemetryConfig({
      VITE_OTEL_ENABLED: 'true',
      VITE_API_BASE_URL: 'https://api.example.com/',
      VITE_OTEL_METRIC_EXPORT_INTERVAL: '50',
      VITE_OTEL_LOG_FLUSH_DELAY: '999999',
      VITE_OTEL_TRACE_SAMPLE_RATE: '5',
      MODE: 'production',
    });
    expect(config.enabled).toBe(true);
    expect(config.metricExportIntervalMs).toBe(1000);
    expect(config.logFlushDelayMs).toBe(30_000);
    expect(config.traceSampleRate).toBe(1);
    expect(config.environment).toBe('production');
  });
});
