import { Suspense, lazy, useEffect } from 'react';
import { Outlet, useRouter, useRouterState } from '@tanstack/react-router';
import { Button } from '@douyinfe/semi-ui';
import { useAuth } from '@/hooks/useAuth';
import { PreferencesProvider } from '@/hooks/PreferencesProvider';
import PageLoading from '@/components/PageLoading';
import { useMaintenanceAccess } from '@/hooks/queries/maintenance';
import { useAppShell } from '@/router/app-shell-context';

const MaintenanceOverlay = lazy(() => import('@/components/MaintenanceOverlay'));
const MaintenanceManagementPage = lazy(() => import('@/pages/system/maintenance/MaintenancePage'));

function MaintenanceManagementOnly() {
  const { logout } = useAuth();
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  useEffect(() => {
    if (pathname === '/system/maintenance') return;
    void router.navigate({ href: '/system/maintenance', replace: true }).catch(() => {});
  }, [pathname, router]);
  if (pathname !== '/system/maintenance') {
    return <PageLoading />;
  }
  return (
    <div style={{ padding: 16 }}>
      <Button onClick={logout}>退出恢复管理</Button>
      <Suspense fallback={<PageLoading inline />}>
        <MaintenanceManagementPage />
      </Suspense>
    </div>
  );
}

/**
 * 登录后的受保护布局路由：鉴权由父路由 beforeLoad 完成；这里负责维护模式门禁、
 * 偏好 Provider 与 Outlet，后台壳和业务页面继续按路由懒加载。
 */
export default function AdminApp() {
  const { maintenance, onMaintenanceAdminLogin } = useAppShell();
  const maintenanceAccess = useMaintenanceAccess(true);
  const activeAccess = maintenanceAccess.data;
  const canManageMaintenance = activeAccess?.canManage || activeAccess?.canView || activeAccess?.canViewLogs;

  if (maintenance?.enabled && maintenanceAccess.isPending) {
    return <PageLoading />;
  }
  if (maintenance?.enabled && !activeAccess?.canBypass && !canManageMaintenance) {
    return (
      <Suspense fallback={<PageLoading />}>
        <MaintenanceOverlay info={maintenance} onAdminLogin={onMaintenanceAdminLogin} />
      </Suspense>
    );
  }

  const managementOnly = Boolean(maintenance?.enabled && canManageMaintenance && !activeAccess?.canBypass);
  if (managementOnly) {
    return <MaintenanceManagementOnly />;
  }

  return (
    <PreferencesProvider>
      <Outlet />
    </PreferencesProvider>
  );
}
