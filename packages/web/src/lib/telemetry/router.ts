import { ROOT_CONTEXT, SpanKind, type Span, type Tracer } from '@opentelemetry/api';
import type { TelemetryRouterEvent, TelemetryRouterLike } from '../telemetry-types';
import type { WebMetricsRecorder } from './metrics';
import { normalizeUrlPath, stripUrlQuery } from './sanitize';

export const ROUTE_DURATION_BOUNDS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

export function normalizeRouteTemplate(value: string): string {
  let template = value.trim();
  if (template.startsWith('/__root__')) template = template.slice('/__root__'.length) || '/';
  if (!template.startsWith('/')) template = `/${template}`;
  return template.slice(0, 256);
}

export function resolveRouteTemplate(
  router: TelemetryRouterLike,
  fallbackLocation?: { pathname?: string },
): string | undefined {
  const matches = router.state?.matches ?? [];
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index];
    const candidate = match?.fullPath ?? match?.routeId;
    if (!candidate || candidate === '__root__' || candidate === '/') continue;
    return normalizeRouteTemplate(candidate);
  }
  const pathname = fallbackLocation?.pathname ?? router.state?.resolvedLocation?.pathname;
  return pathname ? normalizeUrlPath(pathname) : undefined;
}

export function createRouterInstrumentation(options: {
  tracer?: Tracer;
  metrics?: WebMetricsRecorder;
  getActiveNavigationSpan?: () => Span | undefined;
  setActiveNavigationSpan?: (span: Span | undefined) => void;
}) {
  return (router: TelemetryRouterLike): (() => void) => {
    let pending: {
      span?: Span;
      startedAt: number;
      key?: string;
    } | null = null;
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    const finishPending = (recordMetric: boolean, event?: TelemetryRouterEvent) => {
      if (!pending) return;
      const current = pending;
      pending = null;
      const location = event?.toLocation ?? router.state?.resolvedLocation ?? router.state?.location;
      const template =
        resolveRouteTemplate(router, location) ??
        (location?.pathname ? normalizeUrlPath(location.pathname) : undefined) ??
        '/';
      const durationMs = Math.max(0, now() - current.startedAt);
      if (current.span) {
        current.span.updateName(`route ${template}`);
        current.span.setAttribute('frontend.route', template);
        current.span.setAttribute('frontend.navigation.duration_ms', Math.round(durationMs));
        current.span.end();
        if (options.getActiveNavigationSpan?.() === current.span) options.setActiveNavigationSpan?.(undefined);
      }
      if (recordMetric && options.metrics) {
        options.metrics.recordDuration(
          'frontend.route.duration',
          durationMs / 1000,
          { 'frontend.route': template },
          {
            bounds: ROUTE_DURATION_BOUNDS,
            unit: 's',
            description: 'Client-side route navigation duration',
          },
        );
      }
    };

    const onBeforeNavigate = (event: TelemetryRouterEvent) => {
      if (event.pathChanged === false) return;
      if (pending) finishPending(false);
      if (!options.tracer && !options.metrics) return;
      const location = event.toLocation ?? router.state?.location;
      const path = normalizeUrlPath(location?.pathname ?? '/');
      const startedAt = now();
      const span = options.tracer?.startSpan(
        `route ${path}`,
        {
          kind: SpanKind.INTERNAL,
          attributes: {
            'frontend.route': path,
            'frontend.navigation.type': 'client',
          },
        },
        ROOT_CONTEXT,
      );
      pending = {
        span,
        startedAt,
        key: stripUrlQuery(location?.href ?? location?.pathname ?? '/'),
      };
      if (span) options.setActiveNavigationSpan?.(span);
    };

    const onResolved = (event: TelemetryRouterEvent) => {
      if (!pending) return;
      const location = event.toLocation ?? router.state?.resolvedLocation ?? router.state?.location;
      const nextKey = stripUrlQuery(location?.href ?? location?.pathname ?? '');
      if (pending.key && nextKey && pending.key !== nextKey) {
        // 重定向后 onResolved 的最终地址与原目标不同，仍以本次导航为同一条 Span 收尾。
        pending.key = nextKey;
      }
      finishPending(true, event);
    };

    const unsubscribeBefore = router.subscribe('onBeforeNavigate', onBeforeNavigate);
    const unsubscribeResolved = router.subscribe('onResolved', onResolved);
    return () => {
      unsubscribeBefore();
      unsubscribeResolved();
      if (pending) finishPending(false);
    };
  };
}
