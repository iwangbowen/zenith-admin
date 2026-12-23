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
  /** 默认 true，保持与旧 replaceSearch 行为一致；需要压入历史时显式传 false。 */
  replace?: boolean;
  state?: unknown;
  /** 页面内更新只允许修改发起操作的路由。 */
  pathname?: string;
}

/**
 * 原生 Router 的查询串替换 helper：
 * - 每次调用基于 router.state.location 的最新查询串解析函数式 updater；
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
      const prev = searchParamsFromLocation(current.searchStr);
      const previousSearch = prev.toString();
      const search = resolveRouterSearchUpdate(prev, next);
      if (search === null) return;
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
