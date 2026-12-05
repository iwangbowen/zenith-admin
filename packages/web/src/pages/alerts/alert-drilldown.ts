import dayjs from 'dayjs';
import type { MonitorAlertOverviewRange } from '@zenith/shared/platform';
import { formatDateTimeRangeForApi } from '@/utils/date';

const OVERVIEW_RANGE_DAYS: Record<MonitorAlertOverviewRange, number> = {
  '24h': 1,
  '7d': 7,
  '30d': 30,
};

/** 告警事件深链；仅传 range 时才附加与概览统计相同的滚动时间窗口。 */
export function alertEventsDrillUrl(
  filters: Record<string, string>,
  range?: MonitorAlertOverviewRange,
  now = new Date(),
): string {
  const params = new URLSearchParams(filters);
  if (range) {
    const start = dayjs(now).subtract(OVERVIEW_RANGE_DAYS[range], 'day').toDate();
    Object.entries(formatDateTimeRangeForApi([start, now])).forEach(([key, value]) => {
      params.set(key, value);
    });
  }
  return `/alerts/events?${params.toString()}`;
}
