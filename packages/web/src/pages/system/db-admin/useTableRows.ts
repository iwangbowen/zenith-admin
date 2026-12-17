import { useCallback, useEffect, useMemo, useRef } from 'react';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { dbAdminContract, type DbAdminBrowseCriteria, type DbAdminTableRows } from '@zenith/shared/ops';
import { api, contractKey, useApiQuery } from '@/lib/contract-query';
import { useInfiniteTableRows } from '@/components/table-data/useInfiniteTableRows';
import { DATA_GRID_ROW_VERSION } from '@/components/data-grid';
import { usePagination } from '@/hooks/usePagination';
import {
  browseCriteriaKey,
  buildTableBrowseBody,
  createCriteriaFromDraft,
  SCROLL_BATCH_SIZE,
  SCROLL_ROW_LIMIT,
  TABLE_BROWSE_PAGE_SIZES,
  type TableFilterDraft,
  type TableRowsView,
} from './table-workspace';

const EMPTY_ROWS: Record<string, unknown>[] = [];
const tableBrowse = dbAdminContract.tableBrowse;

export type { TableRowsView } from './table-workspace';

interface Params {
  schema?: string;
  table?: string;
  enabled: boolean;
  view: TableRowsView;
  criteria: DbAdminBrowseCriteria;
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

export function useTableRows({ schema, table, enabled, view, criteria }: Params) {
  const queryClient = useQueryClient();
  const checkedPage = useRef<{ key: string; data: DbAdminTableRows } | null>(null);
  const paginated = view === 'pagination';
  const params = useMemo(() => ({ schema: schema ?? '', name: table ?? '' }), [schema, table]);
  const criteriaKey = useMemo(() => browseCriteriaKey(criteria), [criteria]);
  const { page, pageSize, resetPage, buildPagination } = usePagination({
    pageSize: 20,
    pageSizeOpts: [...TABLE_BROWSE_PAGE_SIZES],
    resetKey: [view, params, criteriaKey],
  });

  const fetchPage = useCallback((pageNumber: number) => {
    const input = {
      params,
      body: buildTableBrowseBody(criteria, pageNumber, SCROLL_BATCH_SIZE),
    };
    if (pageNumber === 1 && checkedPage.current) {
      const checked = checkedPage.current;
      checkedPage.current = null;
      if (checked.key === hashKey(contractKey(tableBrowse, input))) return Promise.resolve(checked.data);
    }
    return api(tableBrowse, input).then(attachRowVersions);
  }, [params, criteria]);

  const infinite = useInfiniteTableRows({
    enabled: enabled && !paginated,
    identity: `${schema ?? ''}\u0001${table ?? ''}`,
    fetchPage,
    pageSize: SCROLL_BATCH_SIZE,
    maxRows: SCROLL_ROW_LIMIT,
    keepLoadedOnHide: true,
  });
  const { refresh: refreshInfinite } = infinite;
  const pageInput = { params, body: buildTableBrowseBody(criteria, page, pageSize) };
  const pageQuery = useApiQuery(tableBrowse, pageInput, {
    enabled: enabled && paginated,
    // 翻页时保留同一筛选条件的总数，待目标页返回再展示其行数据。
    placeholderData: (data, previous) => {
      if (!previous) return undefined;
      const previousInput = previous.queryKey[2] as {
        params?: { schema: string; name: string };
        body?: DbAdminBrowseCriteria;
      } | undefined;
      if (!previousInput?.body) return undefined;
      if (previousInput.params?.schema !== params.schema || previousInput.params?.name !== params.name) {
        return undefined;
      }
      return browseCriteriaKey(previousInput.body) === criteriaKey ? data : undefined;
    },
  });
  const { data: pageResult, isPlaceholderData, refetch } = pageQuery;
  const data = useMemo(() => (pageResult ? attachRowVersions(pageResult) : undefined), [pageResult]);
  useEffect(() => {
    if (enabled && paginated && page > 1 && data?.total === 0 && !isPlaceholderData) resetPage();
  }, [enabled, paginated, page, data?.total, isPlaceholderData, resetPage]);

  const refresh = useCallback(async () => {
    checkedPage.current = null;
    // 刷新由写入触发，标记同一张表的其它页和筛选缓存过期，再重取当前视图。
    await queryClient.invalidateQueries({ queryKey: contractKey(tableBrowse, { params }), refetchType: 'none' });
    if (!enabled) return;
    if (paginated) await refetch();
    else await refreshInfinite();
  }, [queryClient, params, enabled, paginated, refetch, refreshInfinite]);

  const checkFilters = async (draft: TableFilterDraft, signal: AbortSignal) => {
    const nextCriteria = createCriteriaFromDraft(draft, criteria.search ?? '');
    const input = {
      params,
      body: buildTableBrowseBody(nextCriteria, 1, paginated ? pageSize : SCROLL_BATCH_SIZE),
    };
    const result = await api(tableBrowse, input, { silent: true, signal });
    if (signal.aborted) return;
    // 验证成功的第一页直接用于新条件，避免再发一次查询。
    const key = contractKey(tableBrowse, input);
    if (paginated) queryClient.setQueryData(key, result);
    else checkedPage.current = { key: hashKey(key), data: attachRowVersions(result) };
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
