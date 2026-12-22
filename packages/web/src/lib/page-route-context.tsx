import { createContext, useContext, type ReactNode } from 'react';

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
