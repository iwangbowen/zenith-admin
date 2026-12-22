import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { tracingChannel } from 'node:diagnostics_channel';

export type DbStatementSample = { shape: string; sqlBytes: number; bindBytes: number };
type Observer = (elapsedMs: number, statement?: DbStatementSample) => void;
type TransactionObserver = (part: 'acquire' | 'finish', elapsedMs: number) => void;
const observerScope = new AsyncLocalStorage<{ observe: Observer; statements: boolean; transaction?: TransactionObserver }>();
export function withDbQueryObserver<T>(observe: Observer, fn: () => Promise<T>, statements = false, transaction?: TransactionObserver): Promise<T> {
  return observerScope.run({ observe, statements, transaction }, fn);
}

type DriverTrace = { queued: number; sent: number | null; firstByte: number | null; complete: number | null };
type DriverObserver = (timing: { queueMs: number; firstByteMs: number; receiveMs: number }) => void;
const driverScope = new AsyncLocalStorage<DriverObserver>();
const driverTraces = new WeakMap<DriverTrace, DriverObserver>();
const driverChannel = tracingChannel<DriverTrace>('postgres:query');
const driverHandlers = {
  start(trace: DriverTrace) {
    const observer = driverScope.getStore();
    if (observer) driverTraces.set(trace, observer);
  },
  asyncEnd(trace: DriverTrace) {
    const observe = driverTraces.get(trace);
    if (!observe || trace.sent == null || trace.firstByte == null || trace.complete == null) return;
    observe({
      queueMs: Math.max(0, trace.sent - trace.queued),
      firstByteMs: Math.max(0, trace.firstByte - trace.sent),
      receiveMs: Math.max(0, trace.complete - trace.firstByte),
    });
  },
};
let driverObservers = 0;

/** Opt-in Postgres.js wire timings. Query text and parameters never leave this observer. */
export async function withDbDriverObserver<T>(observe: DriverObserver, run: () => Promise<T>): Promise<T> {
  if (driverObservers++ === 0) driverChannel.subscribe(driverHandlers);
  try {
    return await driverScope.run(observe, run);
  } finally {
    if (--driverObservers === 0) driverChannel.unsubscribe(driverHandlers);
  }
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
  const relation = text.match(/\b(?:into|update|from)\s+"?((?:workflow_|event_|domain_event|numbering_)[a-z_]+)\b/i)?.[1];
  const fingerprint = createHash('sha256').update(text).digest('hex').slice(0, 12);
  return { shape: [operation, relation, fingerprint].filter(Boolean).join('-'), sqlBytes: Buffer.byteLength(text),
    bindBytes: params.reduce<number>((sum, param) => sum + parameterBytes(param), 0) };
}

/**
 * postgres-js Query is lazy: unsafe()/values() construct it, then() executes it.
 * Measure from first execution until driver resolution, including queueing and decoding.
 * Transaction BEGIN/COMMIT sent internally by the driver are intentionally not counted.
 */
function observeQuery(value: unknown, text?: unknown, params?: unknown): unknown {
  const observer = observerScope.getStore();
  if (!observer || !value || typeof value !== 'object' || !('then' in value) || typeof value.then !== 'function') return value;
  const query = value as { then: (...args: unknown[]) => unknown };
  const then = query.then;
  let started = false;
  let finished = false;
  let began = 0;
  query.then = function (fulfilled: unknown, rejected: unknown) {
    if (!started) { started = true; began = performance.now(); }
    const finish = () => {
      if (finished) return;
      finished = true;
      const elapsed = performance.now() - began;
      let sample: DbStatementSample | undefined;
      if (observer.statements && typeof text === 'string') {
        try { sample = statementSample(text, Array.isArray(params) ? params : []); } catch { /* Unsupported diagnostic encoding. */ }
      }
      observer.observe(elapsed, sample);
    };
    return Reflect.apply(then, query, [
      (result: unknown) => { finish(); return typeof fulfilled === 'function' ? fulfilled(result) : result; },
      (error: unknown) => { finish(); if (typeof rejected === 'function') return rejected(error); throw error; },
    ]);
  };
  return query;
}

/** Wrap the public client API, including transaction clients, without patching driver internals. */
export function instrumentPostgresClient<T extends object>(client: T, withTransaction?: (client: object, run: () => unknown) => unknown): T {
  return new Proxy(client, {
    apply(target, thisArg, args) { return observeQuery(Reflect.apply(target as unknown as (...args: unknown[]) => unknown, thisArg, args)); },
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      if (property === 'begin' || property === 'savepoint') return (...args: unknown[]) => {
        const observe = property === 'begin' ? observerScope.getStore()?.transaction : undefined;
        const startedAt = observe ? performance.now() : 0;
        let settlingAt: number | undefined;
        const result = Reflect.apply(value, target, args.map(arg => {
          if (typeof arg !== 'function') return arg;
          return (scoped: object) => {
            const instrumented = instrumentPostgresClient(scoped, withTransaction);
            const run = () => arg(instrumented);
            if (!observe) return withTransaction ? withTransaction(instrumented, run) : run();
            observe('acquire', performance.now() - startedAt);
            return Promise.resolve().then(() => withTransaction ? withTransaction(instrumented, run) : run())
              .finally(() => { settlingAt = performance.now(); });
          };
        }));
        return observe ? Promise.resolve(result).finally(() => {
          observe(settlingAt === undefined ? 'acquire' : 'finish', performance.now() - (settlingAt ?? startedAt));
        }) : result;
      };
      if (property === 'unsafe') return (...args: unknown[]) => observeQuery(Reflect.apply(value, target, args), args[0], args[1]);
      return value.bind(target);
    },
  });
}
