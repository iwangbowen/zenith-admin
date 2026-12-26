import { propagation, SpanStatusCode, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  currentOtelSpanId,
  currentOtelTraceId,
  withAsyncSpan,
  withPersistedBusinessBatchSpan,
  withPersistedBusinessSpan,
  withQueueProducerSpan,
} from './telemetry-context';

const TRACE_ID = '0123456789abcdef0123456789abcdef';
const SPAN_ID = '0123456789abcdef';

beforeEach(() => {
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
});

afterEach(() => vi.restoreAllMocks());

describe('telemetry context', () => {
  it('reads the active valid OTel span identifiers', () => {
    const getActiveSpan = vi.spyOn(trace, 'getActiveSpan').mockReturnValue({
      spanContext: () => ({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: 1 }),
    } as never);
    expect(currentOtelTraceId()).toBe(TRACE_ID);
    expect(currentOtelSpanId()).toBe(SPAN_ID);
    getActiveSpan.mockRestore();
  });

  it('returns no identifiers outside an active span', () => {
    expect(currentOtelTraceId()).toBeUndefined();
    expect(currentOtelSpanId()).toBeUndefined();
  });

  it('runs the handler in a bounded child span and ends it on success', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    const startActiveSpan = vi.fn((name: string, options: unknown, callback: (span: unknown) => unknown) => {
      expect(name).toBe('test.async');
      expect(options).toMatchObject({
        attributes: { short: 'ok', long: 'x'.repeat(128), values: ['a'.repeat(128), 'b'] },
      });
      return callback(span);
    });
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startActiveSpan } as never);
    await expect(
      withAsyncSpan('test.async', () => 'done', {
        short: 'ok',
        long: 'x'.repeat(300),
        values: ['a'.repeat(300), 'b'],
        ignored: undefined,
      }),
    ).resolves.toBe('done');
    expect(span.end).toHaveBeenCalledOnce();
    expect(span.recordException).not.toHaveBeenCalled();
  });

  it('records failure, marks the span error, ends it, and rethrows', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    vi.spyOn(trace, 'getTracer').mockReturnValue({
      startActiveSpan: vi.fn((_name: string, _options: unknown, callback: (span: unknown) => unknown) =>
        callback(span),
      ),
    } as never);
    const error = new Error('boom');
    await expect(
      withAsyncSpan('test.async', async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(span.recordException).toHaveBeenCalledWith(error);
    expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR, message: 'boom' });
    expect(span.end).toHaveBeenCalledOnce();
  });

  it('restores a persisted business trace and links the current trigger span', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    const activeContext = { traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', spanId: 'bbbbbbbbbbbbbbbb', traceFlags: 1 };
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue({ spanContext: () => activeContext } as never);
    const startActiveSpan = vi.fn(
      (_name: string, _options: unknown, parent: unknown, callback: (span: unknown) => unknown) => {
        expect(trace.getSpanContext(parent as never)).toMatchObject({
          traceId: '11111111111111111111111111111111',
          spanId: '2222222222222222',
        });
        return callback(span);
      },
    );
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startActiveSpan } as never);
    await expect(
      withPersistedBusinessSpan(
        'test.ledger',
        { traceParent: '00-11111111111111111111111111111111-2222222222222222-01', traceState: null },
        () => 'ok',
        { 'zenith.async.kind': 'test' },
        { linkCurrent: true },
      ),
    ).resolves.toBe('ok');
    expect(startActiveSpan).toHaveBeenCalledOnce();
    expect(startActiveSpan.mock.calls[0]?.[1]).toMatchObject({
      attributes: { 'zenith.async.kind': 'test' },
      links: [{ context: activeContext }],
    });
    expect(span.end).toHaveBeenCalledOnce();
  });

  it('prefers the active pg-boss process span for direct jobs and skips persisted parent', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue({
      spanContext: () => ({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: 1 }),
    } as never);
    const startActiveSpan = vi.fn((_name: string, _options: unknown, callback: (span: unknown) => unknown) =>
      callback(span),
    );
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startActiveSpan } as never);
    await withPersistedBusinessSpan(
      'test.job',
      { traceParent: '00-11111111111111111111111111111111-2222222222222222-01', traceState: null },
      () => 'ok',
      undefined,
      { preferActive: true },
    );
    expect(startActiveSpan).toHaveBeenCalledOnce();
    expect(startActiveSpan.mock.calls[0]).toHaveLength(3);
    expect(span.end).toHaveBeenCalledOnce();
  });

  it('restores the first persisted trace for a batch and links unique sibling traces plus trigger', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    const activeContext = { traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', spanId: 'bbbbbbbbbbbbbbbb', traceFlags: 1 };
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue({ spanContext: () => activeContext } as never);
    const startActiveSpan = vi.fn(
      (_name: string, _options: unknown, parent: unknown, callback: (span: unknown) => unknown) => {
        expect(trace.getSpanContext(parent as never)?.traceId).toBe('11111111111111111111111111111111');
        return callback(span);
      },
    );
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startActiveSpan } as never);
    await withPersistedBusinessBatchSpan(
      'test.batch',
      [
        { traceParent: '00-11111111111111111111111111111111-2222222222222222-01', traceState: null },
        { traceParent: '00-11111111111111111111111111111111-2222222222222222-01', traceState: null },
        { traceParent: '00-33333333333333333333333333333333-4444444444444444-01', traceState: null },
        null,
      ],
      () => 'ok',
      undefined,
      { linkCurrent: true },
    );
    const options = startActiveSpan.mock.calls[0]?.[1] as { links?: Array<{ context: { traceId: string } }> };
    expect(options.links?.map((link) => link.context.traceId)).toEqual([
      '33333333333333333333333333333333',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ]);
  });

  it('falls back to the active context when persisted traceparent is invalid', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    const startActiveSpan = vi.fn((_name: string, _options: unknown, callback: (span: unknown) => unknown) =>
      callback(span),
    );
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startActiveSpan } as never);
    await withPersistedBusinessSpan(
      'test.invalid',
      { traceParent: 'not-a-valid-traceparent', traceState: null },
      () => 'ok',
    );
    expect(startActiveSpan).toHaveBeenCalledOnce();
    expect(startActiveSpan.mock.calls[0]).toHaveLength(3);
    expect(span.end).toHaveBeenCalledOnce();
  });

  it('wraps queue sends only when no span is active', async () => {
    const active = {
      recordException: vi.fn(),
      setStatus: vi.fn(),
      spanContext: () => ({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: 1 }),
    };
    const getActiveSpan = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(active as never);
    const startActiveSpan = vi.fn((_name: string, _options: unknown, callback: (span: unknown) => unknown) =>
      callback({ end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() }),
    );
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startActiveSpan } as never);
    await expect(withQueueProducerSpan('demo', () => 'sent')).resolves.toBe('sent');
    expect(startActiveSpan).not.toHaveBeenCalled();

    getActiveSpan.mockReturnValue(undefined);
    await expect(withQueueProducerSpan('demo', () => 'sent')).resolves.toBe('sent');
    expect(startActiveSpan).toHaveBeenCalledWith(
      'zenith.queue.send',
      expect.objectContaining({
        attributes: expect.objectContaining({
          'messaging.system': 'pg-boss',
          'messaging.destination.name': 'demo',
        }),
      }),
      expect.any(Function),
    );
  });
});
