import { MaintenanceBoundary } from '@/components/MaintenanceBoundary';
import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react';
import { RouterProvider, createRootRoute, createRoute, Outlet, redirect } from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { Spin } from '@douyinfe/semi-ui';
import { TOKEN_KEY } from '@zenith/shared/core';
import { approvalQueryClient } from './lib/query-client';
import { ApprovalPreferencesBoundary } from './components/ApprovalPreferencesBoundary';
import { approvalSessionScope, subscribeApprovalSession } from './lib/session';
import { approvalMeQueryOptions } from './lib/approval-me';
import { Navigate, createAppRouter, useLocation } from '@/lib/router';

const loadSessionBoundary = () => import('./components/ApprovalSessionBoundary');
const ApprovalSessionBoundary = lazy(loadSessionBoundary);

const LoginPage = lazy(() => import('./pages/LoginPage'));
const loadTaskList = () => import('./pages/TaskListPage');
const loadTaskDetail = () => import('./pages/TaskDetailPage');
const loadLaunchList = () => import('./pages/LaunchListPage');
const loadLaunchForm = () => import('./pages/LaunchFormPage');
const loadStatistics = () => import('./pages/StatisticsPage');
const TaskListPage = lazy(loadTaskList);
const TaskDetailPage = lazy(loadTaskDetail);
const LaunchListPage = lazy(loadLaunchList);
const LaunchFormPage = lazy(loadLaunchForm);
const StatisticsPage = lazy(loadStatistics);

function warmApprovalRoute(path: string): void {
  const load = path.startsWith('/detail/') ? loadTaskDetail
    : path.startsWith('/draft/') || path.startsWith('/launch/') ? loadLaunchForm
    : path === '/launch' ? loadLaunchList
    : path === '/statistics' ? loadStatistics : loadTaskList;
  void load().catch(() => {});
}

function ApprovalRoutePrefetch() {
  const { pathname } = useLocation();
  const scope = useSyncExternalStore(subscribeApprovalSession, approvalSessionScope);
  useEffect(() => {
    if (pathname === '/login' || !localStorage.getItem(TOKEN_KEY)) return;
    void approvalQueryClient.prefetchQuery(approvalMeQueryOptions());
    warmApprovalRoute(pathname);
  }, [pathname, scope]);
  return null;
}

const routeFallback = (
  <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}>
    <Spin size="large" />
  </div>
);

function RequireAuthLayout() {
  const scope = useSyncExternalStore(subscribeApprovalSession, approvalSessionScope);
  return (
    <ApprovalSessionBoundary key={scope}>
      <ApprovalPreferencesBoundary>
        <Outlet />
      </ApprovalPreferencesBoundary>
    </ApprovalSessionBoundary>
  );
}

function ApprovalRootRoute() {
  return (
    <>
      <ApprovalRoutePrefetch />
      <MaintenanceBoundary>
        <Suspense fallback={routeFallback}>
          <Outlet />
        </Suspense>
      </MaintenanceBoundary>
    </>
  );
}

function ApprovalNotFoundRedirect() {
  return <Navigate to="/" replace />;
}

const rootRoute = createRootRoute({ component: ApprovalRootRoute });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (search: Record<string, unknown>) => ({
    returnTo: typeof search.returnTo === 'string' ? search.returnTo : undefined,
  }),
  component: LoginPage,
});

const protectedLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'approval-protected-layout',
  beforeLoad: ({ location }) => {
    if (!localStorage.getItem(TOKEN_KEY)) {
      const hash = location.hash ? `#${location.hash}` : '';
      const returnTo = encodeURIComponent(location.pathname + location.searchStr + hash);
      throw redirect({
        href: `/login?returnTo=${returnTo}`,
        replace: true,
      });
    }
  },
  component: RequireAuthLayout,
});

const taskListRoute = createRoute({ getParentRoute: () => protectedLayoutRoute, path: '/', component: TaskListPage });
const taskDetailRoute = createRoute({ getParentRoute: () => protectedLayoutRoute, path: 'detail/$instanceId', component: TaskDetailPage });
const taskDetailWithTaskRoute = createRoute({ getParentRoute: () => protectedLayoutRoute, path: 'detail/$instanceId/$taskId', component: TaskDetailPage });
const launchListRoute = createRoute({ getParentRoute: () => protectedLayoutRoute, path: 'launch', component: LaunchListPage });
const launchFormRoute = createRoute({ getParentRoute: () => protectedLayoutRoute, path: 'launch/$definitionId', component: LaunchFormPage });
const draftRoute = createRoute({ getParentRoute: () => protectedLayoutRoute, path: 'draft/$instanceId', component: LaunchFormPage });
const statisticsRoute = createRoute({ getParentRoute: () => protectedLayoutRoute, path: 'statistics', component: StatisticsPage });

const catchAllRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  component: ApprovalNotFoundRedirect,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  protectedLayoutRoute.addChildren([
    taskListRoute,
    taskDetailRoute,
    taskDetailWithTaskRoute,
    launchListRoute,
    launchFormRoute,
    draftRoute,
    statisticsRoute,
  ]),
  catchAllRoute,
]);

const approvalRouter = createAppRouter(routeTree, { hash: true, scrollRestoration: true });

export default function ApprovalApp() {
  return (
    <QueryClientProvider client={approvalQueryClient}>
      <RouterProvider router={approvalRouter} />
    </QueryClientProvider>
  );
}
