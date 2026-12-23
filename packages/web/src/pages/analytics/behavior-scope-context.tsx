import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { ANALYTICS_ENVIRONMENTS, type AnalyticsEnvironment } from '@zenith/shared/analytics';
import { optionalEnumField, optionalNumberField, optionalStringField, usePageSearch } from '@/lib/page-search';

/** 行为分析全局范围：站点 / 应用 / 环境；各 Tab 在查询时合并到自己的参数里。 */
export interface BehaviorScope {
  siteId?: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
}

interface BehaviorScopeContextValue extends BehaviorScope {
  setScope: (next: BehaviorScope) => void;
}

const BehaviorScopeContext = createContext<BehaviorScopeContextValue | null>(null);
const behaviorSearch = {
  siteId: optionalNumberField({ integer: true, positive: true }),
  appId: optionalStringField(),
  environment: optionalEnumField(ANALYTICS_ENVIRONMENTS),
};

export function BehaviorScopeProvider({ children }: { children: ReactNode }) {
  const { values, set } = usePageSearch(behaviorSearch);
  const setScope = useCallback(
    ({ siteId, appId, environment }: BehaviorScope) => {
      set({ siteId, appId, environment }, { resetListPages: true });
    },
    [set],
  );
  const value = useMemo(() => ({ ...values, setScope }), [values, setScope]);
  return <BehaviorScopeContext.Provider value={value}>{children}</BehaviorScopeContext.Provider>;
}

export function useBehaviorScope(): BehaviorScopeContextValue {
  const ctx = useContext(BehaviorScopeContext);
  if (!ctx) throw new Error('useBehaviorScope must be used within BehaviorScopeProvider');
  return ctx;
}

export function useBehaviorScopeFilters(): BehaviorScope {
  const { siteId, appId, environment } = useBehaviorScope();
  return { siteId, appId, environment };
}
