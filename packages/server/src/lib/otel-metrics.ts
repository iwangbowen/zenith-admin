import { metrics, type Attributes, type Counter } from '@opentelemetry/api';
import type { MiddlewareHandler } from 'hono';
import { config } from '../config';
import { getRequestRoute } from './request-helpers';

let requestCounter: Counter | null = null;

function getCounter(): Counter {
  requestCounter ??= metrics
    .getMeter('zenith.server', config.otel.serviceVersion)
    .createCounter('http.server.request.count', {
      description: 'Total inbound HTTP server requests',
      unit: '1',
    });
  return requestCounter;
}

export function recordHttpServerMetric(input: { method: string; route: string; statusCode: number }): void {
  if (!config.otel.enabled || !config.otel.metricsEnabled) return;
  try {
    const attributes: Attributes = {
      'http.request.method': input.method.slice(0, 16),
      'http.route': input.route.slice(0, 256),
      'http.response.status_code': input.statusCode,
    };
    getCounter().add(1, attributes);
  } catch {
    /* metrics must never affect request handling */
  }
}

/**
 * `@hono/otel` already records `http.server.request.duration` and
 * `http.server.active_requests`; this middleware only owns the request counter so the
 * duration histogram is not exported twice under different instrumentation scopes.
 */
export const httpOtelMetricsMiddleware: MiddlewareHandler = async (c, next) => {
  if (!config.otel.enabled || !config.otel.metricsEnabled) {
    await next();
    return;
  }
  try {
    await next();
    recordHttpServerMetric({
      method: c.req.method,
      route: getRequestRoute(c),
      statusCode: c.res.status || 200,
    });
  } catch (error) {
    recordHttpServerMetric({
      method: c.req.method,
      route: getRequestRoute(c),
      statusCode: 500,
    });
    throw error;
  }
};
