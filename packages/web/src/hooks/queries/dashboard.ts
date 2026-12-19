import { dashboardContract } from '@zenith/shared/analytics';
import { apiQueryOptions, contractKey, useApiQuery } from '@/lib/contract-query';

/**
 * 工作台自有数据。
 *
 * 公告不在此列：顶栏公告铃铛与工作台公告卡片读的是同一份已发布公告，
 * 统一复用 `announcements.ts` 的域 hook，避免两份缓存导致已读状态不同步。
 */
export const dashboardKeys = {
  stats: contractKey(dashboardContract.stats),
  charts: contractKey(dashboardContract.charts),
};

const dashboardStatsOptions = { requestOptions: { silent: true } };

export function dashboardStatsQueryOptions() {
  return apiQueryOptions(dashboardContract.stats, dashboardStatsOptions);
}

export function useDashboardStats(enabled = true) {
  return useApiQuery(dashboardContract.stats, { ...dashboardStatsOptions, enabled });
}

export function useDashboardCharts(enabled = true) {
  return useApiQuery(dashboardContract.charts, { enabled, requestOptions: { silent: true } });
}
