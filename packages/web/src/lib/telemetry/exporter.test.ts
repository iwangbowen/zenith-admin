import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-web';
import { createOtlpSpanExporter } from './exporter';
import type { NativeFetch } from './otlp';

afterEach(() => vi.useRealTimers());

function fakeSpan(): ReadableSpan {
  return {
    name: 'route /home',
    kind: 0,
    spanContext: () => ({
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: '0123456789abcdef',
      traceFlags: 1,
    }),
    startTime: [1, 0],
    endTime: [2, 0],
    attributes: { 'frontend.route': '/home' },
    events: [],
    links: [],
    status: { code: 0 },
    resource: { attributes: { 'service.name': 'zenith-web' } },
    instrumentationScope: { name: 'zenith.web', version: '1.0.0' },
  } as unknown as ReadableSpan;
}

describe('OTLP span exporter', () => {
  it('exports trace payloads and reports success or failure to the processor callback', async () => {
    const body = { ok: true } as Response;
    const fetchImpl = vi.fn<NativeFetch>(async () => body);
    const exporter = createOtlpSpanExporter({
      url: '/otel/v1/traces',
      resourceAttributes: { 'service.name': 'zenith-web' },
      scope: { name: 'zenith.web', version: '1.0.0' },
      fetchImpl,
    });
    const success = vi.fn();
    exporter.export([fakeSpan()], success);
    await vi.waitFor(() => expect(success).toHaveBeenCalled());
    expect(success).toHaveBeenCalledWith({ code: 0 });
    const sent = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(sent).toHaveProperty('resourceSpans');

    const failingFetch = vi.fn<NativeFetch>(async () => new Response(null, { status: 500 }));
    const failing = createOtlpSpanExporter({
      url: '/otel/v1/traces',
      resourceAttributes: {},
      scope: { name: 'zenith.web', version: '1.0.0' },
      fetchImpl: failingFetch,
    });
    const failure = vi.fn();
    failing.export([fakeSpan()], failure);
    await vi.waitFor(() => expect(failure).toHaveBeenCalledWith({ code: 1 }));
  });
});
