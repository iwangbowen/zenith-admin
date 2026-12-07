import { useCallback, useEffect, useMemo } from 'react';
import { partialMatchKey, useQueryClient } from '@tanstack/react-query';
import { dbAdminContract } from '@zenith/shared/ops';
import { api, contractKey, useApiQuery } from '@/lib/contract-query';
import { useInfiniteTableRows } from '@/components/table-data/useInfiniteTableRows';
import { usePagination } from '@/hooks/usePagination';

const SCROLL_BATCH_SIZE = 200;
const SCROLL_ROW_LIMIT = 5000;
const EMPTY_ROWS: Record<string, unknown>[] = [];
const tableRows = dbAdminContract.tableRows;

export type TableRowsView = 'scroll' | 'pagination';

interface Params {
  schema?: string;
  table?: string;
  enabled: boolean;
  view: TableRowsView;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
  filters: Record<string, string>;
  search: string;
  /** 原生 WHERE 片段（需 query 权限） */
  whereRaw?: string;
}

export function useTableRows({ schema, table, enabled, view, orderBy, orderDir, filters, search, whereRaw }: Params) {
  const queryClient = useQueryClient();
  const paginated = view === 'pagination';
  const params = useMemo(() => ({ schema: schema ?? '', name: table ?? '' }), [schema, table]);
  const filtersQuery = useMemo(() => {
    const active = Object.fromEntries(Object.entries(filters).filter(([, value]) => value.length > 0));
    return Object.keys(active).length > 0 ? JSON.stringify(active) : undefined;
  }, [filters]);
  const criteria = useMemo(() => ({
    orderBy: orderDir ? orderBy : undefined,
    orderDir: orderBy ? orderDir : undefined,
    filters: filtersQuery,
    search: search.trim() || undefined,
    where: whereRaw?.trim() || undefined,
  }), [orderBy, orderDir, filtersQuery, search, whereRaw]);
  const { page, pageSize, resetPage, buildPagination } = usePagination({
    pageSize: 20,
    resetKey: [view, params, criteria],
  });
  const fetchPage = useCallback((page: number) => api(tableRows, {
    params, query: { ...criteria, page, pageSize: SCROLL_BATCH_SIZE },
  }), [params, criteria]);

  const infinite = useInfiniteTableRows({
    enabled: enabled && !paginated,
    identity: `${schema ?? ''}\u0001${table ?? ''}`,
    fetchPage,
    pageSize: SCROLL_BATCH_SIZE,
    maxRows: SCROLL_ROW_LIMIT,
  });
  const { refresh: refreshInfinite } = infinite;
  const pageQuery = useApiQuery(tableRows, { params, query: { ...criteria, page, pageSize } }, {
    enabled: enabled && paginated,
    // 翻页时保留同一筛选条件的总数，待目标页返回再展示其行数据。
    placeholderData: (data, previous) => previous && partialMatchKey(previous.queryKey, contractKey(tableRows, { params, query: criteria }))
      ? data : undefined,
  });
  const { data, isPlaceholderData, refetch } = pageQuery;
  useEffect(() => {
    if (enabled && paginated && page > 1 && data?.total === 0 && !isPlaceholderData) resetPage();
  }, [enabled, paginated, page, data?.total, isPlaceholderData, resetPage]);

  const refresh = useCallback(async () => {
    // 刷新由写入触发，标记同一张表的其它页和筛选缓存过期，再重取当前视图。
    await queryClient.invalidateQueries({ queryKey: contractKey(tableRows, { params }), refetchType: 'none' });
    if (!enabled) return;
    if (paginated) await refetch();
    else await refreshInfinite();
  }, [queryClient, params, enabled, paginated, refetch, refreshInfinite]);

  const total = data?.total ?? 0;
  const pagination = buildPagination(total);
  if (!paginated) return { ...infinite, refresh, pagination: null };
  return {
    rows: isPlaceholderData ? EMPTY_ROWS : data?.list ?? EMPTY_ROWS,
    total,
    loading: pageQuery.isPending || isPlaceholderData,
    refreshing: pageQuery.isFetching,
    hasMore: false,
    loadingMore: false,
    loadMore: undefined,
    refresh,
    pagination,
  };
}
