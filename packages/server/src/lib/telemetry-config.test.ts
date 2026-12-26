import { describe, expect, it } from 'vitest';
import { resolveOtelConfig, type OtelConfigInput } from './telemetry-config';

const base: OtelConfigInput = {
  OTEL_SERVICE_NAME: 'zenith-test',
  OTEL_METRIC_EXPORT_INTERVAL: 60_000,
  OTEL_SHUTDOWN_TIMEOUT_MS: 10_000,
  NODE_ENV: 'test',
  npm_package_version: '1.2.3',
};

describe('resolveOtelConfig', () => {
  it('keeps telemetry disabled by default', () => {
    expect(resolveOtelConfig(base)).toMatchObject({
      enabled: false,
      tracesEnabled: false,
      metricsEnabled: false,
      logsEnabled: false,
      serviceName: 'zenith-test',
      serviceVersion: '1.2.3',
      deploymentEnvironment: 'test',
    });
  });

  it('enables traces when the generic OTLP endpoint is configured', () => {
    const config = resolveOtelConfig({ ...base, OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' });
    expect(config).toMatchObject({
      enabled: true,
      tracesEnabled: true,
      metricsEnabled: false,
      logsEnabled: false,
      tracesEndpoint: 'http://collector:4318',
      metricsEndpoint: 'http://collector:4318',
      logsEndpoint: 'http://collector:4318',
    });
  });

  it('keeps OTEL_ENABLED=true enabling traces by default and respects false', () => {
    expect(resolveOtelConfig({ ...base, OTEL_ENABLED: 'true' })).toMatchObject({
      enabled: true,
      tracesEnabled: true,
      metricsEnabled: false,
      logsEnabled: false,
    });
    expect(
      resolveOtelConfig({ ...base, OTEL_ENABLED: 'false', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' }),
    ).toMatchObject({ enabled: false, tracesEnabled: false, metricsEnabled: false, logsEnabled: false });
  });

  it('enables metrics and logs by signal-specific exporter or endpoint', () => {
    const metricsOnly = resolveOtelConfig({
      ...base,
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://collector:4318/v1/metrics',
    });
    expect(metricsOnly).toMatchObject({
      enabled: true,
      tracesEnabled: false,
      metricsEnabled: true,
      logsEnabled: false,
    });

    const logsOnly = resolveOtelConfig({ ...base, OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://collector:4318/v1/logs' });
    expect(logsOnly).toMatchObject({ enabled: true, tracesEnabled: false, metricsEnabled: false, logsEnabled: true });
  });

  it('allows disabling traces while keeping other signals enabled', () => {
    const config = resolveOtelConfig({
      ...base,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318',
      OTEL_TRACES_EXPORTER: 'none',
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_LOGS_EXPORTER: 'otlp',
    });
    expect(config).toMatchObject({ enabled: true, tracesEnabled: false, metricsEnabled: true, logsEnabled: true });
  });

  it('uses explicit service version and deployment environment overrides', () => {
    expect(
      resolveOtelConfig({
        ...base,
        OTEL_ENABLED: 'true',
        OTEL_SERVICE_VERSION: '9.9.9',
        OTEL_DEPLOYMENT_ENVIRONMENT: 'production',
      }),
    ).toMatchObject({ serviceVersion: '9.9.9', deploymentEnvironment: 'production' });
  });
});
