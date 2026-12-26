import type { Context, Span, SpanContext, Tracer } from '@opentelemetry/api';

export interface FakeSpanRecord {
  name: string;
  options: { kind?: number; attributes?: Record<string, unknown> } | undefined;
  parentContext: Context | undefined;
  attributes: Record<string, unknown>;
  status: { code?: number; message?: string } | undefined;
  exceptions: unknown[];
  nameAfterEnd?: string;
  ended: boolean;
}

export interface FakeSpan {
  span: Span;
  record: FakeSpanRecord;
}

export function spanContext(
  traceId = '0123456789abcdef0123456789abcdef',
  spanId = '0123456789abcdef',
  traceFlags = 1,
): SpanContext {
  return { traceId, spanId, traceFlags };
}

export function createFakeTracer(nextContext?: () => SpanContext): {
  tracer: Tracer;
  spans: FakeSpan[];
} {
  const spans: FakeSpan[] = [];
  const tracer = {
    startSpan(
      name: string,
      options?: { kind?: number; attributes?: Record<string, unknown> },
      parentContext?: Context,
    ) {
      const record: FakeSpanRecord = {
        name,
        options,
        parentContext,
        attributes: { ...(options?.attributes ?? {}) },
        status: undefined,
        exceptions: [],
        ended: false,
      };
      const context = nextContext?.() ?? spanContext();
      const span = {
        spanContext: () => context,
        setAttribute(key: string, value: unknown) {
          record.attributes[key] = value;
          return span;
        },
        setAttributes(attributes: Record<string, unknown>) {
          Object.assign(record.attributes, attributes);
          return span;
        },
        addEvent() {
          return span;
        },
        addLink() {
          return span;
        },
        addLinks() {
          return span;
        },
        setStatus(status: { code?: number; message?: string }) {
          record.status = status;
          return span;
        },
        updateName(nextName: string) {
          record.nameAfterEnd = nextName;
          return span;
        },
        end() {
          record.ended = true;
        },
        recordException(exception: unknown) {
          record.exceptions.push(exception);
        },
        isRecording: () => true,
      } as unknown as Span;
      spans.push({ span, record });
      return span;
    },
  } as unknown as Tracer;
  return { tracer, spans };
}
