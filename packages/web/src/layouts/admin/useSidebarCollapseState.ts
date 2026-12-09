import { useCallback, useEffect, useRef, useState } from 'react';
import { useMediaQuery, useIsMobile } from '@/hooks/useMediaQuery';
import { mediaDown } from '@/lib/breakpoints';

/**
 * 侧边栏折叠 / hover 临时展开、响应式断点与移动端导航浮层状态（自 AdminLayout 原样搬移）。
 * sidebarHoverTrigger 由调用方传入 preferences.sidebarHoverTrigger ?? false。
 */
export function useSidebarCollapseState(sidebarHoverTrigger: boolean) {
  // hover 模式下侧边栏应保持收起：刷新页面后依据偏好恢复收起状态
  const [collapsed, setCollapsed] = useState(() => sidebarHoverTrigger);
  const autoCollapsedRef = useRef(false);

  // hover 模式：鼠标悬浮时侧边栏临时滑出
  const [sidebarHovered, setSidebarHovered] = useState(false);
  // 响应式断点统一走 useMediaQuery，断点值来自 @/lib/breakpoints（与 CSS 对齐）
  const isMobileNav = useIsMobile();                 // < 768：启用移动端导航
  const isBelowLg = useMediaQuery(mediaDown('lg'));  // < 992：侧边栏自动收起
  const [mobileNavVisible, setMobileNavVisible] = useState(false);
  const [mobilePagesVisible, setMobilePagesVisible] = useState(false);

  // hover 模式下实际用于渲染的 collapsed：开启 hover 模式且已收起且鼠标悬浮时临时展开
  const effectiveCollapsed = (sidebarHoverTrigger && collapsed && sidebarHovered) ? false : collapsed;

  // ─── 响应式侧边栏断点 ──────────────────────────────────────────────────────
  // < 992：自动收起侧栏；变宽时仅在「自动收起」状态下还原，尊重用户的手动操作
  useEffect(() => {
    if (isBelowLg) {
      autoCollapsedRef.current = true;
      setCollapsed(true);
    } else if (autoCollapsedRef.current) {
      autoCollapsedRef.current = false;
      setCollapsed(false);
    }
  }, [isBelowLg]);

  // 离开移动端时关闭移动导航相关浮层
  useEffect(() => {
    if (!isMobileNav) {
      setMobileNavVisible(false);
      setMobilePagesVisible(false);
    }
  }, [isMobileNav]);

  const handleCollapseChange = useCallback((isCollapsed: boolean) => {
    autoCollapsedRef.current = false;
    setCollapsed(isCollapsed);
  }, []);

  // ─── hover 模式开关联动 ─────────────────────────────────────────────────────
  // 开启时收起侧边栏（含服务器偏好异步覆盖本地缓存的场景）；从开启切回关闭时还原展开。
  // 定义在断点效果之后，确保宽窗口下 hover 模式的收起优先生效。
  const prevHoverTriggerRef = useRef(sidebarHoverTrigger);
  useEffect(() => {
    const prev = prevHoverTriggerRef.current;
    prevHoverTriggerRef.current = sidebarHoverTrigger;
    if (sidebarHoverTrigger) {
      autoCollapsedRef.current = false;
      setSidebarHovered(false);
      setCollapsed(true);
    } else if (prev && !isBelowLg) {
      // 仅在「开启 → 关闭」时还原，避免干扰手动收起或断点自动收起
      setCollapsed(false);
    }
  }, [sidebarHoverTrigger, isBelowLg]);

  const handleSidebarMouseEnter = useCallback(() => {
    if (sidebarHoverTrigger && collapsed) setSidebarHovered(true);
  }, [sidebarHoverTrigger, collapsed]);

  const handleSidebarMouseLeave = useCallback(() => {
    if (sidebarHoverTrigger) setSidebarHovered(false);
  }, [sidebarHoverTrigger]);
  return {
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
  };
}
