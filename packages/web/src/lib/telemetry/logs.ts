import type { Attributes } from '@opentelemetry/api';
import {
  buildLogsPayload,
  millisToUnixNano,
  OTLP_SEVERITY,
  otlpAttributes,
  sendOtlpJson,
  type NativeFetch,
  type OtlpLogPayload,
} from './otlp';
import type { WebTelemetryConfig } from '../telemetry-config';

export type WebLogSeverity = keyof typeof OTLP_SEVERITY;

export interface WebLogInput {
  severity: WebLogSeverity;
  body: string;
  attributes?: Attributes | Record<string, unknown>;
  traceId?: string;
  spanId?: string;
}

export interface WebLogsRecorder {
  record(input: WebLogInput): void;
  flush(keepalive?: boolean): Promise<boolean>;
  stop(): void;
}

const MAX_QUEUE = 100;
const MAX_BODY = 2048;
const MAX_ATTRIBUTES = 16;
const MAX_ATTRIBUTE_VALUE = 256;

function boundedAttributes(attributes: Record<string, unknown> | undefined) {
  if (!attributes) return [];
  const limited: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(attributes)) {
    if (count >= MAX_ATTRIBUTES) break;
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') {
      limited[key] = value.slice(0, key === 'exception.stacktrace' ? 4096 : MAX_ATTRIBUTE_VALUE);
    } else if (typeof value === 'number' || typeof value === 'boolean') limited[key] = value;
    else continue;
    count += 1;
  }
  return otlpAttributes(limited);
}

function validTraceId(value: string | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{32}$/i.test(value));
}

function validSpanId(value: string | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{16}$/i.test(value));
}

export function createWebLogsRecorder(options: {
  config: WebTelemetryConfig;
  resourceAttributes: Attributes;
  scope: { name: string; version: string };
  fetchImpl: NativeFetch;
}): WebLogsRecorder {
  let queue: OtlpLogPayload[] = [];
  let inFlight: Promise<boolean> | null = null;

  const flush = (keepalive = false): Promise<boolean> => {
    if (inFlight) return inFlight;
    if (!queue.length) return Promise.resolve(true);
    const batch = queue;
    queue = [];
    const payload = buildLogsPayload(options.resourceAttributes, options.scope, batch);
    if (!payload) return Promise.resolve(true);
    inFlight = sendOtlpJson(options.fetchImpl, options.config.logsUrl, payload, keepalive).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const timer = globalThis.setInterval(() => {
    void flush(false);
  }, options.config.logFlushDelayMs);

  return {
    record(input) {
      if (queue.length >= MAX_QUEUE) queue.shift();
      const traceId = validTraceId(input.traceId) ? input.traceId.toLowerCase() : undefined;
      const spanId = validSpanId(input.spanId) ? input.spanId.toLowerCase() : undefined;
      const now = millisToUnixNano(Date.now());
      queue.push({
        timeUnixNano: now,
        observedTimeUnixNano: now,
        severityNumber: OTLP_SEVERITY[input.severity],
        severityText: input.severity,
        body: { stringValue: input.body.slice(0, MAX_BODY) },
        attributes: boundedAttributes(input.attributes),
        ...(traceId ? { traceId } : {}),
        ...(spanId ? { spanId } : {}),
      });
    },
    flush,
    stop() {
      globalThis.clearInterval(timer);
      void flush(true);
    },
  };
}
