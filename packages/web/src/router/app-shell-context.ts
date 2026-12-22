import { createContext, useContext } from 'react';
import { useRouteContext } from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
import type { PublicMaintenanceStatus } from '@zenith/shared/ops';
import type { AuthContextValue } from '@/hooks/useAuth';

export interface AppRouterContext {
  auth: AuthContextValue | null;
  queryClient: QueryClient;
}

/** 路由外的页面外壳状态（维护遮罩回调等）；不放进路由 context，避免影响守卫路径。 */
export interface AppShellContextValue {
  maintenance: PublicMaintenanceStatus | null;
  onMaintenanceAdminLogin: () => void;
}

export const AppShellContext = createContext<AppShellContextValue>({
  maintenance: null,
  onMaintenanceAdminLogin: () => {},
});

export function useAppShell(): AppShellContextValue {
  return useContext(AppShellContext);
}

export function useAppRouterContext(): AppRouterContext {
  return useRouteContext({ from: '__root__' }) as AppRouterContext;
}
