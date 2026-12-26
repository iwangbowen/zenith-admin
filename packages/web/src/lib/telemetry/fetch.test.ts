import { describe, expect, it, vi } from 'vitest';
import { ROOT_CONTEXT, SpanStatusCode, trace } from '@opentelemetry/api';
import { createInstrumentedFetch, shouldIgnoreFetchUrl } from './fetch';
import type { NativeFetch } from './otlp';
import { createFakeTracer, spanContext } from './test-utils';

function response(status: number) {
  return new Response(null, { status });
}

describe('instrumented fetch', () => {
  it('injects W3C traceparent and tracestate without exposing query strings', async () => {
    const { tracer, spans } = createFakeTracer(() => ({
      traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      spanId: 'bbbbbbbbbbbbbbbb',
      traceFlags: 1,
      traceState: { serialize: () => 'vendor=1' } as never,
    }));
    const fetchImpl = vi.fn<NativeFetch>(async () => response(200));
    const onRequestMetric = vi.fn();
    const fetchFn = createInstrumentedFetch({
      fetchImpl,
      tracer,
      ignoredEndpoints: ['/otel/v1/traces'],
      onRequestMetric,
    });
    const result = await fetchFn('/api/users/42?token=secret', { method: 'GET' });
    expect(result.status).toBe(200);
    expect(spans[0]?.record.name).toBe('GET /api/users/:id');
    expect(spans[0]?.record.options?.attributes).toMatchObject({
      'http.request.method': 'GET',
      'url.path': '/api/users/:id',
    });
    expect(JSON.stringify(spans[0]?.record.options?.attributes)).not.toContain('secret');
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.get('traceparent')).toBe('00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01');
    expect(headers.get('tracestate')).toBe('vendor=1');
    expect(spans[0]?.record.attributes['http.response.status_code']).toBe(200);
    expect(spans[0]?.record.ended).toBe(true);
    expect(onRequestMetric).toHaveBeenCalledWith({
      method: 'GET',
      path: '/api/users/:id',
      statusCode: 200,
      durationMs: expect.any(Number),
    });
  });

  it('does not overwrite caller traceparent and ignores telemetry, analytics and error reporting endpoints', async () => {
    const { tracer, spans } = createFakeTracer();
    const fetchImpl = vi.fn<NativeFetch>(async () => response(200));
    const fetchFn = createInstrumentedFetch({ fetchImpl, tracer, ignoredEndpoints: ['/otel/v1/traces'] });

    const customHeaders = new Headers({ traceparent: '00-11111111111111111111111111111111-2222222222222222-01' });
    await fetchFn('/api/items', { headers: customHeaders });
    const firstInit = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect((firstInit.headers as Headers).get('traceparent')).toBe(
      '00-11111111111111111111111111111111-2222222222222222-01',
    );

    for (const url of [
      '/otel/v1/traces',
      '/api/analytics/events',
      '/api/frontend-errors',
      '/api/public/cms/telemetry',
    ]) {
      await fetchFn(url, { method: 'POST' });
    }
    expect(spans).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    const ignoredInit = fetchImpl.mock.calls[2]?.[1];
    expect(ignoredInit).toEqual({ method: 'POST' });
  });

  it('uses navigation span as parent when no active span exists', async () => {
    const { tracer, spans } = createFakeTracer();
    const parentSpan = { spanContext: () => spanContext('11111111111111111111111111111111', '2222222222222222') };
    const fetchImpl = vi.fn<NativeFetch>(async () => response(200));
    const fetchFn = createInstrumentedFetch({
      fetchImpl,
      tracer,
      ignoredEndpoints: [],
      getParentSpan: () => parentSpan as never,
    });
    await fetchFn('/api/items');
    const parentContext = spans[0]?.record.parentContext;
    expect(trace.getSpan(parentContext ?? ROOT_CONTEXT)).toBe(parentSpan);
  });

  it('marks 5xx and network errors on span, logs and metrics; ignores AbortError noise', async () => {
    const { tracer, spans } = createFakeTracer();
    const onRequestMetric = vi.fn();
    const onErrorLog = vi.fn();
    const failing = createInstrumentedFetch({
      fetchImpl: vi.fn<NativeFetch>(async () => response(503)),
      tracer,
      ignoredEndpoints: [],
      onRequestMetric,
      onErrorLog,
    });
    await expect(failing('/api/orders')).resolves.toHaveProperty('status', 503);
    expect(spans[0]?.record.status).toEqual({ code: SpanStatusCode.ERROR, message: 'HTTP 503' });
    expect(spans[0]?.record.attributes['error.type']).toBe('503');
    expect(onErrorLog).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'ERROR',
        body: 'HTTP 503 GET /api/orders',
        traceId: '0123456789abcdef0123456789abcdef',
        spanId: '0123456789abcdef',
      }),
    );

    const networkError = new TypeError('Failed to fetch');
    const rejecting = createInstrumentedFetch({
      fetchImpl: vi.fn<NativeFetch>(async () => {
        throw networkError;
      }),
      tracer,
      ignoredEndpoints: [],
      onRequestMetric,
      onErrorLog,
    });
    await expect(rejecting('/api/orders')).rejects.toBe(networkError);
    const errorSpan = spans[1]?.record;
    expect(errorSpan?.attributes['error.type']).toBe('TypeError');
    expect(errorSpan?.status).toEqual({ code: SpanStatusCode.ERROR, message: 'Failed to fetch' });
    expect(errorSpan?.exceptions[0]).toEqual({ name: 'TypeError', message: 'Failed to fetch' });
    expect(errorSpan?.ended).toBe(true);
    expect(onErrorLog).toHaveBeenCalledWith(
      expect.objectContaining({ attributes: expect.objectContaining({ 'frontend.error.type': 'network_error' }) }),
    );

    onErrorLog.mockReset();
    const abortError = new DOMException('aborted', 'AbortError');
    const aborting = createInstrumentedFetch({
      fetchImpl: vi.fn<NativeFetch>(async () => {
        throw abortError;
      }),
      tracer,
      ignoredEndpoints: [],
      onErrorLog,
    });
    await expect(aborting('/api/orders')).rejects.toBe(abortError);
    expect(spans[2]?.record.attributes['http.request.aborted']).toBe(true);
    expect(onErrorLog).not.toHaveBeenCalled();
  });

  it('still records metrics and logs for failed requests when tracing is disabled', async () => {
    const onRequestMetric = vi.fn();
    const onErrorLog = vi.fn();
    const fetchFn = createInstrumentedFetch({
      fetchImpl: vi.fn<NativeFetch>(async () => response(500)),
      ignoredEndpoints: [],
      onRequestMetric,
      onErrorLog,
    });
    await fetchFn('/api/orders');
    expect(onRequestMetric).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 500, path: '/api/orders' }));
    expect(onErrorLog).toHaveBeenCalledWith(expect.objectContaining({ body: 'HTTP 500 GET /api/orders' }));
  });

  it('identifies ignored endpoints including absolute collector endpoints', () => {
    expect(shouldIgnoreFetchUrl(new URL('https://web.test/otel/v1/logs'), [])).toBe(true);
    expect(shouldIgnoreFetchUrl(new URL('https://collector.test/v1/traces'), ['https://collector.test'])).toBe(true);
    expect(shouldIgnoreFetchUrl(new URL('https://api.test/api/users'), ['https://collector.test'])).toBe(false);
  });
});
