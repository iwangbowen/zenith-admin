import { createBrowserHistory, createHashHistory, type HistoryState } from '@tanstack/react-router';

const INTERNAL_STATE_KEYS = new Set(['key', '__TSR_key', '__TSR_index', '__tempLocation', '__tempKey']);

/** 去掉 TanStack Router 写入的内部 history state，只保留业务自定义 state。 */
export function stripRouterInternalState(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state ?? null;
  const source = state as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!INTERNAL_STATE_KEYS.has(key)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function readRouterHistoryKey(state: unknown): string {
  if (!state || typeof state !== 'object') return 'default';
  const source = state as Record<string, unknown>;
  const value = source.key ?? source.__TSR_key;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : 'default';
}

/** TanStack 的 HistoryState 是空接口；运行时保留任意可序列化对象。 */
export function toHistoryState(value: object): HistoryState {
  return value as unknown as HistoryState;
}

/** 扁平查询串去掉前导 `?`；输入可为 `?a=1` 或 `a=1`。 */
export function normalizeSearchString(searchStr: string): string {
  return searchStr.startsWith('?') ? searchStr.slice(1) : searchStr;
}

export function searchParamsFromLocation(searchStr: string): URLSearchParams {
  return new URLSearchParams(normalizeSearchString(searchStr));
}

export type RouterSearchInput = string | URLSearchParams | ((prev: URLSearchParams) => URLSearchParams | string | null);

/** 把字符串 / URLSearchParams / 函数式更新统一解析为规范查询串；返回 null 表示跳过导航。 */
export function resolveRouterSearchUpdate(prev: URLSearchParams, next: RouterSearchInput): string | null {
  const resolved = typeof next === 'function' ? next(prev) : next;
  if (resolved === null) return null;
  return typeof resolved === 'string' ? normalizeSearchString(resolved) : resolved.toString();
}

/** 组装原生 router.navigate 所需的站内 href，保留 pathname 与 hash。 */
export function buildLocationHref(location: { pathname: string; hash: string }, search: string): string {
  const normalizedSearch = normalizeSearchString(search);
  const query = normalizedSearch ? `?${normalizedSearch}` : '';
  const hash = location.hash ? (location.hash.startsWith('#') ? location.hash : `#${location.hash}`) : '';
  return `${location.pathname}${query}${hash}`;
}

/**
 * 共享的扁平 URLSearchParams 查询串解析/序列化器。
 * 与 TanStack Router 默认 JSON serializer 不同，保持 `?a=1&b=2` 的字符串参数语义。
 */
export function parseFlatSearch(searchStr: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!searchStr) return result;
  const params = new URLSearchParams(searchStr);
  for (const [key, value] of params) result[key] = value;
  return result;
}

export function stringifyFlatSearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined || item === null) continue;
        params.append(
          key,
          typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
            ? String(item)
            : JSON.stringify(item),
        );
      }
    } else {
      params.set(
        key,
        typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
          ? String(value)
          : JSON.stringify(value),
      );
    }
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

let sharedHistory: ReturnType<typeof createHashHistory> | undefined;
let sharedHistoryIsHash: boolean | undefined;

/** 同一页面内所有入口路由器共享同一个 history，避免登录态切换时位置不同步。 */
export function getAppHistory(hash = import.meta.env.VITE_ELECTRON === 'true') {
  if (!sharedHistory || sharedHistoryIsHash !== hash) {
    sharedHistory = hash ? createHashHistory() : createBrowserHistory();
    sharedHistoryIsHash = hash;
  }
  return sharedHistory;
}

export function getAppBasepath(hash = import.meta.env.VITE_ELECTRON === 'true') {
  return hash ? '/' : import.meta.env.BASE_URL.replace(/\/$/, '') || '/';
}
