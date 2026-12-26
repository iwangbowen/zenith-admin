import type { Attributes, Span, Tracer } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  WebTracerProvider,
  type Sampler,
} from '@opentelemetry/sdk-trace-web';
import { onCLS, onFCP, onINP, onLCP, onTTFB, type Metric } from 'web-vitals';
import { randomUUID } from '@zenith/shared/core';
import type {
  FrontendErrorTelemetryInput,
  TelemetryRouterLike,
  WebTelemetryRuntime,
  WebTelemetryRuntimeOptions,
} from '../telemetry-types';
import { createWebErrorRecorder } from './errors';
import { createOtlpSpanExporter } from './exporter';
import { createInstrumentedFetch } from './fetch';
import { createWebLogsRecorder } from './logs';
import { createWebMetricsRecorder } from './metrics';
import { createRouterInstrumentation } from './router';
import { sanitizeTelemetryText, sanitizeTelemetryUrl } from './sanitize';

const SCOPE_NAME = 'zenith.web';
const HTTP_DURATION_BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];
const VITAL_DESCRIPTIONS: Record<Metric['name'], string> = {
  CLS: 'Cumulative Layout Shift',
  FCP: 'First Contentful Paint',
  INP: 'Interaction to Next Paint',
  LCP: 'Largest Contentful Paint',
  TTFB: 'Time to First Byte',
};

function createSampler(rate: number): Sampler {
  if (rate >= 1) return new AlwaysOnSampler();
  if (rate <= 0) return new AlwaysOffSampler();
  return new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(rate) });
}

function resolveInstanceId(deploymentId: string): string {
  const storageKey = `zenith_otel_instance_id:${deploymentId}`;
  try {
    const existing = sessionStorage.getItem(storageKey);
    if (existing) return existing;
    const created = randomUUID();
    sessionStorage.setItem(storageKey, created);
    return created;
  } catch {
    return randomUUID();
  }
}

function installGlobalErrorCapture(recordError: (input: FrontendErrorTelemetryInput) => void): void {
  if (typeof globalThis.addEventListener !== 'function') return;
  globalThis.addEventListener(
    'error',
    (event) => {
      const target = event.target as (HTMLElement & { src?: string; href?: string }) | null;
      if (target && target !== (globalThis as unknown as EventTarget) && target.tagName) {
        const rawUrl = target.src || target.href || '';
        if (!rawUrl) return;
        recordError({
          type: 'resource_error',
          level: 'warning',
          message: `Resource failed: ${target.tagName.toLowerCase()} ${sanitizeTelemetryUrl(rawUrl) ?? ''}`.trim(),
          sourceUrl: rawUrl,
        });
        return;
      }
      if (!event.message || event.message === 'Script error.') return;
      const filename = event.filename ?? '';
      if (filename.startsWith('chrome-extension://') || filename.startsWith('moz-extension://')) return;
      if (event.message.includes('ResizeObserver loop')) return;
      recordError({
        type: 'js_error',
        message: event.message,
        stack: event.error instanceof Error ? event.error.stack : undefined,
        sourceUrl: event.filename,
        lineNo: event.lineno,
        colNo: event.colno,
      });
    },
    true,
  );
  globalThis.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as unknown;
    if (reason instanceof DOMException && reason.name === 'AbortError') return;
    if (reason instanceof Error && reason.name === 'AbortError') return;
    recordError({
      type: 'promise_rejection',
      message: reason instanceof Error ? reason.message : sanitizeTelemetryText(reason ?? 'Unhandled rejection', 512),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });
}

export function createWebTelemetryRuntime(options: WebTelemetryRuntimeOptions): WebTelemetryRuntime {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const scope = { name: SCOPE_NAME, version: options.serviceVersion };
  const resourceAttributes: Attributes = {
    'service.name': options.serviceName,
    'service.version': options.serviceVersion,
    'deployment.environment.name': options.environment,
    'service.instance.id': resolveInstanceId(options.deploymentId),
    'zenith.entry': options.entry,
    'zenith.runtime': options.runtime,
    'zenith.deployment.id': options.deploymentId,
  };

  const metrics = options.metricsEnabled
    ? createWebMetricsRecorder({
        config: options,
        resourceAttributes,
        scope,
        fetchImpl: nativeFetch,
      })
    : undefined;
  const logs = options.logsEnabled
    ? createWebLogsRecorder({
        config: options,
        resourceAttributes,
        scope,
        fetchImpl: nativeFetch,
      })
    : undefined;

  let tracer: Tracer | undefined;
  let traceProvider: WebTracerProvider | undefined;
  if (options.tracesEnabled) {
    const exporter = createOtlpSpanExporter({
      url: options.tracesUrl,
      resourceAttributes,
      scope,
      fetchImpl: nativeFetch,
    });
    const processor = new BatchSpanProcessor(exporter, {
      scheduledDelayMillis: 3_000,
      maxQueueSize: 512,
      maxExportBatchSize: 128,
      exportTimeoutMillis: 10_000,
    });
    traceProvider = new WebTracerProvider({
      resource: resourceFromAttributes(resourceAttributes),
      sampler: createSampler(options.traceSampleRate),
      spanLimits: {
        attributeCountLimit: 32,
        attributeValueLengthLimit: 256,
        eventCountLimit: 16,
        linkCountLimit: 8,
      },
      spanProcessors: [processor],
    });
    tracer = traceProvider.getTracer(SCOPE_NAME, options.serviceVersion);
  }

  let activeNavigationSpan: Span | undefined;

  const recordError = createWebErrorRecorder({
    tracer,
    logs,
    metrics,
    getParentSpan: () => activeNavigationSpan,
  });

  const instrumentedFetch = createInstrumentedFetch({
    fetchImpl: nativeFetch,
    tracer,
    getParentSpan: () => activeNavigationSpan,
    ignoredEndpoints: [options.tracesUrl, options.metricsUrl, options.logsUrl],
    onRequestMetric: metrics
      ? ({ method, path, statusCode, durationMs, errorType }) => {
          const attributes: Attributes = { 'http.request.method': method, 'url.path': path };
          if (statusCode !== undefined) attributes['http.response.status_code'] = statusCode;
          if (errorType) attributes['error.type'] = errorType;
          metrics.recordDuration('http.client.request.duration', durationMs / 1000, attributes, {
            bounds: HTTP_DURATION_BOUNDS,
            unit: 's',
            description: 'Browser HTTP request duration',
          });
          if (errorType || (statusCode !== undefined && statusCode >= 500)) {
            metrics.addCounter(
              'frontend.error.count',
              1,
              { 'error.type': errorType ? `http_network_${errorType}` : 'http_5xx' },
              { unit: '1', description: 'Frontend application errors' },
            );
          }
        }
      : undefined,
    onErrorLog: logs
      ? (input) => {
          logs.record(input);
        }
      : undefined,
  });
  if (options.tracesEnabled || options.metricsEnabled || options.logsEnabled) {
    globalThis.fetch = instrumentedFetch;
  }

  if (metrics) {
    const reportMetric = (metric: Metric) => {
      try {
        metrics.recordGauge(
          `web.vitals.${metric.name.toLowerCase()}`,
          metric.value,
          {},
          {
            unit: metric.name === 'CLS' ? '1' : 'ms',
            description: VITAL_DESCRIPTIONS[metric.name],
          },
        );
      } catch {
        /* 指标采集不得影响页面 */
      }
    };
    try {
      onLCP(reportMetric, { reportAllChanges: true });
      onINP(reportMetric, { reportAllChanges: true });
      onCLS(reportMetric, { reportAllChanges: true });
      onFCP(reportMetric);
      onTTFB(reportMetric);
    } catch {
      /* 不支持 PerformanceObserver 的环境忽略 */
    }
  }

  if (options.captureGlobalErrors) installGlobalErrorCapture(recordError);

  const routerInstrument = createRouterInstrumentation({
    tracer,
    metrics,
    getActiveNavigationSpan: () => activeNavigationSpan,
    setActiveNavigationSpan: (span) => {
      activeNavigationSpan = span;
    },
  });
  const instrumentedRouters = new WeakSet<object>();
  const instrumentRouter = (router: TelemetryRouterLike) => {
    if (!options.tracesEnabled && !options.metricsEnabled) return;
    if (instrumentedRouters.has(router)) return;
    instrumentedRouters.add(router);
    routerInstrument(router);
  };

  const flushTelemetry = () => {
    void traceProvider?.forceFlush().catch(() => {});
    void metrics?.flush(true).catch(() => {});
    void logs?.flush(true).catch(() => {});
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushTelemetry();
    });
  }
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', flushTelemetry);
  }

  return {
    instrumentRouter,
    recordError,
  };
}
