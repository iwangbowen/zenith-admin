import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';
import type { AnyRouter, HistoryState } from '@tanstack/react-router';

const INTERNAL_STATE_KEYS = new Set(['key', '__TSR_key', '__TSR_index', '__tempLocation', '__tempKey']);

function stripInternalState(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state ?? null;
  const source = state as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!INTERNAL_STATE_KEYS.has(key)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function readHistoryKey(state: unknown): string {
  if (!state || typeof state !== 'object') return 'default';
  const source = state as Record<string, unknown>;
  const value = source.key ?? source.__TSR_key;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : 'default';
}

/** TanStack 的 HistoryState 是空接口；运行时 history.state 可承载任意可序列化对象。 */
export function toHistoryState(value: object): HistoryState {
  return value as unknown as HistoryState;
}

export interface RawRouterLocation {
  pathname: string;
  /** 不带 `?` 的原始查询串 */
  search: string;
  /** 带 `#` 的 hash；无 hash 时为空串 */
  hash: string;
  state: unknown;
  key: string;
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
      state: stripInternalState(location.state),
      key: readHistoryKey(location.state),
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
      state: stripInternalState(location.state) && typeof stripInternalState(location.state) === 'object'
        ? toHistoryState(stripInternalState(location.state) as object)
        : undefined,
    }).catch(() => {});
  }, [router]);
}

export type RouterNavigationType = 'POP' | 'PUSH' | 'REPLACE';

export function useNavigationType(): RouterNavigationType {
  const router = useRouter();
  const [navigationType, setNavigationType] = useState<RouterNavigationType>('POP');
  useEffect(() => {
    return router.history.subscribe((opts) => {
      const action = typeof opts.action === 'string' ? opts.action : opts.action?.type;
      if (action === 'PUSH') setNavigationType('PUSH');
      else if (action === 'REPLACE') setNavigationType('REPLACE');
      else setNavigationType('POP');
    });
  }, [router]);
  return navigationType;
}

export function useHrefNavigate(): (href: string, options?: { replace?: boolean; state?: HistoryState }) => void {
  const router = useRouter();
  return useCallback((href: string, options?: { replace?: boolean; state?: HistoryState }) => {
    void router.navigate({ href, replace: options?.replace, state: options?.state }).catch(() => {});
  }, [router]);
}

export type RawSearchParamsInput =
  | string
  | URLSearchParams
  | Record<string, string>
  | ((prev: URLSearchParams) => URLSearchParams | string | Record<string, string>);

function normalizeRawSearchInput(value: URLSearchParams | string | Record<string, string>): string {
  if (typeof value === 'string') {
    const params = rawParamsToSearch(value);
    return params;
  }
  if (value instanceof URLSearchParams) return value.toString();
  const params = new URLSearchParams();
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && item !== null) params.set(key, String(item));
  }
  return params.toString();
}

function rawParamsToSearch(value: string): string {
  const normalized = value.startsWith('?') ? value.slice(1) : value;
  return new URLSearchParams(normalized).toString();
}

/** 原生 Router 版的扁平 URLSearchParams 读写 hook，供动态菜单页面过渡使用。 */
export function useRawSearchParams(): [
  URLSearchParams,
  (next: RawSearchParamsInput, options?: { replace?: boolean; state?: unknown }) => void,
] {
  const { searchParams } = useRawRouterLocation();
  const router = useRouter();
  const setSearchParams = useCallback((
    next: RawSearchParamsInput,
    options?: { replace?: boolean; state?: unknown },
  ) => {
    const location = router.state.location;
    const prev = new URLSearchParams(location.searchStr);
    const resolved = typeof next === 'function' ? next(prev) : next;
    const search = normalizeRawSearchInput(resolved);
    const hash = location.hash ? `#${location.hash}` : '';
    const rawState = options?.state !== undefined ? options.state : stripInternalState(location.state);
    const state = rawState && typeof rawState === 'object' ? toHistoryState(rawState) : undefined;
    void router.navigate({
      href: `${location.pathname}${search ? `?${search}` : ''}${hash}`,
      replace: options?.replace,
      state,
    }).catch(() => {});
  }, [router]);
  return [searchParams, setSearchParams];
}
