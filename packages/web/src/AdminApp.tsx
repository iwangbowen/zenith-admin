import { Suspense, lazy } from 'react';
import { RouterProvider } from '@tanstack/react-router';
import type { AuthContextValue } from '@/hooks/useAuth';
import { PreferencesProvider } from '@/hooks/PreferencesProvider';
import { ThemeProvider } from '@/providers/ThemeProvider';
import PageLoading from '@/components/PageLoading';
import { useMaintenanceAccess } from '@/hooks/queries/maintenance';
import type { PublicMaintenanceStatus } from '@zenith/shared/ops';
import { AdminModeContext, adminRouter } from '@/router/admin-routes';

const MaintenanceOverlay = lazy(() => import('@/components/MaintenanceOverlay'));

export interface AdminAppProps extends Pick<AuthContextValue, 'login' | 'verifyMfaLogin' | 'register' | 'logout'> {
  user: NonNullable<AuthContextValue['user']>;
  maintenance?: PublicMaintenanceStatus | null;
  onMaintenanceAdminLogin: () => void;
}

/**
 * 登录后的后台壳：Provider 在路由之外，TanStack Router 负责全部后台/公开路由，
 * 仅在需要时懒加载布局、维护遮罩与各业务页面 chunk。
 */
export default function AdminApp({ maintenance, onMaintenanceAdminLogin }: Readonly<AdminAppProps>) {
  const maintenanceAccess = useMaintenanceAccess(true);
  const activeAccess = maintenanceAccess.data;
  const canManageMaintenance = activeAccess?.canManage || activeAccess?.canView || activeAccess?.canViewLogs;

  if (maintenance?.enabled && maintenanceAccess.isPending) {
    return <ThemeProvider><PageLoading /></ThemeProvider>;
  }
  if (maintenance?.enabled && !activeAccess?.canBypass && !canManageMaintenance) {
    return (
      <ThemeProvider>
        <Suspense fallback={<PageLoading />}>
          <MaintenanceOverlay info={maintenance} onAdminLogin={onMaintenanceAdminLogin} />
        </Suspense>
      </ThemeProvider>
    );
  }

  const managementOnly = Boolean(maintenance?.enabled && canManageMaintenance && !activeAccess?.canBypass);

  return (
    <PreferencesProvider>
      <ThemeProvider>
        <AdminModeContext.Provider value={{ managementOnly }}>
          <RouterProvider router={adminRouter} />
        </AdminModeContext.Provider>
      </ThemeProvider>
    </PreferencesProvider>
  );
}
