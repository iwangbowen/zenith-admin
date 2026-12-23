import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaginationProps } from '@douyinfe/semi-ui/lib/es/pagination';
import { defaultPreferences, useOptionalPreferences } from '@/hooks/usePreferences';
import { useListUrl, type ListUrl } from './useListUrl';

export const TABLE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/**
 * 窄屏（移动端）与窄面板共用的小尺寸分页预设：隐藏总数文案与每页条数选择器，
 * 并开启 hover 页码快速切换（Semi 仅在 `size === 'small'` 时渲染页码浮层）；
 * 只有一页时不渲染（`hideOnSinglePage`），调用方无需再写 `total > pageSize` 判断。
 */
export const COMPACT_PAGINATION_PROPS: PaginationProps = {
  size: 'small',
  showTotal: false,
  showSizeChanger: false,
  hoverShowPageSelect: true,
  hideOnSinglePage: true,
  pageSizeOpts: TABLE_PAGE_SIZE_OPTIONS,
};

/** 桌面端分页默认值：展示总数文案与每页条数选择器，页码常驻可点 */
export const DESKTOP_PAGINATION_PROPS: PaginationProps = {
  showTotal: true,
  showSizeChanger: true,
  pageSizeOpts: TABLE_PAGE_SIZE_OPTIONS,
};

export interface PaginationConfig {
  currentPage: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  /** 覆盖每页条数选项（缺省由 ConfigurableTable 取 TABLE_PAGE_SIZE_OPTIONS） */
  pageSizeOpts?: number[];
}

export interface UsePaginationReturn {
  page: number;
  pageSize: number;
  setPage: (page: number) => void;
  setPageSize: (pageSize: number) => void;
  /** 搜索/重置时调用，将页码重置为第 1 页 */
  resetPage: () => void;
  /**
   * 生成传给 ConfigurableTable 的 pagination 对象。
   * @param total   数据总条数
   * @param onFetch 翻页/换尺寸时调用的拉取函数，接收 (page, pageSize) 两个参数。
   *                使用 TanStack Query（page/pageSize 进入 query key）时无需传入，状态变化自动触发请求
   */
  buildPagination: (
    total: number,
    onFetch?: (page: number, pageSize: number) => void,
    settled?: boolean,
  ) => PaginationConfig;
}

export interface UsePaginationOptions {
  /** URL key for a standalone page-level list. */
  urlKey?: string;
  /** Existing URL state when composed by useListSearch. */
  listUrl?: ListUrl;
  /** 一次性恢复关联导航来源页的分页，不改变默认分页偏好。 */
  initialPage?: number;
  initialPageSize?: number;
  /** 覆盖默认页大小（默认取用户偏好） */
  pageSize?: number;
  /** 覆盖每页条数选项（如文件列表的 20 / 50 / 100）；缺省用 ConfigurableTable 的 TABLE_PAGE_SIZE_OPTIONS */
  pageSizeOpts?: number[];
  /**
   * 外部作用域键（当前公众号 / 站点 / 空间 / 目录…）：变化时在同一渲染内回到第 1 页。
   * 多个来源传数组，按元素 `Object.is` 比较（同 deps 语义）：`resetKey: [spaceId, folderId]`。
   * 取代页面里手写的 `useEffect(() => setPage(1), [scopeId])`——那会先用旧页码请求一次新作用域的数据。
   */
  resetKey?: unknown;
}

function sameResetKey(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  return Object.is(a, b);
}

/**
 * 封装列表页的分页状态管理，消除各页面重复的 pagination 样板代码。
 *
 * @example
 * ```tsx
 * const { page, pageSize, setPage, resetPage, buildPagination } = usePagination();
 * // 或 usePagination({ pageSize: 20, resetKey: currentAccountId })
 *
 * const fetchData = useCallback(async (p = page, ps = pageSize) => {
 *   setData(await api(itemContract.list, { query: { page: p, pageSize: ps } }));
 * }, [page, pageSize]);
 *
 * <ConfigurableTable pagination={buildPagination(data?.total ?? 0, fetchData)} />
 * ```
 */
export function usePagination(options?: number | UsePaginationOptions): UsePaginationReturn {
  const {
    pageSize: overrideDefaultPageSize,
    pageSizeOpts,
    resetKey,
    initialPage,
    initialPageSize,
    urlKey,
    listUrl,
  } = typeof options === 'number' ? { pageSize: options } : (options ?? {});
  const standaloneUrl = useListUrl(urlKey);
  const { active, page: urlPage, pageSize: urlPageSize, locationKey, update } = listUrl ?? standaloneUrl;
  const preferences = useOptionalPreferences()?.preferences ?? defaultPreferences;
  const defaultPageSize = overrideDefaultPageSize ?? preferences.tablePageSize ?? 10;
  const [localPage, setLocalPage] = useState(initialPage ?? 1);
  // 未在本页选择过条数时持续继承默认值，覆盖策略冷加载及在线变更；临时选择后保持本页选择。
  const [localPageSize, setLocalPageSize] = useState<number | null>(initialPageSize ?? null);
  const selectedPageSize = active ? (urlPageSize ?? null) : localPageSize;
  const pageSize = selectedPageSize ?? defaultPageSize;
  const [previousDefaultPageSize, setPreviousDefaultPageSize] = useState(defaultPageSize);
  if (previousDefaultPageSize !== defaultPageSize) {
    setPreviousDefaultPageSize(defaultPageSize);
    if (selectedPageSize === null && !active) setLocalPage(1);
  }

  // 作用域切换回第 1 页：按 React「根据 prop 变化调整状态」的约定在渲染期派生，
  // 新作用域的首个请求就带 page=1，而不是先用旧页码请求一次再由 effect 纠正
  const [scope, setScope] = useState({ key: resetKey, locationKey, resetPage: undefined as number | undefined });
  let page = active ? (urlPage ?? 1) : localPage;
  if (!sameResetKey(scope.key, resetKey)) {
    const scopeChangedLocally = !active || scope.locationKey === locationKey;
    setScope({ key: resetKey, locationKey, resetPage: scopeChangedLocally ? urlPage : undefined });
    if (!active) setLocalPage(1);
    if (scopeChangedLocally) page = 1;
  } else if (scope.locationKey !== locationKey) {
    setScope({ key: resetKey, locationKey, resetPage: undefined });
  } else if (scope.resetPage !== undefined) {
    if (scope.resetPage === urlPage) page = 1;
    else setScope({ key: resetKey, locationKey, resetPage: undefined });
  }

  useEffect(() => {
    if (scope.locationKey === locationKey && scope.resetPage !== undefined && scope.resetPage === urlPage) {
      update({ page: null }, true);
    }
  }, [scope.locationKey, scope.resetPage, locationKey, urlPage, update]);

  const setPage = useCallback(
    (next: number) => {
      if (active && (urlPage ?? 1) === next) return;
      if (active) update({ page: next === 1 ? null : next, pageSize });
      else setLocalPage(next);
    },
    [active, urlPage, pageSize, update],
  );

  const setPageSize = useCallback(
    (size: number) => {
      if (active) update({ pageSize: size, page: null });
      else setLocalPageSize(size);
    },
    [active, update],
  );

  // 渲染期由 buildPagination 收集最近一次的数据总数，用于页码越界钳制
  const lastTotalRef = useRef<number | null>(null);

  // 页码越界自动回退：删除或搜索使总数收缩后当前页可能超出最大页（停在空页），
  // 每次渲染后 O(1) 钳到最后一页。total 为 0 时跳过——查询加载中的占位值（total ?? 0）
  // 会误跳第 1 页，真正删空时列表本就是空态。有意不传依赖数组：total 经 ref 在渲染期更新。
  // oxlint-disable-next-line react/exhaustive-deps
  useEffect(() => {
    const total = lastTotalRef.current;
    if (!total) return;
    const maxPage = Math.max(1, Math.ceil(total / pageSize));
    if (page > maxPage) {
      if (active) update({ page: maxPage === 1 ? null : maxPage, pageSize }, true);
      else setLocalPage(maxPage);
    }
  });

  const resetPage = useCallback(() => setPage(1), [setPage]);

  const buildPagination = useCallback(
    (total: number, onFetch?: (page: number, pageSize: number) => void, settled = true): PaginationConfig => {
      lastTotalRef.current = settled ? total : null;
      return {
        currentPage: page,
        pageSize,
        total,
        ...(pageSizeOpts ? { pageSizeOpts } : {}),
        onPageChange: (p: number) => {
          setPage(p);
          onFetch?.(p, pageSize);
        },
        onPageSizeChange: (size: number) => {
          setPageSize(size);
          if (!active) setLocalPage(1);
          onFetch?.(1, size);
        },
      };
    },
    [active, page, pageSize, pageSizeOpts, setPage, setPageSize],
  );

  return { page, pageSize, setPage, setPageSize, resetPage, buildPagination };
}
