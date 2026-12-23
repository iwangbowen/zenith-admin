import { Suspense, lazy, useCallback, useMemo, useState } from 'react';
import { HotkeysProvider } from '@tanstack/react-hotkeys';

import { useAuth } from '@/hooks/useAuth';
import FullPageRetry from '@/components/FullPageRetry';
import PageLoading from '@/components/PageLoading';
import { adminShellRoutes } from '@/lib/shell-prefetch';
import { usePreferences } from '@/hooks/usePreferences';
import { appHotkeys } from '@/lib/app-hotkeys';
import { customHotkeysToStored, storedToCustomHotkeys } from '@/lib/custom-hotkeys';
import { useCurrentUserMenuTree } from '@/hooks/queries/menus';
import type { Menu } from '@zenith/shared/identity';

export {
  AdminHomeRoute,
  AdminProfileRoute,
  AdminAnnouncementsRoute,
  AdminInboxRoute,
  AdminSearchRoute,
  AdminForbiddenRoute,
} from './admin-fixed-pages';

const HotkeysDevtools =
  import.meta.env.DEV && new URLSearchParams(window.location.search).has('tanstack-devtools')
    ? lazy(() => import('@/components/HotkeysDevtools'))
    : null;

const EMPTY_MENUS: Menu[] = [];

export function AdminRouteShell() {
  const { user, logout } = useAuth();
  const { preferences, customHotkeys: storedCustomHotkeys, setCustomHotkeys } = usePreferences();
  const customHotkeys = useMemo(() => storedToCustomHotkeys(storedCustomHotkeys), [storedCustomHotkeys]);
  const handleCustomHotkeysChange = useCallback(
    (next: Parameters<typeof customHotkeysToStored>[0]) => {
      setCustomHotkeys(customHotkeysToStored(next));
    },
    [setCustomHotkeys],
  );
  const userMenusQuery = useCurrentUserMenuTree();
  const [AdminLayout] = useState(adminShellRoutes.layout.resolve);

  if (!user) {
    return <PageLoading />;
  }

  if (userMenusQuery.isPending) {
    return <PageLoading />;
  }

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

  const menus = userMenusQuery.data ?? EMPTY_MENUS;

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
      <Suspense fallback={<PageLoading />}>
        <AdminLayout user={user} onLogout={logout} menus={menus} />
      </Suspense>
      {HotkeysDevtools && (
        <Suspense fallback={null}>
          <HotkeysDevtools />
        </Suspense>
      )}
    </HotkeysProvider>
  );
}
