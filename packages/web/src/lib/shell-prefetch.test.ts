import { expect, it, vi } from 'vitest';
import { adminShellRoutes } from './shell-prefetch';

const modules = vi.hoisted(() => ({ dashboard: () => null }));

vi.mock('@/pages/dashboard/DashboardPage', () => ({ default: modules.dashboard }));

it('shares an in-flight route import and exposes its resolved component to the first render', async () => {
  const route = adminShellRoutes.dashboard;
  const lazyRoute = route.resolve();
  expect(lazyRoute).not.toBe(modules.dashboard);

  const pending = route.preload();
  expect(route.preload()).toBe(pending);
  expect(route.resolve()).toBe(lazyRoute);

  await pending;
  expect(route.resolve()).toBe(modules.dashboard);
});
