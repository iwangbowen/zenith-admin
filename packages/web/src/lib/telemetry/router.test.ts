import { describe, expect, it, vi } from 'vitest';
import { createRouterInstrumentation, ROUTE_DURATION_BOUNDS } from './router';
import { createFakeTracer } from './test-utils';
import type { TelemetryRouterEvent, TelemetryRouterLike } from '../telemetry-types';

function createFakeRouter(matches: Array<{ routeId?: string; fullPath?: string }>): {
  router: TelemetryRouterLike;
  emit: (event: string, payload: TelemetryRouterEvent) => void;
} {
  const listeners = new Map<string, Array<(event: TelemetryRouterEvent) => void>>();
  const router: TelemetryRouterLike = {
    subscribe(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const current = listeners.get(event) ?? [];
        listeners.set(
          event,
          current.filter((item) => item !== listener),
        );
      };
    },
    state: { matches },
  };
  return {
    router,
    emit(event, payload) {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    },
  };
}

describe('router instrumentation', () => {
  it('starts a route span, resolves the route template and records navigation duration', () => {
    const { tracer, spans } = createFakeTracer();
    const recordDuration = vi.fn();
    const { router, emit } = createFakeRouter([
      { routeId: '__root__' },
      { routeId: '/users', fullPath: '/users' },
      { routeId: '/users/$id', fullPath: '/users/$id' },
    ]);
    const setActive = vi.fn();
    createRouterInstrumentation({
      tracer,
      metrics: { recordDuration } as never,
      setActiveNavigationSpan: setActive,
      getActiveNavigationSpan: () => spans[0]?.span,
    })(router);

    emit('onBeforeNavigate', { pathChanged: true, toLocation: { pathname: '/users/42', href: '/users/42?tab=1' } });
    expect(spans).toHaveLength(1);
    expect(spans[0]?.record.name).toBe('route /users/:id');
    expect(spans[0]?.record.options?.attributes).toMatchObject({ 'frontend.route': '/users/:id' });
    expect(setActive).toHaveBeenCalledWith(spans[0]?.span);

    emit('onResolved', { pathChanged: true, toLocation: { pathname: '/users/42', href: '/users/42?tab=1' } });
    expect(spans[0]?.record.nameAfterEnd).toBe('route /users/$id');
    expect(spans[0]?.record.attributes).toMatchObject({ 'frontend.route': '/users/$id' });
    expect(spans[0]?.record.ended).toBe(true);
    expect(setActive).toHaveBeenLastCalledWith(undefined);
    expect(recordDuration).toHaveBeenCalledWith(
      'frontend.route.duration',
      expect.any(Number),
      { 'frontend.route': '/users/$id' },
      expect.objectContaining({ bounds: ROUTE_DURATION_BOUNDS, unit: 's' }),
    );
  });

  it('records duration without tracing and ignores query-only changes', () => {
    const recordDuration = vi.fn();
    const { router, emit } = createFakeRouter([{ routeId: '/home', fullPath: '/home' }]);
    createRouterInstrumentation({ metrics: { recordDuration } as never })(router);

    emit('onBeforeNavigate', { pathChanged: false, toLocation: { pathname: '/home', href: '/home?page=2' } });
    emit('onResolved', { pathChanged: false, toLocation: { pathname: '/home', href: '/home?page=2' } });
    expect(recordDuration).not.toHaveBeenCalled();

    emit('onBeforeNavigate', { pathChanged: true, toLocation: { pathname: '/home', href: '/home' } });
    emit('onResolved', { pathChanged: true, toLocation: { pathname: '/home', href: '/home' } });
    expect(recordDuration).toHaveBeenCalledWith(
      'frontend.route.duration',
      expect.any(Number),
      { 'frontend.route': '/home' },
      expect.objectContaining({ bounds: ROUTE_DURATION_BOUNDS }),
    );
  });
});
