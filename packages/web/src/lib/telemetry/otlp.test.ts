import { describe, expect, it, vi } from 'vitest';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-web';
import { buildTracesPayload, hrTimeToUnixNano, otlpAnyValue, otlpAttributes, sendOtlpJson } from './otlp';
import { sanitizeTelemetryText, sanitizeTelemetryUrl, normalizeUrlPath } from './sanitize';

describe('OTLP JSON encoding', () => {
  it('encodes attribute values without dropping typed scalars or arrays', () => {
    expect(otlpAnyValue('hello')).toEqual({ stringValue: 'hello' });
    expect(otlpAnyValue(42)).toEqual({ intValue: '42' });
    expect(otlpAnyValue(1.5)).toEqual({ doubleValue: 1.5 });
    expect(otlpAnyValue(true)).toEqual({ boolValue: true });
    expect(otlpAnyValue(Number.NaN)).toBeUndefined();
    expect(otlpAnyValue(['a', 1])).toEqual({
      arrayValue: { values: [{ stringValue: 'a' }, { intValue: '1' }] },
    });
    expect(otlpAttributes({ ok: 'yes', skip: undefined, count: 2 })).toEqual([
      { key: 'ok', value: { stringValue: 'yes' } },
      { key: 'count', value: { intValue: '2' } },
    ]);
  });

  it('converts readable spans into OTLP resources, scope spans, events and links', () => {
    const span = {
      name: 'GET /api/items/:id',
      kind: 2,
      spanContext: () => ({
        traceId: '0123456789abcdef0123456789abcdef',
        spanId: '0123456789abcdef',
        traceFlags: 1,
        traceState: undefined,
      }),
      parentSpanContext: { traceId: '11111111111111111111111111111111', spanId: '2222222222222222', traceFlags: 1 },
      startTime: [1_700_000_000, 500_000_000],
      endTime: [1_700_000_001, 0],
      attributes: { 'http.request.method': 'GET', 'http.response.status_code': 200 },
      events: [{ name: 'exception', time: [1_700_000_000, 1], attributes: { 'exception.message': 'boom' } }],
      links: [
        {
          context: { traceId: '33333333333333333333333333333333', spanId: '4444444444444444', traceFlags: 1 },
        },
      ],
      status: { code: 2, message: 'failed' },
      resource: { attributes: { 'service.name': 'zenith-web' } },
      instrumentationScope: { name: 'zenith.web', version: '1.0.0' },
    } as unknown as ReadableSpan;

    expect(hrTimeToUnixNano([1_700_000_000, 500_000_000])).toBe('1700000000500000000');
    const payload = buildTracesPayload({ 'service.name': 'fallback' }, { name: 'zenith.web', version: '1.0.0' }, [
      span,
    ]);
    expect(payload).toMatchObject({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'zenith-web' } }] },
          scopeSpans: [
            {
              scope: { name: 'zenith.web', version: '1.0.0' },
              spans: [
                {
                  traceId: '0123456789abcdef0123456789abcdef',
                  spanId: '0123456789abcdef',
                  parentSpanId: '2222222222222222',
                  name: 'GET /api/items/:id',
                  kind: 3,
                  startTimeUnixNano: '1700000000500000000',
                  endTimeUnixNano: '1700000001000000000',
                  status: { code: 2, message: 'failed' },
                },
              ],
            },
          ],
        },
      ],
    });
    const converted = payload?.resourceSpans[0].scopeSpans[0].spans[0];
    expect(converted?.events?.[0]).toMatchObject({ name: 'exception' });
    expect(converted?.links?.[0]).toMatchObject({
      traceId: '33333333333333333333333333333333',
      spanId: '4444444444444444',
    });
  });

  it('sends JSON with keepalive for small payloads and never throws on transport errors', async () => {
    const okFetch = vi.fn(async () => new Response(null, { status: 200 }));
    await expect(sendOtlpJson(okFetch, '/otel/v1/traces', { test: 1 })).resolves.toBe(true);
    expect(okFetch).toHaveBeenCalledWith(
      '/otel/v1/traces',
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'omit',
        keepalive: true,
      }),
    );
    const failFetch = vi.fn(async () => new Response(null, { status: 503 }));
    await expect(sendOtlpJson(failFetch, '/otel/v1/traces', { test: 1 })).resolves.toBe(false);
    const throwFetch = vi.fn(async () => {
      throw new TypeError('offline');
    });
    await expect(sendOtlpJson(throwFetch, '/otel/v1/traces', { test: 1 })).resolves.toBe(false);
  });
});

describe('telemetry sanitization', () => {
  it('redacts credentials, query strings and normalizes identifier-heavy paths', () => {
    expect(
      sanitizeTelemetryText('failed https://host/path?token=secret with Bearer abc.def password=hunter2'),
    ).not.toContain('secret');
    expect(sanitizeTelemetryText('contact user@example.com or 13800138000')).toBe('contact *** or ***');
    expect(sanitizeTelemetryUrl('https://host/a/b?token=secret#frag')).toBe('https://host/a/b');
    expect(normalizeUrlPath('/api/users/42/items/0123456789abcdef0123456789abcdef')).toBe('/api/users/:id/items/:id');
  });
});
