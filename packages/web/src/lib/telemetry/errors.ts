import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Span, type Tracer } from '@opentelemetry/api';
import type { FrontendErrorTelemetryInput } from '../telemetry-types';
import type { WebLogsRecorder } from './logs';
import type { WebMetricsRecorder } from './metrics';
import { sanitizeTelemetryText, sanitizeTelemetryUrl } from './sanitize';

export function createWebErrorRecorder(deps: {
  tracer?: Tracer;
  logs?: WebLogsRecorder;
  metrics?: WebMetricsRecorder;
  getParentSpan?: () => Span | undefined;
}): (input: FrontendErrorTelemetryInput) => void {
  const recent = new Map<string, number>();
  const DEDUP_TTL_MS = 5_000;

  return (input) => {
    try {
      const type = sanitizeTelemetryText(input.type || 'error', 64) || 'error';
      const level = input.level === 'warning' ? 'warning' : 'error';
      const message = sanitizeTelemetryText(input.message || input.type || 'Unknown error', 512);
      const stack = input.stack ? sanitizeTelemetryText(input.stack, 4096) : undefined;
      const componentStack = input.componentStack ? sanitizeTelemetryText(input.componentStack, 2048) : undefined;
      const sourceUrl = sanitizeTelemetryUrl(input.sourceUrl, 512);
      const now = Date.now();
      const dedupeKey = `${type}|${message}|${sourceUrl ?? ''}|${input.lineNo ?? ''}|${input.colNo ?? ''}`;
      const last = recent.get(dedupeKey);
      if (last !== undefined && now - last < DEDUP_TTL_MS) return;
      recent.set(dedupeKey, now);
      if (recent.size > 100) recent.clear();

      const parent = deps.getParentSpan?.();
      const parentContext = parent ? trace.setSpan(ROOT_CONTEXT, parent) : ROOT_CONTEXT;
      let errorSpan: Span | undefined;
      if (deps.tracer) {
        errorSpan = deps.tracer.startSpan(
          'frontend.error',
          {
            kind: SpanKind.INTERNAL,
            attributes: {
              'error.type': type,
              'frontend.error.level': level,
              ...(sourceUrl ? { 'code.filepath': sourceUrl } : {}),
              ...(Number.isSafeInteger(input.lineNo) ? { 'code.lineno': input.lineNo as number } : {}),
              ...(Number.isSafeInteger(input.colNo) ? { 'code.colno': input.colNo as number } : {}),
            },
          },
          parentContext,
        );
        errorSpan.recordException({
          name: type,
          message,
          ...(stack ? { stack } : {}),
        });
        errorSpan.setStatus({ code: SpanStatusCode.ERROR, message: message.slice(0, 128) });
      }

      const spanContext = errorSpan?.spanContext() ?? parent?.spanContext();
      const canCorrelate = Boolean(spanContext && trace.isSpanContextValid(spanContext));

      deps.metrics?.addCounter(
        'frontend.error.count',
        1,
        { 'error.type': type, 'frontend.error.level': level },
        { unit: '1', description: 'Frontend application errors' },
      );

      deps.logs?.record({
        severity: level === 'warning' ? 'WARN' : 'ERROR',
        body: `${type}: ${message}`,
        attributes: {
          'frontend.error.type': type,
          'frontend.error.level': level,
          ...(sourceUrl ? { 'code.filepath': sourceUrl } : {}),
          ...(Number.isSafeInteger(input.lineNo) ? { 'code.lineno': input.lineNo as number } : {}),
          ...(Number.isSafeInteger(input.colNo) ? { 'code.colno': input.colNo as number } : {}),
          ...(stack ? { 'exception.stacktrace': stack } : {}),
          ...(componentStack ? { 'frontend.component_stack': componentStack } : {}),
        },
        ...(canCorrelate && spanContext ? { traceId: spanContext.traceId, spanId: spanContext.spanId } : {}),
      });

      errorSpan?.end();
    } catch {
      /* 遥测异常不得影响应用错误处理 */
    }
  };
}
