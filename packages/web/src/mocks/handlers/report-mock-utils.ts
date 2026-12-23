import { buildDashboardData, type getMockDatasetData } from '@/mocks/data/report';
import {
  resolveReportWidgetQuery,
  type ReportDashboard,
  type ReportDashboardData,
  type ReportDatasetQueryOptions,
} from '@zenith/shared/report';

export const DEMO_USER_ID = 1;
export const DEMO_USER_NAME = '管理员';
export const DEMO_TENANT_ID: number | null = null;

export function applyDatasetQuery(
  data: ReturnType<typeof getMockDatasetData>,
  query?: Pick<ReportDatasetQueryOptions, 'limit' | 'page' | 'pageSize' | 'sortField' | 'sortOrder'>,
) {
  const rows = [...data.rows];
  if (query?.sortField && data.columns.includes(query.sortField)) {
    const dir = query.sortOrder === 'asc' ? 1 : -1;
    rows.sort(
      (a, b) =>
        String(a[query.sortField!] ?? '').localeCompare(String(b[query.sortField!] ?? ''), 'zh-CN', { numeric: true }) *
        dir,
    );
  }
  if (query?.page && query?.pageSize) {
    const start = (query.page - 1) * query.pageSize;
    return { ...data, rows: rows.slice(start, start + query.pageSize), total: data.total ?? rows.length };
  }
  const limit = query?.limit ?? data.rows.length;
  return { ...data, rows: rows.slice(0, limit), total: null };
}

/** 按仪表盘取数请求体裁剪各组件数据：表格组件用组件级查询，其余用全局 limit */
export function buildDashboardDataFor(
  dash: ReportDashboard,
  body: { limit?: number; widgetQueries?: Record<string, ReportDatasetQueryOptions> },
): ReportDashboardData {
  const data = buildDashboardData(dash);
  for (const widget of dash.widgets ?? []) {
    if (!widget.datasetId || !data[widget.i]?.data) continue;
    data[widget.i] = {
      ...data[widget.i],
      data: applyDatasetQuery(data[widget.i].data!, resolveReportWidgetQuery(widget, body.limit, body.widgetQueries)),
    };
  }
  return data;
}
