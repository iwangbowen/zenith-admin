import { useEffect, useState } from 'react';
import FullPageRetry from '@/components/FullPageRetry';
import PageLoading from '@/components/PageLoading';
import { usePermission } from '@/hooks/usePermission';
import { useCurrentUserMenuTree } from '@/hooks/queries/menus';
import { flattenMenus } from '@/lib/menu-routes';
import { loadPageRegistry, readPageRegistry } from '@/lib/shell-prefetch';
import NotFoundOrForbidden from '@/layouts/admin/NotFoundOrForbidden';
import { ADMIN_CONTEXT_ROUTES } from '@zenith/shared/identity';

function LazyRegistryContextPage({ component, allowed }: Readonly<{ component: string; allowed: boolean }>) {
  const [registry, setRegistry] = useState(readPageRegistry);
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!allowed || registry) return;
    let cancelled = false;
    setError(undefined);
    void loadPageRegistry().then((next) => {
      if (!cancelled) setRegistry(next);
    }, (reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason : new Error(String(reason)));
    });
    return () => { cancelled = true; };
  }, [allowed, attempt, registry]);

  if (!allowed) return <NotFoundOrForbidden />;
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

/** 固定业务深链（权限受控的隐藏详情页）静态路由组件。 */
export default function AdminContextRoutePage({ path, component }: Readonly<{ path: string; component: string }>) {
  const { permissions } = usePermission();
  const menusQuery = useCurrentUserMenuTree();
  const definition = ADMIN_CONTEXT_ROUTES.find((route) => route.path === path);
  if (!definition || menusQuery.isPending) return <PageLoading />;
  if (menusQuery.isError) {
    return (
      <FullPageRetry
        title="导航菜单加载失败"
        description="网络异常或服务暂不可用，请稍后重试。"
        error={menusQuery.error}
        retrying={menusQuery.isFetching}
        onRetry={() => void menusQuery.refetch()}
      />
    );
  }
  const assignedKeys = new Set(flattenMenus(menusQuery.data ?? []).map((menu) => menu.name));
  const allowed = (!definition.owner || assignedKeys.has(definition.owner))
    && (permissions.includes('*') || definition.anyPermission.some((code) => permissions.includes(code)));
  return <LazyRegistryContextPage component={component} allowed={allowed} />;
}
