import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';
import type { AnyRouter } from '@tanstack/react-router';

export interface RawRouterLocation {
  pathname: string;
  /** 不带 `?` 的原始查询串 */
  search: string;
  /** 带 `#` 的 hash；无 hash 时为空串 */
  hash: string;
  state: unknown;
  searchParams: URLSearchParams;
}

/**
 * 为仍按 URLSearchParams 读写查询串的共享状态 hooks 提供原生 Router 适配。
 * 查询串保持扁平字符串语义，后续逐页迁移到 typed search 后可逐步删除。
 */
export function useRawRouterLocation(): RawRouterLocation {
  const location = useRouterState({ select: (state) => state.location });
  return useMemo(() => {
    const search = location.searchStr.startsWith('?') ? location.searchStr.slice(1) : location.searchStr;
    return {
      pathname: location.pathname,
      search,
      hash: location.hash ? `#${location.hash}` : '',
      state: location.state,
      searchParams: new URLSearchParams(search),
    };
  }, [location.pathname, location.searchStr, location.hash, location.state]);
}

/** 可选读取当前 pathname：在 RouterProvider 之外（嵌入式列表、单测）返回 undefined。 */
export function useOptionalPathname(): string | undefined {
  const router = useRouter({ warn: false }) as unknown as AnyRouter | null;
  const subscribe = useCallback((listener: () => void) => (
    router ? router.subscribe('onResolved', listener) : () => {}
  ), [router]);
  return useSyncExternalStore(
    subscribe,
    () => router?.state.location.pathname,
    () => undefined,
  );
}

export type RawSearchUpdater = string | ((prev: URLSearchParams) => URLSearchParams | string);

/** 以 replace 方式只替换当前地址的查询串，保留 hash 与 history state；调用时读取最新 router.location。 */
export function useReplaceRawSearch(): (next: RawSearchUpdater) => void {
  const router = useRouter();
  return useCallback((next: RawSearchUpdater) => {
    const location = router.state.location;
    const prev = new URLSearchParams(location.searchStr);
    const resolved = typeof next === 'function' ? next(prev) : next;
    const search = typeof resolved === 'string' ? resolved.replace(/^\?/, '') : resolved.toString();
    const query = search ? `?${search}` : '';
    const hash = location.hash ? `#${location.hash}` : '';
    void router.navigate({
      href: `${location.pathname}${query}${hash}`,
      replace: true,
      state: location.state,
    }).catch(() => {});
  }, [router]);
}
