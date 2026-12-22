import { ADMIN_CONTEXT_ROUTES } from '@zenith/shared/identity';
import { matchRoutePath } from '@/lib/route-match';

/** 后台壳层固定路由（由 TanStack Router 静态路由承载，不走动态菜单分发器）。 */
export const ADMIN_FIXED_PATHS: ReadonlySet<string> = new Set([
  '/',
  '/profile',
  '/announcements',
  '/inbox',
  '/search',
  '/forbidden',
]);

const ADMIN_CONTEXT_PATHS = ADMIN_CONTEXT_ROUTES.map((route) => route.path);

export function isAdminFixedPath(pathname: string): boolean {
  if (ADMIN_FIXED_PATHS.has(pathname)) return true;
  return ADMIN_CONTEXT_PATHS.some((pattern) => matchRoutePath(pattern, pathname, { end: true }) !== null);
}
