import type { Tracer } from '@opentelemetry/api';
import type { MiddlewareHandler } from 'hono';
import { config } from '../config';
import { getRequestRoute } from './request-helpers';

/**
 * Hono 5 restores the middleware's route index after next(). `@hono/otel` defaults to
 * routePath(c) at finalize time, which would resolve the global `*` middleware route
 * instead of the matched endpoint. Feed it the endpoint template explicitly so spans
 * and the request-duration metric keep a stable, low-cardinality route.
 *
 * `@hono/otel` 及其语义约定依赖只在首次启用时经动态 import 加载，避免未启用 OTel 的进程
 * 在启动阶段加载完整观测 SDK 模块图。
 */
export function createHttpInstrumentationMiddleware(tracer?: Tracer): MiddlewareHandler {
  let inner: MiddlewareHandler | null = null;
  return async (c, next) => {
    if (!inner) {
      const { httpInstrumentationMiddleware } = await import('@hono/otel');
      inner = httpInstrumentationMiddleware({
        ...(tracer ? { tracer } : {}),
        serviceName: config.otel.serviceName,
        serviceVersion: config.otel.serviceVersion,
        spanNameFactory: (ctx) => `${ctx.req.method} ${getRequestRoute(ctx)}`,
        getRoute: getRequestRoute,
        captureRequestHeaders: ['x-request-id', 'user-agent'],
        captureResponseHeaders: ['x-request-id'],
      });
    }
    return inner(c, next);
  };
}
