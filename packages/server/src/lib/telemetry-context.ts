import {
  context,
  isSpanContextValid,
  propagation,
  ROOT_CONTEXT,
  SpanStatusCode,
  trace,
  type AttributeValue,
  type Attributes,
  type Context,
  type Link,
} from '@opentelemetry/api';

export interface PersistedOtelContext {
  traceParent: string | null;
  traceState: string | null;
}

/** The active OTel trace ID, if the current execution is inside a valid span. */
export function currentOtelTraceId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext && isSpanContextValid(spanContext) ? spanContext.traceId : undefined;
}

/** The active OTel span ID, if available. */
export function currentOtelSpanId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext && isSpanContextValid(spanContext) ? spanContext.spanId : undefined;
}

/** Capture a serializable W3C parent context for a queued/eventual operation. */
export function currentPersistedOtelContext(): PersistedOtelContext {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return { traceParent: null, traceState: null };
  return {
    traceParent: `00-${spanContext.traceId}-${spanContext.spanId}-${(spanContext.traceFlags & 1).toString(16).padStart(2, '0')}`,
    traceState: spanContext.traceState?.serialize() || null,
  };
}

function extractPersistedContext(persisted: PersistedOtelContext | null | undefined): Context | null {
  if (!persisted?.traceParent) return null;
  const carrier: Record<string, string> = { traceparent: persisted.traceParent };
  if (persisted.traceState) carrier.tracestate = persisted.traceState;
  return propagation.extract(ROOT_CONTEXT, carrier, {
    get: (input, key) => input[key],
    keys: (input) => Object.keys(input),
  });
}

const ASYNC_SPAN_ATTRIBUTE_LIMIT = 12;
const ASYNC_SPAN_VALUE_LIMIT = 128;

function boundedAttributes(attributes: Attributes | undefined): Attributes {
  if (!attributes) return {};
  return Object.fromEntries(
    Object.entries(attributes)
      .slice(0, ASYNC_SPAN_ATTRIBUTE_LIMIT)
      .flatMap(([key, value]): Array<[string, AttributeValue]> => {
        if (value === undefined) return [];
        if (typeof value === 'string') return [[key, value.slice(0, ASYNC_SPAN_VALUE_LIMIT)]];
        if (typeof value === 'number' || typeof value === 'boolean') return [[key, value]];
        if (Array.isArray(value)) {
          return [
            [
              key,
              value
                .slice(0, 8)
                .map((item) =>
                  typeof item === 'string' ? item.slice(0, ASYNC_SPAN_VALUE_LIMIT) : item,
                ) as AttributeValue,
            ],
          ];
        }
        return [];
      }),
  );
}

async function executeInSpan<T>(
  span: {
    recordException(value: unknown): void;
    setStatus(value: { code: SpanStatusCode; message: string }): void;
    end(): void;
  },
  fn: () => T | Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    span.recordException(error instanceof Error ? error : String(error));
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: error instanceof Error ? error.message.slice(0, ASYNC_SPAN_VALUE_LIMIT) : 'async_operation_failed',
    });
    throw error;
  } finally {
    span.end();
  }
}

/**
 * Run an asynchronous boundary in a bounded manual child span.
 * The caller must first restore any persisted remote context and business context;
 * this helper only creates the child span and keeps the handler as its active scope.
 */
export function withAsyncSpan<T>(name: string, fn: () => T | Promise<T>, attributes?: Attributes): Promise<T> {
  const tracer = trace.getTracer('zenith.server');
  return Promise.resolve(
    tracer.startActiveSpan(name, { attributes: boundedAttributes(attributes) }, async (span) =>
      executeInSpan(span, fn),
    ),
  );
}

export interface PersistedBusinessSpanOptions {
  /**
   * Prefer the currently active span (for example pg-boss process span) as parent.
   * Persisted context is then only a fallback when no active span exists.
   */
  preferActive?: boolean;
  /** When restoring persisted context and another active trace exists, attach a Span Link to it. */
  linkCurrent?: boolean;
}

/**
 * Start a business span with explicit async context precedence:
 * - direct queue jobs set preferActive to keep the pg-boss process span as parent;
 * - ledger workers restore the business trace and link the trigger span.
 */
export function withPersistedBusinessSpan<T>(
  name: string,
  persisted: PersistedOtelContext | null | undefined,
  fn: () => T | Promise<T>,
  attributes?: Attributes,
  options?: PersistedBusinessSpanOptions,
): Promise<T> {
  const tracer = trace.getTracer('zenith.server');
  const activeSpanContext = trace.getActiveSpan()?.spanContext();
  const hasActiveSpan = Boolean(activeSpanContext && isSpanContextValid(activeSpanContext));
  const spanOptions: { attributes: Attributes; links?: Link[] } = { attributes: boundedAttributes(attributes) };

  if (options?.preferActive && hasActiveSpan) {
    return Promise.resolve(tracer.startActiveSpan(name, spanOptions, async (span) => executeInSpan(span, fn)));
  }

  const persistedContext = extractPersistedContext(persisted);
  if (!persistedContext) {
    return Promise.resolve(tracer.startActiveSpan(name, spanOptions, async (span) => executeInSpan(span, fn)));
  }

  if (options?.linkCurrent && hasActiveSpan && activeSpanContext) {
    const persistedSpan = spanContextFromContext(persistedContext);
    if (
      persistedSpan &&
      (activeSpanContext.traceId !== persistedSpan.traceId || activeSpanContext.spanId !== persistedSpan.spanId)
    ) {
      spanOptions.links = [{ context: activeSpanContext }];
    }
  }

  return Promise.resolve(
    tracer.startActiveSpan(name, spanOptions, persistedContext, async (span) => executeInSpan(span, fn)),
  );
}

function spanContextFromContext(ctx: Context) {
  const spanContext = trace.getSpanContext(ctx);
  return spanContext && isSpanContextValid(spanContext) ? spanContext : null;
}

/** Restore one business trace for a batch while linking sibling source traces and the current trigger span. */
export function withPersistedBusinessBatchSpan<T>(
  name: string,
  persistedItems: readonly (PersistedOtelContext | null | undefined)[],
  fn: () => T | Promise<T>,
  attributes?: Attributes,
  options?: { linkCurrent?: boolean },
): Promise<T> {
  const tracer = trace.getTracer('zenith.server');
  const spanOptions: { attributes: Attributes; links?: Link[] } = { attributes: boundedAttributes(attributes) };
  const links: Link[] = [];
  const seen = new Set<string>();
  let parentContext: Context | null = null;
  let parentTraceId: string | undefined;
  let parentSpanId: string | undefined;

  for (const item of persistedItems) {
    const extracted = extractPersistedContext(item);
    if (!extracted) continue;
    const spanContext = spanContextFromContext(extracted);
    if (!spanContext) continue;
    if (!parentContext) {
      parentContext = extracted;
      parentTraceId = spanContext.traceId;
      parentSpanId = spanContext.spanId;
      continue;
    }
    const key = `${spanContext.traceId}:${spanContext.spanId}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push({ context: spanContext });
    }
  }

  if (options?.linkCurrent) {
    const active = trace.getActiveSpan()?.spanContext();
    if (active && isSpanContextValid(active) && (active.traceId !== parentTraceId || active.spanId !== parentSpanId)) {
      const key = `${active.traceId}:${active.spanId}`;
      if (!seen.has(key)) {
        seen.add(key);
        links.push({ context: active });
      }
    }
  }

  if (!parentContext) {
    return Promise.resolve(tracer.startActiveSpan(name, spanOptions, async (span) => executeInSpan(span, fn)));
  }
  if (links.length > 0) spanOptions.links = links.slice(0, 32);
  return Promise.resolve(
    tracer.startActiveSpan(name, spanOptions, parentContext, async (span) => executeInSpan(span, fn)),
  );
}

/** Record an exception on the active span (used by HTTP/global error boundaries). */
export function recordActiveSpanError(error: unknown): void {
  const span = trace.getActiveSpan();
  if (!span) return;
  try {
    span.recordException(error instanceof Error ? error : String(error));
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: error instanceof Error ? error.message.slice(0, ASYNC_SPAN_VALUE_LIMIT) : 'operation_failed',
    });
  } catch {
    /* observability must never affect error handling */
  }
}

/** Ensure queue sends outside business/HTTP spans still have a producer parent span. */
export function withQueueProducerSpan<T>(queue: string, fn: () => T | Promise<T>, attributes?: Attributes): Promise<T> {
  const active = trace.getActiveSpan()?.spanContext();
  if (active && isSpanContextValid(active)) return Promise.resolve(fn());
  return withAsyncSpan('zenith.queue.send', fn, {
    'messaging.system': 'pg-boss',
    'messaging.operation.type': 'send',
    'messaging.destination.name': queue,
    'zenith.queue.name': queue,
    ...attributes,
  });
}

/** Inject the configured W3C propagation context into a Fetch Headers carrier. */
export function injectOtelHeaders(headers: Headers): void {
  propagation.inject(context.active(), headers, {
    set(carrier, key, value) {
      carrier.set(key, value);
    },
  });
}
