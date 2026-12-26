import React, { Suspense, useCallback, useEffect } from 'react';
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  createHashHistory,
  redirect,
  useParams,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';
import { Spin } from '@douyinfe/semi-ui';
import { parseFlatSearch, stringifyFlatSearch } from '@/lib/router-core';
import { RouteErrorFallback } from '@/router/route-fallbacks';
import { getMemberAuthSnapshot, useMemberAuth, type MemberAuthState } from './hooks/useMemberAuth';
import { registerTelemetryRouter } from '@/lib/telemetry';
import PublicLayout from './layouts/PublicLayout';
import MemberLayout from './layouts/MemberLayout';
import { MemberAnalyticsBridge } from './components/MemberAnalyticsBridge';
import { AnalyticsConsentBanner } from './components/AnalyticsConsentBanner';
import { RouterDevtoolsHost } from '@/components/RouterDevtools';
import { memberAuthSearch } from './utils/member-auth-return';

// 路由级懒加载：首页不携带会员中心各页，按需加载每个大页面。
const LandingPage = React.lazy(() => import('./pages/landing/LandingPage'));
const FeaturesPage = React.lazy(() => import('./pages/features/FeaturesPage'));
const LevelsPage = React.lazy(() => import('./pages/levels/LevelsPage'));
const PromotionsPage = React.lazy(() => import('./pages/promotions/PromotionsPage'));
const PromotionDetailPage = React.lazy(() => import('./pages/promotions/PromotionDetailPage'));
const AboutPage = React.lazy(() => import('./pages/about/AboutPage'));
const ForgotPasswordPage = React.lazy(() => import('./pages/auth/ForgotPasswordPage'));
const HomePage = React.lazy(() => import('./pages/home/HomePage'));
const PointsPage = React.lazy(() => import('./pages/points/PointsPage'));
const WalletPage = React.lazy(() => import('./pages/wallet/WalletPage'));
const CouponsPage = React.lazy(() => import('./pages/coupons/CouponsPage'));
const CheckinPage = React.lazy(() => import('./pages/checkin/CheckinPage'));
const LevelPage = React.lazy(() => import('./pages/level/LevelPage'));
const ProfilePage = React.lazy(() => import('./pages/profile/ProfilePage'));
const EditProfilePage = React.lazy(() => import('./pages/profile/EditProfilePage'));
const ChangePasswordPage = React.lazy(() => import('./pages/profile/ChangePasswordPage'));
const LoginHistoryPage = React.lazy(() => import('./pages/login-history/LoginHistoryPage'));
const NotificationsPage = React.lazy(() => import('./pages/notifications/NotificationsPage'));
const InvitePage = React.lazy(() => import('./pages/invite/InvitePage'));
const RenewalPage = React.lazy(() => import('./pages/renewal/RenewalPage'));
const PaymentOrdersPage = React.lazy(() => import('./pages/orders/PaymentOrdersPage'));
const ContributionsPage = React.lazy(() => import('./pages/contributions/ContributionsPage'));
const ContributionEditPage = React.lazy(() => import('./pages/contributions/ContributionEditPage'));
const FavoritesPage = React.lazy(() => import('./pages/favorites/FavoritesPage'));
const ViewHistoryPage = React.lazy(() => import('./pages/history/ViewHistoryPage'));
const MyCommentsPage = React.lazy(() => import('./pages/comments/MyCommentsPage'));
const SubscriptionsPage = React.lazy(() => import('./pages/subscriptions/SubscriptionsPage'));

export function MemberRouteFallback() {
  return (
    <div className="m-loading-wrap">
      <Spin size="large" />
    </div>
  );
}

function RequireMemberLayout() {
  const { member, loading } = useMemberAuth();
  if (loading || !member) return <MemberRouteFallback />;
  return <MemberLayout />;
}

function MemberRootRoute() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return (
    <>
      <MemberAnalyticsBridge />
      <Suspense fallback={<MemberRouteFallback />}>
        <Outlet />
      </Suspense>
      {pathname !== '/profile' ? <AnalyticsConsentBanner /> : null}
      <RouterDevtoolsHost />
    </>
  );
}

function CatchAllRedirect() {
  const { member } = useMemberAuth();
  const router = useMemberRouterInstance();
  const target = member ? '/home' : '/';
  useEffect(() => {
    void router.navigate({ href: target, replace: true }).catch(() => {});
  }, [router, target]);
  return <MemberRouteFallback />;
}

function PromotionDetailRouteComponent() {
  const params = useParams<MemberRouter, typeof promotionDetailRoute.id>({ from: promotionDetailRoute.id });
  return <PromotionDetailPage id={params.id} />;
}

export interface MemberRouterContext {
  getMemberAuth: () => MemberAuthState;
}

const rootRoute = createRootRouteWithContext<MemberRouterContext>()({ component: MemberRootRoute });

const publicLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'member-public-layout',
  component: PublicLayout,
});

const landingRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: '/', component: LandingPage });
const loginRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'login', component: LandingPage });
const registerRoute = createRoute({
  getParentRoute: () => publicLayoutRoute,
  path: 'register',
  component: LandingPage,
});
const featuresRoute = createRoute({
  getParentRoute: () => publicLayoutRoute,
  path: 'features',
  component: FeaturesPage,
});
const levelsRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'levels', component: LevelsPage });
const promotionsRoute = createRoute({
  getParentRoute: () => publicLayoutRoute,
  path: 'promotions',
  component: PromotionsPage,
});
const promotionDetailRoute = createRoute({
  getParentRoute: () => publicLayoutRoute,
  path: 'promotions/$id',
  component: PromotionDetailRouteComponent,
});
const aboutRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'about', component: AboutPage });

const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: ForgotPasswordPage,
});

const memberLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'member-protected-layout',
  beforeLoad: ({ context, location }) => {
    const auth = context.getMemberAuth();
    if (auth.loading) return;
    if (!auth.member) {
      const hash = location.hash ? `#${location.hash}` : '';
      const target = location.pathname + location.searchStr + hash;
      throw redirect({
        href: `/login${memberAuthSearch(target)}`,
        replace: true,
      });
    }
  },
  component: RequireMemberLayout,
});

const homeRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'home', component: HomePage });
const pointsRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'points', component: PointsPage });
const walletRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'wallet', component: WalletPage });
const couponsRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'coupons', component: CouponsPage });
const checkinRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'checkin', component: CheckinPage });
const levelRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'level', component: LevelPage });
const renewalRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'renewal', component: RenewalPage });
const paymentOrdersRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'payment-orders',
  component: PaymentOrdersPage,
});
const notificationsRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'messages',
  component: NotificationsPage,
});
const inviteRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'invite', component: InvitePage });
const contributionsRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'contributions',
  component: ContributionsPage,
});
const contributionEditRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'contributions/edit',
  component: ContributionEditPage,
});
const favoritesRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'favorites',
  component: FavoritesPage,
});
const subscriptionsRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'subscriptions',
  component: SubscriptionsPage,
});
const myCommentsRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'my-comments',
  component: MyCommentsPage,
});
const viewHistoryRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'view-history',
  component: ViewHistoryPage,
});
const profileRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'profile', component: ProfilePage });
const editProfileRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'profile/edit',
  component: EditProfilePage,
});
const changePasswordRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'profile/password',
  component: ChangePasswordPage,
});
const loginHistoryRoute = createRoute({
  getParentRoute: () => memberLayoutRoute,
  path: 'login-history',
  component: LoginHistoryPage,
});

const catchAllRoute = createRoute({ getParentRoute: () => rootRoute, path: '$', component: CatchAllRedirect });

const routeTree = rootRoute.addChildren([
  publicLayoutRoute.addChildren([
    landingRoute,
    loginRoute,
    registerRoute,
    featuresRoute,
    levelsRoute,
    promotionsRoute,
    promotionDetailRoute,
    aboutRoute,
  ]),
  forgotPasswordRoute,
  memberLayoutRoute.addChildren([
    homeRoute,
    pointsRoute,
    walletRoute,
    couponsRoute,
    checkinRoute,
    levelRoute,
    renewalRoute,
    paymentOrdersRoute,
    notificationsRoute,
    inviteRoute,
    contributionsRoute,
    contributionEditRoute,
    favoritesRoute,
    subscriptionsRoute,
    myCommentsRoute,
    viewHistoryRoute,
    profileRoute,
    editProfileRoute,
    changePasswordRoute,
    loginHistoryRoute,
  ]),
  catchAllRoute,
]);

export const memberRouter = createRouter({
  routeTree,
  history: createHashHistory(),
  context: { getMemberAuth: getMemberAuthSnapshot },
  parseSearch: parseFlatSearch,
  stringifySearch: stringifyFlatSearch,
  scrollRestoration: true,
  defaultPendingComponent: MemberRouteFallback,
  defaultErrorComponent: RouteErrorFallback,
});
registerTelemetryRouter(memberRouter);

export type MemberRouter = typeof memberRouter;

export function useMemberRouterInstance() {
  return useRouter<MemberRouter>();
}

export function useMemberNavigate() {
  const router = useMemberRouterInstance();
  return useCallback(
    (to: string, options?: { replace?: boolean }) => {
      void router.navigate({ href: to, replace: options?.replace }).catch(() => {});
    },
    [router],
  );
}
