import {
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Activity } from 'react';
import { PageRouteProvider, type Location, type PageRouteSnapshot } from '@/lib/page-route-context';
import { matchRoutePath } from '@/lib/route-match';
import { useRawRouterLocation } from '@/lib/router-url-state';
import type { Menu } from '@zenith/shared/identity';
import { ADMIN_CONTEXT_ROUTES } from '@zenith/shared/identity';
import type { RouteAnimation } from '@/hooks/usePreferences';
import { usePermission } from '@/hooks/usePermission';
import { useMenuPaths } from '@/hooks/queries/menus';
import { flattenMenus, isKnownMenuRoute } from '@/lib/menu-routes';
import { loadPageRegistry, readPageRegistry } from '@/lib/shell-prefetch';
import PageLoading from '@/components/PageLoading';
import FullPageRetry from '@/components/FullPageRetry';
import RouteSuspense from '@/layouts/RouteSuspense';
import RouteViewTransition from '@/layouts/RouteViewTransition';

const NotFoundPage = lazy(() => import('@/pages/not-found/NotFoundPage'));
const ForbiddenPage = lazy(() => import('@/pages/forbidden/ForbiddenPage'));
const EmbedPage = lazy(() => import('@/pages/embed/EmbedPage'));

const MAX_CACHE = 10;

function NotFoundOrForbidden() {
  const rawLocation = useRawRouterLocation();
  const allPathsQuery = useMenuPaths();
  if (allPathsQuery.isPending) return <PageLoading />;
  if (allPathsQuery.isError) {
    return (
      <FullPageRetry
        title="页面目录加载失败"
        description="刷新目录后可重新判断此地址的访问状态。"
        error={allPathsQuery.error}
        retrying={allPathsQuery.isFetching}
        onRetry={() => void allPathsQuery.refetch()}
      />
    );
  }
  return isKnownMenuRoute(rawLocation.pathname, allPathsQuery.data) ? <ForbiddenPage /> : <NotFoundPage />;
}

function flattenEmbedMenus(menus: Menu[]): Menu[] {
  const result: Menu[] = [];
  for (const m of menus) {
    if (m.isExternal && m.embed && m.path) result.push(m);
    if (m.children?.length) result.push(...flattenEmbedMenus(m.children));
  }
  return result;
}

function loginVisibleRoutes(menus: Menu[]): Menu[] {
  const routes = flattenMenus(menus);
  const knownPaths = new Set(routes.map((route) => route.path));
  const extra: Menu[] = [
    { id: -13020, parentId: 13000, title: '我的应用', name: 'OpenMyApps', path: '/open-platform/my-apps', component: 'open-platform/my-apps/MyAppsPage', type: 'menu' as const, sort: 2, status: 'enabled' as const, visible: true, createdAt: '', updatedAt: '' },
    { id: -13090, parentId: 13000, title: 'API 调试台', name: 'OpenApiDebug', path: '/open-platform/debug', component: 'open-platform/debug/ApiDebugConsolePage', type: 'menu' as const, sort: 9, status: 'enabled' as const, visible: true, createdAt: '', updatedAt: '' },
  ].filter((route) => !knownPaths.has(route.path));
  return [...routes, ...extra];
}

interface ResolvedPage {
  params: Record<string, string>;
  render: () => ReactNode;
}

type PageResolution =
  | { kind: 'page'; page: ResolvedPage }
  | { kind: 'notFound' }
  | { kind: 'loading' }
  | { kind: 'registryError' };

interface CacheEntry {
  element: ReactElement | null;
  version: number;
  scrollTop: number;
}

function pageScore(pattern: string): number {
  return pattern.split('/').reduce((score, segment) => {
    if (!segment) return score;
    if (segment === '*' || segment === '**' || segment.startsWith(':')) return score;
    return score + 1;
  }, 0);
}

export interface AdminPageHostProps {
  /** 当前是否处于服务端菜单驱动的动态路由；固定壳层路由激活时仅保留隐藏的保活页面。 */
  active: boolean;
  menus: Menu[];
  cacheEnabled: boolean;
  keepAlivePaths: ReadonlySet<string>;
  openPaths: ReadonlySet<string>;
  refreshVersion: Record<string, number>;
  animation?: RouteAnimation;
}

export default function AdminPageHost({
  active,
  menus,
  cacheEnabled,
  keepAlivePaths,
  openPaths,
  refreshVersion,
  animation,
}: Readonly<AdminPageHostProps>) {
  const rawLocation = useRawRouterLocation();
  const pathname = rawLocation.pathname;
  const location = useMemo<Location>(() => ({
    pathname: rawLocation.pathname,
    search: rawLocation.search ? `?${rawLocation.search}` : '',
    hash: rawLocation.hash,
    state: rawLocation.state,
    key: rawLocation.key,
  }), [rawLocation]);
  const { permissions } = usePermission();
  const [registry, setRegistry] = useState(readPageRegistry);
  const [registryError, setRegistryError] = useState<Error>();

  const startRegistry = useCallback(() => {
    setRegistryError(undefined);
    void loadPageRegistry().then(setRegistry, (error) => {
      setRegistryError(error instanceof Error ? error : new Error(String(error)));
    });
  }, []);

  useEffect(() => {
    if (active && !registry) startRegistry();
  }, [active, registry, startRegistry]);

  const dynamicRoutes = useMemo(() => loginVisibleRoutes(menus), [menus]);
  const contextRoutes = useMemo(() => {
    const assignedKeys = new Set(dynamicRoutes.map((menu) => menu.name));
    return ADMIN_CONTEXT_ROUTES.filter((route) => (!route.owner || assignedKeys.has(route.owner))
      && (permissions.includes('*') || route.anyPermission.some((code) => permissions.includes(code))));
  }, [dynamicRoutes, permissions]);
  const embedRoutes = useMemo(() => flattenEmbedMenus(menus), [menus]);

  const resolution = useMemo<PageResolution>(() => {
    if (!active) return { kind: 'notFound' };
    const embed = embedRoutes.find((menu) => pathname === `/embed/${menu.id}`);
    if (embed) {
      return {
        kind: 'page',
        page: { params: {}, render: () => <EmbedPage src={embed.path!} title={embed.title} /> },
      };
    }
    if (!registry) {
      return registryError ? { kind: 'registryError' } : { kind: 'loading' };
    }

    let best: { page: ResolvedPage; score: number } | undefined;
    const consider = (pattern: string, render: () => ReactNode) => {
      const params = matchRoutePath(pattern, pathname, { end: true });
      if (!params) return;
      const score = pageScore(pattern);
      if (!best || score > best.score) {
        best = { score, page: { params, render } };
      }
    };

    for (const route of contextRoutes) {
      const Component = registry.lazyPageComponent(route.component);
      if (!Component) continue;
      consider(route.path, () => <Component />);
    }
    for (const menu of dynamicRoutes) {
      if (!menu.path) continue;
      const Component = registry.lazyPageComponent(menu.component);
      if (!Component) {
        if (matchRoutePath(menu.path, pathname, { end: true })) {
          console.warn(`[Router] Component not found for path: ${menu.path} -> ${menu.component}`);
        }
        continue;
      }
      consider(menu.path, () => <Component />);
    }
    if (best) return { kind: 'page', page: best.page };
    return { kind: 'notFound' };
  }, [active, contextRoutes, dynamicRoutes, embedRoutes, pathname, registry, registryError]);

  const cacheRef = useRef(new Map<string, CacheEntry>());
  const prevPathRef = useRef<string | null>(null);
  const cache = cacheRef.current;
  const currentVersion = refreshVersion[pathname] ?? 0;
  const isCacheable = active && cacheEnabled && resolution.kind === 'page' && keepAlivePaths.has(pathname);

  const createElement = useCallback((page: ResolvedPage, path: string, snapshotLocation: Location): ReactElement => {
    const snapshot: PageRouteSnapshot = {
      pathname: path,
      params: page.params,
      location: snapshotLocation,
    };
    return (
      <PageRouteProvider snapshot={snapshot}>
        <RouteSuspense>
          {page.render()}
        </RouteSuspense>
      </PageRouteProvider>
    );
  }, []);

  if (isCacheable) {
    const existing = cache.get(pathname);
    if (!existing || existing.version !== currentVersion) {
      cache.delete(pathname);
      cache.set(pathname, {
        element: resolution.kind === 'page' ? createElement(resolution.page, pathname, location) : null,
        version: currentVersion,
        scrollTop: existing?.scrollTop ?? 0,
      });
    } else {
      cache.delete(pathname);
      cache.set(pathname, existing);
    }
  } else if (active) {
    cache.delete(pathname);
  }

  for (const key of [...cache.keys()]) {
    if (key !== pathname && !openPaths.has(key)) cache.delete(key);
  }
  while (cache.size > MAX_CACHE) {
    const oldest = [...cache.keys()].find((key) => key !== pathname);
    if (!oldest) break;
    cache.delete(oldest);
  }

  useLayoutEffect(() => {
    const container = document.querySelector<HTMLElement>('.admin-content');
    const prev = prevPathRef.current;
    if (container && prev && prev !== pathname) {
      const prevEntry = cache.get(prev);
      if (prevEntry) prevEntry.scrollTop = container.scrollTop;
    }
    if (container) {
      container.scrollTop = cache.get(pathname)?.scrollTop ?? 0;
    }
    prevPathRef.current = pathname;
  }, [pathname, cache]);

  let currentContent: ReactNode;
  if (resolution.kind === 'page') {
    currentContent = createElement(resolution.page, pathname, location);
  } else if (resolution.kind === 'loading') {
    currentContent = <PageLoading inline />;
  } else if (resolution.kind === 'registryError') {
    currentContent = (
      <FullPageRetry
        title="页面组件加载失败"
        description="请重试加载页面组件。"
        error={registryError}
        onRetry={startRegistry}
      />
    );
  } else {
    currentContent = (
      <RouteSuspense>
        <NotFoundOrForbidden />
      </RouteSuspense>
    );
  }

  return (
    <>
      {[...cache.entries()].map(([path, entry]) => (
        <Activity key={`${path}:${entry.version}`} mode={active && path === pathname ? 'visible' : 'hidden'}>
          <RouteViewTransition animation={animation}>
            <div style={{ height: '100%' }}>{entry.element}</div>
          </RouteViewTransition>
        </Activity>
      ))}
      {active && !isCacheable && (
        <RouteViewTransition key={`${pathname}:${currentVersion}`} animation={animation}>
          <div style={{ height: '100%' }}>{currentContent}</div>
        </RouteViewTransition>
      )}
    </>
  );
}
