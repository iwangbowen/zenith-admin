import { useEffect, useMemo, useRef } from 'react';
import { searchParamsFromLocation } from '@/lib/router-core';
import { usePageLocation } from '@/lib/page-route-context';
import { useReplaceRouterSearch, useReplaceRouterSearchBatch } from '@/hooks/useReplaceRouterSearch';

export function parseListDeepLinkId(value: string | undefined): number | undefined {
  if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function collectDeepLinkParams(params: URLSearchParams, keys: readonly string[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const key of keys) {
    const value = params.get(key);
    if (value) picked[key] = value;
  }
  return picked;
}

export function buildDeepLinkNextSearch(
  params: URLSearchParams,
  keys: readonly string[],
  additions?: Record<string, string>,
): string {
  const next = new URLSearchParams(params);
  for (const key of keys) next.delete(key);
  for (const [key, value] of Object.entries(additions ?? {})) next.set(key, value);
  return next.toString();
}

/**
 * 处理一次性入口参数，例如打开抽屉，或用站内导航传入初始筛选。
 * 调用方通过 applySearch 提交列表筛选，只有入口参数会被移除。
 * 保活页面也能处理新到达的参数。getNextParams 可以随清理一起更新目标页签。
 */
export function useListDeepLink(
  keys: readonly string[],
  apply: (picked: Record<string, string>) => void,
  options?: { getNextParams?: (picked: Record<string, string>) => Record<string, string> | undefined },
): void {
  const { pathname, search } = usePageLocation();
  const searchParams = useMemo(() => searchParamsFromLocation(search), [search]);
  const replaceSearch = useReplaceRouterSearch();
  const replaceBatch = useReplaceRouterSearchBatch();
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const presentKeys = keys.filter((key) => searchParams.has(key));
    if (presentKeys.length === 0) return;
    const picked = collectDeepLinkParams(searchParams, keys);
    const hasValues = Object.keys(picked).length > 0;
    replaceBatch(pathname, () => {
      const additions = hasValues ? optionsRef.current?.getNextParams?.(picked) : undefined;
      replaceSearch((current) => buildDeepLinkNextSearch(current, presentKeys, additions), { pathname });
      if (hasValues) applyRef.current(picked);
    });
    // keys 为页面字面量数组，按值快照做依赖
    // oxlint-disable-next-line react/exhaustive-deps
  }, [pathname, searchParams, replaceBatch, replaceSearch, JSON.stringify(keys)]);
}
