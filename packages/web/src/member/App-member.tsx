import { MaintenanceBoundary } from '@/components/MaintenanceBoundary';
import React, { Suspense } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createRootRoute, createRoute, Outlet, redirect } from '@tanstack/react-router';
import { Spin } from '@douyinfe/semi-ui';
import { MEMBER_TOKEN_KEY } from '@zenith/shared/core';
import { MemberAuthProvider, useMemberAuth } from './hooks/useMemberAuth';
import { memberQueryClient } from './lib/member-query';
import PublicLayout from './layouts/PublicLayout';
import MemberLayout from './layouts/MemberLayout';
import { MemberAnalyticsBridge } from './components/MemberAnalyticsBridge';
import { AnalyticsConsentBanner } from './components/AnalyticsConsentBanner';
import { memberAuthSearch } from './utils/member-auth-return';
import { Navigate, createAppRouter, useLocation } from '@/lib/router';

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

const routeFallback = (
  <div className="m-loading-wrap">
    <Spin size="large" />
  </div>
);

function RequireMemberLayout() {
  const { member, loading } = useMemberAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="m-loading-wrap">
        <Spin size="large" />
      </div>
    );
  }
  if (!member) {
    return <Navigate to={`/login${memberAuthSearch(location.pathname + location.search + location.hash)}`} replace />;
  }
  return <MemberLayout />;
}

function MemberRootRoute() {
  const location = useLocation();
  return (
    <>
      <MemberAnalyticsBridge />
      <Suspense fallback={routeFallback}>
        <Outlet />
      </Suspense>
      {location.pathname !== '/profile' ? <AnalyticsConsentBanner /> : null}
    </>
  );
}

function CatchAllRedirect() {
  const { member } = useMemberAuth();
  return <Navigate to={member ? '/home' : '/'} replace />;
}

const rootRoute = createRootRoute({ component: MemberRootRoute });

const publicLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'member-public-layout',
  component: PublicLayout,
});

const landingRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: '/', component: LandingPage });
const loginRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'login', component: LandingPage });
const registerRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'register', component: LandingPage });
const featuresRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'features', component: FeaturesPage });
const levelsRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'levels', component: LevelsPage });
const promotionsRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'promotions', component: PromotionsPage });
const promotionDetailRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'promotions/$id', component: PromotionDetailPage });
const aboutRoute = createRoute({ getParentRoute: () => publicLayoutRoute, path: 'about', component: AboutPage });

const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: ForgotPasswordPage,
});

const memberLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'member-protected-layout',
  beforeLoad: ({ location }) => {
    if (!localStorage.getItem(MEMBER_TOKEN_KEY)) {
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
const paymentOrdersRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'payment-orders', component: PaymentOrdersPage });
const notificationsRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'messages', component: NotificationsPage });
const inviteRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'invite', component: InvitePage });
const contributionsRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'contributions', component: ContributionsPage });
const contributionEditRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'contributions/edit', component: ContributionEditPage });
const favoritesRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'favorites', component: FavoritesPage });
const subscriptionsRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'subscriptions', component: SubscriptionsPage });
const myCommentsRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'my-comments', component: MyCommentsPage });
const viewHistoryRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'view-history', component: ViewHistoryPage });
const profileRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'profile', component: ProfilePage });
const editProfileRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'profile/edit', component: EditProfilePage });
const changePasswordRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'profile/password', component: ChangePasswordPage });
const loginHistoryRoute = createRoute({ getParentRoute: () => memberLayoutRoute, path: 'login-history', component: LoginHistoryPage });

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

const memberRouter = createAppRouter(routeTree, { hash: true, scrollRestoration: true });

export default function MemberApp() {
  return (
    <QueryClientProvider client={memberQueryClient}>
      <MaintenanceBoundary>
        <MemberAuthProvider>
          <RouterProvider router={memberRouter} />
        </MemberAuthProvider>
      </MaintenanceBoundary>
    </QueryClientProvider>
  );
}
