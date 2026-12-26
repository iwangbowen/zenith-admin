import { metrics, type Attributes, type Counter, type Histogram } from '@opentelemetry/api';
import type { MiddlewareHandler } from 'hono';
import { config } from '../config';
import { getRequestRoute } from './request-helpers';

let requestCounter: Counter | null = null;
let requestDuration: Histogram | null = null;

function getInstruments(): { counter: Counter; duration: Histogram } {
  if (!requestCounter || !requestDuration) {
    const meter = metrics.getMeter('zenith.server', config.otel.serviceVersion);
    requestCounter = meter.createCounter('http.server.request.count', {
      description: 'Total inbound HTTP server requests',
      unit: '1',
    });
    requestDuration = meter.createHistogram('http.server.request.duration', {
      description: 'Inbound HTTP server request duration',
      unit: 's',
    });
  }
  return { counter: requestCounter, duration: requestDuration };
}

export function recordHttpServerMetric(input: {
  method: string;
  route: string;
  statusCode: number;
  durationMs: number;
}): void {
  if (!config.otel.enabled || !config.otel.metricsEnabled) return;
  try {
    const attributes: Attributes = {
      'http.request.method': input.method.slice(0, 16),
      'http.route': input.route.slice(0, 256),
      'http.response.status_code': input.statusCode,
    };
    const { counter, duration } = getInstruments();
    counter.add(1, attributes);
    duration.record(Math.max(input.durationMs, 0) / 1000, attributes);
  } catch {
    /* metrics must never affect request handling */
  }
}

export const httpOtelMetricsMiddleware: MiddlewareHandler = async (c, next) => {
  if (!config.otel.enabled || !config.otel.metricsEnabled) {
    await next();
    return;
  }
  const startedAt = performance.now();
  try {
    await next();
    recordHttpServerMetric({
      method: c.req.method,
      route: getRequestRoute(c),
      statusCode: c.res.status || 200,
      durationMs: performance.now() - startedAt,
    });
  } catch (error) {
    recordHttpServerMetric({
      method: c.req.method,
      route: getRequestRoute(c),
      statusCode: 500,
      durationMs: performance.now() - startedAt,
    });
    throw error;
  }
};
