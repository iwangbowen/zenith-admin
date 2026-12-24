import { useRef, useState } from 'react';
import type { RuleDecisionTable, RuleShadowRunResult } from '@zenith/shared/rules';
import { useShadowRunRuleTable } from '@/hooks/queries/rules';

/** 影子对比抽屉：只在当前抽屉仍打开且请求仍是最新一次时写入结果，避免串表展示 */
export function useRuleShadowComparison() {
  const shadowMutation = useShadowRunRuleTable();
  const [shadowRow, setShadowRow] = useState<RuleDecisionTable | null>(null);
  const [shadowResult, setShadowResult] = useState<RuleShadowRunResult | null>(null);
  const requestRef = useRef(0);

  const closeShadow = () => {
    requestRef.current += 1;
    setShadowRow(null);
  };

  const runShadow = async (r: RuleDecisionTable) => {
    const requestId = ++requestRef.current;
    setShadowRow(r);
    setShadowResult(null);
    const res = await shadowMutation.mutateAsync({ params: { id: r.id }, body: { limit: 100 } });
    if (res && requestId === requestRef.current) setShadowResult(res);
  };

  return { shadowRow, shadowResult, shadowMutation, closeShadow, runShadow };
}
