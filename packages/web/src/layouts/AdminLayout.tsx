import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Outlet } from '@tanstack/react-router';
import { usePageLocation } from '@/lib/page-route-context';
import { useAdminNavigate } from './admin/navigation';
import RouteSuspense from './RouteSuspense';
import RouteViewTransition from './RouteViewTransition';
import PageLoading from '@/components/PageLoading';
import { isAdminFixedPath } from '@/router/admin-fixed-paths';
import { RouteErrorBoundary } from '@/components/PageErrorBoundary';
import ExportConfigHost from '@/components/ExportConfigHost';
import { BackTop, Divider, Spin, Toast, Tooltip } from '@douyinfe/semi-ui';
import { AppSideSheet } from '@/components/AppSideSheet';
import { ChevronLeft, ChevronRight, Expand, Shrink } from 'lucide-react';
import { scopedStorageKey } from '@/utils/storage';
import MenuSearchInput, { type FlatMenuItem } from '@/components/MenuSearchInput';
import { TopbarClock } from '@/components/TopbarClock';
import type { User, Menu } from '@zenith/shared/identity';
import type { ThemeMode } from '@/hooks/useTheme';
import { usePreferences, type NavLayout, DEFAULT_SIDEBAR_WIDTH } from '@/hooks/usePreferences';
import { getThemeColorVars } from '@/lib/theme-color';
import { useThemeController } from '@/providers/theme-controller';
import { useTabsStore } from '@/hooks/useTabsStore';
import { TabsMetaContext } from '@/hooks/useTabMeta';
import AdminPageHost from './admin/AdminPageHost';
import { useWorkflowRealtime } from '@/hooks/useWorkflowNotifications';
import { useMarkMyInAppMessageRead } from '@/hooks/queries/in-app-messages';
import { useMarkAllInboxMessagesRead } from '@/hooks/queries/inbox';
import { config } from '@/config';
import NProgress from '@/components/NProgress';
import Watermark from '@/components/Watermark';
import { clearEntityRelationNavigation, useEntityRelationNavigationSession } from '@/lib/entity-relation-navigation';
// 重依赖懒加载：快捷聊天（Semi Chat 组件树）、音视频通话、聊天通知、锁屏（lunar 农历 ~300KB）均不进首屏 chunk
const QuickChatButton = lazy(() => import('@/components/QuickChatButton'));
const CallOverlayHost = lazy(() => import('@/webrtc/CallOverlayHost'));
const ChatNotifierHost = lazy(() => import('@/pages/chat/ChatNotifierHost'));
const LockScreen = lazy(() => import('@/components/LockScreen').then((m) => ({ default: m.LockScreen })));
// 公告详情弹窗拖 FileAttachment→FilePreviewModal 依赖链，改为打开时按需加载
const AnnouncementDetailModal = lazy(() => import('@/components/AnnouncementDetailModal'));
// 偏好抽屉正文（ColorPicker / Radio / Select 等仅此处使用）首次打开时才下载
const PreferencesSheetBody = lazy(() => import('./admin/PreferencesSheetBody'));
const FeedbackWidget = lazy(() =>
  import('@/components/FeedbackWidget').then(({ FeedbackWidget }) => ({ default: FeedbackWidget })),
);
const ShortcutsModal = lazy(() =>
  import('./admin/ShortcutsModal').then(({ ShortcutsModal }) => ({ default: ShortcutsModal })),
);
import TaskTray from '@/components/TaskTray';
import { KeywordInput } from '@/components/search-filters';
import { TabSwitcher } from './TabSwitcher';
import { TabBarItem } from './admin/TabBarItem';
import { useLockScreen } from '@/hooks/useLockScreen';
import { useFavoriteMenus } from '@/hooks/useFavoriteMenus';
import { useRecentMenus } from '@/hooks/useRecentMenus';
import { usePageTracker } from '@/hooks/usePageTracker';
import { findNavItemAncestorKeys, updateMessageRead, computeTabClosableFlags } from './admin/utils';
import { useMySettings } from '@/hooks/queries/settings-projections';
import { useFullscreen } from './admin/useFullscreen';
import { usePreferencesPanel } from './admin/usePreferencesPanel';
import { useAutoLock } from './admin/useAutoLock';
import { useTabsBarScroll } from './admin/useTabsBarScroll';
import { useAutoHideHeader } from './admin/useAutoHideHeader';
import { useMaintenanceBanner } from './admin/useMaintenanceBanner';
import { useTenantSwitch } from './admin/useTenantSwitch';
import { useInAppNotifications, useChatUnread } from './admin/useInAppNotifications';
import { useLayoutWs } from './admin/useLayoutWs';
import { useSidebarOpenKeys } from './admin/useSidebarOpenKeys';
import { useLayoutShortcuts } from './admin/useLayoutShortcuts';
import {
  useFlatMenus,
  useBreadcrumbData,
  useNavItems,
  useMenuMaps,
  useAutoTopKey,
  useMixedNavItems,
  useKeepAlivePaths,
} from './admin/useMenuDerived';
import { useNavInteractions } from './admin/useNavInteractions';
import { useScrollMenuIntoView } from './admin/useScrollMenuIntoView';
import { useSidebarTransition } from './admin/useSidebarTransition';
import { useSideTabsTransition } from './admin/useSideTabsTransition';
import { useSectionDarkPopupContainer } from './admin/useSectionDarkPopup';
import { MobileQuickPagesPanel } from './admin/MobileQuickPagesPanel';
import { FavoritesPopover } from './admin/QuickAccessPopovers';
import { TenantSwitcher } from './admin/TenantSwitcher';
import { AnnouncementPopover, MessagePopover } from './admin/NotificationPopovers';
import { ThemeModeDropdown, PagesDropdown, MoreDropdown } from './admin/HeaderDropdowns';
import { UserDropdown } from './admin/UserDropdown';
import { MaintenanceBanner } from './admin/MaintenanceBanner';
import { ImpersonationBanner } from './admin/ImpersonationBanner';
import { useAuth } from '@/hooks/useAuth';
import { MobileHeader, MobileNavSheet } from './admin/MobileNav';
import { TopBar } from './admin/TopBar';
import { DoubleSidebar } from './admin/DoubleSidebar';
import { SidebarNav } from './admin/SidebarNav';
import { HeaderBreadcrumb } from './admin/HeaderBreadcrumb';
import { useSidebarCollapseState } from './admin/useSidebarCollapseState';
import { useAppearanceEffects } from './admin/useAppearanceEffects';
import { useLayoutOverlays } from './admin/useLayoutOverlays';
import { useLockPasswordModal } from './admin/useLockPasswordModal';
import { useTabInteractions } from './admin/useTabInteractions';
const EntityRelationBackButton = lazy(() => import('@/components/entity-relations/EntityRelationBackButton'));
import { ImportPreferencesModal, LockPasswordModal, MessageDetailModal } from './admin/LayoutModals';
import './admin-styles/01-shell.css';
import './admin-styles/02-sidebar.css';
import './admin-styles/03-main-header.css';
import './admin-styles/04-mobile.css';
import './admin-styles/05-preference-panels.css';
import './admin-styles/06-preference-pickers.css';
import './admin-styles/07-tabs-bar.css';
import './admin-styles/08-tabs-styles.css';
import './admin-styles/09-tabs-side.css';
import './admin-styles/10-notifications.css';
import './admin-styles/11-previews-animations.css';
import './admin-styles/12-double-sidebar.css';
import './admin-styles/13-section-dark.css';
import './admin-styles/14-responsive.css';
import './admin-styles/15-lock-screen.css';
import './admin-styles/16-layout-modes-route.css';
export interface AdminLayoutProps {
  readonly user: Omit<User, 'password'>;
  readonly onLogout: () => void;
  /** 当前用户可见菜单树（由 App 的 TanStack Query 提供，本组件不再持有副本） */
  readonly menus: Menu[];
}
const TAB_EVICTION_NOTICE_KEY = scopedStorageKey('zenith_tab_eviction_notice_shown');
export default function AdminLayout({ user, onLogout, menus: menuTree }: AdminLayoutProps) {
  const { preferences, setPreferences, resetPreferences, canEditPreference } = usePreferences();
  const {
    collapsed,
    effectiveCollapsed,
    handleCollapseChange,
    handleSidebarMouseEnter,
    handleSidebarMouseLeave,
    isMobileNav,
    mobileNavVisible,
    setMobileNavVisible,
    mobilePagesVisible,
    setMobilePagesVisible,
  } = useSidebarCollapseState(preferences.sidebarHoverTrigger ?? false);
  // 内容区是顶栏下滑隐藏的唯一滚动容器
  const contentRef = useRef<HTMLDivElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const flatMenus = useFlatMenus(menuTree);
  const { mode, themeColor, isDark, setThemeMode, setThemeColor } = useThemeController();

  const handleThemeModeChange = useCallback(
    (newMode: ThemeMode) => {
      setThemeMode(newMode);
    },
    [setThemeMode],
  );

  const { reduceMotion, routeAnimation } = useAppearanceEffects(preferences);

  // ─── 布局开关：水印 / 快捷聊天 / 意见反馈入口，来自运行时设置的登录用户投影（一次请求）──────
  const mySettings = useMySettings().data;
  const watermark = mySettings?.ui.watermark;
  // 模拟登录态强制开启水印并固定内容为「操作人 → 目标」，不受用户水印偏好影响
  const { impersonation, endImpersonation } = useAuth();
  const [endingImpersonation, setEndingImpersonation] = useState(false);
  const handleEndImpersonation = useCallback(() => {
    setEndingImpersonation(true);
    void endImpersonation().finally(() => setEndingImpersonation(false));
  }, [endImpersonation]);
  const watermarkConfig = impersonation
    ? {
        enabled: true,
        content: `模拟登录 ${impersonation.operatorUsername} → ${impersonation.targetUsername}`,
        fontSize: 14,
        opacity: 0.18,
      }
    : {
        enabled: watermark?.enabled ?? false,
        content: watermark?.content ?? '',
        fontSize: watermark?.fontSize ?? 14,
        opacity: (watermark?.opacity ?? 15) / 100,
      };
  const quickChatEnabled = mySettings?.ui.quickChatEnabled ?? false;
  const feedbackEntryEnabled = mySettings?.ui.feedbackEntryEnabled ?? false;
  const preferencesEntryEnabled = mySettings?.ui.preferencesEntryEnabled ?? true;
  const {
    feedbackVisible,
    setFeedbackVisible,
    shortcutsVisible,
    setShortcutsVisible,
    isContentFullscreen,
    setIsContentFullscreen,
  } = useLayoutOverlays();

  // Fullscreen
  const { isFullscreen, toggleFullscreen } = useFullscreen();

  // 自动回收仅在当前浏览器会话首次提示；刷新或页签数量回落后不重置。
  const evictNoticeShownRef = useRef(false);
  const {
    tabs,
    activeKey,
    setActiveKey,
    addTab,
    setTabMeta,
    removeTab,
    closeOthers,
    closeLeft,
    closeRight,
    closeAll,
    reorderTabs,
    pinTab,
    unpinTab,
  } = useTabsStore(
    preferences.tabsMaxCount,
    (evicted, reason) => {
      if (reason === 'limit-reduced') {
        Toast.info({
          content: `页签上限已设为 ${preferences.tabsMaxCount} 个，已关闭 ${evicted.length} 个页签。`,
          duration: 4,
        });
        return;
      }
      if (evictNoticeShownRef.current) return;
      evictNoticeShownRef.current = true;
      try {
        if (sessionStorage.getItem(TAB_EVICTION_NOTICE_KEY) === '1') return;
        sessionStorage.setItem(TAB_EVICTION_NOTICE_KEY, '1');
      } catch {
        // 存储受限时仍在本次布局生命周期内只提醒一次，不影响页签回收。
      }
      const policy = preferences.tabEvictPolicy === 'lru' ? '最久未使用' : '最早打开';
      Toast.info({
        content: `页签已满（${preferences.tabsMaxCount} 个），将自动关闭${policy}的页签。`,
        duration: 4,
      });
    },
    preferences.enableTabs && (preferences.keepTabs ?? true),
    preferences.tabEvictPolicy ?? 'fifo',
    preferences.openTabBehavior ?? 'append',
  );
  const {
    prefsVisible,
    setPrefsVisible,
    prefsSearch,
    setPrefsSearch,
    prefsBodyRef,
    matchesPref,
    prefSection,
    handleCopyPreferences,
    handleExportPreferences,
    importPrefsVisible,
    setImportPrefsVisible,
    importPrefsText,
    setImportPrefsText,
    handleImportPreferences,
  } = usePreferencesPanel();

  // 默认首页候选：当前用户可见的菜单页面
  const homePathOptions = useMemo(
    () => [
      { value: '/', label: '首页（默认）' },
      ...flatMenus.map((m) => ({
        value: m.path,
        label: m.breadcrumb.length ? `${m.breadcrumb.join(' / ')} / ${m.title}` : m.title,
      })),
    ],
    [flatMenus],
  );
  const { favorites, isFavorite, toggle: toggleFavorite } = useFavoriteMenus();
  const {
    lockPasswordModalVisible,
    setLockPasswordModalVisible,
    lockPasswordModalMode,
    newLockPassword,
    setNewLockPassword,
    confirmLockPassword,
    setConfirmLockPassword,
    handleOpenLockPasswordModal,
  } = useLockPasswordModal();
  const { isLocked, lock, verifyLockPassword, doUnlock, setLockPassword, clearLockPassword, hasPassword } =
    useLockScreen();

  // ─── 无操作自动锁屏 ─────────────────────────────────────────────────────────
  const autoLockMinutes = Number(preferences.autoLockMinutes) || 0;
  useAutoLock(autoLockMinutes, preferences.enableLockScreen, isLocked, hasPassword, lock);
  const [manualTopKey, setManualTopKey] = useState<string | null>(null);
  const navigate = useAdminNavigate();
  const location = usePageLocation();
  const entityNavigation = useEntityRelationNavigationSession();
  useEffect(() => clearEntityRelationNavigation, []);
  const { recents, clear: clearRecents, remove: removeRecent } = useRecentMenus(flatMenus, location.pathname);

  // 全局页面浏览埋点：自动记录所有后台页面的 PV / 停留时长（无需逐页接入 usePageTracker）
  const currentPageTitle = useMemo(
    () => flatMenus.find((m) => m.path === location.pathname)?.title,
    [flatMenus, location.pathname],
  );
  usePageTracker(currentPageTitle);

  // ─── Tabs 滚动 ─────────────────────────────────────────────────────────────
  const { activeTabRef, tabsBarRef, tabsScrollRef } = useTabsBarScroll(
    activeKey,
    tabs.length,
    preferences.enableTabs,
    preferences.tabsPosition === 'left' || preferences.tabsPosition === 'right',
  );

  // ─── 租户切换（仅平台管理员） ─────────────────────────────────────────────
  const isPlatformAdmin = config.multiTenantMode && !user.tenantId && user.roles?.some((r) => r.code === 'super_admin');
  const isSuperAdmin = user.roles?.some((r) => r.code === 'super_admin') ?? false;

  // ─── 维护模式横幅（超管提示） ─────────────────────────────────────────
  const { maintenanceBannerEnabled, maintenanceBannerMsg, disablingMaintenance, handleDisableMaintenance } =
    useMaintenanceBanner(isSuperAdmin);
  const { tenantList, viewingTenantId, handleSwitchTenant } = useTenantSwitch(isPlatformAdmin, user.viewingTenantId);

  // ─── 公告 ──────────────────────────────────────────────────────────────────
  const {
    inAppMessages,
    setInAppMessages,
    unreadCount,
    setUnreadCount,
    announcementUnreadCount,
    announcementPopVisible,
    setAnnouncementPopVisible,
    recentAnnouncements,
    selectedAnnouncement,
    setSelectedAnnouncement,
    messagePopVisible,
    setMessagePopVisible,
    selectedMessage,
    setSelectedMessage,
    recentInAppMessageRef,
    fetchRecentAnnouncements,
    markAnnouncementAsRead,
    markAllAnnouncementsAsRead,
    markAllAnnouncementReadPending,
    fetchInAppMessages,
    prependInAppMessage,
    refreshInboxLists,
    applyAnnouncementEvent,
    refetchAfterReconnect,
  } = useInAppNotifications();

  // ─── 聊天未读数 ────────────────────────────────────────────────────────────
  const { chatUnreadCount, setChatUnreadCount } = useChatUnread();

  // ─── 工作流实时刷新 ─────────────────────────────────────────────────────────
  useWorkflowRealtime();

  // ─── WebSocket ──────────────────────────────────────────────────────────────
  const { disconnectWs } = useLayoutWs({
    onLogout,
    clearLockPassword,
    fetchInAppMessages,
    prependInAppMessage,
    refreshInboxLists,
    applyAnnouncementEvent,
    refetchAfterReconnect,
    setInAppMessages,
    setUnreadCount,
    setChatUnreadCount,
    recentInAppMessageRef,
    userTenantId: user.tenantId,
    viewingTenantId,
    navigate,
  });

  const markMyMessageRead = useMarkMyInAppMessageRead();
  const markAsRead = (id: number) => {
    markMyMessageRead.mutate(
      { params: { id } },
      {
        onSuccess: () => {
          setInAppMessages(updateMessageRead(id));
          setUnreadCount((c) => Math.max(0, c - 1));
        },
      },
    );
  };

  // 铃铛「全部已读」：与收件箱页共用同一契约操作与失效（列表 / 详情 / 未读数），
  // 成功回调内同步写入铃铛列表与未读数，避免两个回源 GET 先后到达造成两段跳变
  const markAllInboxRead = useMarkAllInboxMessagesRead();
  const markAllAsRead = useCallback(() => {
    markAllInboxRead.mutate(
      { body: {} },
      {
        onSuccess: () => {
          setInAppMessages((prev) =>
            prev.some((m) => !m.isRead) ? prev.map((m) => (m.isRead ? m : { ...m, isRead: true })) : prev,
          );
          setUnreadCount(0);
        },
      },
    );
  }, [markAllInboxRead, setInAppMessages, setUnreadCount]);

  const { currentSectionKeys, displayBreadcrumbs } = useBreadcrumbData(
    menuTree,
    location.pathname,
    preferences.breadcrumbShowHome,
  );
  const { openKeys, setOpenKeys } = useSidebarOpenKeys(currentSectionKeys, preferences.sidebarAccordion);

  // ─── 锁屏快捷键 Alt+L / 侧边栏 toggle Alt+S ────────────────────────────────
  useLayoutShortcuts({
    enableShortcuts: preferences.enableShortcuts,
    enableLockScreen: preferences.enableLockScreen,
    hasPassword,
    lock,
    collapsed,
    handleCollapseChange,
    isContentFullscreen,
    setIsContentFullscreen,
  });

  const navItems = useNavItems(menuTree, chatUnreadCount);

  const handleSidebarOpenChange = useCallback(
    ({ openKeys: nextOpenKeys }: { openKeys?: (string | number)[] }) => {
      const next = (nextOpenKeys ?? []).map(String);
      if (!(preferences.sidebarAccordion ?? false)) {
        setOpenKeys(next);
        return;
      }
      // 手风琴模式：找出新增的 key
      const newlyAdded = next.filter((k) => !openKeys.includes(k));
      if (newlyAdded.length === 0) {
        // 折叠操作，直接使用
        setOpenKeys(next);
        return;
      }
      // 取最深层新增的 key，保留其祖先链 + 自身，关闭兄弟分组
      const target = newlyAdded.at(-1)!;
      const ancestors = findNavItemAncestorKeys(navItems, target) ?? [];
      const validSet = new Set([...ancestors, target]);
      setOpenKeys(next.filter((k) => validSet.has(k)));
    },
    [openKeys, preferences.sidebarAccordion, navItems],
  );

  const { resolveTitle, resolveIcon } = useMenuMaps(menuTree);

  // ─── Nav layout helpers ────────────────────────────────────────────────────
  const navLayout: NavLayout = preferences.navLayout ?? 'vertical';

  const autoTopKey = useAutoTopKey(navLayout, navItems, location.pathname, setManualTopKey);

  // 进入会话中心页面时重置聊天未读数
  useEffect(() => {
    if (location.pathname.startsWith('/chat')) {
      setChatUnreadCount(0);
    }
  }, [location.pathname, setChatUnreadCount]);

  const effectiveTopKey = manualTopKey ?? autoTopKey;

  const { mixedTopNavItems, mixedSidebarItems, doubleSubItems } = useMixedNavItems(
    navLayout,
    navItems,
    effectiveTopKey,
  );

  const showSidebar =
    navLayout === 'vertical' || (navLayout === 'mixed' && mixedSidebarItems.length > 0) || navLayout === 'double';

  useEffect(() => {
    const pageTitle = resolveTitle(location.pathname);
    const isDynamic = preferences.dynamicTitle ?? true;
    document.title =
      isDynamic && pageTitle !== location.pathname ? `${pageTitle} - ${config.appTitle}` : config.appTitle;
  }, [location.pathname, resolveTitle, preferences.dynamicTitle]);

  // Sync current route to tabs
  useEffect(() => {
    if (preferences.enableTabs) {
      // 整页路由（非菜单页面）可通过导航 state 携带标题/图标，避免标签页闪现原始路径；
      // 优先级：导航 state > 页面 setTabMeta 暂存 > resolveTitle 兜底
      const navState = location.state as { tabTitle?: string; tabIcon?: string } | null;
      const fallbackTitle = resolveTitle(location.pathname);
      const fallbackIcon = resolveIcon(location.pathname);
      const isExactMenuPath = flatMenus.some((menu) => menu.path === location.pathname);
      addTab(location.pathname, navState?.tabTitle, navState?.tabIcon, fallbackTitle);
      // addTab 对已存在的页签只激活不改元信息；菜单 / 固定路由元数据就绪后同步纠正持久化旧标题。
      if (navState?.tabTitle || navState?.tabIcon || fallbackTitle !== location.pathname || fallbackIcon) {
        setTabMeta(location.pathname, {
          // 动态子页面由 useTabMeta 命名；前缀菜单只提供首次兜底，切回时不能覆盖页面标题。
          title:
            navState?.tabTitle ?? (isExactMenuPath && fallbackTitle !== location.pathname ? fallbackTitle : undefined),
          icon: navState?.tabIcon ?? fallbackIcon,
        });
      }
    }
  }, [
    location.pathname,
    location.state,
    preferences.enableTabs,
    resolveTitle,
    resolveIcon,
    flatMenus,
    addTab,
    setTabMeta,
  ]);

  const tabsMetaValue = useMemo(
    () => ({ enabled: !!preferences.enableTabs, setTabMeta, closeTab: removeTab }),
    [preferences.enableTabs, setTabMeta, removeTab],
  );

  const {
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
  } = useTabInteractions({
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
    tabSessionKey: `${user.id}:${viewingTenantId ?? user.tenantId ?? 'platform'}`,
    preferences,
    menuTree,
    toggleFavorite,
    setIsContentFullscreen,
  });

  // 页面缓存白名单：菜单开启 keepAlive 的路径（外链内嵌菜单取内部路由 /embed/{id}）
  const keepAlivePaths = useKeepAlivePaths(menuTree);
  const openTabPaths = useMemo(() => new Set(tabs.map((t) => t.key)), [tabs]);

  // 一次 O(n) 前缀扫描计算各页签「关闭左侧/右侧/其他/全部」的可用性。
  const tabClosableFlags = useMemo(() => computeTabClosableFlags(tabs), [tabs]);

  // 收藏态：仅在开启收藏功能时按 path 建索引，避免每个页签各做一次 flatMenus.find
  const showTabFavorites = preferences.showFavorites ?? false;
  const tabFavMenuIds = useMemo(() => {
    if (!showTabFavorites) return null;
    const byPath = new Map(flatMenus.map((m) => [m.path, m.id]));
    return tabs.map((t) => byPath.get(t.key) ?? null);
  }, [showTabFavorites, flatMenus, tabs]);
  const pageCacheEnabled = preferences.enableTabs && (preferences.enablePageCache ?? true) && keepAlivePaths.size > 0;

  // 页签悬浮提示：完整菜单路径（如「系统设置 / 运维管理 / 接口限流」）。
  // 动态参数路径（/workflow/designer/1）按最长前缀回退，未命中菜单时退回页签标题。
  const tabHoverTitles = useMemo(() => {
    const entries = flatMenus.map((m) => ({
      path: m.path,
      title: m.title,
      label: m.breadcrumb.length > 0 ? `${m.breadcrumb.join(' / ')} / ${m.title}` : m.title,
    }));
    const byPath = new Map(entries.map((m) => [m.path, m.label]));
    return tabs.map((t) => {
      const exact = byPath.get(t.key);
      if (exact) return exact;
      let best: (typeof entries)[number] | undefined;
      let bestLength = -1;
      for (const m of entries) {
        if (m.path.length > bestLength && t.key.startsWith(`${m.path}/`)) {
          best = m;
          bestLength = m.path.length;
        }
      }
      return best ? `${best.label}${t.title !== best.title ? ` / ${t.title}` : ''}` : t.title;
    });
  }, [flatMenus, tabs]);

  const recentMenus = recents
    .map((id) => flatMenus.find((m) => m.id === id))
    .filter((menu): menu is FlatMenuItem => Boolean(menu));

  // ─── Render wrappers ──────────────────────────────────────────────────────
  const { renderWrapper, renderMobileWrapper, handleDoubleRailClick, handleMixedTopSelect } = useNavInteractions({
    navItems,
    navigate,
    setMobileNavVisible,
    setManualTopKey,
  });

  const currentSelectedKeys = useMemo(
    () => (location.pathname === '/users' ? ['/system/users'] : [location.pathname]),
    [location.pathname],
  );

  const mobileQuickPagesPanel = (
    <MobileQuickPagesPanel
      tabs={tabs}
      activeKey={activeKey}
      resolveIcon={resolveIcon}
      recentMenus={recentMenus}
      setMobilePagesVisible={setMobilePagesVisible}
      handleTabChange={handleTabChange}
      handleTabClose={handleTabClose}
      clearRecents={clearRecents}
      removeRecent={removeRecent}
      navigate={navigate}
    />
  );

  // ─── Header actions (reused in both topbar and vertical header) ────────────
  const headerActions = (
    <div className="admin-header__actions">
      {(preferences.showMenuSearch ?? true) && (
        <div className="admin-menu-search">
          <MenuSearchInput
            menus={flatMenus}
            recentMenus={recentMenus}
            onClearRecents={clearRecents}
            onRemoveRecent={removeRecent}
          />
        </div>
      )}
      {/* 收藏菜单快捷入口 */}
      {(preferences.showFavorites ?? false) && (
        <FavoritesPopover
          favorites={favorites}
          flatMenus={flatMenus}
          navigate={navigate}
          toggleFavorite={toggleFavorite}
        />
      )}
      {isPlatformAdmin && tenantList.length > 0 && (
        <TenantSwitcher
          tenantList={tenantList}
          viewingTenantId={viewingTenantId}
          handleSwitchTenant={handleSwitchTenant}
        />
      )}
      {preferences.topbarClock !== 'off' && (
        <TopbarClock mode={preferences.topbarClock} showDate={preferences.topbarClockShowDate ?? true} />
      )}
      <TaskTray />
      <AnnouncementPopover
        announcementPopVisible={announcementPopVisible}
        setAnnouncementPopVisible={setAnnouncementPopVisible}
        fetchRecentAnnouncements={fetchRecentAnnouncements}
        recentAnnouncements={recentAnnouncements}
        markAnnouncementAsRead={markAnnouncementAsRead}
        markAllAnnouncementsAsRead={markAllAnnouncementsAsRead}
        markAllReadPending={markAllAnnouncementReadPending}
        setSelectedAnnouncement={setSelectedAnnouncement}
        announcementUnreadCount={announcementUnreadCount}
        navigate={navigate}
      />
      <MessagePopover
        messagePopVisible={messagePopVisible}
        setMessagePopVisible={setMessagePopVisible}
        fetchInAppMessages={fetchInAppMessages}
        inAppMessages={inAppMessages}
        markAsRead={markAsRead}
        markAllAsRead={markAllAsRead}
        markAllReadPending={markAllInboxRead.isPending}
        setSelectedMessage={setSelectedMessage}
        unreadCount={unreadCount}
        navigate={navigate}
      />
      {(preferences.showThemeToggle ?? true) && (
        <ThemeModeDropdown mode={mode} handleThemeModeChange={handleThemeModeChange} />
      )}
      {/* 移动端页面入口与常用功能入口分离 */}
      <PagesDropdown
        isMobileNav={isMobileNav}
        mobilePagesVisible={mobilePagesVisible}
        setMobilePagesVisible={setMobilePagesVisible}
        mobileQuickPagesPanel={mobileQuickPagesPanel}
      />
      <MoreDropdown
        navigate={navigate}
        announcementUnreadCount={announcementUnreadCount}
        unreadCount={unreadCount}
        mode={mode}
        handleThemeModeChange={handleThemeModeChange}
      />
      {(preferences.showFullscreen ?? true) && (
        <Tooltip content={isFullscreen ? '退出全屏' : '全屏显示'} position="bottom" clickTriggerToHide>
          <button
            type="button"
            className="admin-theme-btn admin-theme-btn--fullscreen"
            aria-label={isFullscreen ? '退出全屏' : '全屏显示'}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Shrink size={16} strokeWidth={1.5} /> : <Expand size={16} strokeWidth={1.5} />}
          </button>
        </Tooltip>
      )}
      <Divider layout="vertical" margin="4px" style={{ height: 16, borderLeftColor: 'var(--color-border)' }} />
      <UserDropdown
        user={user}
        navigate={navigate}
        unreadCount={unreadCount}
        announcementUnreadCount={announcementUnreadCount}
        feedbackEntryEnabled={feedbackEntryEnabled}
        preferencesEntryEnabled={preferencesEntryEnabled}
        setFeedbackVisible={setFeedbackVisible}
        setPrefsVisible={setPrefsVisible}
        setShortcutsVisible={setShortcutsVisible}
        enableLockScreen={preferences.enableLockScreen}
        confirmLogout={preferences.confirmLogout}
        hasPassword={hasPassword}
        lock={lock}
        disconnectWs={disconnectWs}
        clearLockPassword={clearLockPassword}
        onLogout={onLogout}
      />
    </div>
  );

  const navigateHome = useCallback(() => navigate('/'), [navigate]);
  const handleNavigateHomeKey = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        navigate('/');
      }
    },
    [navigate],
  );

  const mixedTopSelectedKeys = effectiveTopKey ? [effectiveTopKey] : [];
  // 水平布局：把当前路径的祖先目录 key 一并加入 selectedKeys，
  // 以便顶级目录（Semi Nav 的 sub-title）在子页面时也高亮（sub-title-selected 只看自身 itemKey）
  const horizontalSelectedKeys = (() => {
    const path = currentSelectedKeys[0];
    if (!path) return currentSelectedKeys;
    const ancestors = findNavItemAncestorKeys(navItems, path);
    return ancestors && ancestors.length ? [path, ...ancestors] : currentSelectedKeys;
  })();
  const topNavSelectedKeys = navLayout === 'mixed' ? mixedTopSelectedKeys : horizontalSelectedKeys;
  const stickyNavClass = preferences.sidebarStickyScroll === false ? '' : ' admin-sidebar--sticky-nav';
  const mobileHeaderTitle = currentPageTitle ?? displayBreadcrumbs.at(-1)?.title ?? config.appTitle;

  // 分区深色走 Semi 官方的局部暗色：区域根元素挂 .semi-always-dark，整套 --semi-color-* 由 Semi 提供
  const sidebarDark = Boolean(preferences.sidebarDarkMode);
  const headerDark = Boolean(preferences.headerDarkMode);
  const alwaysDarkClass = ' semi-always-dark';
  const sidebarClassName = `admin-sidebar${effectiveCollapsed ? ' admin-sidebar--collapsed' : ''}${stickyNavClass}${sidebarDark ? alwaysDarkClass : ''}`;

  const sidebarTransitionKey =
    navLayout === 'double'
      ? `double:${doubleSubItems.length === 0}:${preferences.doubleRailStyle ?? 'icon'}`
      : `single:${effectiveCollapsed}`;
  useScrollMenuIntoView(currentSelectedKeys, effectiveCollapsed, preferences.scrollMenuIntoView, reduceMotion);
  useSidebarTransition(sidebarRef, mainRef, contentRef, sidebarTransitionKey, reduceMotion);
  // 收起态由 hook 直接切 class，不经过 React state：滚动时 setState 会重渲染整棵布局，
  // 当前页面的长表格一次就是几百毫秒的停顿。
  useAutoHideHeader(!!preferences.autoHideHeader, contentRef, location.pathname);
  const layoutClassName = [
    'admin-layout',
    preferences.autoHideHeader ? 'admin-layout--auto-hide-header' : '',
    sidebarDark ? 'admin-layout--sidebar-dark' : '',
    headerDark ? 'admin-layout--header-dark' : '',
    isContentFullscreen ? 'admin-layout--content-fullscreen' : '',
    preferences.grayscale ? 'admin-layout--grayscale' : '',
    preferences.colorBlind ? 'admin-layout--color-blind' : '',
    reduceMotion ? 'admin-layout--reduce-motion' : '',
    (preferences.contentWidth ?? 'fluid') === 'fixed' ? 'admin-layout--content-fixed' : '',
    preferences.darkSidebarTone === 'bg-0' ? 'admin-layout--dark-sidebar-deep' : '',
    preferences.darkHeaderTone === 'bg-0' ? 'admin-layout--dark-header-deep' : '',
    preferences.darkContentTone === 'bg-0' ? 'admin-layout--dark-content-deep' : '',
  ]
    .filter(Boolean)
    .join(' ');
  // .semi-always-dark 会把 --semi-color-primary 复位成 Semi 默认蓝，品牌主色需按深色档重新注入
  const sectionDarkVars = useMemo((): Record<string, string> => {
    if (!sidebarDark && !headerDark) return {};
    const vars = getThemeColorVars(themeColor, true);
    return {
      '--admin-section-dark-primary': vars.primary,
      '--admin-section-dark-primary-hover': vars.hover,
      '--admin-section-dark-primary-active': vars.active,
      '--admin-section-dark-primary-light-default': vars.lightDefault,
      '--admin-section-dark-primary-light-hover': vars.lightHover,
      '--admin-section-dark-primary-light-active': vars.lightActive,
      '--admin-section-dark-sidebar-active': vars.sidebarActive,
    };
  }, [headerDark, sidebarDark, themeColor]);
  // 导航类弹层（折叠飞出菜单、折叠项 Tooltip、顶部子菜单与溢出菜单）跟随分区深色；
  // 头部功能面板（消息、公告、用户菜单等）不接入，保持全局配色
  const getSidebarPopupContainer = useSectionDarkPopupContainer(sidebarDark, sectionDarkVars);
  const getHeaderPopupContainer = useSectionDarkPopupContainer(headerDark, sectionDarkVars);

  const tabsPosition = preferences.tabsPosition ?? 'top';
  const tabsAtBottom = tabsPosition === 'bottom';
  const tabsAtLeft = tabsPosition === 'left';
  const tabsAtRight = tabsPosition === 'right';
  const tabsOnSide = tabsAtLeft || tabsAtRight;
  // 垂直页签折叠态（默认折叠）：策略锁定时跟随默认值并隐藏切换按钮
  const sideCollapsed = tabsOnSide && (preferences.sideTabsCollapsed ?? true);
  const canCollapseTabs = canEditPreference('sideTabsCollapsed');
  const tabsAutoHide = Boolean(preferences.autoHideTabs);
  useSideTabsTransition(tabsBarRef, contentRef, tabsPosition, sideCollapsed, tabsAutoHide, reduceMotion);
  const rawTabsBarNode =
    preferences.enableTabs && tabs.length > 0 ? (
      <div
        ref={tabsBarRef}
        className={`admin-tabs-bar${preferences.compactTabs ? ' admin-tabs-bar--compact' : ''}${preferences.showBreadcrumb ? ' admin-tabs-bar--with-breadcrumb' : ''}${tabsAutoHide ? ' admin-tabs-bar--autohide' : ''}${reduceMotion ? ' admin-tabs-bar--autohide-no-motion' : ''}${tabsAtBottom ? ' admin-tabs-bar--bottom' : ''}${tabsAtLeft ? ' admin-tabs-bar--left' : ''}${tabsAtRight ? ' admin-tabs-bar--right' : ''}${sideCollapsed ? ' admin-tabs-bar--collapsed' : ''}`}
        data-tab-animation={reduceMotion ? 'none' : preferences.tabAnimation}
        data-tab-style={preferences.tabStyle ?? 'outline'}
      >
        {tabsOnSide && canCollapseTabs && (
          <button
            type="button"
            className="admin-tabs-bar__edge-toggle"
            onClick={() => setPreferences({ sideTabsCollapsed: !sideCollapsed })}
            title={sideCollapsed ? '展开页签栏' : '折叠页签栏'}
            aria-label={sideCollapsed ? '展开页签栏' : '折叠页签栏'}
            aria-expanded={!sideCollapsed}
          >
            {tabsAtLeft ? (
              sideCollapsed ? (
                <ChevronRight size={14} />
              ) : (
                <ChevronLeft size={14} />
              )
            ) : sideCollapsed ? (
              <ChevronLeft size={14} />
            ) : (
              <ChevronRight size={14} />
            )}
          </button>
        )}
        <div ref={tabsScrollRef} className="admin-tabs-bar__scroll">
          {tabs.map((tab, tabIndex) => {
            const favMenuId = tabFavMenuIds?.[tabIndex] ?? null;
            return (
              <TabBarItem
                key={tab.key}
                tab={tab}
                actions={tabActions}
                isActive={tab.key === activeKey}
                isEntering={enteringTabKeys.has(tab.key)}
                isExiting={exitingTabKeys.has(tab.key)}
                isDragging={dragSrcKey.current === tab.key}
                isDragOver={dragOverKey === tab.key}
                hasClosableLeft={tabClosableFlags[tabIndex].hasClosableLeft}
                hasClosableRight={tabClosableFlags[tabIndex].hasClosableRight}
                hasClosableOthers={tabClosableFlags[tabIndex].hasClosableOthers}
                hasAnyClosable={tabClosableFlags[tabIndex].hasAnyClosable}
                favMenuId={favMenuId}
                faved={favMenuId !== null && isFavorite(favMenuId)}
                showIcon={!!preferences.showTabIcon}
                iconName={tab.icon ?? resolveIcon(tab.key)}
                iconOnly={sideCollapsed}
                hoverTitle={tabHoverTitles[tabIndex]}
                isContentFullscreen={isContentFullscreen}
                innerRef={tab.key === activeKey ? activeTabRef : undefined}
              />
            );
          })}
        </div>
        {(preferences.showTabSwitcher ?? true) && (
          <TabSwitcher
            tabs={tabs}
            activeKey={activeKey}
            resolveIcon={resolveIcon}
            onNavigate={handleTabChange}
            onClose={(key) => handleTabClose(key)}
            recentlyClosed={recentlyClosed}
            onReopen={handleTabReopen}
            vertical={tabsOnSide}
          />
        )}
      </div>
    ) : null;
  const tabsBarNode =
    rawTabsBarNode && tabsAutoHide ? (
      <div
        className={`admin-tabs-autohide-anchor admin-tabs-autohide-anchor--${tabsPosition}${reduceMotion ? ' admin-tabs-autohide-anchor--no-motion' : ''}`}
      >
        {rawTabsBarNode}
      </div>
    ) : (
      rawTabsBarNode
    );
  const isShellFixedRoute = isAdminFixedPath(location.pathname);
  const fixedOutletKey = `${location.pathname}:${tabRefreshVersion[location.pathname] ?? 0}`;
  const contentNode = (
    <div className="admin-content" ref={contentRef} style={{ overflow: 'auto', position: 'relative' }}>
      <RouteErrorBoundary>
        <TabsMetaContext.Provider value={tabsMetaValue}>
          <AdminPageHost
            active={!isShellFixedRoute}
            menus={menuTree}
            cacheEnabled={pageCacheEnabled}
            keepAlivePaths={keepAlivePaths}
            openPaths={openTabPaths}
            refreshVersion={tabRefreshVersion}
            animation={routeAnimation}
          />
          {isShellFixedRoute && (
            <RouteViewTransition key={fixedOutletKey} animation={routeAnimation}>
              <div style={{ height: '100%' }}>
                <RouteSuspense fallback={<PageLoading inline />}>
                  <Outlet />
                </RouteSuspense>
              </div>
            </RouteViewTransition>
          )}
        </TabsMetaContext.Provider>
      </RouteErrorBoundary>
      {(preferences.showBackTop ?? true) && (
        <BackTop
          target={() => (document.querySelector('.admin-content') as HTMLElement) ?? document.body}
          style={{ right: 24, bottom: 24 }}
        />
      )}
    </div>
  );

  const handleOpenImportPrefs = useCallback(() => {
    setImportPrefsVisible(true);
  }, [setImportPrefsVisible]);

  const handleClosePrefs = useCallback(() => {
    setPrefsVisible(false);
    setPrefsSearch('');
  }, [setPrefsVisible, setPrefsSearch]);

  const adminLayoutEl = (
    <div
      className={layoutClassName}
      style={{
        ...(sectionDarkVars as CSSProperties),
        ...(preferences.sidebarWidth && preferences.sidebarWidth !== DEFAULT_SIDEBAR_WIDTH
          ? ({ '--sidebar-width': `${preferences.sidebarWidth}px` } as CSSProperties)
          : {}),
      }}
    >
      {/* 模拟登录横幅（模拟态常驻、不可关闭） */}
      {impersonation && (
        <ImpersonationBanner
          impersonation={impersonation}
          onEnd={handleEndImpersonation}
          ending={endingImpersonation}
        />
      )}
      {/* 维护模式横幅（仅超级管理员可见） */}
      {isSuperAdmin && maintenanceBannerEnabled && (
        <MaintenanceBanner
          maintenanceBannerMsg={maintenanceBannerMsg}
          disablingMaintenance={disablingMaintenance}
          handleDisableMaintenance={handleDisableMaintenance}
        />
      )}
      {isMobileNav && (
        <MobileHeader
          setMobileNavVisible={setMobileNavVisible}
          navigateHome={navigateHome}
          handleNavigateHomeKey={handleNavigateHomeKey}
          mobileHeaderTitle={mobileHeaderTitle}
          headerActions={headerActions}
        />
      )}

      {isMobileNav && (
        <MobileNavSheet
          mobileNavVisible={mobileNavVisible}
          setMobileNavVisible={setMobileNavVisible}
          navigateHome={navigateHome}
          handleNavigateHomeKey={handleNavigateHomeKey}
          navItems={navItems}
          currentSelectedKeys={currentSelectedKeys}
          openKeys={openKeys}
          handleSidebarOpenChange={handleSidebarOpenChange}
          renderMobileWrapper={renderMobileWrapper}
          showMenuSearch={preferences.showMenuSearch ?? true}
          toggleIconPosition={preferences.sidebarToggleIconPosition ?? 'right'}
        />
      )}

      {/* Top bar for horizontal and mixed layouts */}
      {!isMobileNav && navLayout !== 'vertical' && navLayout !== 'double' && (
        <TopBar
          showLogo={preferences.showLogo ?? true}
          navigateHome={navigateHome}
          handleNavigateHomeKey={handleNavigateHomeKey}
          navLayout={navLayout}
          mixedTopNavItems={mixedTopNavItems}
          navItems={navItems}
          topNavSelectedKeys={topNavSelectedKeys}
          renderWrapper={renderWrapper}
          handleMixedTopSelect={handleMixedTopSelect}
          headerActions={headerActions}
          darkClassName={headerDark ? ' semi-always-dark' : ''}
          getPopupContainer={getHeaderPopupContainer}
        />
      )}

      <div className="admin-body">
        {/* Sidebar — always in vertical, conditional in mixed, always in double */}
        {!isMobileNav &&
          showSidebar &&
          (navLayout === 'double' ? (
            <DoubleSidebar
              sidebarRef={sidebarRef}
              doubleSubItems={doubleSubItems}
              stickyNavClass={stickyNavClass}
              showLogo={preferences.showLogo ?? true}
              navigateHome={navigateHome}
              handleNavigateHomeKey={handleNavigateHomeKey}
              navItems={navItems}
              effectiveTopKey={effectiveTopKey}
              handleDoubleRailClick={handleDoubleRailClick}
              currentSelectedKeys={currentSelectedKeys}
              openKeys={openKeys}
              handleSidebarOpenChange={handleSidebarOpenChange}
              renderWrapper={renderWrapper}
              darkClassName={sidebarDark ? ' semi-always-dark' : ''}
              getPopupContainer={getSidebarPopupContainer}
              toggleIconPosition={preferences.sidebarToggleIconPosition ?? 'right'}
              railStyle={preferences.doubleRailStyle ?? 'icon'}
            />
          ) : (
            <SidebarNav
              sidebarRef={sidebarRef}
              sidebarClassName={sidebarClassName}
              onMouseEnter={handleSidebarMouseEnter}
              onMouseLeave={handleSidebarMouseLeave}
              items={navLayout === 'mixed' ? mixedSidebarItems : navItems}
              effectiveCollapsed={effectiveCollapsed}
              currentSelectedKeys={currentSelectedKeys}
              openKeys={openKeys}
              handleSidebarOpenChange={handleSidebarOpenChange}
              handleCollapseChange={handleCollapseChange}
              showBrand={navLayout === 'vertical' && (preferences.showLogo ?? true)}
              navigateHome={navigateHome}
              handleNavigateHomeKey={handleNavigateHomeKey}
              renderWrapper={renderWrapper}
              getPopupContainer={getSidebarPopupContainer}
              toggleIconPosition={preferences.sidebarToggleIconPosition ?? 'right'}
            />
          ))}

        {/* Main area */}
        <div className="admin-main" ref={mainRef}>
          {(preferences.showProgressBar ?? true) && <NProgress />}
          {/* Vertical mode has its own header bar */}
          {!isMobileNav && (navLayout === 'vertical' || navLayout === 'double') && (
            <header className={`admin-header${headerDark ? ' semi-always-dark' : ''}`}>
              {/* Left: breadcrumb (vertical / double layouts only) */}
              <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, gap: 4 }}>
                {preferences.showBreadcrumb && displayBreadcrumbs.length > 0 ? (
                  <HeaderBreadcrumb
                    displayBreadcrumbs={displayBreadcrumbs}
                    breadcrumbIcon={preferences.breadcrumbIcon}
                    breadcrumbSubMenu={preferences.breadcrumbSubMenu}
                    breadcrumbClickable={preferences.breadcrumbClickable}
                    breadcrumbRefresh={preferences.breadcrumbRefresh}
                    showFavorites={preferences.showFavorites}
                    onRefresh={() => handleTabRefresh(location.pathname)}
                    navigateHome={navigateHome}
                    navigate={navigate}
                    pathname={location.pathname}
                    flatMenus={flatMenus}
                    isFavorite={isFavorite}
                    toggleFavorite={toggleFavorite}
                  />
                ) : (
                  <div />
                )}
              </div>
              {headerActions}
            </header>
          )}
          {/* Tabs bar — 顶部在内容区上方，底部在下方，左右与内容区横向排列 */}
          {tabsPosition === 'top' && tabsBarNode}
          {tabsOnSide ? (
            <div className="admin-tabs-side-body">
              {tabsAtLeft && tabsBarNode}
              {contentNode}
              {tabsAtRight && tabsBarNode}
            </div>
          ) : (
            contentNode
          )}
          {tabsAtBottom && tabsBarNode}

          {entityNavigation && (
            <Suspense fallback={null}>
              <EntityRelationBackButton />
            </Suspense>
          )}

          {/* Preferences SideSheet */}
          <AppSideSheet
            className="preferences-sidesheet"
            title="偏好设置"
            visible={prefsVisible}
            onCancel={handleClosePrefs}
            width={380}
          >
            <div ref={prefsBodyRef} className="preferences-sidesheet__body">
              <KeywordInput
                placeholder="搜索设置项…"
                value={prefsSearch}
                onChange={(v) => setPrefsSearch(v)}
                width="100%"
              />

              <Suspense
                fallback={
                  <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
                    <Spin />
                  </div>
                }
              >
                <PreferencesSheetBody
                  prefSection={prefSection}
                  matchesPref={matchesPref}
                  preferences={preferences}
                  setPreferences={setPreferences}
                  navLayout={navLayout}
                  mode={mode}
                  handleThemeModeChange={handleThemeModeChange}
                  isDark={isDark}
                  themeColor={themeColor}
                  setThemeColor={setThemeColor}
                  prefsSearch={prefsSearch}
                  quickChatEnabled={quickChatEnabled}
                  homePathOptions={homePathOptions}
                  autoLockMinutes={autoLockMinutes}
                  hasPassword={hasPassword}
                  clearLockPassword={clearLockPassword}
                  openLockPasswordModal={handleOpenLockPasswordModal}
                  handleCopyPreferences={handleCopyPreferences}
                  onOpenImport={handleOpenImportPrefs}
                  onExportPreferences={handleExportPreferences}
                  resetPreferences={resetPreferences}
                />
              </Suspense>
            </div>
          </AppSideSheet>

          {/* ─── 快捷键 Modal ─── */}
          {shortcutsVisible !== undefined && (
            <Suspense fallback={null}>
              <ShortcutsModal shortcutsVisible={shortcutsVisible} setShortcutsVisible={setShortcutsVisible} />
            </Suspense>
          )}

          {/* ─── 导入偏好 Modal ─── */}
          <ImportPreferencesModal
            importPrefsVisible={importPrefsVisible}
            setImportPrefsVisible={setImportPrefsVisible}
            importPrefsText={importPrefsText}
            setImportPrefsText={setImportPrefsText}
            handleImportPreferences={handleImportPreferences}
          />

          {/* ─── 锁屏密码设置 Modal ─── */}
          <LockPasswordModal
            lockPasswordModalMode={lockPasswordModalMode}
            lockPasswordModalVisible={lockPasswordModalVisible}
            setLockPasswordModalVisible={setLockPasswordModalVisible}
            newLockPassword={newLockPassword}
            setNewLockPassword={setNewLockPassword}
            confirmLockPassword={confirmLockPassword}
            setConfirmLockPassword={setConfirmLockPassword}
            setLockPassword={setLockPassword}
            setPreferences={setPreferences}
          />
        </div>
      </div>

      {/* ===== 锁屏遮罩 ===== */}
      {isLocked && (
        <Suspense fallback={null}>
          <LockScreen
            user={user}
            onVerify={verifyLockPassword}
            onUnlocked={doUnlock}
            onReLogin={() => {
              clearLockPassword();
              disconnectWs();
              onLogout();
            }}
          />
        </Suspense>
      )}

      {/* ===== 快捷聊天浮动按钮 ===== */}
      {quickChatEnabled && (preferences.showQuickChat ?? true) && (
        <Suspense fallback={null}>
          <QuickChatButton
            onHide={
              canEditPreference('showQuickChat')
                ? () => {
                    setPreferences({ showQuickChat: false });
                  }
                : undefined
            }
          />
        </Suspense>
      )}

      {/* ===== 意见反馈弹层 ===== */}
      {feedbackEntryEnabled && feedbackVisible !== undefined && (
        <Suspense fallback={null}>
          <FeedbackWidget visible={feedbackVisible} onClose={() => setFeedbackVisible(false)} />
        </Suspense>
      )}

      {/* ===== 音视频通话全局宿主 ===== */}
      <Suspense fallback={null}>
        <CallOverlayHost />
      </Suspense>

      {/* ===== 全局聊天通知（桌面通知 + 提示音）===== */}
      <Suspense fallback={null}>
        <ChatNotifierHost userId={user.id} />
      </Suspense>

      {/* ===== 消息详情 Modal ===== */}
      <ExportConfigHost />
      <MessageDetailModal selectedMessage={selectedMessage} setSelectedMessage={setSelectedMessage} />

      {/* ===== 公告详情 Modal ===== */}
      {selectedAnnouncement !== null && (
        <Suspense fallback={null}>
          <AnnouncementDetailModal
            announcement={selectedAnnouncement}
            visible
            onClose={() => setSelectedAnnouncement(null)}
          />
        </Suspense>
      )}
    </div>
  );

  if (!watermarkConfig.enabled) return adminLayoutEl;
  return (
    <Watermark
      content={watermarkConfig.content || [user.nickname, user.username].filter((x): x is string => Boolean(x))}
      fontSize={watermarkConfig.fontSize}
      opacity={watermarkConfig.opacity}
      gapX={212}
      gapY={120}
      rotate={-22}
      zIndex={9}
      isDark={isDark}
    >
      {adminLayoutEl}
    </Watermark>
  );
}
