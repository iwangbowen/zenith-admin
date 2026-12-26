import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  enabled: false,
  tracesEnabled: false,
  metricsEnabled: false,
  logsEnabled: false,
}));

vi.mock('../config', () => ({
  config: {
    otel: {
      get enabled() {
        return state.enabled;
      },
      get tracesEnabled() {
        return state.tracesEnabled;
      },
      get metricsEnabled() {
        return state.metricsEnabled;
      },
      get logsEnabled() {
        return state.logsEnabled;
      },
      serviceName: 'zenith-test',
      serviceVersion: '1.0.0',
      deploymentEnvironment: 'test',
      metricExportIntervalMs: 60_000,
      shutdownTimeoutMs: 10_000,
    },
    roles: { label: 'all' },
  },
}));
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getTelemetryStatus, initTelemetry, stripSensitiveDbAttributes } from './telemetry';

beforeEach(() => {
  state.enabled = false;
  state.tracesEnabled = false;
  state.metricsEnabled = false;
  state.logsEnabled = false;
});

describe('telemetry status and span sanitization', () => {
  it('reports disabled and starting signal states without loading the SDK', async () => {
    expect(getTelemetryStatus()).toMatchObject({
      status: 'disabled',
      error: null,
      signals: { traces: 'disabled', metrics: 'disabled', logs: 'disabled' },
    });
    await expect(initTelemetry()).resolves.toBe(false);

    state.enabled = true;
    state.tracesEnabled = true;
    state.logsEnabled = true;
    expect(getTelemetryStatus()).toMatchObject({
      status: 'starting',
      error: null,
      signals: { traces: 'starting', metrics: 'disabled', logs: 'starting' },
    });
  });

  it('strips raw SQL attributes from database spans without mutating the source span', () => {
    const source = {
      name: 'pg.query:SELECT zenith_admin',
      attributes: {
        'db.system.name': 'postgresql',
        'db.query.text': 'select * from users where id = $1',
        'db.statement': 'select secret',
        'db.postgresql.values': ['42'],
        'db.namespace': 'zenith_admin',
      },
    };
    const sanitized = stripSensitiveDbAttributes(source);
    expect(sanitized).not.toBe(source);
    expect(sanitized.attributes).toEqual({
      'db.system.name': 'postgresql',
      'db.namespace': 'zenith_admin',
    });
    expect(source.attributes['db.query.text']).toContain('select * from users');

    const unrelated = { attributes: { 'http.request.method': 'GET' } };
    expect(stripSensitiveDbAttributes(unrelated)).toBe(unrelated);
  });
});
