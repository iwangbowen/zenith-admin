import type { QueryClient } from '@tanstack/react-query';
import { TOKEN_KEY } from '@zenith/shared/core';
import { settingsProjectionContract as settingsContract } from '@zenith/shared/settings/projections';
import { apiQueryOptions } from '@/lib/contract-query';
import { LOOKUP_STALE_TIME } from '@/lib/query';
import { userMenuTreeQueryOptions } from '@/hooks/queries/menus';
import { preferencesQueryOptions } from '@/hooks/queries/preferences';
import { warmMenuIcons } from '@/utils/icons';

/**
 * 已登录用户冷启动的投机预取。
 *
 * 有本地凭证时，将后台壳、内置菜单图标与 `/api/auth/me` 并行加载。
 * DashboardPage 只在根路由预取，深链接继续加载自己的路由。
 * - 只依赖凭证、不依赖用户对象的数据：用户可见菜单树、登录用户设置投影。它们与 hook 使用同一 query key，
 *   预取结果直接被后续挂载的 hook 命中，把「/me → 菜单树 → 布局」的串行链路压成一轮。
 * 凭证已失效时这些请求会与 /me 一样收到 401，由请求层统一处理，预取本身不额外提示。
 */
export function prefetchAdminShell(queryClient: QueryClient): void {
  if (typeof localStorage === 'undefined' || !localStorage.getItem(TOKEN_KEY)) return;
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const path = import.meta.env.VITE_ELECTRON === 'true'
    ? window.location.hash.slice(1).split('?', 1)[0] || '/'
    : window.location.pathname.slice(base.length) || '/';
  if (/^\/(public|oauth|oauth2|enterprise)(\/|$)/.test(path)) return;
  warmMenuIcons();
  void import('@/layouts/AdminLayout').catch(() => {});
  if (path === '/' || path === '/login') void import('@/pages/dashboard/DashboardPage').catch(() => {});
  void queryClient.prefetchQuery(userMenuTreeQueryOptions());
  void queryClient.prefetchQuery(preferencesQueryOptions());
  void queryClient.prefetchQuery(apiQueryOptions(settingsContract.me, { staleTime: LOOKUP_STALE_TIME, requestOptions: { silent: true } }));
}
