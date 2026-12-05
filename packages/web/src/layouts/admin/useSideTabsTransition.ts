import { useLayoutEffect, useRef, type RefObject } from 'react';

const SIDE_TABS_TRANSITION_MS = 200;
const SIDE_TABS_TRANSITION_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

function prefersReducedMotion(reduceMotion: boolean): boolean {
  if (reduceMotion) return true;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 左右垂直页签栏折叠 / 展开的 GPU 合成过渡（FLIP）：
 * 替代 `.admin-tabs-bar--left / --right` 的 `transition: width 0.2s`，
 * 避免切换宽度期间每帧挤压 `.admin-content` 触发长表格重排与 ResizeObserver。
 *
 * - 左侧页签：锁定内容区宽度并用 `translate3d` 滑动内容区（与侧边栏收放一致）；
 * - 右侧页签：内容区左边不动，用 `translate3d` 滑动页签栏本身并暂锁内容区宽度至动画结束。
 */
export function useSideTabsTransition(
  tabsBarRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  position: 'top' | 'bottom' | 'left' | 'right',
  collapsed: boolean,
  autoHide: boolean,
  reduceMotion: boolean,
) {
  const active = (position === 'left' || position === 'right') && !autoHide;
  const prevStateRef = useRef<{ position: string; collapsed: boolean; active: boolean }>({
    position,
    collapsed,
    active,
  });
  const restingWidthRef = useRef<number | null>(null);
  const activeRef = useRef<{ anim: Animation; cleanup: () => void } | null>(null);

  useLayoutEffect(() => {
    const tabsBar = tabsBarRef.current;
    const content = contentRef.current;
    const prev = prevStateRef.current;
    prevStateRef.current = { position, collapsed, active };

    if (!active || !tabsBar || !content) {
      activeRef.current?.cleanup();
      restingWidthRef.current = null;
      return;
    }

    if (!prev.active || prev.position !== position || prev.collapsed === collapsed) {
      if (!activeRef.current) {
        restingWidthRef.current = tabsBar.getBoundingClientRect().width;
      }
      return;
    }

    const parent = content.parentElement;
    const parentRect = parent?.getBoundingClientRect();
    let startWidth: number;
    if (activeRef.current) {
      if (position === 'left' && parentRect) {
        startWidth = content.getBoundingClientRect().left - parentRect.left;
      } else if (position === 'right' && parentRect) {
        startWidth = parentRect.right - tabsBar.getBoundingClientRect().left;
      } else {
        startWidth = restingWidthRef.current ?? tabsBar.getBoundingClientRect().width;
      }
      activeRef.current.cleanup();
    } else {
      startWidth = restingWidthRef.current ?? tabsBar.getBoundingClientRect().width;
    }

    const targetWidth = tabsBar.getBoundingClientRect().width;
    restingWidthRef.current = targetWidth;
    const dx = startWidth - targetWidth;

    if (Math.abs(dx) < 1 || prefersReducedMotion(reduceMotion) || typeof content.animate !== 'function') {
      return;
    }

    const totalWidth = parentRect?.width ?? 0;
    let anim: Animation;
    let cleanupImpl: () => void;

    if (position === 'left') {
      const borderColor = getComputedStyle(tabsBar).borderRightColor;
      if (dx < 0 && totalWidth > 0) {
        // 展开：内容区保持原宽至滑出结束，动画全程零 ResizeObserver
        content.style.flex = 'none';
        content.style.width = `${Math.max(0, totalWidth - startWidth)}px`;
      } else if (dx > 0) {
        // 收起：页签栏底色带临时补齐收起差值，内容区暂锁原宽滑过其上
        tabsBar.style.width = `${targetWidth + dx}px`;
        tabsBar.style.marginRight = `${-dx}px`;
        if (totalWidth > 0) {
          content.style.flex = 'none';
          content.style.width = `${Math.max(0, totalWidth - startWidth)}px`;
          content.style.marginRight = 'auto';
        }
      }
      content.style.zIndex = '2';
      content.style.boxShadow = `-1px 0 0 ${borderColor}`;
      content.style.willChange = 'transform';

      anim = content.animate(
        [
          { transform: `translate3d(${dx}px, 0, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: SIDE_TABS_TRANSITION_MS, easing: SIDE_TABS_TRANSITION_EASING },
      );
      cleanupImpl = () => {
        tabsBar.style.width = '';
        tabsBar.style.marginRight = '';
        content.style.flex = '';
        content.style.width = '';
        content.style.marginRight = '';
        content.style.zIndex = '';
        content.style.boxShadow = '';
        content.style.willChange = '';
      };
    } else {
      // 右侧页签栏：展开（dx < 0）向左滑入；收起（dx > 0）先补齐原宽再向右滑出，内容区动画结束一次重排
      if (totalWidth > 0) {
        content.style.flex = 'none';
        content.style.width = `${Math.max(0, totalWidth - startWidth)}px`;
        content.style.marginRight = 'auto';
      }
      if (dx < 0) {
        tabsBar.style.marginLeft = `${dx}px`;
      } else {
        tabsBar.style.width = `${targetWidth + dx}px`;
        tabsBar.style.marginLeft = `${-dx}px`;
      }
      tabsBar.style.zIndex = '2';
      tabsBar.style.willChange = 'transform';

      anim = tabsBar.animate(
        dx < 0
          ? [{ transform: `translate3d(${-dx}px, 0, 0)` }, { transform: 'translate3d(0, 0, 0)' }]
          : [{ transform: 'translate3d(0, 0, 0)' }, { transform: `translate3d(${dx}px, 0, 0)` }],
        { duration: SIDE_TABS_TRANSITION_MS, easing: SIDE_TABS_TRANSITION_EASING },
      );
      cleanupImpl = () => {
        tabsBar.style.width = '';
        tabsBar.style.marginLeft = '';
        tabsBar.style.zIndex = '';
        tabsBar.style.willChange = '';
        content.style.flex = '';
        content.style.width = '';
        content.style.marginRight = '';
      };
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener('resize', handleResize);
      if (activeRef.current?.cleanup === cleanup) activeRef.current = null;
      anim.cancel();
      cleanupImpl();
      if (tabsBarRef.current) {
        restingWidthRef.current = tabsBarRef.current.getBoundingClientRect().width;
      }
    };
    const handleResize = () => cleanup();

    activeRef.current = { anim, cleanup };
    anim.onfinish = cleanup;
    anim.oncancel = cleanup;
    window.addEventListener('resize', handleResize, { passive: true });
  }, [tabsBarRef, contentRef, position, collapsed, active, reduceMotion]);

  useLayoutEffect(() => () => {
    activeRef.current?.cleanup();
  }, []);
}
