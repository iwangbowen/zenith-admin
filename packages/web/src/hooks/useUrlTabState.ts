import { useMemo } from 'react';
import { customField, usePageSearchValue } from '@/lib/page-search';
import { enumValueOf } from '@zenith/shared/core';

/** Page tabs describe which view a shared URL opens. */
export function useUrlTabState<T extends string>(
  validTabs: readonly T[],
  defaultTab: T,
  paramName = 'tab',
): [T, (tab: T) => void] {
  const field = useMemo(
    () =>
      customField<T>({
        parse: (raw) => enumValueOf(validTabs, raw) ?? defaultTab,
        serialize: (value) => (value === defaultTab ? null : value),
      }),
    [validTabs, defaultTab],
  );
  const [tab, setTab] = usePageSearchValue(paramName, field, { replace: true });
  return [tab, setTab];
}
