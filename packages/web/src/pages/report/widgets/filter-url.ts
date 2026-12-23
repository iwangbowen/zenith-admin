import { useCallback, useMemo } from 'react';
import type { ReportFilter } from '@zenith/shared/report';
import { customField, usePageSearch } from '@/lib/page-search';
import { defaultFilterValue } from './dashboard-runtime';

const prefix = 'filter.';

function isTextOrNumber(value: unknown): value is string | number {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function validateFilter(filter: ReportFilter, value: unknown): unknown {
  if (value === null) return filter.type === 'multiSelect' ? [] : undefined;
  if (filter.type === 'multiSelect') return Array.isArray(value) && value.every(isTextOrNumber) ? value : undefined;
  if (filter.type === 'daterange' || filter.type === 'numberRange') {
    return Array.isArray(value) && value.length === 2 && value.every(isTextOrNumber) ? value : undefined;
  }
  return isTextOrNumber(value) || typeof value === 'boolean' ? value : undefined;
}

/** Dashboard filters use the same typed URL fields in admin and public views. */
export function useDashboardFilters(filters: readonly ReportFilter[]) {
  const schema = useMemo(
    () =>
      Object.fromEntries(
        filters.map((filter) => [
          prefix + filter.id,
          customField<unknown>({
            parse(raw) {
              if (raw === null) return defaultFilterValue(filter);
              try {
                const value: unknown = JSON.parse(raw);
                return validateFilter(filter, value);
              } catch {
                return defaultFilterValue(filter);
              }
            },
            serialize(value) {
              return JSON.stringify(validateFilter(filter, value) ?? null);
            },
          }),
        ]),
      ),
    [filters],
  );
  const { values, set } = usePageSearch(schema);
  const filterValues = useMemo(
    () => Object.fromEntries(filters.map(({ id }) => [id, values[prefix + id]])),
    [filters, values],
  );
  const setFilters = useCallback(
    (patch: Record<string, unknown>) => {
      set(Object.fromEntries(Object.entries(patch).map(([id, value]) => [prefix + id, value])), { replace: true });
    },
    [set],
  );
  return { filterValues, setFilters };
}
