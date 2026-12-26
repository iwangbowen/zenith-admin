import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from '@tanstack/react-router';
import { RouterDevtoolsHost } from '@/components/RouterDevtools';
import PageLoading from '@/components/PageLoading';
import { queryClient } from '@/lib/query';
import { registerTelemetryRouter } from '@/lib/telemetry';
import { getAppBasepath, getAppHistory, parseFlatSearch, stringifyFlatSearch } from '@/lib/router-core';
import type { AppRouterContext } from './app-shell-context';
import AdminContextRoutePage from './admin-context-route';
import { createAdminContextRouteGuard } from './admin-context-guard';
import NotFoundOrForbidden from '@/layouts/admin/NotFoundOrForbidden';
import { RouteErrorFallback, RouteNotFoundFallback } from './route-fallbacks';
import {
  validateAdminSearchSearch,
  validateEnterpriseCallbackSearch,
  validateOAuth2AuthorizeSearch,
  validateOAuth2LogoutSearch,
  validateOAuthCallbackSearch,
  validatePaymentLinkSearch,
  validateResetPasswordSearch,
  validateSamlTicketSearch,
} from './search-params';
import {
  EnterpriseCallbackRoute,
  LoginFormRoute,
  OAuth2AuthorizeRoute,
  OAuth2LogoutRoute,
  OAuthCallbackRoute,
  PaymentLinkRoute,
  PublicAiChatRoute,
  PublicDriveRoute,
  PublicReportRoute,
  ResetPasswordRoute,
  SamlAuthorizeRoute,
  SamlLogoutRoute,
} from './public-pages';
const AdminAppGate = lazyRouteComponent(() => import('@/AdminApp'));
const loadAdminShellModule = () => import('./AdminRouteShell');
const AdminRouteShell = lazyRouteComponent(loadAdminShellModule, 'AdminRouteShell');
const AdminHomeRoute = lazyRouteComponent(loadAdminShellModule, 'AdminHomeRoute');
const AdminProfileRoute = lazyRouteComponent(loadAdminShellModule, 'AdminProfileRoute');
const AdminAnnouncementsRoute = lazyRouteComponent(loadAdminShellModule, 'AdminAnnouncementsRoute');
const AdminInboxRoute = lazyRouteComponent(loadAdminShellModule, 'AdminInboxRoute');
const AdminSearchRoute = lazyRouteComponent(loadAdminShellModule, 'AdminSearchRoute');
const AdminForbiddenRoute = lazyRouteComponent(loadAdminShellModule, 'AdminForbiddenRoute');

function RootRoute() {
  return (
    <>
      <Outlet />
      <RouterDevtoolsHost />
    </>
  );
}

interface LoginSearch {
  redirect?: string;
  add_account?: string;
  reauth?: string;
  username?: string;
}

function safeRedirectTarget(target: string | undefined, fallback = '/'): string {
  if (!target) return fallback;
  return target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/login') ? target : fallback;
}

function validateLoginSearch(search: Record<string, unknown>): LoginSearch {
  return {
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
    add_account: search.add_account === '1' ? '1' : undefined,
    reauth: search.reauth === '1' ? '1' : undefined,
    username: typeof search.username === 'string' ? search.username : undefined,
  };
}

function LoginRouteComponent() {
  return <LoginFormRoute />;
}

function ResetPasswordPageRoute() {
  return <ResetPasswordRoute />;
}

function NullRoute() {
  return null;
}

const rootRoute = createRootRouteWithContext<AppRouterContext>()({
  component: RootRoute,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: validateLoginSearch,
  beforeLoad: ({ context, search }) => {
    if (context.auth?.user && search.add_account !== '1' && search.reauth !== '1') {
      throw redirect({ to: safeRedirectTarget(search.redirect), replace: true });
    }
  },
  component: LoginRouteComponent,
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  validateSearch: validateResetPasswordSearch,
  beforeLoad: ({ context }) => {
    if (context.auth?.user) throw redirect({ to: '/', replace: true });
  },
  component: ResetPasswordPageRoute,
});

const oauthCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth/callback/$provider',
  validateSearch: validateOAuthCallbackSearch,
  component: OAuthCallbackRoute,
});

const enterpriseCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/enterprise/callback',
  validateSearch: validateEnterpriseCallbackSearch,
  component: EnterpriseCallbackRoute,
});

const oauth2AuthorizeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth2/authorize',
  validateSearch: validateOAuth2AuthorizeSearch,
  component: OAuth2AuthorizeRoute,
});

const oauth2LogoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth2/logout',
  validateSearch: validateOAuth2LogoutSearch,
  component: OAuth2LogoutRoute,
});

const samlAuthorizeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/saml/authorize',
  validateSearch: validateSamlTicketSearch,
  component: SamlAuthorizeRoute,
});

const samlLogoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/saml/logout',
  validateSearch: validateSamlTicketSearch,
  component: SamlLogoutRoute,
});

const paymentLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/public/payment/link/$token',
  validateSearch: validatePaymentLinkSearch,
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

const protectedLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'protected',
  component: AdminAppGate,
  beforeLoad: ({ context, location }) => {
    if (!context.auth?.user) {
      throw redirect({
        to: '/login',
        search: { redirect: location.href },
        replace: true,
      });
    }
  },
});

const adminShellRoute = createRoute({
  getParentRoute: () => protectedLayoutRoute,
  id: 'admin-shell',
  component: AdminRouteShell,
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: '/',
  component: AdminHomeRoute,
});

const adminProfileRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'profile',
  component: AdminProfileRoute,
});

const adminAnnouncementsRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'announcements',
  component: AdminAnnouncementsRoute,
});

const adminInboxRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'inbox',
  component: AdminInboxRoute,
});

const adminSearchRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'search',
  validateSearch: validateAdminSearchSearch,
  component: AdminSearchRoute,
});

const adminForbiddenRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'forbidden',
  component: AdminForbiddenRoute,
});

const adminUsersRedirectRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'users',
  beforeLoad: () => {
    throw redirect({ to: '/$', params: { _splat: 'system/users' }, replace: true });
  },
  component: NullRoute,
});

/** 固定业务深链（权限受控的隐藏详情页）注册为真实路由，参数由 TanStack Router 匹配。 */
const adminWorkflowLaunchRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'workflow/launch/$definitionId',
  beforeLoad: createAdminContextRouteGuard('/workflow/launch/:definitionId'),
  notFoundComponent: NotFoundOrForbidden,
  component: () => <AdminContextRoutePage component="workflow/launchpad/WorkflowLaunchPage" />,
});

const adminWorkflowInstanceRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'workflow/instance/$id',
  beforeLoad: createAdminContextRouteGuard('/workflow/instance/:id'),
  notFoundComponent: NotFoundOrForbidden,
  component: () => <AdminContextRoutePage component="workflow/instances/WorkflowInstancePage" />,
});

const adminDashboardDesignRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'report/dashboards/$id/design',
  beforeLoad: createAdminContextRouteGuard('/report/dashboards/:id/design'),
  notFoundComponent: NotFoundOrForbidden,
  component: () => <AdminContextRoutePage component="report/designer/DashboardDesignerPage" />,
});

const adminDashboardViewRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'report/dashboards/$id/view',
  beforeLoad: createAdminContextRouteGuard('/report/dashboards/:id/view'),
  notFoundComponent: NotFoundOrForbidden,
  component: () => <AdminContextRoutePage component="report/DashboardViewPage" />,
});

const adminPrintDesignRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'report/print/$id/design',
  beforeLoad: createAdminContextRouteGuard('/report/print/:id/design'),
  notFoundComponent: NotFoundOrForbidden,
  component: () => <AdminContextRoutePage component="report/designer/PrintDesignerPage" />,
});

const adminFillEntryRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'report/fill/$code',
  beforeLoad: createAdminContextRouteGuard('/report/fill/:code'),
  notFoundComponent: NotFoundOrForbidden,
  component: () => <AdminContextRoutePage component="report/FillEntryPage" />,
});

const adminOAuth2AppDetailRoute = createRoute({
  getParentRoute: () => adminShellRoute,
  path: 'system/oauth2-apps/$id',
  beforeLoad: createAdminContextRouteGuard('/system/oauth2-apps/:id'),
  notFoundComponent: NotFoundOrForbidden,
  component: () => <AdminContextRoutePage component="open-platform/apps/OAuth2AppDetailPage" />,
});

const adminContextRoutes = [
  adminWorkflowLaunchRoute,
  adminWorkflowInstanceRoute,
  adminDashboardDesignRoute,
  adminDashboardViewRoute,
  adminPrintDesignRoute,
  adminFillEntryRoute,
  adminOAuth2AppDetailRoute,
];

/** 服务端菜单驱动的动态页面、外链内嵌菜单与登录后可见的开放平台隐藏入口由后台壳层内的分发器承载。 */
const adminDynamicRoute = createRoute({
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
  oauth2LogoutRoute,
  samlAuthorizeRoute,
  samlLogoutRoute,
  paymentLinkRoute,
  publicReportRoute,
  publicAiChatRoute,
  publicDriveRoute,
  protectedLayoutRoute.addChildren([
    adminShellRoute.addChildren([
      adminIndexRoute,
      adminProfileRoute,
      adminAnnouncementsRoute,
      adminInboxRoute,
      adminSearchRoute,
      adminForbiddenRoute,
      adminUsersRedirectRoute,
      ...adminContextRoutes,
      adminDynamicRoute,
    ]),
  ]),
]);

export const appRouter = createRouter({
  routeTree,
  history: getAppHistory(),
  basepath: getAppBasepath(),
  context: {
    auth: null,
    queryClient,
  },
  parseSearch: parseFlatSearch,
  stringifySearch: stringifyFlatSearch,
  scrollRestoration: false,
  defaultPendingComponent: PageLoading,
  defaultErrorComponent: RouteErrorFallback,
  defaultNotFoundComponent: RouteNotFoundFallback,
});
registerTelemetryRouter(appRouter);

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof appRouter;
  }
}
