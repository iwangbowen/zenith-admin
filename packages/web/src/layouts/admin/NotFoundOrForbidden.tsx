import { lazy } from 'react';
import { useRawRouterLocation } from '@/lib/router-url-state';
import { useMenuPaths } from '@/hooks/queries/menus';
import { isKnownMenuRoute } from '@/lib/menu-routes';
import PageLoading from '@/components/PageLoading';
import FullPageRetry from '@/components/FullPageRetry';

const NotFoundPage = lazy(() => import('@/pages/not-found/NotFoundPage'));
const ForbiddenPage = lazy(() => import('@/pages/forbidden/ForbiddenPage'));

export default function NotFoundOrForbidden() {
  const rawLocation = useRawRouterLocation();
  const allPathsQuery = useMenuPaths();
  if (allPathsQuery.isPending) return <PageLoading />;
  if (allPathsQuery.isError) {
    return (
      <FullPageRetry
        title="页面目录加载失败"
        description="刷新目录后可重新判断此地址的访问状态。"
        error={allPathsQuery.error}
        retrying={allPathsQuery.isFetching}
        onRetry={() => void allPathsQuery.refetch()}
      />
    );
  }
  return isKnownMenuRoute(rawLocation.pathname, allPathsQuery.data) ? <ForbiddenPage /> : <NotFoundPage />;
}
