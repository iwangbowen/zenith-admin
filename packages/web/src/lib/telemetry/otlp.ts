import type { AttributeValue, Attributes, HrTime, Link, SpanKind } from '@opentelemetry/api';
import type { ReadableSpan, TimedEvent } from '@opentelemetry/sdk-trace-web';

export interface OtlpKeyValue {
  key: string;
  value: Record<string, unknown>;
}

export interface OtlpSpanPayload {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  traceState?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  events?: Array<{ timeUnixNano: string; name: string; attributes: OtlpKeyValue[] }>;
  links?: Array<{
    traceId: string;
    spanId: string;
    traceState?: string;
    attributes?: OtlpKeyValue[];
  }>;
  status: { code: number; message?: string };
}

export interface OtlpLogPayload {
  timeUnixNano: string;
  observedTimeUnixNano: string;
  severityNumber: number;
  severityText: string;
  body: { stringValue: string };
  attributes: OtlpKeyValue[];
  traceId?: string;
  spanId?: string;
}

export const OTLP_SEVERITY = {
  DEBUG: 5,
  INFO: 9,
  WARN: 13,
  ERROR: 17,
  FATAL: 21,
} as const;

const MAX_ATTRIBUTES = 32;
const MAX_ARRAY_VALUES = 8;
const MAX_ATTRIBUTE_KEY = 64;
const MAX_STRING_VALUE = 4096;

export function hrTimeToUnixNano(time: HrTime): string {
  return (BigInt(time[0]) * 1_000_000_000n + BigInt(time[1])).toString();
}

export function millisToUnixNano(millis: number): string {
  return (BigInt(Math.max(0, Math.round(millis))) * 1_000_000n).toString();
}

export function otlpAnyValue(value: unknown): Record<string, unknown> | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return { stringValue: value.slice(0, MAX_STRING_VALUE) };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    const values = value
      .slice(0, MAX_ARRAY_VALUES)
      .map((item) => otlpAnyValue(item))
      .filter((item): item is Record<string, unknown> => Boolean(item));
    return { arrayValue: { values } };
  }
  return undefined;
}

export function otlpAttributes(attributes: Attributes | Record<string, unknown> | undefined): OtlpKeyValue[] {
  if (!attributes) return [];
  const result: OtlpKeyValue[] = [];
  for (const [key, value] of Object.entries(attributes)) {
    if (result.length >= MAX_ATTRIBUTES) break;
    if (value === undefined || value === null) continue;
    const converted = otlpAnyValue(value as AttributeValue);
    if (!converted) continue;
    result.push({ key: key.slice(0, MAX_ATTRIBUTE_KEY), value: converted });
  }
  return result;
}

function convertEvents(events: readonly TimedEvent[]) {
  return events.map((event) => ({
    timeUnixNano: hrTimeToUnixNano(event.time),
    name: event.name,
    attributes: otlpAttributes(event.attributes),
  }));
}

function convertLinks(links: readonly Link[]) {
  return links.map((link) => ({
    traceId: link.context.traceId,
    spanId: link.context.spanId,
    ...(link.context.traceState?.serialize() ? { traceState: link.context.traceState.serialize() } : {}),
    ...(link.attributes ? { attributes: otlpAttributes(link.attributes) } : {}),
  }));
}

export function convertReadableSpan(span: ReadableSpan): OtlpSpanPayload {
  const spanContext = span.spanContext();
  const parent = span.parentSpanContext;
  return {
    traceId: spanContext.traceId,
    spanId: spanContext.spanId,
    ...(parent && parent.spanId ? { parentSpanId: parent.spanId } : {}),
    ...(spanContext.traceState?.serialize() ? { traceState: spanContext.traceState.serialize() } : {}),
    name: span.name,
    // OTel API SpanKind 从 INTERNAL=0 开始，OTLP 的 SPAN_KIND_INTERNAL=1。
    kind: (span.kind as SpanKind) + 1,
    startTimeUnixNano: hrTimeToUnixNano(span.startTime),
    endTimeUnixNano: hrTimeToUnixNano(span.endTime),
    attributes: otlpAttributes(span.attributes),
    ...(span.events.length ? { events: convertEvents(span.events) } : {}),
    ...(span.links.length ? { links: convertLinks(span.links) } : {}),
    status: {
      code: span.status.code ?? 0,
      ...(span.status.message ? { message: span.status.message.slice(0, 512) } : {}),
    },
  };
}

export function buildTracesPayload(
  resourceAttributes: Attributes,
  scope: { name: string; version: string },
  spans: readonly ReadableSpan[],
) {
  if (!spans.length) return null;
  const resource = spans[0]?.resource?.attributes ?? resourceAttributes;
  return {
    resourceSpans: [
      {
        resource: { attributes: otlpAttributes(resource) },
        scopeSpans: [
          {
            scope,
            spans: spans.map(convertReadableSpan),
          },
        ],
      },
    ],
  };
}

export function buildLogsPayload(
  resourceAttributes: Attributes,
  scope: { name: string; version: string },
  records: readonly OtlpLogPayload[],
) {
  if (!records.length) return null;
  return {
    resourceLogs: [
      {
        resource: { attributes: otlpAttributes(resourceAttributes) },
        scopeLogs: [{ scope, logRecords: records }],
      },
    ],
  };
}

export type NativeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * 发送 OTLP/JSON。使用进入遥测模块时捕获的原生 fetch，避免被自身包装拦截；
 * 小载荷使用 keepalive 以便页面隐藏/卸载时仍能完成上报。失败静默忽略。
 */
export async function sendOtlpJson(
  fetchImpl: NativeFetch,
  url: string,
  payload: unknown,
  _keepaliveHint?: boolean,
): Promise<boolean> {
  try {
    const body = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(body).length;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      credentials: 'omit',
      keepalive: bytes <= 60_000,
    });
    return response.ok;
  } catch {
    return false;
  }
}
