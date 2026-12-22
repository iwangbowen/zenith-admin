import { Suspense, lazy } from 'react';
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useRouter,
} from '@tanstack/react-router';
import { queryClient } from '@/lib/query';
import {
  getAppBasepath,
  getAppHistory,
  parseFlatSearch,
  stringifyFlatSearch,
} from '@/lib/router-core';
import type { AppRouterContext } from './app-shell-context';
import { RouteErrorFallback, RouteNotFoundFallback, RoutePendingFallback } from './route-fallbacks';
import {
  validateAdminSearchSearch,
  validateEnterpriseCallbackSearch,
  validateOAuth2AuthorizeSearch,
  validateOAuthCallbackSearch,
  validatePaymentLinkSearch,
  validateResetPasswordSearch,
} from './search-params';
import {
  EnterpriseCallbackRoute,
  LoginFormRoute,
  OAuth2AuthorizeRoute,
  OAuthCallbackRoute,
  PaymentLinkRoute,
  PublicAiChatRoute,
  PublicDriveRoute,
  PublicReportRoute,
  ResetPasswordRoute,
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

const RouterDevtools = import.meta.env.DEV
  && new URLSearchParams(window.location.search).has('tanstack-devtools')
  ? lazy(async () => {
      const module = await import('@tanstack/react-router-devtools');
      return { default: module.TanStackRouterDevtools };
    })
  : null;

function RootRoute() {
  const router = useRouter();
  return (
    <>
      <Outlet />
      {RouterDevtools && (
        <Suspense fallback={null}>
          <RouterDevtools router={router} position="bottom-right" initialIsOpen={false} />
        </Suspense>
      )}
    </>
  );
}

interface LoginSearch {
  redirect?: string;
  add_account?: string;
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
    if (context.auth?.user && search.add_account !== '1') {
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

/** 服务端菜单驱动的动态页面、隐藏深链与嵌外链菜单由后台壳层内的分发器承载。 */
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
  defaultPreload: 'intent',
  scrollRestoration: false,
  defaultPendingComponent: RoutePendingFallback,
  defaultErrorComponent: RouteErrorFallback,
  defaultNotFoundComponent: RouteNotFoundFallback,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof appRouter;
  }
}
