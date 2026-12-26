import { afterEach, describe, expect, it, vi } from 'vitest';
import { SpanStatusCode } from '@opentelemetry/api';
import { createWebErrorRecorder } from './errors';
import { createFakeTracer } from './test-utils';

afterEach(() => vi.useRealTimers());

describe('web error recorder', () => {
  it('creates error span, correlated log and counter with sanitized fields', () => {
    const { tracer, spans } = createFakeTracer();
    const logs = { record: vi.fn() };
    const metrics = { addCounter: vi.fn() };
    const record = createWebErrorRecorder({
      tracer,
      logs: logs as never,
      metrics: metrics as never,
    });

    record({
      type: 'js_error',
      message: 'failed at https://app.test/page?token=secret with Bearer abc.def',
      stack: 'Error: boom https://app.test/page?token=secret',
      sourceUrl: 'https://app.test/assets/main.js?cache=1',
      lineNo: 12,
      colNo: 34,
    });

    const spanRecord = spans[0]?.record;
    expect(spans[0]?.record.name).toBe('frontend.error');
    expect(spanRecord?.options?.attributes).toMatchObject({
      'error.type': 'js_error',
      'frontend.error.level': 'error',
      'code.filepath': 'https://app.test/assets/main.js',
      'code.lineno': 12,
      'code.colno': 34,
    });
    expect(spanRecord?.status?.code).toBe(SpanStatusCode.ERROR);
    expect(spanRecord?.ended).toBe(true);
    const exception = spanRecord?.exceptions[0] as { name: string; message: string; stack: string };
    expect(exception.name).toBe('js_error');
    expect(exception.message).not.toContain('secret');
    expect(exception.stack).not.toContain('secret');

    expect(logs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'ERROR',
        body: expect.not.stringContaining('secret'),
        traceId: '0123456789abcdef0123456789abcdef',
        spanId: '0123456789abcdef',
      }),
    );
    expect(metrics.addCounter).toHaveBeenCalledWith(
      'frontend.error.count',
      1,
      { 'error.type': 'js_error', 'frontend.error.level': 'error' },
      expect.objectContaining({ unit: '1' }),
    );
  });

  it('maps warnings to WARN logs and deduplicates rapid duplicates', () => {
    vi.useFakeTimers();
    const { tracer, spans } = createFakeTracer();
    const logs = { record: vi.fn() };
    const record = createWebErrorRecorder({ tracer, logs: logs as never });
    record({ type: 'resource_error', level: 'warning', message: 'image failed' });
    record({ type: 'resource_error', level: 'warning', message: 'image failed' });
    expect(spans).toHaveLength(1);
    expect(logs.record).toHaveBeenCalledOnce();
    expect(logs.record).toHaveBeenCalledWith(expect.objectContaining({ severity: 'WARN' }));

    vi.advanceTimersByTime(5001);
    record({ type: 'resource_error', level: 'warning', message: 'image failed' });
    expect(spans).toHaveLength(2);
  });
});
