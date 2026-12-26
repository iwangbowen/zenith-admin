import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpanStatusCode, trace } from '@opentelemetry/api';

const otel = vi.hoisted(() => ({ enabled: true, tracesEnabled: true }));
vi.mock('../config', () => ({ config: { otel } }));

import { instrumentPostgresClient, withDbQueryObserver } from './query-metrics';

class LazyQuery implements PromiseLike<unknown> {
  resolve!: (value: unknown) => void;
  reject!: (reason: unknown) => void;
  private readonly result = new Promise<unknown>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });
  values() {
    return this;
  }
  then<TResult1 = unknown, TResult2 = never>(
    fulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
    rejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.result.then(fulfilled, rejected);
  }
}

function clientFor(query: LazyQuery) {
  const client = Object.assign(() => query, {
    unsafe: (_text?: string, _params?: unknown[]) => query,
    begin: async <T>(fn: (client: never) => Promise<T>): Promise<T> => fn(client as never),
    savepoint: async <T>(fn: (client: never) => Promise<T>): Promise<T> => fn(client as never),
  });
  return client;
}

const ACTIVE_CONTEXT = { traceId: '0123456789abcdef0123456789abcdef', spanId: '0123456789abcdef', traceFlags: 1 };

beforeEach(() => {
  otel.enabled = true;
  otel.tracesEnabled = true;
  vi.spyOn(trace, 'getActiveSpan').mockReturnValue({ spanContext: () => ACTIVE_CONTEXT } as never);
});

afterEach(() => vi.restoreAllMocks());

describe('postgres query OTel spans', () => {
  it('traces only operation and table names, never SQL parameters', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    const startSpan = vi.fn(() => span);
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startSpan } as never);
    const query = new LazyQuery();
    const client = instrumentPostgresClient(clientFor(query));
    const promise = client
      .unsafe('select * from users where email = $1', ['secret@example.com'])
      .then((value) => value);
    query.resolve('rows');
    await expect(promise).resolves.toBe('rows');
    expect(startSpan).toHaveBeenCalledWith(
      'db.query select',
      {
        attributes: {
          'db.system': 'postgresql',
          'db.operation': 'select',
          'db.sql.table': 'users',
        },
      },
      expect.anything(),
    );
    expect(JSON.stringify(startSpan.mock.calls)).not.toContain('secret@example.com');
    expect(span.end).toHaveBeenCalledOnce();
  });

  it('marks failed queries and ends the span once', async () => {
    const span = { end: vi.fn(), recordException: vi.fn(), setStatus: vi.fn() };
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startSpan: vi.fn(() => span) } as never);
    const query = new LazyQuery();
    const client = instrumentPostgresClient(clientFor(query));
    const error = Object.assign(new Error('duplicate key value (email)=(secret@example.com)'), {
      code: '23505',
    });
    const seen: number[] = [];
    await withDbQueryObserver(
      (elapsed) => seen.push(elapsed),
      async () => {
        const pending = client.unsafe('insert into users (email) values ($1)', ['x']).then((value) => value);
        query.reject(error);
        await expect(pending).rejects.toBe(error);
      },
    );
    expect(seen).toHaveLength(1);
    expect(span.recordException).toHaveBeenCalledWith({
      name: 'Error',
      message: 'database_query_failed (code 23505)',
    });
    expect(span.setStatus).toHaveBeenCalledWith({
      code: SpanStatusCode.ERROR,
      message: 'database_query_failed (code 23505)',
    });
    expect(JSON.stringify(span.setStatus.mock.calls)).not.toContain('secret@example.com');
    expect(span.end).toHaveBeenCalledOnce();
  });

  it('does not create spans without an active parent span or when traces are disabled', async () => {
    const startSpan = vi.fn();
    vi.spyOn(trace, 'getTracer').mockReturnValue({ startSpan } as never);
    const getActiveSpan = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(undefined);
    const query = new LazyQuery();
    query.resolve('ok');
    await expect(
      instrumentPostgresClient(clientFor(query))
        .unsafe('select 1')
        .then((v) => v),
    ).resolves.toBe('ok');
    expect(startSpan).not.toHaveBeenCalled();

    getActiveSpan.mockReturnValue({ spanContext: () => ACTIVE_CONTEXT } as never);
    otel.tracesEnabled = false;
    const second = new LazyQuery();
    second.resolve('ok');
    await expect(
      instrumentPostgresClient(clientFor(second))
        .unsafe('select 1')
        .then((v) => v),
    ).resolves.toBe('ok');
    expect(startSpan).not.toHaveBeenCalled();
  });
});
