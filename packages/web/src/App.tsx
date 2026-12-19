import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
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
import LoginPage from '@/pages/login/LoginPage';
import {
  EnterpriseCallbackPage,
  OAuth2AuthorizePage,
  OAuthCallbackPage,
  PaymentLinkPublicPage,
  PublicAiChatPage,
  PublicDashboardPage,
  PublicDriveSharePage,
  ResetPasswordPage,
} from '@/lib/lazy-public-pages';

export { FIXED_ROUTES, flattenMenus, isKnownMenuRoute } from '@/lib/menu-routes';

// 登录后的完整壳层（偏好 / 快捷键 / 路由注册表 / 管理页面）整体拆成延迟 chunk；
// 匿名用户只需登录页与公开页面，不下载后台运行时代码。
const AdminApp = React.lazy(() => import('@/AdminApp'));
// 维护遮罩只在维护生效后加载，避免其 Empty 等组件进入每次登录的关键路径。
const MaintenanceOverlay = React.lazy(() => import('@/components/MaintenanceOverlay'));

const routeFallback = <PageLoading inline />;

/** 未登录时保存来源路径并跳转登录 */
function RedirectToLogin() {
  const location = useLocation();
  const from = location.pathname + location.search;
  const loginUrl = from && from !== '/' ? `/login?redirect=${encodeURIComponent(from)}` : '/login';
  return <Navigate to={loginUrl} replace />;
}

/**
 * 分流前的应用外壳
 *
 * checking / unavailable 分支在 Router 之前就 return，若不带上 ThemeProvider，
 * body[theme-mode] 永远不会被设置——深色用户会先吃一屏纯白；
 * Electron 下还会缺掉自定义标题栏，窗口无法拖动与关闭。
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

  // 埋点 SDK 延后到空闲时初始化。
  useEffect(() => {
    scheduleTrackerInit();
  }, []);
  // 登录身份合并（匿名 → 登录），退出时重置
  useEffect(() => {
    if (user?.id) trackerIdentify(user.id, user.username);
    else trackerResetIdentity();
  }, [user?.id, user?.username]);

  // 维护状态收敛为单一查询（与超管横幅、维护遮罩共用缓存），
  // 不再各自裸取 + 用本地 state 保存。auth 未就绪前不发起。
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

  // http-client 在 React 树之外拦截 503，只能靠事件通知；事件仅作失效触发器，
  // 真实状态始终以服务端返回为准。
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
          description="登录凭证已保留，请检查网络后重试。"
          offlineDescription="设备当前处于离线状态，登录凭证已保留，恢复网络后会自动重试。"
          error={error}
          retrying={refreshing}
          onRetry={() => void refresh()}
          secondaryAction={{ label: '重新登录', onClick: handleLogout }}
        />
      </AppChrome>
    );
  }

  // 维护期间不再挂载后台壳：页面内的定时查询会持续收到 503，每次 503 都会派发
  // maintenance:enabled 让状态失效，遮罩里的刷新图标就会被动地反复转圈。
  // 只渲染遮罩可以把这些请求一起停掉；维护结束后由遮罩自身的 30 秒轮询解除。
  const showMaintenance = !user && !!maintenance?.enabled && !maintenanceLogin;
  if (showMaintenance && maintenance) {
    return <AppChrome><React.Suspense fallback={routeFallback}><MaintenanceOverlay info={maintenance} onAdminLogin={handleMaintenanceAdminLogin} /></React.Suspense></AppChrome>;
  }

  // Electron file:// 协议不支持 BrowserRouter，需使用 HashRouter
  const RouterComponent = import.meta.env.VITE_ELECTRON === 'true' ? HashRouter : BrowserRouter;
  return (
    <>
      <PageErrorBoundary>
        {/* Electron 自定义标题栏（登录页和内容页共用） */}
        <ElectronTitleBar />
        <RouterComponent basename={import.meta.env.VITE_ELECTRON === 'true' ? undefined : (import.meta.env.BASE_URL.replace(/\/$/, '') || '/')}>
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
                <Routes>
                  <Route path="/login" element={<React.Suspense fallback={routeFallback}><LoginPage onLogin={login} onVerifyMfa={verifyMfaLogin} onRegister={register} /></React.Suspense>} />
                  <Route path="/reset-password" element={<React.Suspense fallback={routeFallback}><ResetPasswordPage /></React.Suspense>} />
                  <Route path="/oauth/callback/:provider" element={<React.Suspense fallback={routeFallback}><OAuthCallbackPage /></React.Suspense>} />
                  <Route path="/enterprise/callback" element={<React.Suspense fallback={routeFallback}><EnterpriseCallbackPage /></React.Suspense>} />
                  <Route path="/oauth2/authorize" element={<React.Suspense fallback={routeFallback}><OAuth2AuthorizePage /></React.Suspense>} />
                  <Route path="/public/payment/link/:token" element={<React.Suspense fallback={routeFallback}><PaymentLinkPublicPage /></React.Suspense>} />
                  <Route path="/public/report/:token" element={<React.Suspense fallback={routeFallback}><PublicDashboardPage /></React.Suspense>} />
                  <Route path="/public/ai-chat/:token" element={<React.Suspense fallback={routeFallback}><PublicAiChatPage /></React.Suspense>} />
                  <Route path="/public/drive/:token" element={<React.Suspense fallback={routeFallback}><PublicDriveSharePage /></React.Suspense>} />
                  <Route path="*" element={<RedirectToLogin />} />
                </Routes>
              </PageErrorBoundary>
            </ThemeProvider>
          )}
        </RouterComponent>
      </PageErrorBoundary>
    </>
  );
}
