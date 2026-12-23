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
import { appRouter } from '@/router/app-routes';
import { AppShellContext } from '@/router/app-shell-context';

export { FIXED_ROUTES, flattenMenus, isKnownMenuRoute } from '@/lib/menu-routes';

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
  const auth = useAuth();
  const { user, status, refreshing, error, logout, refresh } = auth;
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
  }, [user, handleLogout]);

  // 维护页“管理员登录”会从遮罩切入路由；等登出状态落入 Router context 后再跳登录页，
  // 避免登录路由守卫仍看到旧的已登录上下文而再次跳走。
  useEffect(() => {
    if (!maintenanceLogin || status !== 'anonymous') return;
    if (appRouter.state.location.pathname === '/login') return;
    void appRouter.navigate({ to: '/login', replace: true, ignoreBlocker: true }).catch(() => {});
  }, [maintenanceLogin, status]);

  // 登录态变化后让当前匹配的 beforeLoad 重新执行：登出会被受保护路由重定向到登录页，
  // 登录后仍停留在登录页时也会按 redirect 参数跳转。
  const authUserId = user?.id ?? null;
  const prevAuthUserId = useRef<number | null>(authUserId);
  useEffect(() => {
    if (status === 'checking' || status === 'unavailable') return;
    if (prevAuthUserId.current === authUserId) return;
    prevAuthUserId.current = authUserId;
    void appRouter.invalidate();
  }, [authUserId, status]);

  if (status === 'checking') {
    return (
      <AppChrome>
        <PageLoading />
      </AppChrome>
    );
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
      <ThemeProvider>
        <AppShellContext.Provider
          value={{
            maintenance: maintenance ?? null,
            onMaintenanceAdminLogin: handleMaintenanceAdminLogin,
          }}
        >
          <RouterProvider
            router={appRouter}
            context={{
              auth,
              queryClient,
            }}
          />
        </AppShellContext.Provider>
      </ThemeProvider>
    </PageErrorBoundary>
  );
}
