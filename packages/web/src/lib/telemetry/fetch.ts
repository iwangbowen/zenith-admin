import {
  isSpanContextValid,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
  type Tracer,
} from '@opentelemetry/api';
import type { NativeFetch } from './otlp';
import { normalizeUrlPath, sanitizeTelemetryText } from './sanitize';

export interface FetchRequestMetric {
  method: string;
  path: string;
  statusCode?: number;
  durationMs: number;
  errorType?: string;
}

export interface FetchErrorLog {
  severity: 'ERROR';
  body: string;
  attributes: Record<string, unknown>;
  traceId?: string;
  spanId?: string;
}

export interface FetchInstrumentationOptions {
  fetchImpl: NativeFetch;
  tracer?: Tracer;
  ignoredEndpoints: readonly string[];
  getParentSpan?: () => Span | undefined;
  onRequestMetric?: (input: FetchRequestMetric) => void;
  onErrorLog?: (input: FetchErrorLog) => void;
}

export const IGNORED_FETCH_PATHS = ['/api/analytics', '/api/frontend-errors', '/api/public/cms/telemetry'] as const;

function resolveFetchUrl(input: RequestInfo | URL): URL | null {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, globalThis.location?.href ?? 'http://localhost/');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

export function shouldIgnoreFetchUrl(url: URL, ignoredEndpoints: readonly string[]): boolean {
  const path = url.pathname;
  if (path === '/otel' || path.startsWith('/otel/')) return true;
  if (IGNORED_FETCH_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return true;
  const base = globalThis.location?.href ?? 'http://localhost/';
  for (const endpoint of ignoredEndpoints) {
    try {
      const target = new URL(endpoint, base);
      if (target.origin !== url.origin) continue;
      const targetPath = target.pathname.replace(/\/+$/, '');
      if (!targetPath || path === targetPath || path.startsWith(`${targetPath}/`)) return true;
    } catch {
      const trimmed = endpoint.replace(/\/+$/, '');
      if (url.href === trimmed || url.href.startsWith(`${trimmed}/`)) return true;
    }
  }
  return false;
}

function requestMethod(input: RequestInfo | URL, init: RequestInit | undefined): string {
  const raw = init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
  return (raw || 'GET').toUpperCase().slice(0, 16);
}

function resolveParentContext(getParentSpan?: () => Span | undefined) {
  const parent = getParentSpan?.();
  const parentContext = parent?.spanContext();
  if (parent && parentContext && isSpanContextValid(parentContext)) return trace.setSpan(ROOT_CONTEXT, parent);
  const active = trace.getActiveSpan();
  const activeContext = active?.spanContext();
  if (active && activeContext && isSpanContextValid(activeContext)) return trace.setSpan(ROOT_CONTEXT, active);
  return ROOT_CONTEXT;
}

function formatTraceparent(span: Span): string | null {
  const spanContext = span.spanContext();
  if (!isSpanContextValid(spanContext)) return null;
  return `00-${spanContext.traceId}-${spanContext.spanId}-${(spanContext.traceFlags & 0xff).toString(16).padStart(2, '0')}`;
}

/**
 * 包装全局 fetch：注入 W3C traceparent 并记录 CLIENT Span、时长指标与失败日志。
 * 遥测自身、analytics 和前端错误上报接口不参与采集，避免自激与噪声。
 */
export function createInstrumentedFetch(options: FetchInstrumentationOptions): typeof fetch {
  const baseFetch = options.fetchImpl;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const instrumented = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = resolveFetchUrl(input);
    if (!url || shouldIgnoreFetchUrl(url, options.ignoredEndpoints)) return baseFetch(input, init);

    const method = requestMethod(input, init);
    const path = normalizeUrlPath(url.pathname);
    const startedAt = now();
    const span = options.tracer?.startSpan(
      `${method} ${path}`,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          'http.request.method': method,
          'url.path': path,
          'url.scheme': url.protocol.replace(':', ''),
          'server.address': url.hostname,
        },
      },
      resolveParentContext(options.getParentSpan),
    );
    const spanContext = span?.spanContext();
    const correlated = Boolean(spanContext && isSpanContextValid(spanContext));

    let nextInit = init;
    if (span) {
      const headers = new Headers(
        init?.headers ?? (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined),
      );
      const traceparent = formatTraceparent(span);
      if (traceparent && !headers.has('traceparent')) headers.set('traceparent', traceparent);
      const traceState = spanContext?.traceState?.serialize();
      if (traceState && !headers.has('tracestate')) headers.set('tracestate', traceState);
      nextInit = { ...(init ?? {}), headers };
    }

    const finishFailure = (error: unknown): never => {
      const durationMs = now() - startedAt;
      const errorName =
        error && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : 'Error';
      const rawMessage =
        error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
          ? error.message
          : '';
      const aborted = errorName === 'AbortError';
      const errorMessage = sanitizeTelemetryText(rawMessage || String(error), 256);
      try {
        if (span) {
          if (aborted) {
            span.setAttribute('http.request.aborted', true);
          } else {
            span.setAttribute('error.type', errorName);
            span.recordException({ name: errorName, message: errorMessage });
            span.setStatus({ code: SpanStatusCode.ERROR, message: errorMessage || errorName });
          }
        }
        if (!aborted) {
          options.onErrorLog?.({
            severity: 'ERROR',
            body: `${errorName}: ${method} ${path}`,
            attributes: {
              'frontend.error.type': 'network_error',
              'error.type': errorName,
              'http.request.method': method,
              'url.path': path,
            },
            ...(correlated && spanContext ? { traceId: spanContext.traceId, spanId: spanContext.spanId } : {}),
          });
        }
        options.onRequestMetric?.({
          method,
          path,
          durationMs,
          ...(aborted ? {} : { errorType: errorName }),
        });
      } catch {
        /* 遥测回调异常不得影响业务请求 */
      } finally {
        span?.end();
      }
      throw error;
    };

    try {
      return baseFetch(input, nextInit).then(
        (response) => {
          const durationMs = now() - startedAt;
          try {
            if (span) {
              span.setAttribute('http.response.status_code', response.status);
              if (response.status >= 500) {
                span.setAttribute('error.type', String(response.status));
                span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${response.status}` });
              }
            }
            if (response.status >= 500) {
              options.onErrorLog?.({
                severity: 'ERROR',
                body: `HTTP ${response.status} ${method} ${path}`,
                attributes: {
                  'frontend.error.type': 'http_error',
                  'http.request.method': method,
                  'url.path': path,
                  'http.response.status_code': response.status,
                },
                ...(correlated && spanContext ? { traceId: spanContext.traceId, spanId: spanContext.spanId } : {}),
              });
            }
            options.onRequestMetric?.({ method, path, statusCode: response.status, durationMs });
          } catch {
            /* 遥测回调异常不得影响业务请求 */
          } finally {
            span?.end();
          }
          return response;
        },
        (error) => finishFailure(error),
      );
    } catch (error) {
      return finishFailure(error);
    }
  };

  return instrumented as typeof fetch;
}
