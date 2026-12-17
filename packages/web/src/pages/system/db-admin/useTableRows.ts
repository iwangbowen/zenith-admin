import { useCallback, useEffect, useMemo, useRef } from 'react';
import { hashKey, partialMatchKey, useQueryClient } from '@tanstack/react-query';
import { dbAdminContract, type DbAdminTableRows } from '@zenith/shared/ops';
import { api, contractKey, useApiQuery } from '@/lib/contract-query';
import { useInfiniteTableRows } from '@/components/table-data/useInfiniteTableRows';
import { DATA_GRID_ROW_VERSION } from '@/components/data-grid';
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

function serializeFilters(filters: Record<string, string>) {
  const active = Object.entries(filters).filter(([, value]) => value.length > 0);
  return active.length ? JSON.stringify(Object.fromEntries(active)) : undefined;
}

/** 每页行按位置附着行版本 symbol（原始行仅用于 display / 编辑，不进入请求体） */
export function attachRowVersions(data: DbAdminTableRows): DbAdminTableRows {
  const versions = data.rowVersions ?? [];
  return {
    ...data,
    list: data.list.map((row, index) => ({
      ...row,
      [DATA_GRID_ROW_VERSION]: versions[index] ?? null,
    })),
  };
}

export function useTableRows({ schema, table, enabled, view, orderBy, orderDir, filters, search, whereRaw }: Params) {
  const queryClient = useQueryClient();
  const checkedPage = useRef<{ key: string; data: DbAdminTableRows } | null>(null);
  const paginated = view === 'pagination';
  const params = useMemo(() => ({ schema: schema ?? '', name: table ?? '' }), [schema, table]);
  const filtersQuery = useMemo(() => serializeFilters(filters), [filters]);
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
  const fetchPage = useCallback((page: number) => {
    const input = { params, query: { ...criteria, page, pageSize: SCROLL_BATCH_SIZE } };
    if (page === 1 && checkedPage.current) {
      const checked = checkedPage.current;
      checkedPage.current = null;
      if (checked.key === hashKey(contractKey(tableRows, input))) return Promise.resolve(checked.data);
    }
    return api(tableRows, input).then(attachRowVersions);
  }, [params, criteria]);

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
  const { data: pageResult, isPlaceholderData, refetch } = pageQuery;
  const data = useMemo(() => (pageResult ? attachRowVersions(pageResult) : undefined), [pageResult]);
  useEffect(() => {
    if (enabled && paginated && page > 1 && data?.total === 0 && !isPlaceholderData) resetPage();
  }, [enabled, paginated, page, data?.total, isPlaceholderData, resetPage]);

  const refresh = useCallback(async () => {
    checkedPage.current = null;
    // 刷新由写入触发，标记同一张表的其它页和筛选缓存过期，再重取当前视图。
    await queryClient.invalidateQueries({ queryKey: contractKey(tableRows, { params }), refetchType: 'none' });
    if (!enabled) return;
    if (paginated) await refetch();
    else await refreshInfinite();
  }, [queryClient, params, enabled, paginated, refetch, refreshInfinite]);

  const checkFilters = async (filters: Record<string, string>, where: string, signal: AbortSignal) => {
    const input = {
      params,
      query: {
        ...criteria,
        filters: serializeFilters(filters),
        where: where || undefined,
        page: 1,
        pageSize: paginated ? pageSize : SCROLL_BATCH_SIZE,
      },
    };
    const data = await api(tableRows, input, { silent: true, signal });
    if (signal.aborted) return;
    // 验证成功的第一页直接用于新条件，避免再发一次查询。
    const key = contractKey(tableRows, input);
    if (paginated) queryClient.setQueryData(key, data);
    else checkedPage.current = { key: hashKey(key), data: attachRowVersions(data) };
  };

  const total = data?.total ?? 0;
  const pagination = buildPagination(total);
  if (!paginated) return { ...infinite, refresh, checkFilters, pagination: null };
  return {
    rows: isPlaceholderData ? EMPTY_ROWS : data?.list ?? EMPTY_ROWS,
    total,
    loading: pageQuery.isPending || isPlaceholderData,
    refreshing: pageQuery.isFetching,
    hasMore: false,
    loadingMore: false,
    loadMore: undefined,
    refresh,
    checkFilters,
    pagination,
  };
}
