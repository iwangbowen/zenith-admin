import { useEffect, useState } from 'react';
import { notFound } from '@tanstack/react-router';
import { ADMIN_CONTEXT_ROUTES } from '@zenith/shared/identity';
import FullPageRetry from '@/components/FullPageRetry';
import PageLoading from '@/components/PageLoading';
import { flattenMenus } from '@/lib/menu-routes';
import { loadPageRegistry, readPageRegistry } from '@/lib/shell-prefetch';
import NotFoundOrForbidden from '@/layouts/admin/NotFoundOrForbidden';
import { userMenuTreeQueryOptions } from '@/hooks/queries/menus';
import type { AppRouterContext } from './app-shell-context';

function LazyRegistryContextPage({ component }: Readonly<{ component: string }>) {
  const [registry, setRegistry] = useState(readPageRegistry);
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (registry) return;
    let cancelled = false;
    setError(undefined);
    void loadPageRegistry().then((next) => {
      if (!cancelled) setRegistry(next);
    }, (reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason : new Error(String(reason)));
    });
    return () => { cancelled = true; };
  }, [attempt, registry]);

  if (error) {
    return (
      <FullPageRetry
        title="页面组件加载失败"
        description="请重试加载页面组件。"
        error={error}
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  }
  if (!registry) return <PageLoading inline />;
  const Component = registry.lazyPageComponent(component);
  if (!Component) return <NotFoundOrForbidden />;
  return <Component />;
}

/** 固定业务深链的路由守卫：在页面渲染前完成菜单授权/权限码校验，失败抛 notFound 走 403/404 路由边界。 */
export function createAdminContextRouteGuard(pattern: string) {
  const definition = ADMIN_CONTEXT_ROUTES.find((route) => route.path === pattern);
  return async ({ context }: { context: AppRouterContext }) => {
    if (!definition) throw notFound();
    const menus = await context.queryClient.ensureQueryData(userMenuTreeQueryOptions());
    const assignedKeys = new Set(flattenMenus(menus ?? []).map((menu) => menu.name));
    const permissions = context.auth?.permissions ?? [];
    const allowed = (!definition.owner || assignedKeys.has(definition.owner))
      && (permissions.includes('*') || definition.anyPermission.some((code) => permissions.includes(code)));
    if (!allowed) throw notFound();
  };
}

/** 固定业务深链（权限受控的隐藏详情页）的懒加载页面组件。 */
export default function AdminContextRoutePage({ component }: Readonly<{ component: string }>) {
  return <LazyRegistryContextPage component={component} />;
}
