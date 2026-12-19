import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@douyinfe/semi-ui';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { AuthContextValue } from '@/hooks/useAuth';
import FullPageRetry from '@/components/FullPageRetry';
import { PreferencesProvider } from '@/hooks/PreferencesProvider';
import { usePreferences } from '@/hooks/usePreferences';
import { usePermission } from '@/hooks/usePermission';
import { ThemeProvider } from '@/providers/ThemeProvider';
import PageLoading from '@/components/PageLoading';
import RouteSuspense from '@/layouts/RouteSuspense';
import DashboardSkeleton from '@/pages/dashboard/DashboardSkeleton';
import LoginPage from '@/pages/login/LoginPage';
import { adminShellRoutes, loadPageRegistry, readPageRegistry } from '@/lib/shell-prefetch';
import { hasPostLoginHome, clearPostLoginHome } from '@/lib/post-login';
import { flattenMenus, isKnownMenuRoute } from '@/lib/menu-routes';
import { HotkeysProvider } from '@tanstack/react-hotkeys';
import { appHotkeys } from '@/lib/app-hotkeys';
import { customHotkeysToStored, storedToCustomHotkeys } from '@/lib/custom-hotkeys';
import { useMaintenanceAccess } from '@/hooks/queries/maintenance';
import { useCurrentUserMenuTree, useMenuPaths } from '@/hooks/queries/menus';
import { ADMIN_CONTEXT_ROUTES, type Menu } from '@zenith/shared/identity';
import type { PublicMaintenanceStatus } from '@zenith/shared/ops';
import {
  EnterpriseCallbackPage,
  OAuth2AuthorizePage,
  OAuthCallbackPage,
  PaymentLinkPublicPage,
  PublicAiChatPage,
  PublicDashboardPage,
  PublicDriveSharePage,
} from '@/lib/lazy-public-pages';

const MaintenanceOverlay = lazy(() => import('@/components/MaintenanceOverlay'));
const MaintenanceManagementPage = lazy(() => import('@/pages/system/maintenance/MaintenancePage'));
const ProfilePage = lazy(() => import('@/pages/profile/ProfilePage'));
const AnnouncementsPage = lazy(() => import('@/pages/announcements/AnnouncementsPage'));
const InboxPage = lazy(() => import('@/pages/inbox/InboxPage'));
const GlobalSearchPage = lazy(() => import('@/pages/search/GlobalSearchPage'));
const NotFoundPage = lazy(() => import('@/pages/not-found/NotFoundPage'));
const ForbiddenPage = lazy(() => import('@/pages/forbidden/ForbiddenPage'));
const EmbedPage = lazy(() => import('@/pages/embed/EmbedPage'));

// TanStack Hotkeys Devtools 仅在开发环境且 URL 显式携带 ?tanstack-devtools 时按需加载；
// 默认不挂载、不展示悬浮按钮，生产构建分支被静态消除，不产生 chunk
const HotkeysDevtools = import.meta.env.DEV
  && new URLSearchParams(window.location.search).has('tanstack-devtools')
  ? lazy(() => import('@/components/HotkeysDevtools'))
  : null;

const routeFallback = <PageLoading inline />;

function DashboardRoute() {
  const [DashboardPage] = useState(adminShellRoutes.dashboard.resolve);
  return <DashboardPage />;
}

/**
 * 首页入口：登录后一次性应用「默认首页」偏好。
 * 仅当本次会话由登录落地首页（post-login 标记存在）且偏好 homePath 指向其他页面时跳转；
 * 用户日常手动访问 '/' 不受影响，始终进入首页仪表盘。
 */
function HomeEntry() {
  const { preferences, ready } = usePreferences();
  const [postLogin] = useState(hasPostLoginHome);
  useEffect(() => {
    if (ready) clearPostLoginHome();
  }, [ready]);
  const homePath = (preferences.homePath ?? '/').trim();
  const safeTarget = homePath.startsWith('/') && !homePath.startsWith('//') && homePath !== '/' && !homePath.startsWith('/login');
  if (postLogin && !ready) {
    return <DashboardSkeleton />;
  }
  if (postLogin && safeTarget) {
    return <Navigate to={homePath} replace />;
  }
  return <RouteSuspense fallback={<DashboardSkeleton />}><DashboardRoute /></RouteSuspense>;
}

function RedirectFromLogin({ login, verifyMfaLogin, register }: Pick<AuthContextValue, 'login' | 'verifyMfaLogin' | 'register'>) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (params.get('add_account') === '1') {
    return <Suspense fallback={routeFallback}><LoginPage onLogin={login} onVerifyMfa={verifyMfaLogin} onRegister={register} /></Suspense>;
  }
  const redirect = params.get('redirect');
  const safe =
    !!redirect &&
    redirect.startsWith('/') &&
    !redirect.startsWith('//') &&
    !redirect.startsWith('/login');
  return <Navigate to={safe ? redirect! : '/'} replace />;
}

function NotFoundOrForbidden() {
  const location = useLocation();
  const allPathsQuery = useMenuPaths();
  if (allPathsQuery.isPending) return <PageLoading />;
  if (allPathsQuery.isError) {
    return <FullPageRetry title="页面目录加载失败" description="刷新目录后可重新判断此地址的访问状态。" error={allPathsQuery.error}
      retrying={allPathsQuery.isFetching} onRetry={() => void allPathsQuery.refetch()} />;
  }
  return isKnownMenuRoute(location.pathname, allPathsQuery.data) ? <ForbiddenPage /> : <NotFoundPage />;
}

/** 收集「外链 + 内嵌」菜单，注册为 /embed/{id} 内部路由 */
function flattenEmbedMenus(menus: Menu[]): Menu[] {
  const result: Menu[] = [];
  for (const m of menus) {
    if (m.isExternal && m.embed && m.path) {
      result.push(m);
    }
    if (m.children?.length) {
      result.push(...flattenEmbedMenus(m.children));
    }
  }
  return result;
}

interface AdminRouteLoaderProps extends Pick<AuthContextValue, 'login' | 'verifyMfaLogin' | 'register'> {
  user: NonNullable<AuthContextValue['user']>;
  logout: AuthContextValue['logout'];
}

const EMPTY_MENUS: Menu[] = [];

function AdminShell({ user, logout, menus }: Readonly<{ user: NonNullable<AuthContextValue['user']>; logout: () => void; menus: Menu[] }>) {
  const [AdminLayout] = useState(adminShellRoutes.layout.resolve);
  return <AdminLayout user={user} onLogout={logout} menus={menus} />;
}

function AdminRouteLoader({ user, logout, login, verifyMfaLogin, register }: Readonly<AdminRouteLoaderProps>) {
  const onHome = useLocation().pathname === '/';
  const [registry, setRegistry] = useState(readPageRegistry);
  const [registryError, setRegistryError] = useState<Error>();
  const startRegistry = useCallback(() => {
    setRegistryError(undefined);
    void loadPageRegistry().then(setRegistry, error => setRegistryError(error instanceof Error ? error : new Error(String(error))));
  }, []);
  useEffect(() => {
    if (!onHome && !registry) startRegistry();
  }, [onHome, registry, startRegistry]);
  const { permissions } = usePermission();
  const { preferences, customHotkeys: storedCustomHotkeys, setCustomHotkeys } = usePreferences();
  const customHotkeys = useMemo(() => storedToCustomHotkeys(storedCustomHotkeys), [storedCustomHotkeys]);
  const handleCustomHotkeysChange = useCallback((next: Parameters<typeof customHotkeysToStored>[0]) => {
    setCustomHotkeys(customHotkeysToStored(next));
  }, [setCustomHotkeys]);
  const userMenusQuery = useCurrentUserMenuTree();

  const menus = userMenusQuery.data ?? EMPTY_MENUS;
  const dynamicRoutes = useMemo(() => {
    const routes = flattenMenus(menus);
    // 「登录可见」页面（无页面权限码）：角色未分配菜单时仍注册路由，侧边栏可见性不变，仅直达链接可达
    const knownPaths = new Set(routes.map((r) => r.path));
    const loginVisibleRoutes: Menu[] = [
      { id: -13020, parentId: 13000, title: '我的应用', name: 'OpenMyApps', path: '/open-platform/my-apps', component: 'open-platform/my-apps/MyAppsPage', type: 'menu' as const, sort: 2, status: 'enabled' as const, visible: true, createdAt: '', updatedAt: '' },
      { id: -13090, parentId: 13000, title: 'API 调试台', name: 'OpenApiDebug', path: '/open-platform/debug', component: 'open-platform/debug/ApiDebugConsolePage', type: 'menu' as const, sort: 9, status: 'enabled' as const, visible: true, createdAt: '', updatedAt: '' },
    ].filter((r) => !knownPaths.has(r.path));
    return [...routes, ...loginVisibleRoutes];
  }, [menus]);
  const contextRoutes = useMemo(() => {
    const assignedKeys = new Set(dynamicRoutes.map(menu => menu.name));
    return ADMIN_CONTEXT_ROUTES.filter(route => (!route.owner || assignedKeys.has(route.owner))
      && (permissions.includes('*') || route.anyPermission.some(code => permissions.includes(code))));
  }, [dynamicRoutes, permissions]);
  const embedRoutes = useMemo(() => flattenEmbedMenus(menus), [menus]);

  // 首载 gate 只等用户可见菜单树（有凭证时已在应用挂载期与 /me 并行预取）；后台 refetch 保留旧数据，不会重新进入此分支
  if (userMenusQuery.isPending) {
    return <PageLoading />;
  }
  // 导航树失败必须显式可重试——空菜单渲染会把故障伪装成「全部页面 404」。
  if (userMenusQuery.isError) {
    return (
      <FullPageRetry
        title="导航菜单加载失败"
        description="网络异常或服务暂不可用，请稍后重试。"
        offlineDescription="设备当前处于离线状态，恢复网络后会自动重新加载菜单。"
        error={userMenusQuery.error}
        retrying={userMenusQuery.isFetching}
        onRetry={() => void userMenusQuery.refetch()}
        secondaryAction={{ label: '退出登录', onClick: logout }}
      />
    );
  }

  return (
    <HotkeysProvider
      appHotkeys={appHotkeys}
      customHotkeys={customHotkeys}
      onCustomHotkeysChange={handleCustomHotkeysChange}
      suspendCharacterKeys={preferences.enableCharacterShortcuts === false}
      defaultOptions={{
        hotkey: { ignoreDefaultPrevented: true },
        formatForDisplay: { alternatesSeparator: ' / ' },
      }}
    >
      <Routes>
        <Route path="/public/payment/link/:token" element={<Suspense fallback={routeFallback}><PaymentLinkPublicPage /></Suspense>} />
        <Route path="/public/report/:token" element={<Suspense fallback={routeFallback}><PublicDashboardPage /></Suspense>} />
        <Route path="/public/ai-chat/:token" element={<Suspense fallback={routeFallback}><PublicAiChatPage /></Suspense>} />
        <Route path="/public/drive/:token" element={<Suspense fallback={routeFallback}><PublicDriveSharePage /></Suspense>} />
        {/* OAuth2 同意授权页（独立页面，不在 AdminLayout 内）*/}
        <Route path="/oauth2/authorize" element={<Suspense fallback={routeFallback}><OAuth2AuthorizePage /></Suspense>} />
        <Route path="/enterprise/callback" element={<Suspense fallback={routeFallback}><EnterpriseCallbackPage /></Suspense>} />
        {/* 已登录用户从个人中心发起「绑定第三方账号」后回到这里，由同一回调页走 bind 分支 */}
        <Route path="/oauth/callback/:provider" element={<Suspense fallback={routeFallback}><OAuthCallbackPage /></Suspense>} />
        {/* 已登录用户访问认证页 → 重定向，避免落入 AdminLayout catch-all 404 并作为标签页出现 */}
        <Route path="/login" element={<RedirectFromLogin login={login} verifyMfaLogin={verifyMfaLogin} register={register} />} />
        <Route path="/reset-password" element={<Navigate to="/" replace />} />
        <Route path="/" element={<Suspense fallback={<PageLoading />}><AdminShell user={user} logout={logout} menus={menus} /></Suspense>}>
          {/* 固定路由 */}
          <Route index element={<HomeEntry />} />
          <Route path="profile" element={<RouteSuspense><ProfilePage user={user} onLogout={logout} /></RouteSuspense>} />
          <Route path="announcements" element={<RouteSuspense><AnnouncementsPage /></RouteSuspense>} />
          <Route path="inbox" element={<RouteSuspense><InboxPage /></RouteSuspense>} />
          <Route path="search" element={<RouteSuspense><GlobalSearchPage /></RouteSuspense>} />
          {!onHome && registry && contextRoutes.map(route => {
            const Component = registry.lazyPageComponent(route.component);
            return Component ? <Route key={route.path} path={route.path.slice(1)}
              element={<RouteSuspense><Component /></RouteSuspense>} /> : null;
          })}
          <Route path="users" element={<Navigate to="/system/users" replace />} />
          <Route path="forbidden" element={<RouteSuspense><ForbiddenPage /></RouteSuspense>} />

          {/* 动态路由 */}
          {!onHome && registry && dynamicRoutes.map(m => {
            const Component = registry.lazyPageComponent(m.component);

            if (!Component) {
              console.warn(`[Router] Component not found for path: ${m.path} -> ${m.component}`);
              return null;
            }

            // 为了适配嵌套 path（去掉前面的 /）
            const routePath = m.path!.startsWith('/') ? m.path!.slice(1) : m.path!;

            return (
              <Route
                key={m.id}
                path={routePath}
                element={
                  <RouteSuspense>
                    <Component />
                  </RouteSuspense>
                }
              />
            );
          })}

          {/* 外链内嵌路由：iframe 打开外部页面 */}
          {!onHome && embedRoutes.map((m) => (
            <Route
              key={`embed-${m.id}`}
              path={`embed/${m.id}`}
              element={<RouteSuspense><EmbedPage src={m.path!} title={m.title} /></RouteSuspense>}
            />
          ))}

          <Route path="*" element={
            registry ? <RouteSuspense><NotFoundOrForbidden /></RouteSuspense>
              : registryError ? <FullPageRetry title="页面组件加载失败" description="请重试加载页面组件。" error={registryError} onRetry={startRegistry} />
                : <PageLoading inline />
          } />
        </Route>
        <Route path="*" element={<Suspense fallback={routeFallback}><NotFoundOrForbidden /></Suspense>} />
      </Routes>
      {HotkeysDevtools && (
        <Suspense fallback={null}>
          <HotkeysDevtools />
        </Suspense>
      )}
    </HotkeysProvider>
  );
}

function MaintenanceManagementOnly({ onLogout }: { readonly onLogout: () => void }) {
  return <div style={{ padding: 16 }}><Button onClick={onLogout}>退出恢复管理</Button><Routes><Route path="/system/maintenance" element={<Suspense fallback={routeFallback}><MaintenanceManagementPage /></Suspense>} /><Route path="*" element={<Navigate to="/system/maintenance" replace />} /></Routes></div>;
}

export interface AdminAppProps extends Pick<AuthContextValue, 'login' | 'verifyMfaLogin' | 'register' | 'logout'> {
  user: NonNullable<AuthContextValue['user']>;
  maintenance?: PublicMaintenanceStatus | null;
  onMaintenanceAdminLogin: () => void;
}

/** 登录后的后台壳：Provider、快捷键与页面注册表全部延迟到会话就绪后加载，匿名登录首屏不承担这部分体积。 */
export default function AdminApp({ user, logout, login, verifyMfaLogin, register, maintenance, onMaintenanceAdminLogin }: Readonly<AdminAppProps>) {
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

  return (
    <PreferencesProvider>
      <ThemeProvider>
        {maintenance?.enabled && canManageMaintenance && !activeAccess?.canBypass
          ? <MaintenanceManagementOnly onLogout={logout} />
          : <AdminRouteLoader user={user} logout={logout} login={login} verifyMfaLogin={verifyMfaLogin} register={register} />}
      </ThemeProvider>
    </PreferencesProvider>
  );
}

