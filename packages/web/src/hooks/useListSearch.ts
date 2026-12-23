import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter, type AnyRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { usePagination, type UsePaginationReturn } from '@/hooks/usePagination';
import { useOptionalPreferences } from '@/hooks/usePreferences';
import { clearListFilterSnapshot, readListFilterSnapshot, writeListFilterSnapshot } from '@/lib/list-filter-memory';
import { readRelationListSnapshot, registerRelationList } from '@/lib/entity-relation-navigation';
import { decodeListFilters, encodeListFilters } from '@/lib/list-url-state';
import { useListUrl } from './useListUrl';
import type { ZodRawShape } from 'zod';

/** 可选读取当前 pathname：在 RouterProvider 之外（嵌入式列表、单测）返回 undefined。 */
function useOptionalPathname(): string | undefined {
  const router = useRouter({ warn: false }) as unknown as AnyRouter | null;
  const subscribe = useCallback(
    (listener: () => void) => (router ? router.subscribe('onResolved', listener) : () => {}),
    [router],
  );
  return useSyncExternalStore(
    subscribe,
    () => router?.state.location.pathname,
    () => undefined,
  );
}

export interface UseListSearchOptions<T> {
  /** URL namespace of a list that can be reopened independently. */
  readonly urlKey?: string;
  readonly urlFields?: ZodRawShape;
  readonly urlFixedFields?: readonly string[];
  /** Other lists using the same submitted filters. Reset their pages in the same URL update. */
  readonly resetPageKeys?: readonly string[];
  /**
   * 搜索条件的初始值；「重置」会回到这里。
   * 传函数时按 React 的惰性初始化约定处理，且**每次重置都会重新求值**——
   * 用于「最近 7 天」这类相对当前时间计算的默认条件。
   */
  readonly defaults: T | (() => T);
  /** 「查询 / 重置」时要失效的列表 key，通常是域 hooks 的 `xxxKeys.lists` */
  readonly listKey: QueryKey;
  /** 同一页面还驱动了其它列表时，在此追加它们的 key */
  readonly extraKeys?: readonly QueryKey[];
  /**
   * 「查询 / 重置」是否让 `listKey` / `extraKeys` 失效并重新请求（默认 `true`——本系统的「查询」兼具刷新语义）。
   * 一次取全量、只在客户端过滤、且随发布才变化的数据集（接口目录这类 `staleTime: Infinity` 的查询）传 `false`：
   * 查询只重新过滤已缓存的数据，不再重新下载；`listKey` 仍用作「记住列表筛选条件」的标识。
   */
  readonly refetchOnSearch?: boolean;
  /** 覆盖默认页大小（默认取用户偏好） */
  readonly pageSize?: number;
  /** 覆盖每页条数选项；见 `usePagination` 的同名选项 */
  readonly pageSizeOpts?: number[];
  /**
   * 外部作用域键（当前公众号 / 站点 / 空间…）：变化时回到第 1 页，条件保留；多个来源传数组。
   * 见 `usePagination` 的同名选项；不要再写 `useEffect(() => setPage(1), [scopeId])`。
   */
  readonly resetKey?: unknown;
  /** 查询后的额外副作用，如清空已选中的行 */
  readonly onSearch?: () => void;
  readonly onReset?: () => void;
}

export interface UseListSearchReturn<T> extends UsePaginationReturn {
  /** 绑定到输入框；变化不触发请求 */
  readonly draftParams: T;
  readonly setDraftParams: React.Dispatch<React.SetStateAction<T>>;
  /**
   * 单个草稿字段的 setter。受控筛选控件优先用 `bind` / `bindKeyword` 整体绑定；
   * 只有控件不是 `value` / `onChange` 形态（如 `Checkbox` 的 `checked` + `e.target.checked`）时才直接用它：
   * `onChange={(e) => setField('archived')(!!e.target.checked)}`。
   * 同一 key 跨渲染返回同一引用，可直接交给 memo 化的子组件。
   * 一次改多个字段仍用 `setDraftParams((p) => ({ ...p, a, b }))`。
   */
  readonly setField: <K extends keyof T>(key: K) => (value: T[K]) => void;
  /**
   * 受控筛选控件的标准绑定：`<StatusSelect items={statusItems} {...bind('status')} />`，
   * 展开为 `value={draftParams.status} onChange={setField('status')}`。
   * 控件回传类型比字段宽（枚举收窄、`null` / `undefined` 归一）时传 `parse`：
   * `{...bind('status', (v) => enumValueOf(STATUSES, v))}`；`parse` 的入参即控件 `onChange` 的实参。
   */
  readonly bind: {
    <K extends keyof T>(key: K): { readonly value: T[K]; readonly onChange: (value: T[K]) => void };
    <K extends keyof T, R = unknown>(
      key: K,
      parse: (raw: R) => T[K],
    ): { readonly value: T[K]; readonly onChange: (raw: NoInfer<R>) => void };
  };
  /**
   * 关键字输入框绑定：`<KeywordInput placeholder="搜索名称" {...bindKeyword('keyword')} />`，
   * 在 `bind` 之上再接回车触发查询的 `onSearch`。只用于 `KeywordInput`——
   * 下拉类控件的 `onSearch` 是 Semi 的下拉搜索回调，不能混入。
   */
  readonly bindKeyword: <K extends keyof T>(
    key: K,
  ) => { readonly value: T[K]; readonly onChange: (value: T[K]) => void; readonly onSearch: () => void };
  /** 进入 query key；变化自动触发请求 */
  readonly submittedParams: T;
  /** 用户主动查询 / 重置的递增版本号；配合 `useManualSearchLoading` 驱动手动加载态 */
  readonly searchVersion: number;
  /** 提交草稿条件、回到第 1 页，并强制失效列表 */
  readonly handleSearch: () => void;
  /**
   * 以指定条件立即查询（点击部门树、标签、保存的视图等「不经输入框直接筛选」的场景）。
   * 同步更新 draft 与 submitted，并同样保证回源——
   * 因此**不要**为这类场景去改 `submittedParams` 的裸 setter，那会绕过页码重置与失效。
   */
  readonly applySearch: (params: T) => void;
  /** 清空条件、回到第 1 页，并强制失效列表 */
  readonly handleReset: () => void;
}

/**
 * 列表页搜索状态：维护 `draft`/`submitted` 双状态并重置页码。
 * 查询/重置兼具刷新语义，必须失效列表；否则条件不变时 query key 不变，
 * `staleTime` 内 TanStack Query 不会回源。
 *
 * @example
 * const {
 *   page, pageSize, buildPagination,
 *   bind, bindKeyword, submittedParams,
 *   handleSearch, handleReset,
 * } = useListSearch<SearchParams>({ defaults: defaultSearchParams, listKey: tagKeys.lists });
 *
 * const listQuery = useTagList({ page, pageSize, ...filterQuery }); // filterQuery = useFilterQuery({ keyword: submittedParams.keyword, … })
 *
 * 标准分页列表页优先用 `useListPage`（它在内部组合本 hook + useFilterQuery + useList + listTableProps）；
 * 树形 / 不分页 / 客户端过滤 / 一页多列表等非标准形态才直接使用本 hook。
 * <KeywordInput placeholder="搜索名称" {...bindKeyword('keyword')} />
 * <StatusSelect items={statusItems} {...bind('status')} />
 */
export function useListSearch<T>({
  urlKey,
  urlFields,
  urlFixedFields,
  resetPageKeys,
  defaults,
  listKey,
  extraKeys,
  refetchOnSearch = true,
  pageSize: overridePageSize,
  pageSizeOpts,
  resetKey,
  onSearch,
  onReset,
}: UseListSearchOptions<T>): UseListSearchReturn<T> {
  const listUrl = useListUrl(urlKey);
  const queryClient = useQueryClient();
  // The optional Router context keeps this hook usable outside a route (embedded lists/tests).
  const pathname = useOptionalPathname();
  const relationListKey = JSON.stringify([listKey, resetKey]);
  const [relationRestore] = useState(() => readRelationListSnapshot<T>(pathname, relationListKey));
  const pagination = usePagination({
    listUrl,
    pageSize: overridePageSize,
    pageSizeOpts,
    resetKey,
    initialPage: relationRestore?.page,
    initialPageSize: relationRestore?.pageSize,
  });
  const { setPage } = pagination;

  // 偏好「记住列表筛选条件」：首次挂载用会话内上次提交的条件替代 defaults；查询写入、重置清除。
  // 偏好与 listKey 经 ref 读取：不进 callback 依赖，避免 listKey 字面量每次渲染换引用
  const preferences = useOptionalPreferences()?.preferences;
  const remember = !listUrl.active && (preferences?.rememberListFilters ?? false);
  const memoryRef = useRef({ remember, listKey });
  memoryRef.current = { remember, listKey };
  const [initialParams] = useState<T>(() => {
    const base = typeof defaults === 'function' ? (defaults as () => T)() : defaults;
    if (!remember) return base;
    const snapshot = readListFilterSnapshot<Partial<T>>(listKey);
    return snapshot ? { ...base, ...snapshot } : base;
  });
  const rememberSubmitted = useCallback((params: T) => {
    if (memoryRef.current.remember) writeListFilterSnapshot(memoryRef.current.listKey, params);
  }, []);
  const forgetSubmitted = useCallback(() => {
    clearListFilterSnapshot(memoryRef.current.listKey);
  }, []);
  const fixedKey = JSON.stringify(urlFixedFields ?? []);
  const urlFilters = useMemo(
    () =>
      listUrl.filters === null
        ? undefined
        : decodeListFilters(listUrl.filters, initialParams, urlFields, JSON.parse(fixedKey)),
    [listUrl.filters, initialParams, urlFields, fixedKey],
  );
  const [draftParams, setDraftParams] = useState<T>(() => relationRestore?.draft ?? urlFilters ?? initialParams);
  const [localFilters, setLocalFilters] = useState<T>(relationRestore?.submitted ?? initialParams);
  const submittedParams = listUrl.active ? (urlFilters ?? initialParams) : localFilters;
  const [previousUrlFilters, setPreviousUrlFilters] = useState(listUrl.filters);
  if (listUrl.active && previousUrlFilters !== listUrl.filters) {
    setPreviousUrlFilters(listUrl.filters);
    setDraftParams(submittedParams);
  }
  // 每次用户主动查询 / 重置递增；配合 useManualSearchLoading 驱动轮询列表的手动加载态
  const [searchVersion, setSearchVersion] = useState(0);
  const markSearch = useCallback(() => setSearchVersion((version) => version + 1), []);
  const relationSnapshot = useRef({
    draft: draftParams,
    submitted: submittedParams,
    page: pagination.page,
    pageSize: pagination.pageSize,
  });
  relationSnapshot.current = {
    draft: draftParams,
    submitted: submittedParams,
    page: pagination.page,
    pageSize: pagination.pageSize,
  };
  useLayoutEffect(() => {
    if (!pathname) return;
    return registerRelationList(pathname, relationListKey, () => relationSnapshot.current);
  }, [pathname, relationListKey]);

  // setDraftParams 本身稳定，按 key 缓存后 setField('x') 每次渲染都返回同一函数
  const fieldSetters = useRef(new Map<keyof T, (value: unknown) => void>());
  const setField = useCallback(<K extends keyof T>(key: K) => {
    let setter = fieldSetters.current.get(key);
    if (!setter) {
      setter = (value: unknown) => setDraftParams((prev) => ({ ...prev, [key]: value }) as T);
      fieldSetters.current.set(key, setter);
    }
    return setter as (value: T[K]) => void;
  }, []);

  const invalidate = useCallback(() => {
    if (!refetchOnSearch) return;
    for (const queryKey of [listKey, ...(extraKeys ?? [])]) {
      void queryClient.invalidateQueries({ queryKey });
    }
    // key 通常是页面里的字面量数组，每次渲染引用都不同，按值快照做依赖
    // oxlint-disable-next-line react/exhaustive-deps
  }, [queryClient, refetchOnSearch, JSON.stringify(listKey), JSON.stringify(extraKeys)]);

  const { active: urlActive, update: updateUrl } = listUrl;
  const commitSearch = useCallback(
    (params: T) => {
      if (urlActive)
        updateUrl(
          { filters: encodeListFilters(params, initialParams), page: null, pageSize: pagination.pageSize },
          false,
          resetPageKeys,
        );
      else {
        setPage(1);
        setLocalFilters(params);
      }
    },
    [urlActive, updateUrl, initialParams, pagination.pageSize, resetPageKeys, setPage],
  );

  const applySearch = useCallback(
    (params: T) => {
      commitSearch(params);
      setDraftParams(params);
      rememberSubmitted(params);
      invalidate();
      markSearch();
      onSearch?.();
    },
    [commitSearch, invalidate, markSearch, onSearch, rememberSubmitted],
  );

  const handleSearch = useCallback(() => {
    commitSearch(draftParams);
    rememberSubmitted(draftParams);
    invalidate();
    markSearch();
    onSearch?.();
  }, [commitSearch, draftParams, invalidate, markSearch, onSearch, rememberSubmitted]);

  const handleReset = useCallback(() => {
    // defaults 为函数时每次重置都重新求值，保证「最近 7 天」这类相对区间是最新的
    const next = typeof defaults === 'function' ? (defaults as () => T)() : defaults;
    setDraftParams(next);
    commitSearch(next);
    forgetSubmitted();
    invalidate();
    markSearch();
    onReset?.();
  }, [commitSearch, invalidate, markSearch, onReset, defaults, forgetSubmitted]);

  const bind = useCallback(
    <K extends keyof T, R>(key: K, parse?: (raw: R) => T[K]) => {
      const setter = setField(key);
      return {
        value: draftParams[key],
        onChange: parse ? (raw: R) => setter(parse(raw)) : setter,
      };
    },
    [draftParams, setField],
  ) as UseListSearchReturn<T>['bind'];

  const bindKeyword = useCallback(
    <K extends keyof T>(key: K) => ({
      value: draftParams[key],
      onChange: setField(key),
      onSearch: handleSearch,
    }),
    [draftParams, setField, handleSearch],
  );

  return {
    ...pagination,
    draftParams,
    setDraftParams,
    setField,
    bind,
    bindKeyword,
    submittedParams,
    searchVersion,
    handleSearch,
    applySearch,
    handleReset,
  };
}

/**
 * 用户主动查询 / 重置后的手动加载态：查询开始后置为 true，列表查询结束后自动收起。
 * 用于 `loadingMode: 'initial'` 的轮询列表：后台轮询不触发，只有查询 / 重置 / 筛选动作显示整表 loading。
 */
export function useManualSearchLoading(searchVersion: number, isFetching: boolean): boolean {
  const [loading, setLoading] = useState(false);
  const versionRef = useRef(searchVersion);

  useEffect(() => {
    if (searchVersion === versionRef.current) return;
    versionRef.current = searchVersion;
    setLoading(true);
  }, [searchVersion]);

  useEffect(() => {
    if (!loading) return;
    if (isFetching) return;
    const timer = globalThis.setTimeout(() => setLoading(false), 150);
    return () => globalThis.clearTimeout(timer);
  }, [loading, isFetching]);

  return loading;
}
