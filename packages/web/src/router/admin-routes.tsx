import { Suspense, createContext, lazy, useContext } from 'react';
import { Button } from '@douyinfe/semi-ui';
import { createRootRoute, createRoute, Outlet } from '@tanstack/react-router';
import { Navigate, createAppRouter, useLocation } from '@/lib/router';
import { useAuth } from '@/hooks/useAuth';
import PageLoading from '@/components/PageLoading';
import { AdminRouteShell } from './AdminRouteShell';
import {
  EnterpriseCallbackRoute,
  LoginFormRoute,
  OAuth2AuthorizeRoute,
  OAuthCallbackRoute,
  PaymentLinkRoute,
  PublicAiChatRoute,
  PublicDriveRoute,
  PublicReportRoute,
} from './public-pages';

const MaintenanceManagementPage = lazy(() => import('@/pages/system/maintenance/MaintenancePage'));

export const AdminModeContext = createContext<{ managementOnly: boolean }>({ managementOnly: false });

function AdminRootRoute() {
  const { managementOnly } = useContext(AdminModeContext);
  if (managementOnly) return <MaintenanceManagementOnly />;
  return <Outlet />;
}

function MaintenanceManagementOnly() {
  const { logout } = useAuth();
  const location = useLocation();
  if (location.pathname !== '/system/maintenance') {
    return <Navigate to="/system/maintenance" replace />;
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

function AdminLoginRoute() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (params.get('add_account') === '1') {
    return <LoginFormRoute />;
  }
  const redirect = params.get('redirect');
  const safe =
    !!redirect &&
    redirect.startsWith('/') &&
    !redirect.startsWith('//') &&
    !redirect.startsWith('/login');
  return <Navigate to={safe ? redirect! : '/'} replace />;
}

function ResetPasswordRoute() {
  return <Navigate to="/" replace />;
}

function NullRoute() {
  return null;
}

const rootRoute = createRootRoute({ component: AdminRootRoute });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: AdminLoginRoute,
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  component: ResetPasswordRoute,
});

const oauthCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth/callback/$provider',
  component: OAuthCallbackRoute,
});

const enterpriseCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/enterprise/callback',
  component: EnterpriseCallbackRoute,
});

const oauth2AuthorizeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth2/authorize',
  component: OAuth2AuthorizeRoute,
});

const paymentLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/public/payment/link/$token',
  component: PaymentLinkRoute,
});

const publicReportRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/public/report/$token',
  component: PublicReportRoute,
});

const publicAiChatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/public/ai-chat/$token',
  component: PublicAiChatRoute,
});

const publicDriveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/public/drive/$token',
  component: PublicDriveRoute,
});

const adminShellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'admin-shell',
  component: AdminRouteShell,
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: '/',
  component: NullRoute,
});

const adminSplatRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: '$',
  component: NullRoute,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  resetPasswordRoute,
  oauthCallbackRoute,
  enterpriseCallbackRoute,
  oauth2AuthorizeRoute,
  paymentLinkRoute,
  publicReportRoute,
  publicAiChatRoute,
  publicDriveRoute,
  adminShellRoute.addChildren([adminIndexRoute, adminSplatRoute]),
]);

export const adminRouter = createAppRouter(routeTree);
