import { useCallback, useMemo } from 'react';
// oxlint-disable-next-line no-restricted-imports -- H5 保留：手写 useQuery / useMutation 的理由见本文件对应 hook 的注释；queryKey 仍由 contractKey 生成
import { keepPreviousData, useQueries, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { resourceKeyOf, type BodyOf, type InputOf, type QueryOf } from '@zenith/shared/core';
import {
  reportCategoryContract,
  reportDashboardContract,
  reportDashboardOpsContract,
  reportExecutionContract,
  reportPublicContract,
  type ReportDatasetQueryOptions,
  type ReportWidget,
  type ReportWidgetDataResult,
} from '@zenith/shared/report';
import { api, apiQueryOptions, useSaveMutation, contractKey, useApiMutation, useApiQuery } from '@/lib/contract-query';
import { useReportLookup, type ReportLookupParams } from './report-lookups';

export type ReportDashboardListParams = NonNullable<QueryOf<typeof reportDashboardContract.list>>;
export type ReportDashboardCommentListParams = NonNullable<QueryOf<typeof reportDashboardOpsContract.comments>>;
export type ReportDashboardViewMode = NonNullable<NonNullable<QueryOf<typeof reportDashboardContract.detail>>['mode']>;

/** 仪表盘取数请求体（筛选值 / 行数上限 / 组件级查询选项） */
type DashboardDataBody = BodyOf<typeof reportDashboardContract.data>;

export const reportDashboardKeys = {
  /** 仪表盘 CRUD 与运维操作共用资源根路径，该前缀覆盖两个契约组的全部查询 */
  all: [resourceKeyOf(reportDashboardContract.basePath)] as const,
  lists: contractKey(reportDashboardContract.list),
  list: (params: ReportDashboardListParams) => contractKey(reportDashboardContract.list, { query: params }),
  /** 某个看板的全部模式（auto / draft / published）详情 */
  detailOf: (id: number | undefined) =>
    contractKey(reportDashboardContract.detail, { params: { id: id ?? 0 }, query: {} }),
  detail: (id: number | undefined, mode: ReportDashboardViewMode = 'auto') =>
    contractKey(reportDashboardContract.detail, { params: { id: id ?? 0 }, query: { mode } }),
  /** 服务端按入参顺序回传，ids 不做排序归一 */
  batch: (ids: number[], mode: ReportDashboardViewMode = 'auto') =>
    contractKey(reportDashboardContract.batch, { body: { ids, mode } }),
  categories: contractKey(reportCategoryContract.list),
  healthSummary: (dashboardId: number | undefined, params: { startAt?: string; endAt?: string }) =>
    contractKey(reportExecutionContract.stats, { query: { dashboardId, ...params } }),
  commentsOf: (id: number | undefined) =>
    contractKey(reportDashboardOpsContract.comments, { params: { id: id ?? 0 }, query: {} }),
  comments: (id: number | undefined, params: ReportDashboardCommentListParams) =>
    contractKey(reportDashboardOpsContract.comments, { params: { id: id ?? 0 }, query: params }),
  shares: (id: number | undefined) => contractKey(reportDashboardOpsContract.shares, { params: { id: id ?? 0 } }),
  embedTokens: (id: number | undefined) =>
    contractKey(reportDashboardOpsContract.embedTokens, { params: { id: id ?? 0 } }),
  versions: (id: number | undefined) => contractKey(reportDashboardOpsContract.versions, { params: { id: id ?? 0 } }),
  versionDiff: (dashboardId: number | undefined, left: number, right: number) =>
    contractKey(reportDashboardOpsContract.versionDiff, { params: { id: dashboardId ?? 0 }, query: { left, right } }),
  /**
   * 某个看板的全部组件取数。一屏可能扇出数十个数据集查询，
   * 是本域最贵的缓存，只有看板内容真正变化时才允许失效。
   */
  dataOf: (dashboardId: number | undefined) =>
    contractKey(reportDashboardContract.data, { params: { id: dashboardId ?? 0 }, query: {}, body: {} }),
  dashboardData: (dashboardId: number | undefined, mode: ReportDashboardViewMode, body: DashboardDataBody) =>
    contractKey(reportDashboardContract.data, { params: { id: dashboardId ?? 0 }, query: { mode }, body }),
  publicDashboard: (token: string | undefined, session: string | undefined) =>
    [...contractKey(reportPublicContract.dashboard, { params: { token: token ?? '' } }), session ?? ''] as const,
  publicData: (token: string | undefined, session: string | undefined, body: DashboardDataBody) =>
    [
      ...contractKey(reportPublicContract.dashboardData, { params: { token: token ?? '' }, body }),
      session ?? '',
    ] as const,
};

export function useReportDashboardList(params: ReportDashboardListParams) {
  return useApiQuery(reportDashboardContract.list, { query: params }, { placeholderData: keepPreviousData });
}

export function useReportDashboardCategories() {
  return useApiQuery(reportCategoryContract.list);
}

export function useReportDashboardCategoryLookup(
  params: Pick<ReportLookupParams, 'keyword' | 'limit'> = {},
  enabled = true,
) {
  return useReportLookup('categories', params, enabled);
}

export function useReportDashboardLookup(params: ReportLookupParams = {}, enabled = true) {
  return useReportLookup('dashboards', params, enabled);
}

export function useReportDashboardDetail(
  id: number | undefined,
  enabled = true,
  mode: ReportDashboardViewMode = 'auto',
) {
  return useApiQuery(
    reportDashboardContract.detail,
    { params: { id: id ?? 0 }, query: { mode } },
    { enabled: enabled && !!id },
  );
}

export function useReportDashboardBatch(ids: number[], enabled = true, mode: ReportDashboardViewMode = 'auto') {
  return useApiQuery(reportDashboardContract.batch, { body: { ids, mode } }, { enabled: enabled && ids.length > 0 });
}

/** 保存会改写看板内容：详情（各模式）、列表与该看板的取数结果都要回源 */
function invalidateDashboardContent(qc: ReturnType<typeof useQueryClient>, id: number) {
  void qc.invalidateQueries({ queryKey: reportDashboardKeys.lists });
  void qc.invalidateQueries({ queryKey: reportDashboardKeys.detailOf(id) });
  void qc.invalidateQueries({ queryKey: reportDashboardKeys.dataOf(id) });
}

export type SaveReportDashboardValues = Partial<BodyOf<typeof reportDashboardContract.create>> & {
  expectedRevision?: number;
};

/** 无 id 走 create，有 id 走 update（供 useEditModal 使用；编辑时必须携带 expectedRevision） */
export function useSaveReportDashboard() {
  return useSaveMutation(reportDashboardContract.create, reportDashboardContract.update, {
    invalidate: (qc, _data, vars) => {
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.lists });
      if (vars.id) invalidateDashboardContent(qc, vars.id);
    },
  });
}

/** 发布会改变 published 模式下的取数结果，版本与分享随之刷新 */
export function usePublishReportDashboard() {
  return useApiMutation(reportDashboardContract.publish, {
    invalidate: (qc, _output, { params }) => {
      invalidateDashboardContent(qc, params.id);
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.versions(params.id) });
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.shares(params.id) });
    },
  });
}

export function useOfflineReportDashboard() {
  return useApiMutation(reportDashboardContract.offline, {
    invalidate: (qc, _output, { params }) => {
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.lists });
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.detailOf(params.id) });
    },
  });
}

/** 看板已删除：详情、取数、版本、分享都不再有对应资源 */
export function useDeleteReportDashboard() {
  return useApiMutation(reportDashboardContract.remove, {
    invalidate: (qc, _output, { params }) => {
      qc.removeQueries({ queryKey: reportDashboardKeys.detailOf(params.id) });
      qc.removeQueries({ queryKey: reportDashboardKeys.dataOf(params.id) });
      qc.removeQueries({ queryKey: reportDashboardKeys.versions(params.id) });
      qc.removeQueries({ queryKey: reportDashboardKeys.shares(params.id) });
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.lists });
    },
  });
}

export function useBatchReportDashboardStatus() {
  return useApiMutation(reportDashboardContract.batchStatus, {
    invalidate: (qc, _output, { body }) => {
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.lists });
      for (const id of body.ids) void qc.invalidateQueries({ queryKey: reportDashboardKeys.detailOf(id) });
    },
  });
}

/** 克隆只新增一条记录，源看板与其取数结果都不受影响 */
export function useCloneReportDashboard() {
  return useApiMutation(reportDashboardContract.clone, {
    invalidate: (qc) => void qc.invalidateQueries({ queryKey: reportDashboardKeys.lists }),
  });
}

export type SaveReportDashboardCategoryValues = Partial<BodyOf<typeof reportCategoryContract.create>>;

/** 无 id 走 create，有 id 走 update（供 useEditModal 使用） */
export function useSaveReportDashboardCategory() {
  return useSaveMutation(reportCategoryContract.create, reportCategoryContract.update, {
    invalidate: (qc) => void qc.invalidateQueries({ queryKey: reportDashboardKeys.categories }),
  });
}

export function useDeleteReportDashboardCategory() {
  return useApiMutation(reportCategoryContract.remove, {
    invalidate: (qc) => void qc.invalidateQueries({ queryKey: reportDashboardKeys.categories }),
  });
}

export function useReportDashboardHealthSummary(
  dashboardId: number | undefined,
  params: { startAt?: string; endAt?: string } = {},
  enabled = true,
) {
  return useApiQuery(
    reportExecutionContract.stats,
    { query: { dashboardId, ...params } },
    { enabled: enabled && !!dashboardId },
  );
}

/** 收藏只是列表上的一个标记，不影响详情与取数 */
export function useToggleReportDashboardFavorite() {
  return useApiMutation(reportDashboardOpsContract.favorite, {
    invalidate: (qc) => void qc.invalidateQueries({ queryKey: reportDashboardKeys.lists }),
  });
}

// ─── 评论 ───────────────────────────────────────────────────────────────────

export function useReportDashboardComments(
  id: number | undefined,
  params: ReportDashboardCommentListParams,
  enabled = true,
) {
  return useApiQuery(
    reportDashboardOpsContract.comments,
    { params: { id: id ?? 0 }, query: params },
    {
      enabled: enabled && !!id,
      placeholderData: keepPreviousData,
      requestOptions: { silent: true },
    },
  );
}

const commentMutation = { requestOptions: { silent: true } } as const;

export function useCreateReportDashboardComment() {
  return useApiMutation(reportDashboardOpsContract.createComment, {
    ...commentMutation,
    invalidate: (qc, _output, { params }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.commentsOf(params.id) }),
  });
}

export function useUpdateReportDashboardComment() {
  return useApiMutation(reportDashboardOpsContract.updateComment, {
    ...commentMutation,
    invalidate: (qc, _output, { params }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.commentsOf(params.id) }),
  });
}

export function useResolveReportDashboardComment() {
  return useApiMutation(reportDashboardOpsContract.resolveComment, {
    ...commentMutation,
    invalidate: (qc, _output, { params }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.commentsOf(params.id) }),
  });
}

export function useDeleteReportDashboardComment() {
  return useApiMutation(reportDashboardOpsContract.removeComment, {
    ...commentMutation,
    invalidate: (qc, _output, { params }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.commentsOf(params.id) }),
  });
}

// ─── 分享 / 嵌入令牌 ───────────────────────────────────────────────────────

export function useReportDashboardShares(id: number | undefined, enabled = true) {
  return useApiQuery(reportDashboardOpsContract.shares, { params: { id: id ?? 0 } }, { enabled: enabled && !!id });
}

export function useCreateReportDashboardShare() {
  return useApiMutation(reportDashboardOpsContract.createShare, {
    invalidate: (qc, _output, { params }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.shares(params.id) }),
  });
}

export function useUpdateReportDashboardShare() {
  return useApiMutation(reportDashboardOpsContract.updateShare, {
    invalidate: (qc, share) => void qc.invalidateQueries({ queryKey: reportDashboardKeys.shares(share.dashboardId) }),
  });
}

/** 删除接口不返回实体、路径里也没有看板 id，调用方随变量携带 dashboardId 定位失效范围（只交给 invalidate，不参与请求） */
export function useDeleteReportDashboardShare() {
  return useApiMutation<
    typeof reportDashboardOpsContract.removeShare,
    InputOf<typeof reportDashboardOpsContract.removeShare> & { dashboardId: number }
  >(reportDashboardOpsContract.removeShare, {
    invalidate: (qc, _output, { dashboardId }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.shares(dashboardId) }),
  });
}

export function useReportDashboardEmbedTokens(id: number | undefined, enabled = true) {
  return useApiQuery(reportDashboardOpsContract.embedTokens, { params: { id: id ?? 0 } }, { enabled: enabled && !!id });
}

export function useCreateReportDashboardEmbedToken() {
  return useApiMutation(reportDashboardOpsContract.createEmbedToken, {
    invalidate: (qc, _output, { params }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.embedTokens(params.id) }),
  });
}

/** 撤销接口不返回实体、路径里也没有看板 id，调用方随变量携带 dashboardId 定位失效范围（只交给 invalidate，不参与请求） */
export function useRevokeReportDashboardEmbedToken() {
  return useApiMutation<
    typeof reportDashboardOpsContract.revokeEmbedToken,
    InputOf<typeof reportDashboardOpsContract.revokeEmbedToken> & { dashboardId: number }
  >(reportDashboardOpsContract.revokeEmbedToken, {
    invalidate: (qc, _output, { dashboardId }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.embedTokens(dashboardId) }),
  });
}

// ─── 版本 ───────────────────────────────────────────────────────────────────

export function useReportDashboardVersions(id: number | undefined, enabled = true) {
  return useApiQuery(reportDashboardOpsContract.versions, { params: { id: id ?? 0 } }, { enabled: enabled && !!id });
}

export function useReportDashboardVersionDiff(
  dashboardId: number | undefined,
  left: number,
  right: number,
  enabled = true,
) {
  return useApiQuery(
    reportDashboardOpsContract.versionDiff,
    { params: { id: dashboardId ?? 0 }, query: { left, right } },
    {
      enabled: enabled && !!dashboardId,
    },
  );
}

export function useSaveReportDashboardVersion() {
  return useApiMutation(reportDashboardOpsContract.createVersion, {
    invalidate: (qc, _output, { params }) =>
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.versions(params.id) }),
  });
}

/** 回滚会改写草稿内容，取数结果随之失效 */
export function useRestoreReportDashboardVersion() {
  return useApiMutation(reportDashboardOpsContract.restoreVersion, {
    invalidate: (qc, _output, { params }) => {
      void qc.invalidateQueries({ queryKey: reportDashboardKeys.versions(params.id) });
      invalidateDashboardContent(qc, params.id);
    },
  });
}

// ─── 组件取数 ───────────────────────────────────────────────────────────────

export interface DashboardWidgetDataState {
  data: ReportWidgetDataResult['data'] | null;
  loading: boolean;
  error: string | null;
}

const EMPTY_WIDGET_STATE: DashboardWidgetDataState = { data: null, loading: false, error: null };

function buildStableJitter(base: number | false | undefined, key: string): number | false | undefined {
  if (!base || base <= 0) return base;
  const hash = Array.from(key).reduce((acc, char) => (acc * 31 + char.charCodeAt(0)) % 9973, 17);
  const delta = Math.max(250, Math.min(3000, Math.round(base * 0.08)));
  return base + (hash % (delta * 2 + 1)) - delta;
}

type DashboardQueryGroup = { ids: string[]; widgetIds?: string[]; override?: ReportDatasetQueryOptions };
type DashboardResults = Record<string, ReportWidgetDataResult>;
const SUMMARY_WIDGET_TYPES = new Set<ReportWidget['type']>(['kpi', 'flipper', 'gauge', 'liquid']);
const MAX_WIDGETS_PER_REQUEST = 200;

function dashboardWidgetGroups(
  widgets: readonly ReportWidget[],
  visiblePage: number | undefined,
  prioritizeSummary: boolean,
  widgetQueries: Record<string, ReportDatasetQueryOptions> | undefined,
): DashboardQueryGroup[] {
  const visible = widgets.filter(
    (widget) =>
      (widget.datasetId || widget.metricId) && (visiblePage === undefined || (widget.page ?? 1) === visiblePage),
  );
  const main: ReportWidget[] = [];
  const rest: ReportWidget[] = [];
  // Keep widgets that share data in the same request so the server can deduplicate their queries.
  const sourceKey = (widget: ReportWidget) =>
    widget.metricId ? `metric:${widget.metricId}` : `dataset:${widget.datasetId}`;
  const summarySources = new Set(
    prioritizeSummary ? visible.filter((widget) => SUMMARY_WIDGET_TYPES.has(widget.type)).map(sourceKey) : [],
  );
  for (const widget of visible) (summarySources.has(sourceKey(widget)) ? main : rest).push(widget);
  const base = [main, rest].filter((group) => group.length > 0);
  const scoped = visiblePage !== undefined || base.length > 1;
  const groups = base.flatMap((batch) => {
    if (batch.every((widget) => widgetQueries && Object.hasOwn(widgetQueries, widget.i))) return [];
    const ids = batch.map((widget) => widget.i).sort();
    if (!scoped) return [{ ids }];
    const requests: DashboardQueryGroup[] = [];
    for (let offset = 0; offset < ids.length; offset += MAX_WIDGETS_PER_REQUEST) {
      const widgetIds = ids.slice(offset, offset + MAX_WIDGETS_PER_REQUEST);
      requests.push({ ids: widgetIds, widgetIds });
    }
    return requests;
  });
  // Later entries take precedence over the saved dashboard request for this component only.
  for (const widget of visible) {
    if (!widgetQueries || !Object.hasOwn(widgetQueries, widget.i)) continue;
    const override = widgetQueries[widget.i];
    groups.push({ ids: [widget.i], widgetIds: [widget.i], override });
  }
  return groups;
}

export function useReportDashboardWidgetData(
  dashboardId: number | undefined,
  widgets: ReportWidget[],
  filterValues: Record<string, unknown>,
  options?: {
    limit?: number;
    refetchInterval?: number | false;
    widgetQueries?: Record<string, ReportDatasetQueryOptions>;
    mode?: ReportDashboardViewMode;
    visiblePage?: number;
    prioritizeSummary?: boolean;
  },
) {
  const queryClient = useQueryClient();
  const limit = options?.limit ?? 500;
  const mode = options?.mode ?? 'auto';
  const refetchInterval = buildStableJitter(options?.refetchInterval, `dashboard:${dashboardId ?? 'none'}:${mode}`);
  const { visiblePage, prioritizeSummary = false, widgetQueries } = options ?? {};
  const groups = useMemo(
    () => dashboardWidgetGroups(widgets, visiblePage, prioritizeSummary, widgetQueries),
    [widgets, visiblePage, prioritizeSummary, widgetQueries],
  );
  const queries = groups.map(({ widgetIds, override, ids }) => {
    const body: DashboardDataBody = {
      filters: filterValues,
      limit,
      widgetIds,
      widgetQueries: override ? { [ids[0]]: override } : undefined,
    };
    const input = { params: { id: dashboardId ?? 0 }, query: { mode }, body };
    return {
      ...apiQueryOptions(reportDashboardContract.data, input, { enabled: !!dashboardId, refetchInterval }),
      // 一屏扇出多个数据集，随筛选切换或卸载中止取数请求。
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api(reportDashboardContract.data, input, { silent: true, signal }),
    };
  });
  const combine = useCallback(
    (results: UseQueryResult<DashboardResults>[]) => ({
      states: Object.fromEntries(
        results.flatMap((result, index) =>
          groups[index].ids.map((id) => {
            const item = result.data && Object.hasOwn(result.data, id) ? result.data[id] : undefined;
            const state: DashboardWidgetDataState = {
              data: item?.data ?? null,
              loading: result.isFetching,
              error: item?.error?.message ?? result.error?.message ?? null,
            };
            return [id, state] as const;
          }),
        ),
      ),
      error: results.find((result) => result.error)?.error ?? null,
      isFetching: results.some((result) => result.isFetching),
      isSuccess: results.every((result) => result.isSuccess),
    }),
    [groups],
  );
  const { states, ...status } = useQueries({ queries, combine });

  const get = useCallback(
    (widget: ReportWidget): DashboardWidgetDataState =>
      Object.hasOwn(states, widget.i) ? states[widget.i] : EMPTY_WIDGET_STATE,
    [states],
  );

  const refresh = useCallback(
    () =>
      queryClient.refetchQueries({
        queryKey: reportDashboardKeys.dataOf(dashboardId),
        type: 'active',
      }),
    [dashboardId, queryClient],
  );

  return { get, refresh, ...status };
}

// ─── 公开分享 ───────────────────────────────────────────────────────────────

const publicRequest = { skipAuth: true, silent: true } as const;

/** 密码验证并签发访问会话；code !== 0 时以 ApiError 抛出（401 = 密码错误） */
export function usePublicReportDashboardAccess() {
  return useApiMutation(reportPublicContract.access, { requestOptions: publicRequest });
}

export function usePublicReportDashboard(token: string | undefined, session: string | undefined, enabled = true) {
  return useQuery({
    ...apiQueryOptions(
      reportPublicContract.dashboard,
      { params: { token: token ?? '' } },
      {
        requestOptions: { ...publicRequest, headers: session ? { session } : undefined },
      },
    ),
    // 访问会话参与缓存身份：重新验密拿到新会话后必须换 key 回源，而契约 key 不含请求头
    queryKey: reportDashboardKeys.publicDashboard(token, session),
    enabled: enabled && !!token && !!session,
  });
}

/**
 * H5 保留：与 usePublicReportDashboard 同样以访问会话追加缓存区分段，且取数要随筛选切换 / 卸载中止，
 * 需要按次透传 AbortSignal（requestOptions 是静态选项）。
 */
export function usePublicReportDashboardData(
  token: string | undefined,
  session: string | undefined,
  filters: Record<string, unknown>,
  widgetQueries?: Record<string, ReportDatasetQueryOptions>,
  enabled = true,
) {
  const body: DashboardDataBody = { filters, widgetQueries };
  return useQuery({
    queryKey: reportDashboardKeys.publicData(token, session, body),
    queryFn: ({ signal }) =>
      api(
        reportPublicContract.dashboardData,
        { params: { token: token ?? '' }, body },
        {
          ...publicRequest,
          signal,
          headers: session ? { session } : undefined,
        },
      ),
    enabled: enabled && !!token && !!session,
  });
}
