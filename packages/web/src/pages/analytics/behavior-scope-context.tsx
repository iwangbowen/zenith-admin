import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { AnalyticsEnvironment } from '@zenith/shared/analytics';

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

export function BehaviorScopeProvider({ children }: { children: ReactNode }) {
  const [scope, setScope] = useState<BehaviorScope>({});
  const value = useMemo(() => ({ ...scope, setScope }), [scope]);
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
