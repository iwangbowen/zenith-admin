import { notFound } from '@tanstack/react-router';
import { ADMIN_CONTEXT_ROUTES } from '@zenith/shared/identity';
import { userMenuTreeQueryOptions } from '@/hooks/queries/menus';
import { flattenMenus } from '@/lib/menu-routes';
import type { AppRouterContext } from './app-shell-context';

/**
 * 固定业务深链的路由守卫：在页面渲染前完成菜单授权/权限码校验，
 * 失败抛 notFound 交由路由级 NotFoundOrForbidden 边界呈现 403/404。
 */
export function createAdminContextRouteGuard(pattern: string) {
  const definition = ADMIN_CONTEXT_ROUTES.find((route) => route.path === pattern);
  return async ({ context }: { context: AppRouterContext }) => {
    if (!definition) throw notFound();
    const menus = await context.queryClient.ensureQueryData(userMenuTreeQueryOptions());
    const assignedKeys = new Set(flattenMenus(menus ?? []).map((menu) => menu.name));
    const permissions = context.auth?.permissions ?? [];
    const allowed =
      (!definition.owner || assignedKeys.has(definition.owner)) &&
      (permissions.includes('*') || definition.anyPermission.some((code) => permissions.includes(code)));
    if (!allowed) throw notFound();
  };
}
