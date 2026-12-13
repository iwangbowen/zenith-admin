import type { QueryOutputOf } from '@zenith/shared/core';
/**
 * 报表仪表盘 Service
 * - draft = 当前设计草稿
 * - publishedSnapshot = 已发布只读快照（查看/公开/嵌入默认读取）
 */
import { requireRow } from '../../lib/db-assert';
import { HTTPException } from 'hono/http-exception';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db';
import { config } from '../../config';
import {
  reportDashboardCategories,
  reportDashboards,
  reportDashboardFavorites,
  reportDatasets,
  reportMetrics,
} from '../../db/schema';
import { pageOffset } from '../../lib/pagination';
import { buildListResult, emptyListResult } from '../../lib/list-query';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { currentUserOrNull, hasPermission } from '../../lib/context';
import { mapWithConcurrency } from '../../lib/concurrency';
import { buildReportCopyName } from './report-copy-name';
import { assertDatasetEvaluableGlobally, ensureDatasetExists, getDatasetDataExecution } from './report-dataset.service';
import {
  buildDashboardSnapshot,
} from './report-dashboard-runtime';
import { draftSnapshotFromDashboardRow } from './report-dashboard-snapshot';
import {
  assertReportMetricEvaluableGlobally,
  ensureReportMetricExists,
  evaluateReportMetric,
} from './report-metric.service';
import {
  reportCreateTenantId,
  reportScopedWhere,
  reportTenantScope,
} from './report-access';
import {
  ensureReportResourceAccess,
  filterReportResourceRowsByAccess,
  listAccessibleReportResourceIds, accessibleReportResourceCondition,
} from './report-resource-acl.service';
import {
  defaultReportOwnerId,
  validateReportResourcePlacement,
} from './report-resource.service';
import type { ReportDashboardRow } from '../../db/schema';
import { computeWidgetParams, findIncompatibleWidgetParamBindings, resolveReportWidgetQuery, reportDashboardContract, type CreateReportDashboardInput, type ReportCanvasItem, type ReportDashboard, type ReportDashboardConfig, type ReportDashboardSnapshot, type ReportDatasetParam, type ReportDatasetQueryOptions, type ReportFilter, type ReportGridItem, type ReportLookupOption, type ReportMetricEvaluation, type ReportWidget, type ReportWidgetDataResult, type UpdateReportDashboardInput } from '@zenith/shared/report';

type DashboardRowExt = ReportDashboardRow & {
  category?: { name: string } | null;
  publishedByUser?: { nickname: string | null; username: string } | null;
  folder?: { name: string } | null;
  owner?: { nickname: string | null; username: string } | null;
};

export class DashboardRevisionConflictError extends Error {
  constructor(
    message: string,
    readonly currentRevision: number,
    readonly currentDashboard: ReportDashboard,
  ) {
    super(message);
  }
}

function snapshotOrRowValue<T>(
  snapshot: ReportDashboardSnapshot | null | undefined,
  key: keyof ReportDashboardSnapshot,
  fallback: T,
): T {
  if (!snapshot) return fallback;
  return ((snapshot[key] as T | undefined) ?? fallback);
}

export function mapDashboard(
  row: DashboardRowExt,
  favorited?: boolean,
  snapshot?: ReportDashboardSnapshot | null,
): ReportDashboard {
  return {
    id: row.id,
    ownerId: row.ownerId ?? null,
    ownerName: row.owner?.nickname || row.owner?.username || null,
    folderId: row.folderId ?? null,
    folderName: row.folder?.name ?? null,
    name: snapshotOrRowValue(snapshot, 'name', row.name),
    layout: snapshotOrRowValue(snapshot, 'layout', (row.layout ?? []) as ReportGridItem[]),
    canvasLayout: snapshotOrRowValue(snapshot, 'canvasLayout', (row.canvasLayout ?? []) as ReportCanvasItem[]),
    widgets: snapshotOrRowValue(snapshot, 'widgets', (row.widgets ?? []) as ReportWidget[]),
    filters: snapshotOrRowValue(snapshot, 'filters', (row.filters ?? []) as ReportFilter[]),
    config: snapshotOrRowValue(snapshot, 'config', (row.config ?? {}) as ReportDashboardConfig),
    categoryId: snapshotOrRowValue(snapshot, 'categoryId', row.categoryId ?? null),
    categoryName: row.category?.name ?? null,
    favorited,
    status: row.status,
    lifecycleStatus: row.lifecycleStatus,
    revision: row.revision,
    publishedSnapshot: (row.publishedSnapshot ?? null) as ReportDashboardSnapshot | null,
    publishedAt: formatNullableDateTime(row.publishedAt),
    publishedBy: row.publishedBy ?? null,
    publishedByName: row.publishedByUser?.nickname || row.publishedByUser?.username || null,
    remark: snapshotOrRowValue(snapshot, 'remark', row.remark ?? null),
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    ...formatTimestamps(row),
  };
}

async function canPreviewDraft(dashboardId: number): Promise<boolean> {
  if (!currentUserOrNull()) return false;
  if (!(await hasPermission('report:dashboard:update'))) return false;
  try {
    await ensureReportResourceAccess('dashboard', dashboardId, 'editor');
    return true;
  } catch (error) {
    if (error instanceof HTTPException && error.status === 403) return false;
    throw error;
  }
}

/**
 * 停用拦截：status=disabled 的仪表盘对普通 viewer 与公开通道不可见；
 * 仅编辑者（dashboard:update 权限 + editor ACL，可预览草稿者）仍可打开管理/设计，以便修改后重新启用。
 */
export async function assertDashboardEnabledForRead(row: DashboardRowExt): Promise<void> {
  if (row.status === 'enabled') return;
  if (await canPreviewDraft(row.id)) return;
  throw new HTTPException(403, { message: '仪表盘已停用' });
}

export async function resolveDashboardSnapshotForMode(
  row: DashboardRowExt,
  mode: 'auto' | 'draft' | 'published',
  options?: { allowOfflinePublished?: boolean },
): Promise<ReportDashboardSnapshot> {
  await assertDashboardEnabledForRead(row);
  if (mode === 'draft') {
    if (!(await canPreviewDraft(row.id))) {
      throw new HTTPException(403, { message: '仅有编辑权限的用户可预览草稿' });
    }
    return draftSnapshotFromDashboardRow(row);
  }

  const published = (row.publishedSnapshot ?? null) as ReportDashboardSnapshot | null;
  const publishedAccessible = published
    && (row.lifecycleStatus === 'published' || (options?.allowOfflinePublished && row.lifecycleStatus === 'offline'));

  if (mode === 'published') {
    if (!publishedAccessible) throw new HTTPException(404, { message: '仪表盘未发布或已下线' });
    return published;
  }

  if (publishedAccessible) return published;
  if (row.lifecycleStatus === 'draft' && await canPreviewDraft(row.id)) return draftSnapshotFromDashboardRow(row);
  throw new HTTPException(404, { message: '仪表盘未发布' });
}

export async function ensureDashboardExists(id: number): Promise<ReportDashboardRow> {
  const [rowOrUndefined] = await db.select().from(reportDashboards)
    .where(reportScopedWhere(reportDashboards, eq(reportDashboards.id, id)))
    .limit(1);
  const row = requireRow(rowOrUndefined, '仪表盘不存在');
  if (currentUserOrNull()) await ensureReportResourceAccess('dashboard', id, 'viewer');
  return row;
}

export async function getDashboard(
  id: number,
  options?: { mode?: 'auto' | 'draft' | 'published'; allowOfflinePublished?: boolean },
): Promise<ReportDashboard> {
  if (currentUserOrNull()) await ensureReportResourceAccess('dashboard', id, 'viewer');
  const rowOrUndefined = await db.query.reportDashboards.findFirst({
    where: reportScopedWhere(reportDashboards, eq(reportDashboards.id, id)),
    with: {
      category: { columns: { name: true } },
      publishedByUser: { columns: { nickname: true, username: true } },
      folder: { columns: { name: true } },
      owner: { columns: { nickname: true, username: true } },
    },
  });
  const row = requireRow(rowOrUndefined, '仪表盘不存在');
  const uid = currentUserOrNull()?.userId;
  let favorited: boolean | undefined;
  if (uid) {
    favorited = (await db.$count(
      reportDashboardFavorites,
      and(eq(reportDashboardFavorites.userId, uid), eq(reportDashboardFavorites.dashboardId, id)),
    )) > 0;
  }
  const snapshot = await resolveDashboardSnapshotForMode(row, options?.mode ?? 'auto', {
    allowOfflinePublished: options?.allowOfflinePublished,
  });
  return mapDashboard(row, favorited, snapshot);
}

export async function listDashboards(query: QueryOutputOf<typeof reportDashboardContract.list>) {
  const {
    page,
    pageSize,
    keyword,
    folderId,
    ownerId,
    status,
    lifecycleStatus,
    categoryId,
    favorited,
  } = query;
  const uid = currentUserOrNull()?.userId;
  const visible = await accessibleReportResourceCondition('dashboard', reportDashboards.id);
  if (visible === null) return emptyListResult(page, pageSize);
  // 停用仪表盘对非编辑者不可见：列表同样回传草稿/发布快照，不能只依赖详情与取数接口拦截
  const editableIds = await listAccessibleReportResourceIds('dashboard', 'editor');
  const statusVisibility = editableIds === null
    ? undefined
    : editableIds.length === 0
      ? eq(reportDashboards.status, 'enabled')
      : or(eq(reportDashboards.status, 'enabled'), inArray(reportDashboards.id, editableIds));
  // 「我的收藏」：先取收藏的仪表盘 id 集合，为空直接返回空页
  let favoriteIds: number[] | undefined;
  if (favorited && uid) {
    const favRows = await db.select({ id: reportDashboardFavorites.dashboardId })
      .from(reportDashboardFavorites)
      .where(eq(reportDashboardFavorites.userId, uid));
    favoriteIds = favRows.map((row) => row.id);
    if (favoriteIds.length === 0) return emptyListResult(page, pageSize);
  }
  const where = buildWhere(
    reportTenantScope(reportDashboards),
    visible,
    statusVisibility,
    folderId ? eq(reportDashboards.folderId, folderId) : undefined,
    ownerId ? eq(reportDashboards.ownerId, ownerId) : undefined,
    keywordCondition(keyword, [reportDashboards.name, reportDashboards.remark], 'ilike'),
    status ? eq(reportDashboards.status, status) : undefined,
    lifecycleStatus ? eq(reportDashboards.lifecycleStatus, lifecycleStatus) : undefined,
    categoryId ? eq(reportDashboards.categoryId, categoryId) : undefined,
    favoriteIds ? inArray(reportDashboards.id, favoriteIds) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(reportDashboards, where),
    rows: async () => {
      const rows = await db.query.reportDashboards.findMany({
        where,
        with: {
          category: { columns: { name: true } },
          publishedByUser: { columns: { nickname: true, username: true } },
          folder: { columns: { name: true } },
          owner: { columns: { nickname: true, username: true } },
        },
        orderBy: query.sortBy
          ? [sql`${query.sortOrder === 'asc' ? asc(reportDashboards[query.sortBy]) : desc(reportDashboards[query.sortBy])} nulls last`, desc(reportDashboards.id)]
          : desc(reportDashboards.id),
        limit: pageSize,
        offset: pageOffset(page, pageSize),
      });
      let favSet = new Set<number>();
      if (uid && rows.length > 0) {
        const favRows = await db.select({ id: reportDashboardFavorites.dashboardId }).from(reportDashboardFavorites)
          .where(and(
            eq(reportDashboardFavorites.userId, uid),
            inArray(reportDashboardFavorites.dashboardId, rows.map((row) => row.id)),
          ));
        favSet = new Set(favRows.map((row) => row.id));
      }
      return rows.map((row) => mapDashboard(row, uid ? favSet.has(row.id) : undefined));
    },
  });
}

export async function listDashboardLookup(query: {
  keyword?: string;
  status?: 'enabled' | 'disabled';
  limit?: number;
  excludeId?: number;
}): Promise<ReportLookupOption[]> {
  const { keyword, status, limit = 20, excludeId } = query;
  const tenantScope = reportTenantScope(reportDashboards);
  const accessibleIds = await listAccessibleReportResourceIds('dashboard');
  if (accessibleIds && accessibleIds.length === 0) return [];
  const where = buildWhere(
    tenantScope,
    accessibleIds ? inArray(reportDashboards.id, accessibleIds) : undefined,
    keywordCondition(keyword, [reportDashboards.name, reportDashboards.remark], 'ilike'),
    status ? eq(reportDashboards.status, status) : undefined,
    excludeId ? sql`${reportDashboards.id} <> ${excludeId}` : undefined,
  );
  const rows = await db.select({
    id: reportDashboards.id,
    name: reportDashboards.name,
    status: reportDashboards.status,
    categoryId: reportDashboards.categoryId,
    categoryName: reportDashboardCategories.name,
  }).from(reportDashboards)
    .leftJoin(reportDashboardCategories, eq(reportDashboardCategories.id, reportDashboards.categoryId))
    .where(where)
    .orderBy(desc(reportDashboards.id))
    .limit(Math.min(Math.max(limit, 1), 50));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
    categoryId: row.categoryId ?? null,
    categoryName: row.categoryName ?? null,
  }));
}

export async function batchSetDashboardStatus(ids: number[], status: 'enabled' | 'disabled'): Promise<number> {
  if (ids.length === 0) return 0;
  const accessible = await listAccessibleReportResourceIds('dashboard', 'editor');
  const allowedIds = accessible ? ids.filter((id) => accessible.includes(id)) : ids;
  if (allowedIds.length === 0) return 0;
  const result = await db.update(reportDashboards).set({ status }).where(reportScopedWhere(reportDashboards, inArray(reportDashboards.id, allowedIds))).returning({ id: reportDashboards.id });
  return result.length;
}

export async function cloneDashboard(id: number, input?: { name?: string | null }): Promise<ReportDashboard> {
  await ensureReportResourceAccess('dashboard', id, 'editor');
  const current = await ensureDashboardExists(id);
  const rows = await db.select({ name: reportDashboards.name }).from(reportDashboards).where(reportTenantScope(reportDashboards));
  const name = input?.name?.trim() || buildReportCopyName(current.name, new Set(rows.map((row) => row.name)));
  const snapshot = draftSnapshotFromDashboardRow(current);
  await ensureDashboardReferences(
    snapshot.widgets,
    snapshot.filters,
    snapshot.categoryId ?? null,
    undefined,
    current.tenantId ?? null,
  );
  const ownerId = defaultReportOwnerId();
  await validateReportResourcePlacement('dashboard', {
    ownerId,
    folderId: current.folderId,
    tenantId: current.tenantId ?? reportCreateTenantId(),
  });
  try {
    const [row] = await db.insert(reportDashboards).values({
      tenantId: current.tenantId ?? reportCreateTenantId(),
      ownerId,
      folderId: current.folderId ?? null,
      name,
      layout: snapshot.layout,
      canvasLayout: snapshot.canvasLayout ?? [],
      widgets: snapshot.widgets,
      filters: snapshot.filters,
      config: snapshot.config,
      categoryId: snapshot.categoryId ?? null,
      status: current.status,
      lifecycleStatus: 'draft',
      lifecycleInitialized: true,
      revision: 1,
      publishedSnapshot: null,
      publishedAt: null,
      publishedBy: null,
      remark: snapshot.remark ?? null,
    }).returning();
    return mapDashboard(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '复制后的仪表盘名称已存在，请修改后重试');
    throw err;
  }
}

export async function createDashboard(input: CreateReportDashboardInput): Promise<ReportDashboard> {
  const tenantId = reportCreateTenantId();
  await ensureDashboardReferences(
    (input.widgets ?? []) as ReportWidget[],
    (input.filters ?? []) as ReportFilter[],
    input.categoryId ?? null,
    undefined,
    tenantId,
  );
  const ownerId = input.ownerId ?? defaultReportOwnerId();
  await validateReportResourcePlacement('dashboard', { ownerId, folderId: input.folderId, tenantId });
  try {
    const [row] = await db.insert(reportDashboards).values({
      tenantId,
      ownerId,
      folderId: input.folderId ?? null,
      name: input.name,
      layout: (input.layout ?? []) as ReportGridItem[],
      canvasLayout: (input.canvasLayout ?? []) as ReportCanvasItem[],
      widgets: (input.widgets ?? []) as ReportWidget[],
      filters: (input.filters ?? []) as ReportFilter[],
      config: (input.config ?? {}) as ReportDashboardConfig,
      categoryId: input.categoryId ?? null,
      status: input.status ?? 'enabled',
      lifecycleStatus: 'draft',
      lifecycleInitialized: true,
      revision: 1,
      remark: input.remark,
    }).returning();
    return mapDashboard(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '仪表盘名称已存在');
    throw err;
  }
}

export async function updateDashboardDraft(id: number, input: UpdateReportDashboardInput): Promise<ReportDashboard> {
  await ensureReportResourceAccess('dashboard', id, 'editor');
  const current = await ensureDashboardExists(id);
  if (input.ownerId !== undefined && input.ownerId !== current.ownerId) {
    await ensureReportResourceAccess('dashboard', id, 'owner');
  }
  if (input.expectedRevision !== current.revision) {
    throw new DashboardRevisionConflictError(
      '仪表盘草稿已被其他人更新，请先刷新后再保存',
      current.revision,
      mapDashboard(current),
    );
  }

  const nextSnapshot = buildDashboardSnapshot({
    name: input.name ?? current.name,
    layout: (input.layout ?? current.layout ?? []) as ReportGridItem[],
    canvasLayout: (input.canvasLayout ?? current.canvasLayout ?? []) as ReportCanvasItem[],
    widgets: (input.widgets ?? current.widgets ?? []) as ReportWidget[],
    filters: (input.filters ?? current.filters ?? []) as ReportFilter[],
    config: (input.config ?? current.config ?? {}) as ReportDashboardConfig,
    categoryId: input.categoryId === undefined ? current.categoryId ?? null : input.categoryId,
    remark: input.remark === undefined ? current.remark ?? null : input.remark ?? null,
  });
  await ensureDashboardReferences(
    nextSnapshot.widgets ?? [],
    nextSnapshot.filters ?? [],
    nextSnapshot.categoryId ?? null,
    id,
    current.tenantId ?? null,
  );
  await validateReportResourcePlacement('dashboard', {
    ownerId: input.ownerId,
    folderId: input.folderId,
    tenantId: current.tenantId ?? null,
  });

  try {
    const [row] = await db.update(reportDashboards).set({
      ownerId: input.ownerId,
      folderId: input.folderId,
      name: nextSnapshot.name,
      layout: nextSnapshot.layout as ReportGridItem[],
      canvasLayout: nextSnapshot.canvasLayout as ReportCanvasItem[] | undefined,
      widgets: nextSnapshot.widgets as ReportWidget[],
      filters: nextSnapshot.filters as ReportFilter[],
      config: nextSnapshot.config as ReportDashboardConfig,
      categoryId: nextSnapshot.categoryId ?? null,
      status: input.status ?? current.status,
      remark: nextSnapshot.remark ?? null,
      revision: current.revision + 1,
    }).where(and(eq(reportDashboards.id, id), eq(reportDashboards.revision, input.expectedRevision))).returning();
    if (!row) {
      const latest = await ensureDashboardExists(id);
      throw new DashboardRevisionConflictError(
        '仪表盘草稿已被其他人更新，请先刷新后再保存',
        latest.revision,
        mapDashboard(latest),
      );
    }
    return mapDashboard(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '仪表盘名称已存在');
    throw err;
  }
}

export async function deleteDashboard(id: number): Promise<void> {
  await ensureReportResourceAccess('dashboard', id, 'owner');
  await ensureDashboardExists(id);
  await db.delete(reportDashboards).where(eq(reportDashboards.id, id));
}

/**
 * 批量校验仪表盘引用的一类报表资源：存在性（租户范围内）与查看权限各一次查询，
 * 缺失返回 404、无权返回 403；查询数不随引用数增长，避免占满共享连接池。
 */
async function loadReferencedReportResources<T extends { id: number; tenantId: number | null }>(
  resourceType: Parameters<typeof filterReportResourceRowsByAccess>[0],
  ids: ReadonlySet<number>,
  missingMessage: string,
  fetchRows: (ids: number[]) => Promise<T[]>,
): Promise<T[]> {
  if (ids.size === 0) return [];
  const idList = [...ids];
  const rows = await fetchRows(idList);
  if (rows.length !== idList.length) throw new HTTPException(404, { message: missingMessage });
  if (currentUserOrNull()) {
    const accessible = await filterReportResourceRowsByAccess(resourceType, rows, 'viewer');
    if (accessible.length !== rows.length) throw new HTTPException(403, { message: '无权访问该报表资源' });
  }
  return rows;
}

export async function ensureDashboardReferences(
  widgets: ReportWidget[],
  filters: ReportFilter[],
  categoryId: number | null | undefined,
  dashboardId?: number,
  tenantId?: number | null,
): Promise<void> {
  const datasetIds = new Set<number>();
  const metricIds = new Set<number>();
  const targetDashboardIds = new Set<number>();
  for (const widget of widgets) {
    if (widget.metricId && widget.datasetId) {
      throw new HTTPException(400, { message: `组件「${widget.title || widget.i}」不能同时绑定数据集和指标` });
    }
    if (widget.datasetId) datasetIds.add(widget.datasetId);
    if (widget.metricId) {
      if (!['kpi', 'gauge', 'flipper', 'liquid'].includes(widget.type)) {
        throw new HTTPException(400, { message: `组件「${widget.title || widget.i}」不支持指标数据源` });
      }
      metricIds.add(widget.metricId);
    }
    const targetId = widget.drilldown?.targetDashboardId;
    if (targetId && targetId !== dashboardId) targetDashboardIds.add(targetId);
  }
  for (const filter of filters) {
    if (filter.optionSource?.kind === 'dataset' && filter.optionSource.datasetId) {
      datasetIds.add(filter.optionSource.datasetId);
    }
  }
  const [datasets, metrics, targetDashboards] = await Promise.all([
    loadReferencedReportResources('dataset', datasetIds, '数据集不存在', (ids) =>
      db.select({ id: reportDatasets.id, tenantId: reportDatasets.tenantId, params: reportDatasets.params }).from(reportDatasets)
        .where(reportScopedWhere(reportDatasets, inArray(reportDatasets.id, ids)))),
    loadReferencedReportResources('metric', metricIds, '指标不存在', (ids) =>
      db.select({ id: reportMetrics.id, tenantId: reportMetrics.tenantId, datasetId: reportMetrics.datasetId }).from(reportMetrics)
        .where(reportScopedWhere(reportMetrics, inArray(reportMetrics.id, ids)))),
    loadReferencedReportResources('dashboard', targetDashboardIds, '仪表盘不存在', (ids) =>
      db.select({ id: reportDashboards.id, tenantId: reportDashboards.tenantId }).from(reportDashboards)
        .where(reportScopedWhere(reportDashboards, inArray(reportDashboards.id, ids)))),
  ]);
  if (tenantId !== undefined) {
    const crossTenant = [...datasets, ...metrics, ...targetDashboards]
      .some((resource) => (resource.tenantId ?? null) !== tenantId);
    if (crossTenant) throw new HTTPException(400, { message: '仪表盘引用了其他租户的报表资源' });
  }
  const metricDatasetIds = [...new Set(metrics.map((metric) => metric.datasetId).filter((id): id is number => typeof id === 'number'))]
    .filter((id) => !datasets.some((dataset) => dataset.id === id));
  const metricDatasets = metricDatasetIds.length
    ? await db.select({ id: reportDatasets.id, tenantId: reportDatasets.tenantId, params: reportDatasets.params }).from(reportDatasets)
      .where(reportScopedWhere(reportDatasets, inArray(reportDatasets.id, metricDatasetIds)))
    : [];
  if (tenantId !== undefined && metricDatasets.some((dataset) => (dataset.tenantId ?? null) !== tenantId)) {
    throw new HTTPException(400, { message: '仪表盘引用的指标绑定了其他租户的数据集' });
  }
  const allDatasetParams = new Map(
    [...datasets, ...metricDatasets].map((dataset) => [dataset.id, (dataset.params ?? []) as ReportDatasetParam[]]),
  );
  const bindingIssues = findIncompatibleWidgetParamBindings(
    widgets,
    filters,
    allDatasetParams,
    new Map(metrics.map((metric) => [metric.id, allDatasetParams.get(metric.datasetId) ?? []])),
  );
  if (bindingIssues.length) throw new HTTPException(400, { message: bindingIssues[0] });
  if (categoryId) {
    const [categoryOrUndefined] = await db.select({ id: reportDashboardCategories.id, tenantId: reportDashboardCategories.tenantId })
      .from(reportDashboardCategories)
      .where(reportScopedWhere(reportDashboardCategories, eq(reportDashboardCategories.id, categoryId)))
      .limit(1);
    const category = requireRow(categoryOrUndefined, '仪表盘分类不存在');
    if (tenantId !== undefined && (category.tenantId ?? null) !== tenantId) {
      throw new HTTPException(400, { message: '仪表盘与分类不属于同一租户' });
    }
  }
}

export async function assertDashboardEvaluableGlobally(id: number): Promise<void> {
  const dashboard = await ensureDashboardExists(id);
  await assertDashboardSnapshotEvaluableGlobally(draftSnapshotFromDashboardRow(dashboard), dashboard.tenantId ?? null);
}

export async function assertDashboardSnapshotEvaluableGlobally(
  snapshot: ReportDashboardSnapshot,
  tenantId?: number | null,
): Promise<void> {
  const datasetIds = new Set<number>();
  const metricIds = new Set<number>();
  for (const widget of snapshot.widgets ?? []) {
    if (widget.datasetId) datasetIds.add(widget.datasetId);
    if (widget.metricId) metricIds.add(widget.metricId);
  }
  for (const filter of snapshot.filters ?? []) {
    if (filter.optionSource?.kind === 'dataset' && filter.optionSource.datasetId) {
      datasetIds.add(filter.optionSource.datasetId);
    }
  }
  await Promise.all([
    ...[...datasetIds].map(async (datasetId) => {
      const dataset = await ensureDatasetExists(datasetId);
      if (tenantId !== undefined && (dataset.tenantId ?? null) !== tenantId) {
        throw new HTTPException(400, { message: '仪表盘引用了其他租户的数据集' });
      }
      await assertDatasetEvaluableGlobally(datasetId);
    }),
    ...[...metricIds].map(async (metricId) => {
      const metric = await ensureReportMetricExists(metricId);
      if (tenantId !== undefined && (metric.tenantId ?? null) !== tenantId) {
        throw new HTTPException(400, { message: '仪表盘引用了其他租户的指标' });
      }
      await assertReportMetricEvaluableGlobally(metricId);
    }),
  ]);
}

const DASHBOARD_DATA_CONCURRENCY = config.report.dashboardMaxConcurrent;

function toWidgetDataError(err: unknown): { code: number; message: string } {
  if (err instanceof HTTPException) return { code: err.status, message: err.message };
  if (err instanceof Error) return { code: 500, message: err.message };
  return { code: 500, message: String(err) };
}

export function buildMetricWidgetDataResult(metric: ReportMetricEvaluation): ReportWidgetDataResult {
  return {
    data: {
      columns: ['value'],
      fields: [{ name: 'value', label: metric.code, type: 'number' }],
      rows: [{ value: metric.value, formattedValue: metric.formattedValue, unit: metric.unit ?? null }],
      total: 1,
    },
    error: null,
    durationMs: metric.durationMs,
    cacheHit: metric.cacheHit,
  };
}

export async function getDashboardData(
  widgets: ReportWidget[],
  filterValues: Record<string, unknown>,
  limit?: number,
  widgetQueries?: Record<string, ReportDatasetQueryOptions>,
  sourceRefId?: string | number | null,
): Promise<Record<string, ReportWidgetDataResult>> {
  const out: Record<string, ReportWidgetDataResult> = {};
  const entryMap = new Map<string, {
    datasetId: number;
    params: Record<string, unknown>;
    query: ReportDatasetQueryOptions;
    widgetIds: string[];
  }>();
  const metricEntryMap = new Map<string, {
    metricId: number;
    params: Record<string, unknown>;
    widgetIds: string[];
  }>();
  for (const widget of widgets ?? []) {
    if (widget.metricId) {
      if (!['kpi', 'gauge', 'flipper', 'liquid'].includes(widget.type)) {
        out[widget.i] = {
          data: null,
          error: { code: 400, message: '当前组件类型不支持指标数据源' },
          durationMs: 0,
          cacheHit: false,
        };
        continue;
      }
      const params = computeWidgetParams(widget, filterValues);
      const key = `${widget.metricId}:${JSON.stringify(params)}`;
      const entry = metricEntryMap.get(key);
      if (entry) entry.widgetIds.push(widget.i);
      else metricEntryMap.set(key, { metricId: widget.metricId, params, widgetIds: [widget.i] });
      continue;
    }
    if (!widget.datasetId) continue;
    const params = computeWidgetParams(widget, filterValues);
    const query = resolveReportWidgetQuery(widget, limit, widgetQueries);
    const key = `${widget.datasetId}:${JSON.stringify(params)}:${JSON.stringify(query)}`;
    const entry = entryMap.get(key);
    if (entry) entry.widgetIds.push(widget.i);
    else entryMap.set(key, { datasetId: widget.datasetId, params, query, widgetIds: [widget.i] });
  }
  // 仪表盘作用域委托：仅当调用方已按数值仪表盘 id 完成 viewer 校验时构造（authenticated dataRoute），
  // 名单取本次 widgets 实际引用的数据集；执行层还会复验看板 viewer，直查数据集接口不携带该上下文。
  const dashboardAccess = typeof sourceRefId === 'number' && currentUserOrNull()
    ? {
      dashboardId: sourceRefId,
      datasetIds: new Set((widgets ?? []).map((widget) => widget.datasetId).filter((id): id is number => typeof id === 'number')),
    }
    : undefined;
  // 指标组件委托：在同一看板作用域内放行引用指标及其底层数据集（执行层复验看板 viewer）
  const metricDashboardAccess = dashboardAccess && metricEntryMap.size
    ? await (async () => {
      const metricIds = [...new Set([...metricEntryMap.values()].map((entry) => entry.metricId))];
      const metricRows = await db.select({ id: reportMetrics.id, datasetId: reportMetrics.datasetId }).from(reportMetrics)
        .where(reportScopedWhere(reportMetrics, inArray(reportMetrics.id, metricIds)));
      return {
        dashboardId: dashboardAccess.dashboardId,
        datasetIds: new Set([...dashboardAccess.datasetIds, ...metricRows.map((row) => row.datasetId)]),
        metricIds: new Set(metricRows.map((row) => row.id)),
      };
    })()
    : undefined;
  await mapWithConcurrency([...entryMap.values()], DASHBOARD_DATA_CONCURRENCY, async (entry) => {
    let result: ReportWidgetDataResult;
    const startedAt = Date.now();
    try {
      const execution = await getDatasetDataExecution(entry.datasetId, entry.params, entry.query, {
        scene: 'dashboard',
        sourceRefId,
        dashboardAccess,
      });
      result = {
        data: execution.data,
        error: null,
        durationMs: execution.durationMs,
        cacheHit: execution.cacheHit,
      };
    } catch (err) {
      result = {
        data: null,
        error: toWidgetDataError(err),
        durationMs: Date.now() - startedAt,
        cacheHit: false,
      };
    }
    for (const widgetId of entry.widgetIds) out[widgetId] = result;
  });
  await mapWithConcurrency([...metricEntryMap.values()], DASHBOARD_DATA_CONCURRENCY, async (entry) => {
    let result: ReportWidgetDataResult;
    const startedAt = Date.now();
    try {
      const metric = await evaluateReportMetric(entry.metricId, entry.params, metricDashboardAccess);
      result = buildMetricWidgetDataResult(metric);
    } catch (err) {
      result = {
        data: null,
        error: toWidgetDataError(err),
        durationMs: Date.now() - startedAt,
        cacheHit: false,
      };
    }
    for (const widgetId of entry.widgetIds) out[widgetId] = result;
  });
  return out;
}

export async function getDashboardFilterOptionData(
  filters: ReportFilter[],
  sourceRefId?: string | number | null,
  params?: Record<string, unknown>,
): Promise<Record<string, ReportWidgetDataResult>> {
  const out: Record<string, ReportWidgetDataResult> = {};
  await mapWithConcurrency(
    filters.filter((filter) => (filter.type === 'select' || filter.type === 'multiSelect')
      && filter.optionSource?.kind === 'dataset'
      && filter.optionSource.datasetId),
    DASHBOARD_DATA_CONCURRENCY,
    async (filter) => {
      const source = filter.optionSource!;
      const startedAt = Date.now();
      try {
        const execution = await getDatasetDataExecution(source.datasetId!, params ?? {}, { limit: 500 }, {
          scene: 'dashboard',
          sourceRefId,
          dashboardAccess: typeof sourceRefId === 'number' && currentUserOrNull()
            ? {
              dashboardId: sourceRefId,
              datasetIds: new Set(filters.flatMap((item) => item.optionSource?.kind === 'dataset' && item.optionSource.datasetId ? [item.optionSource.datasetId] : [])),
            }
            : undefined,
        });
        out[filter.id] = {
          data: execution.data,
          error: null,
          durationMs: execution.durationMs,
          cacheHit: execution.cacheHit,
        };
      } catch (err) {
        out[filter.id] = {
          data: null,
          error: toWidgetDataError(err),
          durationMs: Date.now() - startedAt,
          cacheHit: false,
        };
      }
    },
  );
  return out;
}
