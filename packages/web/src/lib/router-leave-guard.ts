import { useCallback, useRef } from 'react';
import { useBlocker, useRouter } from '@tanstack/react-router';

export interface LeaveGuardLocation {
  pathname: string;
  search: Record<string, string>;
}

export interface RouterLeaveGuardOptions {
  /** 仅当当前激活路径等于该路径时生效（防止保活隐藏页拦截其他页签导航）。 */
  pathname: string;
  enabled?: boolean;
  shouldBlock: (current: LeaveGuardLocation, next: LeaveGuardLocation) => boolean;
  /** 返回 true 表示拦截（留在当前页），false 表示允许离开。 */
  confirmBlock: () => Promise<boolean>;
  shouldWarnBeforeUnload: () => boolean;
}

let ignoredBlockerDepth = 0;

/** 在回调内触发的导航跳过 router blockers（保存后跳转、确认离开后的导航等）。 */
export function withoutNavigationGuards<T>(action: () => T): T {
  ignoredBlockerDepth += 1;
  try {
    return action();
  } finally {
    ignoredBlockerDepth -= 1;
  }
}

export function isNavigationGuardIgnored(): boolean {
  return ignoredBlockerDepth > 0;
}

/** 基于 TanStack Router 原生 blocker 的离开确认，替代原 UNSAFE_NavigationContext 劫持。 */
export function useRouterLeaveGuard({
  pathname,
  enabled = true,
  shouldBlock,
  confirmBlock,
  shouldWarnBeforeUnload,
}: RouterLeaveGuardOptions): void {
  const router = useRouter();
  const stateRef = useRef({ pathname, shouldBlock, confirmBlock, shouldWarnBeforeUnload });
  stateRef.current = { pathname, shouldBlock, confirmBlock, shouldWarnBeforeUnload };
  const shouldBlockFn = useCallback(
    async ({ current, next }: { current: LeaveGuardLocation; next: LeaveGuardLocation }) => {
      const state = stateRef.current;
      if (router.state.location.pathname !== state.pathname) return false;
      if (!state.shouldBlock(current, next)) return false;
      return state.confirmBlock();
    },
    [router],
  );
  const enableBeforeUnload = useCallback(() => {
    const state = stateRef.current;
    return router.state.location.pathname === state.pathname && state.shouldWarnBeforeUnload();
  }, [router]);
  useBlocker({
    shouldBlockFn: shouldBlockFn as never,
    enableBeforeUnload,
    disabled: !enabled,
  });
}
