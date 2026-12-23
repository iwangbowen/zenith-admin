import { useCallback, useEffect, useRef, useState } from 'react';

export interface InfiniteTablePage {
  list: Array<Record<string, unknown>>;
  total: number;
}

interface Params {
  enabled: boolean;
  /** 数据源身份；变化时立即清空旧数据，同身份内换排序 / 筛选则保留旧数据防闪烁 */
  identity: string;
  /** 拉取指定页；抛错时由 hook 记录，同时保留已加载数据 */
  fetchPage: (page: number) => Promise<InfiniteTablePage | null>;
  pageSize?: number;
  maxRows?: number;
  /** 标签页暂时隐藏时保留已加载的批次。修改查询条件仍从第一页读。 */
  keepLoadedOnHide?: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '加载失败';
}

/**
 * 表数据无限滚动加载：分批消费分页接口（默认 200 行/批，最多 5000 行）。
 * 防闪烁（stale-while-revalidate）：同一数据源内排序 / 筛选 / 搜索变化时保留旧数据展示，
 * 新数据到达后一次性替换；换数据源则立即清空。
 */
export function useInfiniteTableRows({
  enabled,
  identity,
  fetchPage,
  pageSize = 200,
  maxRows = 5000,
  keepLoadedOnHide = false,
}: Params) {
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pagesRef = useRef(0);
  const generationRef = useRef(0);
  const fetchingMoreRef = useRef(false);
  const loadMoreFailedRef = useRef(false);
  const identityRef = useRef('');
  const loadedFetcher = useRef<Params['fetchPage'] | null>(null);

  // 参数变化：重置并加载第一页（同源保留旧数据防闪烁；换源立即清空）
  useEffect(() => {
    const gen = ++generationRef.current;
    fetchingMoreRef.current = false;
    loadMoreFailedRef.current = false;
    setLoadingMore(false);
    const identityChanged = identity !== identityRef.current;
    identityRef.current = identity;
    if (identityChanged) {
      pagesRef.current = 0;
      loadedFetcher.current = null;
      setRows([]);
      setTotal(0);
      setError(null);
    }
    if (!enabled) {
      if (!keepLoadedOnHide) {
        pagesRef.current = 0;
        loadedFetcher.current = null;
      }
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (keepLoadedOnHide && loadedFetcher.current === fetchPage && pagesRef.current > 0) return;
    pagesRef.current = 0;
    loadedFetcher.current = null;
    if (identityChanged) setLoading(true);
    else setRefreshing(true);
    void (async () => {
      try {
        const data = await fetchPage(1);
        if (gen !== generationRef.current) return;
        if (data) {
          setRows(data.list);
          setTotal(data.total);
          pagesRef.current = 1;
          loadedFetcher.current = fetchPage;
          setError(null);
        }
      } catch (err) {
        if (gen !== generationRef.current) return;
        setError(errorMessage(err));
      } finally {
        if (gen === generationRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    })();
  }, [enabled, identity, fetchPage, keepLoadedOnHide]);

  const hasMore = rows.length > 0 && rows.length < Math.min(total, maxRows);

  const loadMore = useCallback(() => {
    if (
      fetchingMoreRef.current ||
      loadMoreFailedRef.current ||
      !hasMore ||
      !enabled ||
      loadedFetcher.current !== fetchPage
    )
      return;
    fetchingMoreRef.current = true;
    setLoadingMore(true);
    const gen = generationRef.current;
    void (async () => {
      try {
        const data = await fetchPage(pagesRef.current + 1);
        if (gen !== generationRef.current) return;
        if (data) {
          pagesRef.current += 1;
          setRows((prev) => [...prev, ...data.list]);
          setTotal(data.total);
          setError(null);
        }
      } catch (err) {
        if (gen !== generationRef.current) return;
        loadMoreFailedRef.current = true;
        setError(errorMessage(err));
      } finally {
        if (gen === generationRef.current) {
          fetchingMoreRef.current = false;
          setLoadingMore(false);
        }
      }
    })();
  }, [enabled, fetchPage, hasMore]);

  /** 并行重取所有已加载页（保持滚动位置），数据被外部修改后调用 */
  const refresh = useCallback(async () => {
    if (!enabled) return;
    const pages = Math.max(1, pagesRef.current);
    const gen = ++generationRef.current;
    loadMoreFailedRef.current = false;
    setRefreshing(true);
    try {
      const results = await Promise.all(Array.from({ length: pages }, (_, i) => fetchPage(i + 1)));
      if (gen !== generationRef.current) return;
      const list: Array<Record<string, unknown>> = [];
      let newTotal = 0;
      let loadedPages = 0;
      for (const result of results) {
        if (!result) break;
        list.push(...result.list);
        newTotal = result.total;
        loadedPages += 1;
        if (result.list.length < pageSize) break;
      }
      pagesRef.current = Math.max(1, loadedPages);
      loadedFetcher.current = fetchPage;
      setRows(list);
      setTotal(newTotal);
      setError(null);
    } catch (err) {
      if (gen !== generationRef.current) return;
      setError(errorMessage(err));
    } finally {
      if (gen === generationRef.current) {
        fetchingMoreRef.current = false;
        setLoadingMore(false);
        setRefreshing(false);
      }
    }
  }, [enabled, fetchPage, pageSize]);

  return { rows, total, loading, refreshing, loadingMore, hasMore, loadMore, refresh, maxRows, error };
}
