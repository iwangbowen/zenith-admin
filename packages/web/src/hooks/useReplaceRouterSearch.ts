import { useCallback } from 'react';
import { useRouter } from '@tanstack/react-router';
import {
  buildLocationHref,
  resolveRouterSearchUpdate,
  searchParamsFromLocation,
  stripRouterInternalState,
  toHistoryState,
  type RouterSearchInput,
} from '@/lib/router-core';

export interface ReplaceRouterSearchOptions {
  /** 默认 true，替换当前历史条目；传 false 时添加条目。 */
  replace?: boolean;
  state?: unknown;
  /** 页面内更新只允许修改发起操作的路由。 */
  pathname?: string;
}

interface SearchBatch {
  pathname: string;
  search: string;
  state?: unknown;
}

const searchBatches = new WeakMap<object, SearchBatch>();

/**
 * 原生 Router 的查询串替换 helper：
 * - 函数式更新基于 Router 最新查询串或正在合并的页面更新；
 * - 默认 replace，保留 pathname / hash / 业务 history state；
 * - updater 返回 null 时跳过导航（供规范化回写等无变化场景）。
 */
export function useReplaceRouterSearch(): (next: RouterSearchInput, options?: ReplaceRouterSearchOptions) => void {
  const router = useRouter({ warn: false });
  return useCallback(
    (next, options) => {
      if (!router) return;
      const current = router.latestLocation ?? router.state.location;
      if (options?.pathname !== undefined && current.pathname !== options.pathname) return;
      const batch = searchBatches.get(router);
      const prev = searchParamsFromLocation(batch?.search ?? current.searchStr);
      const previousSearch = prev.toString();
      const search = resolveRouterSearchUpdate(prev, next);
      if (search === null) return;
      if (batch) {
        if (current.pathname !== batch.pathname) return;
        batch.search = search;
        if (options?.state !== undefined) batch.state = options.state;
        return;
      }
      if (search === previousSearch && options?.state === undefined) return;
      const rawState = options?.state !== undefined ? options.state : stripRouterInternalState(current.state);
      const state = rawState && typeof rawState === 'object' ? toHistoryState(rawState) : undefined;
      void router
        .navigate({
          href: buildLocationHref(current, search),
          replace: options?.replace ?? true,
          resetScroll: false,
          state,
        })
        .catch(() => {});
    },
    [router],
  );
}

/** Apply synchronous updates to the current entry in a single replace navigation. */
export function useReplaceRouterSearchBatch() {
  const router = useRouter({ warn: false });
  const replaceSearch = useReplaceRouterSearch();
  return useCallback(
    (pathname: string, update: () => void) => {
      if (!router) return;
      const location = router.latestLocation ?? router.state.location;
      if (location.pathname !== pathname) return;
      if (searchBatches.has(router)) {
        update();
        return;
      }
      const batch: SearchBatch = { pathname, search: searchParamsFromLocation(location.searchStr).toString() };
      searchBatches.set(router, batch);
      try {
        update();
      } finally {
        searchBatches.delete(router);
      }
      replaceSearch(batch.search, { pathname, replace: true, state: batch.state });
    },
    [router, replaceSearch],
  );
}
