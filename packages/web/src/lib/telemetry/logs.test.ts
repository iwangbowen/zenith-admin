import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveWebTelemetryConfig } from '../telemetry-config';
import { createWebLogsRecorder } from './logs';
import type { NativeFetch } from './otlp';

afterEach(() => vi.useRealTimers());

describe('web logs recorder', () => {
  it('batches OTLP error logs with trace correlation and bounded attributes', async () => {
    const fetchMock = vi.fn<NativeFetch>(async () => new Response(null, { status: 200 }));
    const recorder = createWebLogsRecorder({
      config: resolveWebTelemetryConfig({ VITE_OTEL_ENABLED: 'true' }),
      resourceAttributes: { 'service.name': 'zenith-web', 'zenith.entry': 'member' },
      scope: { name: 'zenith.web', version: '1.0.0' },
      fetchImpl: fetchMock,
    });
    recorder.record({
      severity: 'ERROR',
      body: 'x'.repeat(3000),
      attributes: {
        'frontend.error.type': 'js_error',
        'exception.stacktrace': 's'.repeat(5000),
        ignored: { nested: true },
        count: 2,
      },
      traceId: '0123456789ABCDEF0123456789ABCDEF',
      spanId: '0123456789ABCDEF',
    });
    recorder.record({
      severity: 'WARN',
      body: 'second',
      traceId: 'invalid',
      spanId: 'invalid',
    });
    await expect(recorder.flush()).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/otel/v1/logs');
    const payload = JSON.parse(String(init.body)) as {
      resourceLogs: Array<{
        resource: { attributes: Array<{ key: string }> };
        scopeLogs: Array<{ logRecords: Array<Record<string, unknown>> }>;
      }>;
    };
    expect(payload.resourceLogs[0]?.resource.attributes.map((a) => a.key)).toContain('zenith.entry');
    const records = payload.resourceLogs[0]?.scopeLogs[0]?.logRecords ?? [];
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      severityNumber: 17,
      severityText: 'ERROR',
      traceId: '0123456789abcdef0123456789abcdef',
      spanId: '0123456789abcdef',
      body: { stringValue: 'x'.repeat(2048) },
    });
    const attributes = records[0]?.attributes as Array<{ key: string; value: Record<string, unknown> }>;
    expect(attributes.find((attr) => attr.key === 'exception.stacktrace')?.value.stringValue).toHaveLength(4096);
    expect(attributes.find((attr) => attr.key === 'ignored')).toBeUndefined();
    expect(records[1]?.traceId).toBeUndefined();
    expect(records[1]).toMatchObject({ severityNumber: 13, body: { stringValue: 'second' } });
  });

  it('flushes on the configured interval and caps the queue', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<NativeFetch>(async () => new Response(null, { status: 200 }));
    const recorder = createWebLogsRecorder({
      config: resolveWebTelemetryConfig({ VITE_OTEL_ENABLED: 'true', VITE_OTEL_LOG_FLUSH_DELAY: '1000' }),
      resourceAttributes: {},
      scope: { name: 'zenith.web', version: '1.0.0' },
      fetchImpl: fetchMock,
    });
    for (let index = 0; index < 105; index += 1) recorder.record({ severity: 'INFO', body: `log ${index}` });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledOnce();
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      resourceLogs: Array<{ scopeLogs: Array<{ logRecords: unknown[] }> }>;
    };
    expect(payload.resourceLogs[0]?.scopeLogs[0]?.logRecords).toHaveLength(100);
    recorder.stop();
  });
});
