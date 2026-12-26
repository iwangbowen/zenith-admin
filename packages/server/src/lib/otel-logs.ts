import {
  context,
  isSpanContextValid,
  logs,
  SeverityNumber,
  trace,
  type Attributes,
  type AnyValue,
} from '@opentelemetry/api';
import { config } from '../config';

type OtelLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

const SEVERITY_BY_LEVEL: Record<OtelLogLevel, { number: SeverityNumber; text: string }> = {
  trace: { number: SeverityNumber.TRACE, text: 'TRACE' },
  debug: { number: SeverityNumber.DEBUG, text: 'DEBUG' },
  info: { number: SeverityNumber.INFO, text: 'INFO' },
  warn: { number: SeverityNumber.WARN, text: 'WARN' },
  error: { number: SeverityNumber.ERROR, text: 'ERROR' },
  fatal: { number: SeverityNumber.FATAL, text: 'FATAL' },
};

const ATTRIBUTE_LIMIT = 16;
const VALUE_LIMIT = 256;
const ATTR_KEY_LIMIT = 64;

function toAnyValue(value: unknown): AnyValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.slice(0, VALUE_LIMIT);
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, 8)
      .map((item) =>
        typeof item === 'string'
          ? item.slice(0, VALUE_LIMIT)
          : typeof item === 'number' || typeof item === 'boolean'
            ? item
            : undefined,
      )
      .filter((item): item is string | number | boolean => item !== undefined);
  }
  return undefined;
}

function buildAttributes(record: Record<string, unknown>): Attributes {
  const attributes: Attributes = {};
  let count = 0;
  for (const [key, value] of Object.entries(record)) {
    if (count >= ATTRIBUTE_LIMIT) break;
    if (key === 'trace_id' || key === 'span_id' || key === 'level') continue;
    const converted = toAnyValue(value);
    if (converted === undefined) continue;
    attributes[key.slice(0, ATTR_KEY_LIMIT)] = converted;
    count += 1;
  }
  return attributes;
}

function nestedError(record: Record<string, unknown>): Error | undefined {
  for (const key of ['err', 'error'] as const) {
    const value = record[key];
    if (value instanceof Error) return value;
  }
  return undefined;
}

let cachedLogger: ReturnType<typeof logs.getLogger> | null = null;

function getLogger(): ReturnType<typeof logs.getLogger> {
  cachedLogger ??= logs.getLogger('zenith.server', config.otel.serviceVersion);
  return cachedLogger;
}

/** Pino → OpenTelemetry Logs bridge. No-op unless OTel logs signal is enabled. */
export function emitOtelLog(level: OtelLogLevel, args: readonly unknown[]): void {
  if (!config.otel.enabled || !config.otel.logsEnabled) return;
  try {
    const severity = SEVERITY_BY_LEVEL[level];
    const logger = getLogger();
    const [first, second, ...rest] = args;
    let body: string;
    let attributes: Attributes = {};
    let exception: Error | undefined;
    if (typeof first === 'string') {
      body = first;
      if (second instanceof Error) exception = second;
      else if (second && typeof second === 'object') {
        const record = second as Record<string, unknown>;
        attributes = buildAttributes(record);
        exception = nestedError(record);
      } else if (second !== undefined) attributes = buildAttributes({ meta: second });
    } else if (first instanceof Error) {
      exception = first;
      body = typeof second === 'string' ? second : first.message;
    } else if (first && typeof first === 'object') {
      const record = first as Record<string, unknown>;
      attributes = buildAttributes(record);
      exception = nestedError(record);
      body =
        typeof second === 'string'
          ? second
          : rest.length > 0
            ? rest.map((part) => (part instanceof Error ? part.message : String(part))).join(' ')
            : '';
    } else {
      body = [first, second, ...rest]
        .filter((part) => part !== undefined && part !== null)
        .map(String)
        .join(' ');
    }
    if (!body) body = 'log';
    const spanContext = trace.getActiveSpan()?.spanContext();
    if (spanContext && isSpanContextValid(spanContext)) {
      attributes.trace_id = spanContext.traceId;
      attributes.span_id = spanContext.spanId;
    }
    logger.emit({
      timestamp: new Date(),
      observedTimestamp: new Date(),
      severityNumber: severity.number,
      severityText: severity.text,
      body: body.slice(0, 2048),
      attributes: { ...attributes, 'log.source': 'pino' },
      exception,
      context: context.active(),
    });
  } catch {
    // Observability must never break business logging.
  }
}
