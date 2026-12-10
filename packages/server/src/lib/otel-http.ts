import type { Tracer } from '@opentelemetry/api';
import { httpInstrumentationMiddleware } from '@hono/otel';
import type { MiddlewareHandler } from 'hono';
import { config } from '../config';
import { getRequestRoute } from './request-helpers';

/**
 * Hono 5 restores the middleware's route index after next(). `@hono/otel` defaults to
 * routePath(c) at finalize time, which would resolve the global `*` middleware route
 * instead of the matched endpoint. Feed it the endpoint template explicitly so spans
 * and the request-duration metric keep a stable, low-cardinality route.
 */
export function createHttpInstrumentationMiddleware(tracer?: Tracer): MiddlewareHandler {
  return httpInstrumentationMiddleware({
    ...(tracer ? { tracer } : {}),
    serviceName: config.otel.serviceName,
    serviceVersion: config.otel.serviceVersion,
    spanNameFactory: (c) => `${c.req.method} ${getRequestRoute(c)}`,
    getRoute: getRequestRoute,
    captureRequestHeaders: ['x-request-id', 'user-agent'],
    captureResponseHeaders: ['x-request-id'],
  });
}
