import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { context, isSpanContextValid, SpanStatusCode, trace } from '@opentelemetry/api';
import { config } from '../config';

export type DbStatementSample = { shape: string; sqlBytes: number; bindBytes: number };
type Observer = (elapsedMs: number, statement?: DbStatementSample) => void;
type TransactionObserver = (part: 'acquire' | 'finish', elapsedMs: number) => void;
const observerScope = new AsyncLocalStorage<{
  observe: Observer;
  statements: boolean;
  transaction?: TransactionObserver;
}>();
export function withDbQueryObserver<T>(
  observe: Observer,
  fn: () => Promise<T>,
  statements = false,
  transaction?: TransactionObserver,
): Promise<T> {
  return observerScope.run({ observe, statements, transaction }, fn);
}

function parameterBytes(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === 'string') return Buffer.byteLength(value);
  if (typeof value === 'object') {
    if (value instanceof Uint8Array) return value.byteLength;
    return Buffer.byteLength(JSON.stringify(value) ?? '');
  }
  return Buffer.byteLength(String(value));
}

/** Size estimates before driver encoding. Only a fingerprint and known application relation names leave the observer. */
function statementSample(text: string, params: readonly unknown[]): DbStatementSample {
  const operation = text.match(/^\s*(select|insert|update|delete|with)\b/i)?.[1]?.toLowerCase() ?? 'other';
  const relation = text.match(
    /\b(?:into|update|from)\s+"?((?:workflow_|event_|domain_event|numbering_)[a-z_]+)\b/i,
  )?.[1];
  const fingerprint = createHash('sha256').update(text).digest('hex').slice(0, 12);
  return {
    shape: [operation, relation, fingerprint].filter(Boolean).join('-'),
    sqlBytes: Buffer.byteLength(text),
    bindBytes: params.reduce<number>((sum, param) => sum + parameterBytes(param), 0),
  };
}

/**
 * postgres-js Query is lazy: unsafe()/values() construct it, then() executes it.
 * Measure from first execution until driver resolution, including queueing and decoding.
 * Transaction BEGIN/COMMIT sent internally by the driver are intentionally not counted.
 */
function queryTraceAttributes(text: unknown): Record<string, string> | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  const operation = text.match(/^\s*(select|insert|update|delete|with|begin|commit|rollback)\b/i)?.[1]?.toLowerCase();
  if (!operation) return null;
  const relation = text.match(/\b(?:from|into|update|join)\s+"?([a-zA-Z_][a-zA-Z0-9_]*)"?/i)?.[1];
  return {
    'db.system': 'postgresql',
    'db.operation': operation,
    ...(relation ? { 'db.sql.table': relation } : {}),
  };
}

function canTraceQuery(): boolean {
  if (!config.otel.enabled || !config.otel.tracesEnabled) return false;
  const active = trace.getActiveSpan()?.spanContext();
  return Boolean(active && isSpanContextValid(active));
}

function observeQuery(value: unknown, text?: unknown, params?: unknown): unknown {
  const observer = observerScope.getStore();
  const traceAttributes = canTraceQuery() ? queryTraceAttributes(text) : null;
  if (!observer && !traceAttributes) return value;
  if (!value || typeof value !== 'object' || !('then' in value) || typeof value.then !== 'function') return value;
  const query = value as { then: (...args: unknown[]) => unknown };
  const then = query.then;
  let started = false;
  let finished = false;
  let began = 0;
  let span: ReturnType<ReturnType<typeof trace.getTracer>['startSpan']> | null = null;
  query.then = function (fulfilled: unknown, rejected: unknown) {
    if (!started) {
      started = true;
      began = performance.now();
      if (traceAttributes) {
        const operation = traceAttributes['db.operation'];
        span = trace
          .getTracer('zenith.server')
          .startSpan(`db.query ${operation}`, { attributes: traceAttributes }, context.active());
      }
    }
    const finish = (error?: unknown) => {
      if (finished) return;
      finished = true;
      const elapsed = performance.now() - began;
      if (span) {
        if (error !== undefined) {
          const detail =
            error instanceof Error
              ? error.message
              : typeof error === 'string' || typeof error === 'number' || typeof error === 'boolean'
                ? String(error)
                : 'database_query_failed';
          span.recordException(error instanceof Error ? error : detail);
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: detail.slice(0, 128),
          });
        }
        span.end();
        span = null;
      }
      if (!observer) return;
      let sample: DbStatementSample | undefined;
      if (observer.statements && typeof text === 'string') {
        try {
          sample = statementSample(text, Array.isArray(params) ? params : []);
        } catch {
          /* Unsupported diagnostic encoding. */
        }
      }
      observer.observe(elapsed, sample);
    };
    return Reflect.apply(then, query, [
      (result: unknown) => {
        finish();
        return typeof fulfilled === 'function' ? fulfilled(result) : result;
      },
      (error: unknown) => {
        finish(error);
        if (typeof rejected === 'function') return rejected(error);
        throw error;
      },
    ]);
  };
  return query;
}

/** Wrap the public client API, including transaction clients, without patching driver internals. */
export function instrumentPostgresClient<T extends object>(
  client: T,
  withTransaction?: (client: object, run: () => unknown) => unknown,
): T {
  return new Proxy(client, {
    apply(target, thisArg, args) {
      const rawArgs = args as unknown[];
      const firstArg = rawArgs[0];
      const text = Array.isArray(firstArg) ? firstArg.join('?') : undefined;
      const params = Array.isArray(firstArg) ? rawArgs.slice(1) : undefined;
      return observeQuery(
        Reflect.apply(target as unknown as (...args: unknown[]) => unknown, thisArg, rawArgs),
        text,
        params,
      );
    },
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      if (property === 'begin' || property === 'savepoint')
        return (...args: unknown[]) => {
          const observe = property === 'begin' ? observerScope.getStore()?.transaction : undefined;
          const startedAt = observe ? performance.now() : 0;
          let settlingAt: number | undefined;
          const result = Reflect.apply(
            value,
            target,
            args.map((arg) => {
              if (typeof arg !== 'function') return arg;
              return (scoped: object) => {
                const instrumented = instrumentPostgresClient(scoped, withTransaction);
                const run = () => arg(instrumented);
                if (!observe) return withTransaction ? withTransaction(instrumented, run) : run();
                observe('acquire', performance.now() - startedAt);
                return Promise.resolve()
                  .then(() => (withTransaction ? withTransaction(instrumented, run) : run()))
                  .finally(() => {
                    settlingAt = performance.now();
                  });
              };
            }),
          );
          return observe
            ? Promise.resolve(result).finally(() => {
                observe(settlingAt === undefined ? 'acquire' : 'finish', performance.now() - (settlingAt ?? startedAt));
              })
            : result;
        };
      if (property === 'unsafe')
        return (...args: unknown[]) => observeQuery(Reflect.apply(value, target, args), args[0], args[1]);
      return value.bind(target);
    },
  });
}
