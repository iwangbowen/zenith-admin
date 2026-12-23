import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import {
  dbAdminContract,
  type DbAdminBrowseCriteria,
  type DbAdminBrowseRows,
  type DbAdminTableRows,
} from '@zenith/shared/ops';
import { api, contractKey, useApiQuery } from '@/lib/contract-query';
import { DATA_GRID_PREVIEW_COLUMNS, DATA_GRID_ROW_VERSION } from '@/components/data-grid';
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
const countTableBrowse = dbAdminContract.countTableBrowse;

/**
 * 挂在行上的截断列清单 symbol（列名数组，未截断为空数组）。
 * 截断格仍保留前 1024 字符预览，完整值经 `getTableCell` 只读按键读取。
 */
export { DATA_GRID_PREVIEW_COLUMNS as DB_ADMIN_TRUNCATED_COLUMNS };

export type { TableRowsView } from './table-workspace';

type TableRowsResponse = DbAdminBrowseRows | DbAdminTableRows;

type TruncatedCell = DbAdminBrowseRows['truncatedCells'][number];

interface Params {
  schema?: string;
  table?: string;
  enabled: boolean;
  view: TableRowsView;
  criteria: DbAdminBrowseCriteria;
}

function normalizeTruncatedCells(raw: unknown): TruncatedCell[] {
  if (Array.isArray(raw)) {
    const result: TruncatedCell[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const { row, column } = item as { row?: unknown; column?: unknown };
      if (
        typeof row === 'number' &&
        Number.isInteger(row) &&
        row >= 0 &&
        typeof column === 'string' &&
        column.length > 0
      ) {
        result.push({ row, column });
      }
    }
    return result;
  }
  // 兼容早期计划的行 → 列名数组 map 形态；以数组形态为准。
  if (raw && typeof raw === 'object') {
    const result: TruncatedCell[] = [];
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const row = Number(key);
      if (!Number.isInteger(row) || row < 0 || !Array.isArray(value)) continue;
      for (const column of value) {
        if (typeof column === 'string' && column.length > 0) result.push({ row, column });
      }
    }
    return result;
  }
  return [];
}

/**
 * 浏览器响应规范化：兼容旧 `DbAdminTableRows`（total 为数字、无 hasMore / nextCursor / truncatedCells）
 * 与新 `DbAdminBrowseRows`（total 可为 null，分页/滚动共用）。
 */
export function normalizeTableBrowseResult(
  raw: TableRowsResponse,
  fallbackPage: number,
  fallbackPageSize: number,
  loadedBefore?: number,
): DbAdminBrowseRows {
  const fields = raw as Partial<DbAdminBrowseRows>;
  const list = Array.isArray(raw.list) ? raw.list : [];
  const page = typeof raw.page === 'number' && Number.isInteger(raw.page) && raw.page > 0 ? raw.page : fallbackPage;
  const pageSize =
    typeof raw.pageSize === 'number' && Number.isInteger(raw.pageSize) && raw.pageSize > 0
      ? raw.pageSize
      : fallbackPageSize;
  const total = typeof raw.total === 'number' && Number.isFinite(raw.total) ? raw.total : null;
  const rowVersions = (Array.isArray(raw.rowVersions) ? raw.rowVersions : []).map((version) =>
    typeof version === 'string' ? version : null,
  );
  const truncatedCells = normalizeTruncatedCells(fields.truncatedCells);
  const nextCursor = typeof fields.nextCursor === 'string' && fields.nextCursor.length > 0 ? fields.nextCursor : null;
  const loaded = loadedBefore ?? Math.max(0, (page - 1) * pageSize);
  const hasMore =
    typeof fields.hasMore === 'boolean'
      ? fields.hasMore
      : total !== null
        ? loaded + list.length < total
        : list.length >= pageSize;
  return {
    list,
    rowVersions,
    total,
    page,
    pageSize,
    hasMore,
    nextCursor,
    truncatedCells,
  };
}

/** 为每行附着行版本 symbol 与截断列 symbol；行对象保持原始列值不变。 */
export function attachRowVersions(data: DbAdminBrowseRows): DbAdminBrowseRows {
  const versions = data.rowVersions ?? [];
  const truncatedByRow = new Map<number, string[]>();
  for (const { row, column } of data.truncatedCells ?? []) {
    const columns = truncatedByRow.get(row);
    if (!columns) truncatedByRow.set(row, [column]);
    else if (!columns.includes(column)) columns.push(column);
  }
  return {
    ...data,
    list: data.list.map((row, index) => ({
      ...row,
      [DATA_GRID_ROW_VERSION]: versions[index] ?? null,
      [DATA_GRID_PREVIEW_COLUMNS]: [...(truncatedByRow.get(index) ?? [])],
    })),
  };
}

/** 规范化为数组形态并附着行版本 / 截断列 symbol（兼容旧响应）。 */
export function prepareTableBrowseResult(
  raw: TableRowsResponse,
  fallbackPage: number,
  fallbackPageSize: number,
  loadedBefore?: number,
): DbAdminBrowseRows {
  return attachRowVersions(normalizeTableBrowseResult(raw, fallbackPage, fallbackPageSize, loadedBefore));
}

export function truncatedColumnsOf(row: Record<string, unknown> | null | undefined): string[] {
  if (!row) return [];
  const value = (row as { [DATA_GRID_PREVIEW_COLUMNS]?: unknown })[DATA_GRID_PREVIEW_COLUMNS];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function isCellTruncated(row: Record<string, unknown> | null | undefined, column: string): boolean {
  return truncatedColumnsOf(row).includes(column);
}

interface ScrollRequest {
  page: number;
  cursor?: string;
}

type FetchScrollBatch = (request: ScrollRequest, signal: AbortSignal) => Promise<DbAdminBrowseRows>;

interface ScrollRowsState {
  rows: Record<string, unknown>[];
  total: number | null;
  rawHasMore: boolean;
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  error: string | null;
}

const INITIAL_SCROLL_STATE: ScrollRowsState = {
  rows: [],
  total: null,
  rawHasMore: false,
  loading: false,
  refreshing: false,
  loadingMore: false,
  error: null,
};

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '加载失败';
}

/** 无限滚动：cursor 优先，nextCursor 为空（无主键 / 不可游标排序）时用 page 递增回退；5000 行封顶。 */
function useBrowseScroll({
  enabled,
  identity,
  criteriaKey,
  fetchBatch,
  maxRows,
}: {
  enabled: boolean;
  identity: string;
  criteriaKey: string;
  fetchBatch: FetchScrollBatch;
  maxRows: number;
}) {
  const fetchBatchRef = useRef(fetchBatch);
  fetchBatchRef.current = fetchBatch;
  const [state, setState] = useState<ScrollRowsState>(INITIAL_SCROLL_STATE);
  const stateRef = useRef(state);
  const commit = useCallback((patch: Partial<ScrollRowsState>) => {
    const next = { ...stateRef.current, ...patch };
    stateRef.current = next;
    setState(next);
  }, []);

  const identityRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const loadedKeyRef = useRef<string | null>(null);
  const loadedRef = useRef(false);
  const fetchingMoreRef = useRef(false);
  const loadMoreFailedRef = useRef(false);
  const nextCursorRef = useRef<string | null>(null);
  const nextPageRef = useRef(1);
  const rawHasMoreRef = useRef(false);

  useEffect(() => {
    const generation = ++generationRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    fetchingMoreRef.current = false;
    loadMoreFailedRef.current = false;

    const identityChanged = identityRef.current !== identity;
    if (identityChanged) {
      identityRef.current = identity;
      loadedKeyRef.current = null;
      loadedRef.current = false;
      nextCursorRef.current = null;
      nextPageRef.current = 1;
      rawHasMoreRef.current = false;
      commit({
        rows: [],
        total: null,
        rawHasMore: false,
        loading: false,
        refreshing: false,
        loadingMore: false,
        error: null,
      });
    }
    if (!enabled) {
      commit({ loading: false, refreshing: false, loadingMore: false });
      return undefined;
    }
    const key = `${identity}\u0001${criteriaKey}`;
    if (loadedKeyRef.current === key && loadedRef.current) {
      // 切回标签 / 视图且条件未变：复用已加载批次，避免重复请求。
      commit({ loading: false, refreshing: false, loadingMore: false });
      return undefined;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const hadRows = stateRef.current.rows.length > 0 && !identityChanged;
    loadedRef.current = false;
    commit({
      loading: !hadRows,
      refreshing: hadRows,
      loadingMore: false,
      error: null,
    });
    void (async () => {
      try {
        const batch = await fetchBatchRef.current({ page: 1 }, controller.signal);
        if (generation !== generationRef.current || controller.signal.aborted) return;
        const rows = batch.list.slice(0, maxRows);
        loadedKeyRef.current = key;
        loadedRef.current = true;
        nextCursorRef.current = batch.nextCursor;
        nextPageRef.current = 2;
        rawHasMoreRef.current = batch.hasMore;
        commit({
          rows,
          total: batch.total,
          rawHasMore: batch.hasMore,
          loading: false,
          refreshing: false,
          error: null,
        });
      } catch (error) {
        if (generation !== generationRef.current || controller.signal.aborted) return;
        commit({ loading: false, refreshing: false, error: errorMessage(error) });
      }
    })();
    return () => {
      controller.abort();
      abortRef.current?.abort();
    };
  }, [enabled, identity, criteriaKey, maxRows, commit]);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const generation = ++generationRef.current;
    abortRef.current?.abort();
    fetchingMoreRef.current = false;
    loadMoreFailedRef.current = false;
    const controller = new AbortController();
    abortRef.current = controller;
    const key = `${identity}\u0001${criteriaKey}`;
    const target = Math.max(1, Math.min(maxRows, stateRef.current.rows.length));
    let total = stateRef.current.total;
    commit({ refreshing: true, loading: false, loadingMore: false, error: null });
    try {
      let requestPage = 1;
      let cursor: string | undefined;
      let collected: Record<string, unknown>[] = [];
      let rawHasMore = false;
      let nextCursor: string | null = null;
      let lastPage = requestPage;
      // 顺序重取已加载的行数（游标不可随机跳页）；全部成功后再替换，失败保留旧数据。
      for (;;) {
        const batch = await fetchBatchRef.current(
          { page: requestPage, ...(cursor ? { cursor } : {}) },
          controller.signal,
        );
        if (generation !== generationRef.current || controller.signal.aborted) return;
        const remaining = Math.max(0, maxRows - collected.length);
        if (remaining > 0) collected = collected.concat(batch.list.slice(0, remaining));
        if (batch.total !== null) total = batch.total;
        rawHasMore = batch.hasMore && batch.list.length > 0;
        nextCursor = batch.nextCursor;
        lastPage = requestPage;
        if (!batch.hasMore || collected.length >= target || collected.length >= maxRows) break;
        requestPage += 1;
        cursor = batch.nextCursor ?? undefined;
      }
      loadedKeyRef.current = key;
      loadedRef.current = true;
      nextCursorRef.current = nextCursor;
      nextPageRef.current = lastPage + 1;
      rawHasMoreRef.current = rawHasMore;
      commit({
        rows: collected,
        total,
        rawHasMore,
        loading: false,
        refreshing: false,
        loadingMore: false,
        error: null,
      });
    } catch (error) {
      if (generation !== generationRef.current || controller.signal.aborted) return;
      commit({ loading: false, refreshing: false, error: errorMessage(error) });
    }
  }, [enabled, identity, criteriaKey, maxRows, commit]);

  const loadMore = useCallback(() => {
    if (!enabled || fetchingMoreRef.current || loadMoreFailedRef.current) return;
    const key = `${identity}\u0001${criteriaKey}`;
    if (!loadedRef.current || loadedKeyRef.current !== key) return;
    if (!rawHasMoreRef.current) return;
    if (stateRef.current.rows.length >= maxRows) return;
    const generation = generationRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    fetchingMoreRef.current = true;
    const requestPage = nextPageRef.current;
    const cursor = nextCursorRef.current ?? undefined;
    commit({ loadingMore: true, error: null });
    void (async () => {
      try {
        const batch = await fetchBatchRef.current(
          { page: requestPage, ...(cursor ? { cursor } : {}) },
          controller.signal,
        );
        if (generation !== generationRef.current || controller.signal.aborted) return;
        const remaining = Math.max(0, maxRows - stateRef.current.rows.length);
        const appended = remaining > 0 ? batch.list.slice(0, remaining) : [];
        const nextRows = [...stateRef.current.rows, ...appended];
        const nextTotal = batch.total ?? stateRef.current.total;
        nextCursorRef.current = batch.nextCursor;
        nextPageRef.current = requestPage + 1;
        rawHasMoreRef.current = batch.hasMore;
        commit({
          rows: nextRows,
          total: nextTotal,
          rawHasMore: batch.hasMore,
          loadingMore: false,
          error: null,
        });
      } catch (error) {
        if (generation !== generationRef.current || controller.signal.aborted) return;
        loadMoreFailedRef.current = true;
        commit({ loadingMore: false, error: errorMessage(error) });
      } finally {
        if (generation === generationRef.current) fetchingMoreRef.current = false;
      }
    })();
  }, [enabled, identity, criteriaKey, maxRows, commit]);

  const rows = state.rows;
  const hasMore = rows.length > 0 && state.rawHasMore && rows.length < maxRows;
  const limitReached = rows.length >= maxRows && state.rawHasMore;
  return {
    rows,
    total: state.total,
    loading: state.loading,
    refreshing: state.refreshing,
    loadingMore: state.loadingMore,
    hasMore,
    limitReached,
    loadMore,
    refresh,
    error: state.error,
  };
}

export function useTableRows({ schema, table, enabled, view, criteria }: Params) {
  const queryClient = useQueryClient();
  const checkedPage = useRef<{ key: string; data: DbAdminBrowseRows } | null>(null);
  const paginated = view === 'pagination';
  const params = useMemo(() => ({ schema: schema ?? '', name: table ?? '' }), [schema, table]);
  const identity = `${params.schema}\u0001${params.name}`;
  const criteriaKey = useMemo(() => browseCriteriaKey(criteria), [criteria]);
  const { page, pageSize, setPage, setPageSize, buildPagination } = usePagination({
    urlKey: 'useTableRows',
    pageSize: 20,
    pageSizeOpts: [...TABLE_BROWSE_PAGE_SIZES],
    resetKey: [view, params, criteriaKey],
  });

  // 精确计数独立缓存（与浏览查询不同操作 key），同一 criteria 复用、变更筛选后自然失效。
  const countInput = useMemo(() => ({ params, body: criteria }), [params, criteria]);
  const countQuery = useApiQuery(countTableBrowse, countInput, {
    enabled: false,
    staleTime: Infinity,
  });
  const countedTotal = countQuery.data?.total ?? null;
  const { refetch: refetchCount } = countQuery;
  const countExact = useCallback(async (): Promise<number | null> => {
    try {
      const result = await refetchCount();
      return result.data?.total ?? null;
    } catch {
      return null;
    }
  }, [refetchCount]);

  const fetchScrollBatch = useCallback(
    async (request: ScrollRequest, signal: AbortSignal): Promise<DbAdminBrowseRows> => {
      const input = {
        params,
        body: buildTableBrowseBody(criteria, request.page, SCROLL_BATCH_SIZE, {
          mode: 'scroll',
          cursor: request.cursor,
        }),
      };
      if (request.page === 1 && !request.cursor && checkedPage.current) {
        const checked = checkedPage.current;
        checkedPage.current = null;
        if (checked.key === hashKey(contractKey(tableBrowse, input))) return checked.data;
      }
      const raw = await api(tableBrowse, input, { signal });
      return prepareTableBrowseResult(raw, request.page, SCROLL_BATCH_SIZE);
    },
    [params, criteria],
  );

  const scroll = useBrowseScroll({
    enabled: enabled && !paginated,
    identity,
    criteriaKey,
    fetchBatch: fetchScrollBatch,
    maxRows: SCROLL_ROW_LIMIT,
  });

  const pageInput = useMemo(
    () => ({
      params,
      body: buildTableBrowseBody(criteria, page, pageSize, { mode: 'page' }),
    }),
    [params, criteria, page, pageSize],
  );
  const pageQuery = useApiQuery(tableBrowse, pageInput, {
    enabled: enabled && paginated,
    // 翻页时保留同一筛选条件的页面数据（含已知进度），待目标页返回再展示其行数据。
    placeholderData: (data, previous) => {
      if (!previous) return undefined;
      const previousInput = previous.queryKey[2] as
        | {
            params?: { schema: string; name: string };
            body?: DbAdminBrowseCriteria;
          }
        | undefined;
      if (!previousInput?.body) return undefined;
      if (previousInput.params?.schema !== params.schema || previousInput.params?.name !== params.name) {
        return undefined;
      }
      return browseCriteriaKey(previousInput.body) === criteriaKey ? data : undefined;
    },
  });
  const { data: pageResult, isPlaceholderData, refetch } = pageQuery;
  const pageData = useMemo(
    () => (pageResult ? prepareTableBrowseResult(pageResult, page, pageSize) : undefined),
    [pageResult, page, pageSize],
  );
  const pageTotal = pageData?.total ?? null;
  const total: number | null = paginated ? (pageTotal ?? countedTotal) : (scroll.total ?? countedTotal);
  // 无论 total 是否已知都刷新 usePagination 的 lastTotalRef：
  // 未知（null → 0）时不得拿旧 total 把用户跳到的页码钳回旧最大页。
  const pagination = buildPagination(total ?? 0);

  const checkFilters = useCallback(
    async (draft: TableFilterDraft, signal: AbortSignal) => {
      const nextCriteria = createCriteriaFromDraft(draft, criteria.search ?? '');
      const body = paginated
        ? buildTableBrowseBody(nextCriteria, 1, pageSize, { mode: 'page' })
        : buildTableBrowseBody(nextCriteria, 1, SCROLL_BATCH_SIZE, { mode: 'scroll' });
      const input = { params, body };
      const result = await api(tableBrowse, input, { silent: true, signal });
      if (signal.aborted) return;
      const key = contractKey(tableBrowse, input);
      if (paginated) {
        queryClient.setQueryData(key, result);
      } else {
        checkedPage.current = {
          key: hashKey(key),
          data: prepareTableBrowseResult(result, 1, SCROLL_BATCH_SIZE),
        };
      }
    },
    [criteria.search, paginated, pageSize, params, queryClient],
  );

  const refreshScroll = scroll.refresh;
  const refresh = useCallback(async () => {
    checkedPage.current = null;
    // 刷新由写入触发：标记同一张表的其它页 / 筛选浏览缓存过期；
    // 独立计数缓存重置为未统计（enabled=false 不会自动重拉），由用户按需重新精确统计。
    await queryClient.invalidateQueries({
      queryKey: contractKey(tableBrowse, { params }),
      refetchType: 'none',
    });
    await queryClient.resetQueries({
      queryKey: contractKey(countTableBrowse, { params }),
    });
    if (!enabled) return;
    if (paginated) await refetch();
    else await refreshScroll();
  }, [queryClient, params, enabled, paginated, refetch, refreshScroll]);

  const nextPage = useMemo(() => {
    if (!paginated || !(pageData?.hasMore ?? false)) return undefined;
    return () => setPage(page + 1);
  }, [paginated, pageData?.hasMore, page, setPage]);

  const countLoading = countQuery.isFetching;
  const countError = countQuery.error ? errorMessage(countQuery.error) : null;

  if (!paginated) {
    return {
      rows: scroll.rows,
      total,
      loading: scroll.loading,
      refreshing: scroll.refreshing,
      loadingMore: scroll.loadingMore,
      hasMore: scroll.hasMore,
      limitReached: scroll.limitReached,
      loadMore: scroll.loadMore,
      maxRows: SCROLL_ROW_LIMIT,
      error: scroll.error,
      refresh,
      checkFilters,
      pagination: null,
      page,
      pageSize,
      setPage,
      setPageSize,
      nextPage,
      countExact,
      countLoading,
      countError,
    };
  }
  return {
    rows: isPlaceholderData ? EMPTY_ROWS : (pageData?.list ?? EMPTY_ROWS),
    total,
    loading: pageQuery.isPending || isPlaceholderData,
    refreshing: pageQuery.isFetching,
    loadingMore: false,
    hasMore: pageData?.hasMore ?? false,
    limitReached: false,
    loadMore: undefined,
    maxRows: SCROLL_ROW_LIMIT,
    error: pageQuery.error ? errorMessage(pageQuery.error) : null,
    refresh,
    checkFilters,
    pagination,
    page,
    pageSize,
    setPage,
    setPageSize,
    nextPage,
    countExact,
    countLoading,
    countError,
  };
}
