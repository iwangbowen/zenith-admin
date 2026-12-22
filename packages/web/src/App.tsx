import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RouterProvider } from '@tanstack/react-router';
import { useAuth } from '@/hooks/useAuth';
import { PageErrorBoundary } from '@/components/PageErrorBoundary';
import FullPageRetry from '@/components/FullPageRetry';
import { useGlobalErrorHandler } from '@/hooks/useGlobalErrorHandler';
import { scheduleTrackerInit, trackerIdentify, trackerPrepareLogout, trackerResetIdentity } from '@/lib/tracker-boot';
import ElectronTitleBar from '@/components/ElectronTitleBar';
import { ThemeProvider } from '@/providers/ThemeProvider';
import { useQueryClient } from '@tanstack/react-query';
import { maintenanceKeys, usePublicMaintenanceStatus } from '@/hooks/queries/maintenance';
import PageLoading from '@/components/PageLoading';
import { publicRouter } from '@/router/public-routes';

export { FIXED_ROUTES, flattenMenus, isKnownMenuRoute } from '@/lib/menu-routes';

// 登录页与登录壳不是首屏（偏多 / 快照 / 快捷键 / 路由注册表）的依赖，按需加载。
// 这样用户只访问登录页与公开页面时，不必加载后台壳。
const AdminApp = React.lazy(() => import('@/AdminApp'));
// 维护遮罩只在维护期加载，避免把 Empty 等无关依赖带进每次登录的关键路径。
const MaintenanceOverlay = React.lazy(() => import('@/components/MaintenanceOverlay'));

/**
 * 应用外壳
 *
 * checking / unavailable 在挂载 Router 之前返回，仍由 ThemeProvider 包裹，
 * 避免主题模式与 Electron 标题栏闪烁。
 */
function AppChrome({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <ThemeProvider>
      <div className="app-chrome">
        <ElectronTitleBar />
        {children}
      </div>
    </ThemeProvider>
  );
}

export default function App() {
  useGlobalErrorHandler();
  const queryClient = useQueryClient();
  const { user, status, refreshing, error, login, verifyMfaLogin, register, logout, refresh } = useAuth();
  const handleLogout = useCallback(() => {
    trackerPrepareLogout();
    logout();
  }, [logout]);

  const [maintenanceLogin, setMaintenanceLogin] = useState(false);

  useEffect(() => {
    scheduleTrackerInit();
  }, []);
  useEffect(() => {
    if (user?.id) trackerIdentify(user.id, user.username);
    else trackerResetIdentity();
  }, [user?.id, user?.username]);

  // 维护状态作为第一查询加载，与超管请求并行，避免维护期闪烁。
  const { data: maintenance } = usePublicMaintenanceStatus({ enabled: status !== 'checking', refetchInterval: 30_000 });
  const wasMaintaining = useRef(false);
  useEffect(() => {
    if (wasMaintaining.current && maintenance && !maintenance.enabled) void queryClient.invalidateQueries();
    wasMaintaining.current = !!maintenance?.enabled;
  }, [maintenance, queryClient]);
  useEffect(() => {
    if (maintenance?.version === undefined) return;
    void queryClient.invalidateQueries({ queryKey: maintenanceKeys.status });
    void queryClient.invalidateQueries({ queryKey: maintenanceKeys.logs });
  }, [maintenance?.version, queryClient]);

  useEffect(() => {
    const handler = () => void queryClient.invalidateQueries({ queryKey: maintenanceKeys.publicStatus });
    globalThis.addEventListener('maintenance:enabled', handler);
    return () => globalThis.removeEventListener('maintenance:enabled', handler);
  }, [queryClient]);

  const handleMaintenanceAdminLogin = useCallback(() => {
    setMaintenanceLogin(true);
    if (user) handleLogout();
    if (import.meta.env.VITE_ELECTRON === 'true') window.location.hash = '/login';
    else window.history.replaceState(null, '', import.meta.env.BASE_URL + 'login');
  }, [user, handleLogout]);

  if (status === 'checking') {
    return <AppChrome><PageLoading /></AppChrome>;
  }
  if (status === 'unavailable') {
    return (
      <AppChrome>
        <FullPageRetry
          title="暂时无法连接服务器"
          description="登录凭据已保留，请检查网络后重试。"
          offlineDescription="设备当前处于离线状态，登录凭据已保留，网络恢复后会自动继续。"
          error={error}
          retrying={refreshing}
          onRetry={() => void refresh()}
          secondaryAction={{ label: '重新登录', onClick: handleLogout }}
        />
      </AppChrome>
    );
  }

  const showMaintenance = !user && !!maintenance?.enabled && !maintenanceLogin;
  if (showMaintenance && maintenance) {
    return (
      <AppChrome>
        <React.Suspense fallback={<PageLoading inline />}>
          <MaintenanceOverlay info={maintenance} onAdminLogin={handleMaintenanceAdminLogin} />
        </React.Suspense>
      </AppChrome>
    );
  }

  return (
    <PageErrorBoundary>
      <ElectronTitleBar />
      {user ? (
        <React.Suspense fallback={<PageLoading />}>
          <AdminApp
            user={user}
            logout={handleLogout}
            login={login}
            verifyMfaLogin={verifyMfaLogin}
            register={register}
            maintenance={maintenance}
            onMaintenanceAdminLogin={handleMaintenanceAdminLogin}
          />
        </React.Suspense>
      ) : (
        <ThemeProvider>
          <PageErrorBoundary>
            <RouterProvider router={publicRouter} />
          </PageErrorBoundary>
        </ThemeProvider>
      )}
    </PageErrorBoundary>
  );
}
