import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { AdminLocation, AdminNavigate } from './navigation';
import { useTabsStore, type TabItem } from '@/hooks/useTabsStore';
import { useFavoriteMenus } from '@/hooks/useFavoriteMenus';
import { useEventCallback } from '@/hooks/useEventCallback';
import { copyText } from '@/utils/clipboard';
import type { Menu } from '@zenith/shared/identity';
import type { UserPreferences } from '@/hooks/usePreferences';
import { navigateWithDirection } from '../route-transition-types';
import { findBreadcrumbs } from './utils';
import type { TabBarItemActions } from './TabBarItem';
import type { RecentlyClosedTab } from '../TabSwitcher';
import { buildLocationHref } from '@/lib/router-core';

type TabsStore = ReturnType<typeof useTabsStore>;
type FavoriteToggle = ReturnType<typeof useFavoriteMenus>['toggle'];

function readTabLocations(key: string): Map<string, string> {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(key) ?? '{}');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return new Map();
    return new Map(
      Object.entries(data).filter(
        ([path, href]) =>
          path.startsWith('/') &&
          !path.startsWith('//') &&
          !path.includes('\\') &&
          typeof href === 'string' &&
          href.split(/[?#]/, 1)[0] === path,
      ),
    );
  } catch {
    return new Map();
  }
}

/**
 * 页签拖拽 / 进出场动画 / 最近关闭 / 刷新版本与全部页签操作、tabActions
 * （自 AdminLayout 原样搬移；状态与处理器定义顺序保持不变）。
 */
export function useTabInteractions({
  tabs,
  activeKey,
  setActiveKey,
  removeTab,
  closeOthers,
  closeLeft,
  closeRight,
  closeAll,
  reorderTabs,
  pinTab,
  unpinTab,
  navigate,
  location,
  tabSessionKey,
  preferences,
  menuTree,
  toggleFavorite,
  setIsContentFullscreen,
}: Readonly<{
  tabs: TabsStore['tabs'];
  activeKey: TabsStore['activeKey'];
  setActiveKey: TabsStore['setActiveKey'];
  removeTab: TabsStore['removeTab'];
  closeOthers: TabsStore['closeOthers'];
  closeLeft: TabsStore['closeLeft'];
  closeRight: TabsStore['closeRight'];
  closeAll: TabsStore['closeAll'];
  reorderTabs: TabsStore['reorderTabs'];
  pinTab: TabsStore['pinTab'];
  unpinTab: TabsStore['unpinTab'];
  navigate: AdminNavigate;
  location: AdminLocation;
  tabSessionKey: string;
  preferences: UserPreferences;
  menuTree: Menu[];
  toggleFavorite: FavoriteToggle;
  setIsContentFullscreen: Dispatch<SetStateAction<boolean>>;
}>) {
  const dragSrcKey = useRef<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [exitingTabKeys, setExitingTabKeys] = useState<Set<string>>(new Set());
  const [enteringTabKeys, setEnteringTabKeys] = useState<Set<string>>(new Set());
  // 最近关闭的标签快照（会话内有效，供标签切换器重开；批量关闭不计入）
  const [recentlyClosed, setRecentlyClosed] = useState<RecentlyClosedTab[]>([]);
  const prevTabsLengthRef = useRef(0);

  const [tabRefreshVersion, setTabRefreshVersion] = useState<Record<string, number>>({});

  const locationsKey = `zenith:admin-tab-locations:${tabSessionKey}`;
  const locations = useMemo(() => readTabLocations(locationsKey), [locationsKey]);
  const { pathname, search, hash } = location;
  useLayoutEffect(() => {
    if (!preferences.enableTabs) return;
    const open = new Set(tabs.map((tab) => tab.key));
    for (const path of locations.keys()) {
      if (path !== pathname && !open.has(path)) locations.delete(path);
    }
    locations.set(pathname, buildLocationHref({ pathname, hash }, search));
    try {
      if (preferences.keepTabs ?? true)
        sessionStorage.setItem(locationsKey, JSON.stringify(Object.fromEntries(locations)));
      else sessionStorage.removeItem(locationsKey);
    } catch {
      // 标签仍可在当前页面会话中切换。
    }
  }, [tabs, pathname, search, hash, locations, locationsKey, preferences.enableTabs, preferences.keepTabs]);

  // ─── Tabs 拖拽排序 ──────────────────────────────────────────────────────────
  const handleDragStart = useCallback((key: string) => {
    dragSrcKey.current = key;
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, key: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragSrcKey.current !== key) setDragOverKey(key);
  }, []);

  const handleDrop = useCallback(
    (key: string) => {
      if (dragSrcKey.current && dragSrcKey.current !== key) {
        reorderTabs(dragSrcKey.current, key);
      }
      dragSrcKey.current = null;
      setDragOverKey(null);
    },
    [reorderTabs],
  );

  const handleDragEnd = useCallback(() => {
    dragSrcKey.current = null;
    setDragOverKey(null);
  }, []);

  // Track entering tabs (new tab added since last render)
  useEffect(() => {
    const prev = prevTabsLengthRef.current;
    if (tabs.length > prev && preferences.tabAnimation !== 'none') {
      const newTab = tabs.at(-1);
      if (newTab) {
        setEnteringTabKeys((s) => new Set([...s, newTab.key]));
        setTimeout(() => {
          setEnteringTabKeys((s) => {
            const n = new Set(s);
            n.delete(newTab.key);
            return n;
          });
        }, 420);
      }
    }
    prevTabsLengthRef.current = tabs.length;
    // oxlint-disable-next-line react/exhaustive-deps
  }, [tabs.length]);

  // 页签栏发起的导航：目标页签在当前页签左侧 → 后退方向，「左滑」路由动画反向播放（其余动画不受影响）
  const navigateToTab = useEventCallback((key: string) => {
    const from = tabs.findIndex((t) => t.key === activeKey);
    const to = tabs.findIndex((t) => t.key === key);
    navigateWithDirection(navigate, locations.get(key) ?? key, from >= 0 && to >= 0 && to < from);
  });

  const doRemoveTab = (key: string) => {
    const currentActive = activeKey;
    // 最近关闭快照（会话内有效，供标签切换器重开）：重开走路由导航，标题/图标由路由元数据重新解析
    const closing = tabs.find((t) => t.key === key);
    if (closing?.closable) {
      const snapshot = {
        key: closing.key,
        title: closing.title,
        ...(closing.icon ? { icon: closing.icon } : {}),
        closedAt: Date.now(),
      };
      setRecentlyClosed((prev) => [snapshot, ...prev.filter((t) => t.key !== key)].slice(0, 10));
    }
    removeTab(key);
    if (key === currentActive) {
      const idx = tabs.findIndex((t) => t.key === key);
      const remaining = tabs.filter((t) => t.key !== key);
      if (remaining.length > 0) {
        const nextTab = remaining[Math.min(idx, remaining.length - 1)];
        navigateToTab(nextTab.key);
      } else {
        navigateToTab('/');
      }
    }
  };

  const handleTabChange = useEventCallback((key: string) => {
    setActiveKey(key);
    navigateToTab(key);
  });

  // 重开最近关闭的标签：走路由导航重建（标题/图标由路由元数据重新解析），历史保留
  const handleTabReopen = useEventCallback((key: string) => {
    navigateToTab(key);
  });

  const handleTabClose = useEventCallback((key: string) => {
    if (preferences.tabAnimation === 'none') {
      doRemoveTab(key);
      return;
    }
    setExitingTabKeys((s) => new Set([...s, key]));
    setTimeout(() => {
      setExitingTabKeys((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      });
      doRemoveTab(key);
    }, 280);
  });

  const handleTabRefresh = useEventCallback((key: string) => {
    if (location.pathname !== key) {
      navigateToTab(key);
    }
    // 包进 Transition：刷新导致的页面重建才会触发 <ViewTransition> 过渡（与导航一致）
    startTransition(() => {
      setTabRefreshVersion((prev) => ({
        ...prev,
        [key]: (prev[key] ?? 0) + 1,
      }));
    });
  });

  // ─── 页签操作 ──────────────────────────────────────────────────────────────
  const handleTabDoubleClick = useEventCallback((tab: TabItem) => {
    const action = preferences.tabDoubleClickAction ?? 'refresh';
    if (action === 'refresh') handleTabRefresh(tab.key);
    else if (action === 'close' && tab.closable) handleTabClose(tab.key);
  });

  const handleTabPinToggle = useEventCallback((tab: TabItem) => {
    if (tab.pinned) unpinTab(tab.key);
    else pinTab(tab.key);
  });

  const handleToggleContentFullscreen = useEventCallback(() => {
    setIsContentFullscreen((v) => !v);
  });

  const toggleFavoriteById = useEventCallback((menuId: number) => {
    toggleFavorite(menuId);
  });

  const handleCopyTabName = useEventCallback((tab: TabItem) => {
    void copyText(tab.title);
  });

  const handleCopyTabLink = useEventCallback((tab: TabItem) => {
    void copyText(`${window.location.origin}${tab.key}`);
  });

  const handleCopyTabBreadcrumb = useEventCallback((tab: TabItem) => {
    const crumbs = findBreadcrumbs(menuTree, tab.key);
    const path = crumbs.length > 0 ? crumbs.map((c) => c.title).join(' / ') : tab.title;
    void copyText(path);
  });

  const handleOpenTabInNewWindow = useEventCallback((tab: TabItem) => {
    window.open(tab.key, '_blank');
  });

  const handleCloseOthers = useEventCallback((key: string) => {
    navigateToTab(closeOthers(key));
  });

  const handleCloseLeft = useEventCallback((key: string) => {
    navigateToTab(closeLeft(key));
  });

  const handleCloseRight = useEventCallback((key: string) => {
    navigateToTab(closeRight(key));
  });

  const handleCloseAll = useEventCallback(() => {
    closeAll();
    navigateToTab('/');
  });

  const handleDragLeave = useEventCallback(() => {
    setDragOverKey(null);
  });

  // 操作集合经 useEventCallback 全部稳定化，此 useMemo 因而只计算一次；
  // 这是 memo 化的 TabBarItem 能在 AdminLayout 无关重渲染时整体跳过的前提。
  const tabActions = useMemo<TabBarItemActions>(
    () => ({
      onSelect: handleTabChange,
      onClose: handleTabClose,
      onRefresh: handleTabRefresh,
      onDoubleClick: handleTabDoubleClick,
      onMiddleClick: (tab) => handleTabClose(tab.key),
      onPinToggle: handleTabPinToggle,
      onToggleFullscreen: handleToggleContentFullscreen,
      onToggleFavorite: toggleFavoriteById,
      onCopyName: handleCopyTabName,
      onCopyLink: handleCopyTabLink,
      onCopyBreadcrumb: handleCopyTabBreadcrumb,
      onOpenInNewWindow: handleOpenTabInNewWindow,
      onCloseOthers: handleCloseOthers,
      onCloseLeft: handleCloseLeft,
      onCloseRight: handleCloseRight,
      onCloseAll: handleCloseAll,
      onDragStart: handleDragStart,
      onDragOver: handleDragOver,
      onDrop: handleDrop,
      onDragEnd: handleDragEnd,
      onDragLeave: handleDragLeave,
    }),
    [
      handleTabChange,
      handleTabClose,
      handleTabRefresh,
      handleTabDoubleClick,
      handleTabPinToggle,
      handleToggleContentFullscreen,
      toggleFavoriteById,
      handleCopyTabName,
      handleCopyTabLink,
      handleCopyTabBreadcrumb,
      handleOpenTabInNewWindow,
      handleCloseOthers,
      handleCloseLeft,
      handleCloseRight,
      handleCloseAll,
      handleDragStart,
      handleDragOver,
      handleDrop,
      handleDragEnd,
      handleDragLeave,
    ],
  );
  return {
    dragSrcKey,
    dragOverKey,
    exitingTabKeys,
    enteringTabKeys,
    recentlyClosed,
    tabRefreshVersion,
    handleTabChange,
    handleTabClose,
    handleTabRefresh,
    handleTabReopen,
    tabActions,
  };
}
