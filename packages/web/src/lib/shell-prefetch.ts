import { lazy, type ComponentType } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { TOKEN_KEY } from '@zenith/shared/core';
import { menuRoutePattern, type Menu } from '@zenith/shared/identity';
import { matchPath } from '@/lib/route-match';
import { settingsProjectionContract as settingsContract } from '@zenith/shared/settings/projections';
import { apiQueryOptions } from '@/lib/contract-query';
import { LOOKUP_STALE_TIME } from '@/lib/query';
import { userMenuTreeQueryOptions } from '@/hooks/queries/menus';
import { authSessionQueryOptions } from '@/hooks/queries/auth';
import { dashboardStatsQueryOptions } from '@/hooks/queries/dashboard';
import { preferencesQueryOptions } from '@/hooks/queries/preferences';
import { warmMenuIcons } from '@/utils/icons';
import { hasPostLoginHome } from '@/lib/post-login';

let pageRegistry: typeof import('@/utils/page-registry') | undefined;
let pageRegistryRequest: Promise<typeof import('@/utils/page-registry')> | undefined;

export function readPageRegistry() {
  return pageRegistry;
}

export function loadPageRegistry() {
  pageRegistryRequest ??= import('@/utils/page-registry').then(
    (registry) => {
      pageRegistry = registry;
      return registry;
    },
    (error) => {
      pageRegistryRequest = undefined;
      throw error;
    },
  );
  return pageRegistryRequest;
}

const pageComponentPreloads = new Map<string, Promise<unknown>>();

/** 菜单悬停/聚焦时预加载对应页面 chunk，避免首次导航才发起请求。 */
export function preloadPageComponent(component?: string | null): void {
  if (!component || pageComponentPreloads.has(component)) return;
  const request = loadPageRegistry()
    .then(({ resolvePageLoader }) => resolvePageLoader(component)?.())
    .catch(() => {
      pageComponentPreloads.delete(component);
    });
  pageComponentPreloads.set(component, request);
}

function createPreloadedRoute<Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>) {
  let component: ComponentType<Props> | undefined;
  let pending: ReturnType<typeof load> | undefined;
  const preload = () => {
    pending ??= load().then(
      (module) => {
        component = module.default;
        return module;
      },
      (error) => {
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
  const Lazy = lazy(preload);

  // A resolved import still suspends on the first React.lazy read. Use the preloaded component directly when it is ready.
  return { preload, resolve: () => component ?? Lazy };
}

export const adminShellRoutes = {
  layout: createPreloadedRoute(() => import('@/layouts/AdminLayout')),
  dashboard: createPreloadedRoute(() => import('@/pages/dashboard/DashboardPage')),
};

let adminAppRequest: Promise<unknown> | undefined;
/** 登录后壳层已拆为独立 chunk：已登录冷启动与登录成功时并行预热，避免首帧后再排队下载。 */
export function preloadAdminApp(): Promise<unknown> {
  adminAppRequest ??= import('@/AdminApp').catch((error) => {
    adminAppRequest = undefined;
    throw error;
  });
  return adminAppRequest;
}

function findMenuComponent(menus: readonly Menu[], pathname: string): string | undefined {
  for (const menu of menus) {
    const pattern = menuRoutePattern(menu);
    if (!menu.isExternal && pattern && menu.component && matchPath({ path: pattern, end: true }, pathname))
      return menu.component;
    const child = menu.children && findMenuComponent(menu.children, pathname);
    if (child) return child;
  }
}

type SessionPermissions = { permissions: readonly string[] };

function prefetchShellResources(
  queryClient: QueryClient,
  path: string,
  session: Promise<SessionPermissions | undefined> | null,
): void {
  warmMenuIcons();
  void preloadAdminApp().catch(() => {});
  void adminShellRoutes.layout.preload().catch(() => {});
  if (path === '/' || path === '/login') {
    void adminShellRoutes.dashboard.preload().catch(() => {});
    void queryClient.prefetchQuery(userMenuTreeQueryOptions());
    if (path === '/' && !hasPostLoginHome() && session) {
      void session
        .then((result) => {
          if (result?.permissions.includes('*')) return queryClient.prefetchQuery(dashboardStatsQueryOptions());
        })
        .catch(() => {});
    }
  } else {
    void Promise.all([loadPageRegistry(), queryClient.fetchQuery(userMenuTreeQueryOptions())])
      .then(([{ resolvePageLoader }, menus]) => {
        const loader = resolvePageLoader(findMenuComponent(menus, path));
        return loader?.();
      })
      .catch(() => {});
  }
  void queryClient.prefetchQuery(preferencesQueryOptions());
  void queryClient.prefetchQuery(
    apiQueryOptions(settingsContract.me, { staleTime: LOOKUP_STALE_TIME, requestOptions: { silent: true } }),
  );
}

/**
 * 已登录用户冷启动的投机预取。
 *
 * 有本地凭证时，将后台壳、内置菜单图标与 `/api/auth/me` 并行加载。
 * 根路径预取首页，菜单深链接在授权菜单返回后立即预取对应页面。
 * - 只依赖凭证、不依赖用户对象的数据：用户可见菜单树、登录用户设置投影。它们与 hook 使用同一 query key，
 *   预取结果直接被后续挂载的 hook 命中，把「/me → 菜单树 → 布局」的串行链路压成一轮。
 * 凭证已失效时这些请求会与 /me 一样收到 401，由请求层统一处理，预取本身不额外提示。
 */
export function prefetchAdminShell(queryClient: QueryClient): void {
  if (typeof localStorage === 'undefined' || !localStorage.getItem(TOKEN_KEY)) return;
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const path =
    import.meta.env.VITE_ELECTRON === 'true'
      ? window.location.hash.slice(1).split('?', 1)[0] || '/'
      : window.location.pathname.slice(base.length) || '/';
  if (/^\/(public|oauth|oauth2|enterprise)(\/|$)/.test(path)) return;
  const session = queryClient.fetchQuery(authSessionQueryOptions());
  void session.catch(() => {});
  prefetchShellResources(queryClient, path, session);
}

/**
 * 登录成功后的并行预热：/auth/me 已由会话查询发起，这里只启动菜单树、偏好、设置与页面 chunk，
 * 避免登录后串行经历 /me → 菜单/偏好/设置 → 渲染。
 */
export function prefetchLoggedInShell(
  queryClient: QueryClient,
  session: Promise<SessionPermissions | undefined>,
): void {
  if (typeof localStorage === 'undefined' || !localStorage.getItem(TOKEN_KEY)) return;
  prefetchShellResources(queryClient, '/', session);
}
