import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useRouter } from '@tanstack/react-router';
import { usePageRouteSnapshot } from '@/lib/page-route-context';
import { readRouterHistoryKey, searchParamsFromLocation } from '@/lib/router-core';
import { listUrlPage, listUrlPageSize, parseListUrlValue } from '@/lib/list-url-state';
import { clearListPages, useLocalListState } from '@/lib/list-page-state';
import { useReplaceRouterSearch } from './useReplaceRouterSearch';

interface ListUrlValues {
  filters?: string | null;
  keyword?: string | null;
  page?: number | null;
  pageSize?: number | null;
  sortBy?: string | null;
  sortOrder?: 'asc' | 'desc' | '' | null;
}

/** Each list owns a named set of URL keys within its page. */
export function useListUrl(key?: string) {
  const router = useRouter({ warn: false });
  const snapshot = usePageRouteSnapshot();
  const local = useLocalListState();
  const updateLocal = local?.update;
  const replaceSearch = useReplaceRouterSearch();
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!key || !router) return () => {};
      const unsubscribeLoad = router.subscribe('onBeforeLoad', listener);
      const unsubscribeResolved = router.subscribe('onResolved', listener);
      return () => {
        unsubscribeLoad();
        unsubscribeResolved();
      };
    },
    [key, router],
  );
  const getLocation = () => (key ? router?.state.location : undefined);
  const location = useSyncExternalStore(subscribe, getLocation, getLocation);
  const pathname = snapshot?.pathname ?? location?.pathname;
  const locationKey =
    snapshot && snapshot.pathname !== location?.pathname
      ? snapshot.location.key
      : readRouterHistoryKey(location?.state);
  const searchString =
    snapshot && snapshot.pathname !== location?.pathname ? snapshot.location.search : (location?.searchStr ?? '');
  const listSearch = key ? (local?.search ?? searchString) : '';
  const search = useMemo(() => searchParamsFromLocation(listSearch), [listSearch]);
  const read = (field: keyof ListUrlValues) => (key ? search.get(`${key}.${field}`) : null);
  const filters = read('filters');
  const keyword = read('keyword');
  const page = parseListUrlValue(listUrlPage, read('page'));
  const pageSize = parseListUrlValue(listUrlPageSize, read('pageSize'));
  const sortBy = read('sortBy');
  const sortOrder = read('sortOrder');
  const update = useCallback(
    (values: ListUrlValues, replace = false, resetPageKeys?: readonly string[]) => {
      if (!key || !pathname) return;
      const apply = (current: URLSearchParams) => {
        for (const [field, value] of Object.entries(values)) {
          const name = `${key}.${field}`;
          if (value == null) current.delete(name);
          else current.set(name, String(value));
        }
        return resetPageKeys ? clearListPages(current, resetPageKeys) : current;
      };
      if (updateLocal) updateLocal(apply);
      else replaceSearch(apply, { pathname, replace });
    },
    [key, pathname, replaceSearch, updateLocal],
  );

  return { active: !!(key && pathname), filters, keyword, page, pageSize, sortBy, sortOrder, locationKey, update };
}

export type ListUrl = ReturnType<typeof useListUrl>;
