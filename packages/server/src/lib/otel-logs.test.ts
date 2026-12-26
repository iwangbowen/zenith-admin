import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SeverityNumber, logs, trace } from '@opentelemetry/api';

const state = vi.hoisted(() => ({
  enabled: true,
  logsEnabled: true,
  serviceVersion: '1.0.0',
}));

vi.mock('../config', () => ({ config: { otel: state } }));

import { emitOtelLog } from './otel-logs';

const emit = vi.fn();

beforeEach(() => {
  state.enabled = true;
  state.logsEnabled = true;
  emit.mockReset();
  vi.spyOn(logs, 'getLogger').mockReturnValue({ emit } as never);
});

afterEach(() => vi.restoreAllMocks());

describe('emitOtelLog', () => {
  it('is a no-op when logs are disabled', () => {
    state.logsEnabled = false;
    emitOtelLog('info', ['message']);
    expect(emit).not.toHaveBeenCalled();
    state.logsEnabled = true;
    state.enabled = false;
    emitOtelLog('info', ['message']);
    expect(emit).not.toHaveBeenCalled();
  });

  it('bridges sanitized arguments, exceptions, trace correlation and bounded fields', () => {
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue({
      spanContext: () => ({ traceId: '0123456789abcdef0123456789abcdef', spanId: '0123456789abcdef', traceFlags: 1 }),
    } as never);
    const error = new Error('boom');
    emitOtelLog('error', ['request failed', error, { ignored: true }]);
    expect(emit).toHaveBeenCalledOnce();
    const record = emit.mock.calls[0]?.[0];
    expect(record).toMatchObject({
      severityNumber: SeverityNumber.ERROR,
      severityText: 'ERROR',
      body: 'request failed',
      exception: error,
      attributes: {
        trace_id: '0123456789abcdef0123456789abcdef',
        span_id: '0123456789abcdef',
        'log.source': 'pino',
      },
    });

    emit.mockReset();
    emitOtelLog('warn', [
      { meta: 'x'.repeat(600), longKey: 'y'.repeat(400), nested: { drop: true }, count: 4, ignored: undefined },
      'message',
    ]);
    const second = emit.mock.calls[0]?.[0];
    expect(second.severityNumber).toBe(SeverityNumber.WARN);
    expect(second.body).toBe('message');
    expect(second.attributes.meta).toHaveLength(256);
    expect(second.attributes.longKey).toBe('y'.repeat(256));
    expect(second.attributes.nested).toBeUndefined();
    expect(second.attributes.count).toBe(4);
  });

  it('extracts nested Error values from structured log fields', () => {
    const error = new Error('nested boom');
    emitOtelLog('error', [{ err: error, operation: 'sync' }, 'sync failed']);
    const record = emit.mock.calls[0]?.[0];
    expect(record).toMatchObject({
      body: 'sync failed',
      exception: error,
      attributes: { operation: 'sync' },
    });

    emit.mockReset();
    emitOtelLog('error', ['request failed', { error, requestId: 'r-1' }]);
    const second = emit.mock.calls[0]?.[0];
    expect(second).toMatchObject({
      body: 'request failed',
      exception: error,
      attributes: { requestId: 'r-1' },
    });
  });

  it('maps non-object arguments and never lets exporter failures escape', () => {
    emitOtelLog('debug', [123, null, 'part']);
    const record = emit.mock.calls[0]?.[0];
    expect(record.severityNumber).toBe(SeverityNumber.DEBUG);
    expect(record.body).toBe('123 part');
    emit.mockImplementation(() => {
      throw new Error('exporter down');
    });
    expect(() => emitOtelLog('info', ['message'])).not.toThrow();
  });
});
