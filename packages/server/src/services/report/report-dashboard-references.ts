import { requireRow } from '../../lib/db-assert';
import { HTTPException } from 'hono/http-exception';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { reportDashboardCategories, reportDashboards, reportDatasets, reportMetrics } from '../../db/schema';
import { currentUserOrNull } from '../../lib/context';
import { reportScopedWhere } from './report-access';
import { filterReportResourceRowsByAccess } from './report-resource-acl.service';
import { findIncompatibleWidgetParamBindings } from '@zenith/shared/report';
import type { ReportDatasetParam, ReportFilter, ReportWidget } from '@zenith/shared/report';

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
      db
        .select({ id: reportDatasets.id, tenantId: reportDatasets.tenantId, params: reportDatasets.params })
        .from(reportDatasets)
        .where(reportScopedWhere(reportDatasets, inArray(reportDatasets.id, ids))),
    ),
    loadReferencedReportResources('metric', metricIds, '指标不存在', (ids) =>
      db
        .select({ id: reportMetrics.id, tenantId: reportMetrics.tenantId, datasetId: reportMetrics.datasetId })
        .from(reportMetrics)
        .where(reportScopedWhere(reportMetrics, inArray(reportMetrics.id, ids))),
    ),
    loadReferencedReportResources('dashboard', targetDashboardIds, '仪表盘不存在', (ids) =>
      db
        .select({ id: reportDashboards.id, tenantId: reportDashboards.tenantId })
        .from(reportDashboards)
        .where(reportScopedWhere(reportDashboards, inArray(reportDashboards.id, ids))),
    ),
  ]);
  if (tenantId !== undefined) {
    const crossTenant = [...datasets, ...metrics, ...targetDashboards].some(
      (resource) => (resource.tenantId ?? null) !== tenantId,
    );
    if (crossTenant) throw new HTTPException(400, { message: '仪表盘引用了其他租户的报表资源' });
  }
  const metricDatasetIds = [
    ...new Set(metrics.map((metric) => metric.datasetId).filter((id): id is number => typeof id === 'number')),
  ].filter((id) => !datasets.some((dataset) => dataset.id === id));
  const metricDatasets = metricDatasetIds.length
    ? await db
        .select({ id: reportDatasets.id, tenantId: reportDatasets.tenantId, params: reportDatasets.params })
        .from(reportDatasets)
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
    const [categoryOrUndefined] = await db
      .select({ id: reportDashboardCategories.id, tenantId: reportDashboardCategories.tenantId })
      .from(reportDashboardCategories)
      .where(reportScopedWhere(reportDashboardCategories, eq(reportDashboardCategories.id, categoryId)))
      .limit(1);
    const category = requireRow(categoryOrUndefined, '仪表盘分类不存在');
    if (tenantId !== undefined && (category.tenantId ?? null) !== tenantId) {
      throw new HTTPException(400, { message: '仪表盘与分类不属于同一租户' });
    }
  }
}
