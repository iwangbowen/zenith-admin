import { createRootRoute, createRoute, Outlet } from '@tanstack/react-router';
import { createAppRouter, Navigate, useLocation } from '@/lib/router';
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

function RootRoute() {
  return <Outlet />;
}

function RedirectToLogin() {
  const location = useLocation();
  const from = location.pathname + location.search;
  const loginUrl = from && from !== '/' ? `/login?redirect=${encodeURIComponent(from)}` : '/login';
  return <Navigate to={loginUrl} replace />;
}

const rootRoute = createRootRoute({
  component: RootRoute,
  notFoundComponent: RedirectToLogin,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: RedirectToLogin,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginFormRoute,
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

const catchAllRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  component: RedirectToLogin,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  resetPasswordRoute,
  oauthCallbackRoute,
  enterpriseCallbackRoute,
  oauth2AuthorizeRoute,
  paymentLinkRoute,
  publicReportRoute,
  publicAiChatRoute,
  publicDriveRoute,
  catchAllRoute,
]);

export const publicRouter = createAppRouter(routeTree);
