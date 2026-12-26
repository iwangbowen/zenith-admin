import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { metrics } from '@opentelemetry/api';

const state = vi.hoisted(() => ({
  enabled: true,
  metricsEnabled: true,
  serviceVersion: '1.0.0',
}));

vi.mock('../config', () => ({ config: { otel: state } }));

import { httpOtelMetricsMiddleware, recordHttpServerMetric } from './otel-metrics';

const counterAdd = vi.fn();
const durationRecord = vi.fn();

beforeEach(() => {
  state.enabled = true;
  state.metricsEnabled = true;
  counterAdd.mockReset();
  durationRecord.mockReset();
  vi.spyOn(metrics, 'getMeter').mockReturnValue({
    createCounter: () => ({ add: counterAdd }),
    createHistogram: () => ({ record: durationRecord }),
  } as never);
});

afterEach(() => vi.restoreAllMocks());

describe('OTel HTTP metrics', () => {
  it('records low-cardinality request count and duration', () => {
    recordHttpServerMetric({ method: 'GET', route: '/api/items/:id', statusCode: 200, durationMs: 250 });
    expect(counterAdd).toHaveBeenCalledWith(1, {
      'http.request.method': 'GET',
      'http.route': '/api/items/:id',
      'http.response.status_code': 200,
    });
    expect(durationRecord).toHaveBeenCalledWith(0.25, {
      'http.request.method': 'GET',
      'http.route': '/api/items/:id',
      'http.response.status_code': 200,
    });
  });

  it('does nothing when the metrics signal is disabled', () => {
    state.metricsEnabled = false;
    recordHttpServerMetric({ method: 'GET', route: '/api/items/:id', statusCode: 200, durationMs: 10 });
    expect(counterAdd).not.toHaveBeenCalled();
    expect(durationRecord).not.toHaveBeenCalled();
  });

  it('records the matched route template after Hono restores middleware route state', async () => {
    const app = new Hono();
    app.use('*', httpOtelMetricsMiddleware);
    app.get('/api/items/:id', (c) => c.json({ ok: true }));
    await app.request('/api/items/42');
    expect(counterAdd).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ 'http.route': '/api/items/:id', 'http.request.method': 'GET' }),
    );
    expect(durationRecord).toHaveBeenCalledOnce();
  });

  it('records a 500 when the handler throws and never masks metrics failures', async () => {
    const app = new Hono();
    app.use('*', httpOtelMetricsMiddleware);
    app.get('/api/fail', () => {
      throw new Error('boom');
    });
    app.onError((_error, c) => c.json({ message: 'failed' }, 500));
    await app.request('/api/fail');
    expect(counterAdd).toHaveBeenCalledWith(1, expect.objectContaining({ 'http.response.status_code': 500 }));

    counterAdd.mockImplementation(() => {
      throw new Error('sdk down');
    });
    expect(() =>
      recordHttpServerMetric({ method: 'GET', route: '/api/ok', statusCode: 200, durationMs: 1 }),
    ).not.toThrow();
  });
});
