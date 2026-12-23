import { useEffect, useRef } from 'react';
import { optionalNumberField } from '@/lib/page-search';
import { useRouterLeaveGuard } from '@/lib/router-leave-guard';
import { confirmDangerAsync } from '@/utils/confirm';

export const workflowDesignerSearch = { categoryId: optionalNumberField({ integer: true, positive: true }) };

export function useWorkflowDesignerDraft({
  pathname,
  newDraft,
  initialCategoryId,
  loading,
  serialize,
  hasGraphChanges,
}: Readonly<{
  pathname: string;
  newDraft: boolean;
  initialCategoryId: number | null;
  loading: boolean;
  serialize: () => string;
  hasGraphChanges: () => boolean;
}>) {
  const baselineRef = useRef<string | null>(null);
  const pendingBaselineRef = useRef(true);
  const hydrationSkipRef = useRef(false);
  // 回填 effect 后用下一次已提交的渲染记录快照，避免把回填本身当作编辑。
  useEffect(() => {
    if (hydrationSkipRef.current) {
      hydrationSkipRef.current = false;
      return;
    }
    if (!pendingBaselineRef.current || loading) return;
    pendingBaselineRef.current = false;
    baselineRef.current = serialize();
  });

  const hasUnsavedChanges = () =>
    baselineRef.current !== null && (serialize() !== baselineRef.current || hasGraphChanges());
  useRouterLeaveGuard({
    pathname,
    enabled: newDraft,
    shouldBlock: (current, next) =>
      current.pathname === next.pathname &&
      (workflowDesignerSearch.categoryId.parse(next.search.categoryId ?? null) ?? null) !== initialCategoryId &&
      hasUnsavedChanges(),
    confirmBlock: async () =>
      !(await confirmDangerAsync({
        title: '切换流程分类？',
        content: '新链接将打开另一份新建流程，当前未保存的更改会丢失。',
        okText: '放弃更改并切换',
        cancelText: '继续编辑',
      })),
    shouldWarnBeforeUnload: hasUnsavedChanges,
  });

  return {
    hasUnsavedChanges,
    markSaved: () => {
      baselineRef.current = serialize();
    },
    resetBaselineAfterHydration: () => {
      pendingBaselineRef.current = true;
      hydrationSkipRef.current = true;
    },
  };
}
