import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useParams as useTanstackParams } from '@tanstack/react-router';
import { useRawRouterLocation } from './router-url-state';

export interface Location {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
  key: string;
}

/** 页面路由快照：供保活缓存页在隐藏时保持自己的 params / location。 */
export interface PageRouteSnapshot {
  pathname: string;
  params: Record<string, string>;
  location: Location;
}

const PageRouteContext = createContext<PageRouteSnapshot | null>(null);

export function PageRouteProvider({
  snapshot,
  children,
}: Readonly<{ snapshot: PageRouteSnapshot; children: ReactNode }>) {
  return <PageRouteContext.Provider value={snapshot}>{children}</PageRouteContext.Provider>;
}

export function usePageRouteSnapshot(): PageRouteSnapshot | null {
  return useContext(PageRouteContext);
}

/** 读取当前地址；保活缓存页在隐藏时读取各自的快照 location。 */
export function usePageLocation(): Location {
  const raw = useRawRouterLocation();
  const snapshot = usePageRouteSnapshot();
  const base = useMemo<Location>(() => ({
    pathname: raw.pathname,
    search: raw.search ? `?${raw.search}` : '',
    hash: raw.hash,
    state: raw.state,
    key: raw.key,
  }), [raw]);
  if (snapshot && snapshot.pathname !== base.pathname) return snapshot.location;
  return base;
}

/** 读取动态菜单路由参数；保活缓存页读取快照参数，其余读取原生 Router 参数。 */
export function usePageParams<
  T extends Record<string, string | undefined> = Record<string, string | undefined>,
>(): T {
  const snapshot = usePageRouteSnapshot();
  const params = useTanstackParams({ strict: false });
  if (snapshot) return snapshot.params as T;
  return (params ?? {}) as T;
}
