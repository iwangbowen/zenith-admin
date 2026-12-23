import { numberOptionField, usePageSearchValue } from '@/lib/page-search';
import { useListSearch } from '@/hooks/useListSearch';
import { analyticsKeys } from '@/hooks/queries/analytics';
import { ROLLUP_DAY_OPTIONS, defaultEventSearch, defaultMetaSearch, PAGE_SIZE } from './analytics-data-shared';

const rollupDaysField = numberOptionField(
  ROLLUP_DAY_OPTIONS.map(({ value }) => value),
  30,
);

export function useAnalyticsDataSearch() {
  const eventList = useListSearch({
    urlKey: 'eventList',
    defaults: defaultEventSearch,
    listKey: analyticsKeys.data.eventsLists,
    pageSize: PAGE_SIZE,
  });
  const metaList = useListSearch({
    urlKey: 'metaList',
    defaults: defaultMetaSearch,
    listKey: analyticsKeys.data.metaLists,
    pageSize: PAGE_SIZE,
  });
  const [rollupDays, setRollupDays] = usePageSearchValue('rollup.days', rollupDaysField, { resetListPages: 'rollups' });
  return { eventList, metaList, rollupDays, setRollupDays };
}
