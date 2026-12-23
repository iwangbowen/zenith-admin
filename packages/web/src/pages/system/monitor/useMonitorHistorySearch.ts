import { useMemo } from 'react';
import { enumValueOf } from '@zenith/shared/core';
import { MONITOR_HISTORY_RANGES } from '@zenith/shared/platform';
import { enumField, usePageSearchValue } from '@/lib/page-search';
import type { MonitorPrefs } from './monitor-helpers';

export function useMonitorHistorySearch(preferences: MonitorPrefs) {
  const defaultHistoryRange = enumValueOf(MONITOR_HISTORY_RANGES, preferences.historyRange) ?? '1h';
  const historyRangeField = useMemo(
    () => enumField(MONITOR_HISTORY_RANGES, defaultHistoryRange),
    [defaultHistoryRange],
  );
  const [historyRange, setHistoryRange] = usePageSearchValue('history.range', historyRangeField);
  // avg 为桶内均值，max 为桶内峰值。
  const defaultHistoryStat = preferences.historyStat ?? 'avg';
  const historyStatField = useMemo(() => enumField(['avg', 'max'] as const, defaultHistoryStat), [defaultHistoryStat]);
  const [historyStat, setHistoryStat] = usePageSearchValue('history.stat', historyStatField);
  return { historyRange, setHistoryRange, historyStat, setHistoryStat };
}
