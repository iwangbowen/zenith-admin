import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useOptionalPreferences } from '@/hooks/usePreferences';
import { useReplaceRouterSearch } from '@/hooks/useReplaceRouterSearch';
import { usePageLocation } from './page-route-context';
import { searchParamsFromLocation } from './router-core';

/** Typed list fields share the namespace used by filters, pagination and sorting. */
export function isListStateField(key: string) {
  // Dashboards own filter.<id> independently of list state.
  return /^(?!filter\.)[^.]+\.[^.]+$/.test(key);
}

function readListFields(params: URLSearchParams) {
  return new URLSearchParams([...params].filter(([key]) => isListStateField(key)));
}

export function mergeLocalListFields(address: URLSearchParams, search: string) {
  const merged = new URLSearchParams([...address].filter(([key]) => !isListStateField(key)));
  for (const [key, value] of searchParamsFromLocation(search)) merged.set(key, value);
  return merged;
}

type UpdateListState = (update: (params: URLSearchParams) => URLSearchParams) => void;

const LocalListStateContext = createContext<{ search: string; update: UpdateListState } | null>(null);

/** One state per mounted admin page, shared by its search, pagination and sorting hooks. */
export function ListPageStateProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { pathname, search } = usePageLocation();
  const preferences = useOptionalPreferences();
  const sync = preferences?.preferences.syncListStateToUrl ?? false;
  const ready = preferences?.ready ?? true;
  const replaceSearch = useReplaceRouterSearch();
  const incoming = useMemo(() => readListFields(searchParamsFromLocation(search)).toString(), [search]);
  const [state, setState] = useState({ incoming, sync, search: incoming, publish: false });

  if (state.incoming !== incoming || state.sync !== sync) {
    const publish = sync && !incoming && !state.sync && state.search !== '';
    const nextSearch = sync && !publish ? incoming : incoming || state.search;
    setState({ incoming, sync, search: nextSearch, publish });
  }

  const update = useCallback<UpdateListState>((apply) => {
    setState((current) => {
      const next = apply(searchParamsFromLocation(current.search)).toString();
      return next === current.search ? current : { ...current, search: next, publish: current.publish && next !== '' };
    });
  }, []);

  useEffect(() => {
    if (!ready || (sync ? !state.publish : !incoming)) return;
    replaceSearch(
      (current) => {
        const fields = readListFields(current);
        // A newer link takes priority over an update scheduled for the previous address.
        if (fields.toString() !== incoming) return null;
        for (const key of fields.keys()) current.delete(key);
        if (sync) {
          for (const [key, value] of searchParamsFromLocation(state.search)) current.set(key, value);
        }
        return current;
      },
      { pathname },
    );
  }, [incoming, pathname, ready, replaceSearch, state.publish, state.search, sync]);

  const local = useMemo(
    () => (sync && !state.publish ? null : { search: state.search, update }),
    [state.publish, state.search, sync, update],
  );
  return <LocalListStateContext.Provider value={local}>{children}</LocalListStateContext.Provider>;
}

export function useLocalListState() {
  return useContext(LocalListStateContext);
}

export function clearListPages(params: URLSearchParams, scope: true | string | readonly string[]) {
  const keys =
    scope === true
      ? [...params.keys()].filter((key) => isListStateField(key) && key.endsWith('.page'))
      : (typeof scope === 'string' ? [scope] : scope).map((key) => `${key}.page`);
  for (const key of keys) params.delete(key);
  return params;
}
