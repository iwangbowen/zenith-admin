import { createBrowserHistory, createHashHistory } from '@tanstack/react-router';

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
        params.append(key, typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean' ? String(item) : JSON.stringify(item));
      }
    } else {
      params.set(key, typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value));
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
  return hash
    ? '/'
    : (import.meta.env.BASE_URL.replace(/\/$/, '') || '/');
}
