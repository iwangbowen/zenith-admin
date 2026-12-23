import { useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { Modal } from '@douyinfe/semi-ui';
import { useRouterLeaveGuard, withoutNavigationGuards } from '@/lib/router-leave-guard';

/**
 * 离开页面确认：基于 TanStack Router 的 blocker 实现，只拦截当前激活页面，
 * 保活缓存中的隐藏页签不会误拦其他页签导航。
 */
export function useLaunchLeaveGuard(
  hasUnsavedChanges: () => boolean,
  enabled = true,
  messages?: { title: string; content: string },
) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const check = useRef(hasUnsavedChanges);
  check.current = hasUnsavedChanges;
  const allowed = useRef(false);
  const confirming = useRef(false);

  const promptBlockRef = useRef<() => Promise<boolean>>(async () => false);
  promptBlockRef.current = () =>
    new Promise<boolean>((resolve) => {
      if (confirming.current) {
        resolve(true);
        return;
      }
      confirming.current = true;
      Modal.confirm({
        title: messages?.title ?? '离开当前页面？',
        content: messages?.content ?? '还有未提交或未保存为草稿的内容，离开后当前填写的内容将会丢失。',
        okText: '放弃并离开',
        cancelText: '继续编辑',
        onCancel: () => {
          confirming.current = false;
          resolve(true);
        },
        onOk: () => {
          confirming.current = false;
          resolve(false);
        },
      });
    });

  const confirmLeave = (action: () => void) => {
    if (!enabled || allowed.current || !check.current()) {
      action();
      return;
    }
    if (confirming.current) return;
    void promptBlockRef.current().then((block) => {
      if (!block) action();
    });
  };

  useRouterLeaveGuard({
    pathname,
    enabled,
    shouldBlock: (current, next) => {
      if (current.pathname === next.pathname) return false;
      return !allowed.current && check.current();
    },
    confirmBlock: () => promptBlockRef.current(),
    shouldWarnBeforeUnload: () => !allowed.current && check.current(),
  });

  return {
    confirmLeave,
    allowNavigation: (action: () => void) => {
      allowed.current = true;
      try {
        withoutNavigationGuards(action);
      } finally {
        allowed.current = false;
      }
    },
  };
}
