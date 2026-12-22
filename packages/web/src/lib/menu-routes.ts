import { matchPath } from '@/lib/route-match';
import { ADMIN_SHELL_ROUTES, menuRoutePattern, type Menu } from '@zenith/shared/identity';

/** 固定路由路径，不通过菜单动态加载（导出供路由策略回归测试使用） */
export const FIXED_ROUTES = ADMIN_SHELL_ROUTES;

/**
 * Catch-all 路由守卫：区分 403（页面存在但无权限）和 404（页面不存在）。
 * 通过全量菜单树的 path → component 映射判断当前路径是否对应一个已存在的页面组件。
 */
export function isKnownMenuRoute(path: string, patterns: readonly string[]) {
  return patterns.some((pattern) => matchPath({ path: pattern, end: true }, path) !== null);
}

/** 扁平化菜单以便注册路由 */
export function flattenMenus(menus: Menu[]): Menu[] {
  const routes: Menu[] = [];
  for (const m of menus) {
    const path = menuRoutePattern(m);
    if (path && !m.isExternal) {
      routes.push({ ...m, path });
    }
    if (m.children && m.children.length > 0) {
      routes.push(...flattenMenus(m.children));
    }
  }
  return routes;
}
