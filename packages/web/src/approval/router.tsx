import { Suspense, lazy, useEffect, useSyncExternalStore } from 'react';
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  useNavigate,
  useParams,
  useSearch,
  useRouter,
  useRouterState,
  createHashHistory,
} from '@tanstack/react-router';
import { Spin } from '@douyinfe/semi-ui';
import { MaintenanceBoundary } from '@/components/MaintenanceBoundary';
import { RouterDevtoolsHost } from '@/components/RouterDevtools';
import { parseFlatSearch, stringifyFlatSearch } from '@/lib/router-core';
import { registerTelemetryRouter } from '@/lib/telemetry';
import { RouteErrorFallback } from '@/router/route-fallbacks';
import { approvalQueryClient } from './lib/query-client';
import {
  approvalSessionScope,
  getApprovalAuthSnapshot,
  subscribeApprovalSession,
  type ApprovalAuthSnapshot,
} from './lib/session';
import { resolveApprovalGuardRedirect } from './lib/route-guard';
import { approvalMeQueryOptions } from './lib/approval-me';
import { ApprovalPreferencesBoundary } from './components/ApprovalPreferencesBoundary';

export function validateApprovalLoginSearch(search: Record<string, unknown>) {
  return {
    returnTo: typeof search.returnTo === 'string' ? search.returnTo : undefined,
  };
}

const loadSessionBoundary = () => import('./components/ApprovalSessionBoundary');
const ApprovalSessionBoundary = lazy(loadSessionBoundary);

const loadLoginPage = () => import('./pages/LoginPage');
const loadTaskList = () => import('./pages/TaskListPage');
const loadTaskDetail = () => import('./pages/TaskDetailPage');
const loadLaunchList = () => import('./pages/LaunchListPage');
const loadLaunchForm = () => import('./pages/LaunchFormPage');
const loadStatistics = () => import('./pages/StatisticsPage');
const LoginPage = lazy(loadLoginPage);
const TaskListPage = lazy(loadTaskList);
const TaskDetailPage = lazy(loadTaskDetail);
const LaunchListPage = lazy(loadLaunchList);
const LaunchFormPage = lazy(loadLaunchForm);
const StatisticsPage = lazy(loadStatistics);

function warmApprovalRoute(path: string): void {
  const load = path.startsWith('/detail/')
    ? loadTaskDetail
    : path.startsWith('/draft/') || path.startsWith('/launch/')
      ? loadLaunchForm
      : path === '/launch'
        ? loadLaunchList
        : path === '/statistics'
          ? loadStatistics
          : loadTaskList;
  void load().catch(() => {});
}

function ApprovalPendingFallback() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 120 }}>
      <Spin size="large" />
    </div>
  );
}

export interface ApprovalRouterContext {
  getAuth: () => ApprovalAuthSnapshot;
}

function ApprovalRoutePrefetch() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const scope = useSyncExternalStore(subscribeApprovalSession, approvalSessionScope);
  useEffect(() => {
    if (pathname === '/login' || !getApprovalAuthSnapshot().authenticated) return;
    void approvalQueryClient.prefetchQuery(approvalMeQueryOptions());
    warmApprovalRoute(pathname);
  }, [pathname, scope]);
  return null;
}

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
        <Suspense fallback={<ApprovalPendingFallback />}>
          <Outlet />
        </Suspense>
      </MaintenanceBoundary>
      <RouterDevtoolsHost />
    </>
  );
}

function ApprovalLoginRouteComponent() {
  const search = useSearch<ApprovalRouter, typeof approvalLoginRoute.id>({ from: approvalLoginRoute.id });
  return <LoginPage returnTo={search.returnTo} />;
}

function ApprovalTaskDetailRouteComponent() {
  const params = useParams<ApprovalRouter, typeof approvalTaskDetailRoute.id>({ from: approvalTaskDetailRoute.id });
  return <TaskDetailPage instanceId={params.instanceId} />;
}

function ApprovalTaskDetailWithTaskRouteComponent() {
  const params = useParams<ApprovalRouter, typeof approvalTaskDetailWithTaskRoute.id>({
    from: approvalTaskDetailWithTaskRoute.id,
  });
  return <TaskDetailPage instanceId={params.instanceId} taskId={params.taskId} />;
}

function ApprovalLaunchFormRouteComponent() {
  const params = useParams<ApprovalRouter, typeof approvalLaunchFormRoute.id>({ from: approvalLaunchFormRoute.id });
  return <LaunchFormPage definitionId={params.definitionId} />;
}

function ApprovalDraftRouteComponent() {
  const params = useParams<ApprovalRouter, typeof approvalDraftRoute.id>({ from: approvalDraftRoute.id });
  return <LaunchFormPage instanceId={params.instanceId} />;
}

const rootRoute = createRootRouteWithContext<ApprovalRouterContext>()({ component: ApprovalRootRoute });

export const approvalLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: validateApprovalLoginSearch,
  component: ApprovalLoginRouteComponent,
});

export const approvalProtectedLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'approval-protected-layout',
  beforeLoad: ({ context, location }) => {
    const href = resolveApprovalGuardRedirect(context.getAuth(), location);
    if (href) throw redirect({ href, replace: true });
  },
  component: RequireAuthLayout,
});

export const approvalTaskListRoute = createRoute({
  getParentRoute: () => approvalProtectedLayoutRoute,
  path: '/',
  component: TaskListPage,
});

export const approvalTaskDetailRoute = createRoute({
  getParentRoute: () => approvalProtectedLayoutRoute,
  path: 'detail/$instanceId',
  component: ApprovalTaskDetailRouteComponent,
});

export const approvalTaskDetailWithTaskRoute = createRoute({
  getParentRoute: () => approvalProtectedLayoutRoute,
  path: 'detail/$instanceId/$taskId',
  component: ApprovalTaskDetailWithTaskRouteComponent,
});

export const approvalLaunchListRoute = createRoute({
  getParentRoute: () => approvalProtectedLayoutRoute,
  path: 'launch',
  component: LaunchListPage,
});

export const approvalLaunchFormRoute = createRoute({
  getParentRoute: () => approvalProtectedLayoutRoute,
  path: 'launch/$definitionId',
  component: ApprovalLaunchFormRouteComponent,
});

export const approvalDraftRoute = createRoute({
  getParentRoute: () => approvalProtectedLayoutRoute,
  path: 'draft/$instanceId',
  component: ApprovalDraftRouteComponent,
});

export const approvalStatisticsRoute = createRoute({
  getParentRoute: () => approvalProtectedLayoutRoute,
  path: 'statistics',
  component: StatisticsPage,
});

const catchAllRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  beforeLoad: () => {
    throw redirect({ href: '/', replace: true });
  },
});

const routeTree = rootRoute.addChildren([
  approvalLoginRoute,
  approvalProtectedLayoutRoute.addChildren([
    approvalTaskListRoute,
    approvalTaskDetailRoute,
    approvalTaskDetailWithTaskRoute,
    approvalLaunchListRoute,
    approvalLaunchFormRoute,
    approvalDraftRoute,
    approvalStatisticsRoute,
  ]),
  catchAllRoute,
]);

export const approvalRouter = createRouter({
  routeTree,
  history: createHashHistory(),
  context: { getAuth: getApprovalAuthSnapshot },
  parseSearch: parseFlatSearch,
  stringifySearch: stringifyFlatSearch,
  scrollRestoration: true,
  defaultPendingComponent: ApprovalPendingFallback,
  defaultErrorComponent: RouteErrorFallback,
});
registerTelemetryRouter(approvalRouter);

export type ApprovalRouter = typeof approvalRouter;

export const approvalHref = {
  login: '/login',
  list: '/',
  launchList: '/launch',
  launchForm: (definitionId: string | number) => `/launch/${definitionId}`,
  detail: (instanceId: string | number, taskId?: string | number) =>
    taskId == null ? `/detail/${instanceId}` : `/detail/${instanceId}/${taskId}`,
  draft: (instanceId: string | number) => `/draft/${instanceId}`,
  statistics: '/statistics',
} as const;

export function useApprovalNavigate() {
  return useNavigate<ApprovalRouter>();
}

export function useApprovalRouterInstance() {
  return useRouter<ApprovalRouter>();
}
