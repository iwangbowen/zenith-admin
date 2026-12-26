import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Redis from 'ioredis';
import { SpanStatusCode, trace } from '@opentelemetry/api';

const state = vi.hoisted(() => ({
  enabled: true,
  tracesEnabled: true,
  db: 3,
}));

vi.mock('../config', () => ({
  config: {
    otel: {
      get enabled() {
        return state.enabled;
      },
      get tracesEnabled() {
        return state.tracesEnabled;
      },
    },
    redis: {
      get db() {
        return state.db;
      },
    },
  },
}));
import { instrumentRedisClient } from './redis-instrumentation';

const ACTIVE_CONTEXT = { traceId: '0123456789abcdef0123456789abcdef', spanId: '0123456789abcdef', traceFlags: 1 };

beforeEach(() => {
  state.enabled = true;
  state.tracesEnabled = true;
  vi.spyOn(trace, 'getActiveSpan').mockReturnValue({ spanContext: () => ACTIVE_CONTEXT } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

function fakeClient(sendCommand: (command: { name: string }) => unknown) {
  return { sendCommand } as unknown as Redis & { sendCommand: (command: { name: string }) => Promise<unknown> };
}

describe('instrumentRedisClient', () => {
  it('creates a low-cardinality command span and preserves the result', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    const startSpan = vi.fn(() => span);
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startSpan } as never);
    const client = instrumentRedisClient(fakeClient(async () => 'PONG') as never);
    await expect(client.sendCommand({ name: 'Get' } as never)).resolves.toBe('PONG');
    expect(startSpan).toHaveBeenCalledWith(
      'redis get',
      { attributes: { 'db.system': 'redis', 'db.operation': 'get', 'db.namespace': '3' } },
      expect.anything(),
    );
    expect(span.end).toHaveBeenCalledOnce();

    const scoped = Object.assign(
      fakeClient(async () => 'OK'),
      { options: { db: 7 } },
    );
    await instrumentRedisClient(scoped as never).sendCommand({ name: 'Ping' } as never);
    expect(startSpan).toHaveBeenLastCalledWith(
      'redis ping',
      { attributes: { 'db.system': 'redis', 'db.operation': 'ping', 'db.namespace': '7' } },
      expect.anything(),
    );
  });

  it('records command failures and rethrows', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startSpan: vi.fn(() => span) } as never);
    const error = new Error('redis down');
    const client = instrumentRedisClient(fakeClient(async () => Promise.reject(error)) as never);
    await expect(client.sendCommand({ name: 'Set' } as never)).rejects.toBe(error);
    expect(span.recordException).toHaveBeenCalledWith(error);
    expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR, message: 'redis down' });
    expect(span.end).toHaveBeenCalledOnce();
  });

  it('skips instrumentation without an active span or when traces are disabled', async () => {
    const startSpan = vi.fn();
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startSpan } as never);
    const getActiveSpan = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(undefined);
    const client = instrumentRedisClient(fakeClient(async () => 'ok') as never);
    await expect(client.sendCommand({ name: 'Get' } as never)).resolves.toBe('ok');
    expect(startSpan).not.toHaveBeenCalled();

    getActiveSpan.mockReturnValue({ spanContext: () => ACTIVE_CONTEXT } as never);
    state.tracesEnabled = false;
    await expect(client.sendCommand({ name: 'Get' } as never)).resolves.toBe('ok');
    expect(startSpan).not.toHaveBeenCalled();
  });
});
