import type { Tracer } from '@opentelemetry/api';
import type { Context } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { config } from '../config';
import { getRequestRoute } from './request-helpers';

/**
 * Keep server-span URLs free of query strings and replace identifier-heavy path segments
 * with `:id` so tokens are not exported and span cardinality stays bounded.
 */
export function sanitizeHttpSpanUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const pathname = url.pathname
      .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:id')
      .replace(/\/[0-9a-f]{16,}(?=\/|$)/gi, '/:id')
      .replace(/\/\d{2,}(?=\/|$)/g, '/:id');
    return `${url.origin}${pathname || '/'}`;
  } catch {
    return rawUrl.split(/[?#]/, 1)[0] || '/';
  }
}

export interface HttpInstrumentationOptions {
  tracer?: Tracer;
  /** Metrics-only mode: keep duration/active-request metrics without creating spans. */
  disableTracing?: boolean;
}

/**
 * Hono 5 restores the middleware's route index after next(). `@hono/otel` defaults to
 * routePath(c) at finalize time, which would resolve the global `*` middleware route
 * instead of the matched endpoint. Feed it the endpoint template explicitly so spans
 * and the request-duration metric keep a stable, low-cardinality route.
 *
 * `@hono/otel` 及其语义约定依赖只在首次启用时经动态 import 加载，避免未启用 OTel 的进程
 * 在启动阶段加载完整观测 SDK 模块图。
 */
export function createHttpInstrumentationMiddleware(options: HttpInstrumentationOptions = {}): MiddlewareHandler {
  let inner: MiddlewareHandler | null = null;
  return async (c, next) => {
    if (!inner) {
      const { httpInstrumentationMiddleware } = await import('@hono/otel');
      inner = httpInstrumentationMiddleware({
        ...(options.tracer ? { tracer: options.tracer } : {}),
        ...(options.disableTracing ? { disableTracing: true } : {}),
        serviceName: config.otel.serviceName,
        serviceVersion: config.otel.serviceVersion,
        spanNameFactory: (ctx) => `${ctx.req.method} ${getRequestRoute(ctx)}`,
        getRoute: getRequestRoute,
        getUrlFull: (ctx: Context) => sanitizeHttpSpanUrl(ctx.req.url),
        captureRequestHeaders: ['x-request-id', 'user-agent'],
        captureResponseHeaders: ['x-request-id'],
      });
    }
    return inner(c, next);
  };
}
