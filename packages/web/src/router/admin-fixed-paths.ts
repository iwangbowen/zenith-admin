/** 后台壳层固定路由（由 TanStack Router 静态路由承载，不走动态菜单分发器）。 */
export const ADMIN_FIXED_PATHS: ReadonlySet<string> = new Set([
  '/',
  '/profile',
  '/announcements',
  '/inbox',
  '/search',
  '/forbidden',
]);

export function isAdminFixedPath(pathname: string): boolean {
  return ADMIN_FIXED_PATHS.has(pathname);
}
