import { useEffect, type RefObject } from 'react';

/** 收起态属性：挂在顶栏节点自身，避免改动 .admin-layout 根类名引发整页子树样式重算，也不受 React 重建 className 覆盖 */
const HIDDEN_ATTR = 'data-header-hidden';
/** 内容滚动超过该距离才允许收起，避免页面轻微滚动就抖动 */
const HIDE_THRESHOLD = 64;
/** 单次滚动事件跳动超过该值视为程序化跳转（切页恢复滚动位置），不改变显隐 */
const JUMP_THRESHOLD = 200;
/** 判定为「向下 / 向上滚动」的最小位移，过滤触控板抖动 */
const MIN_DELTA = 6;
/** 回到顶部附近始终展开 */
const TOP_RESET = 8;

const HEADER_TRANSITION_MS = 200;
const HEADER_TRANSITION_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

function prefersReducedMotion(layout: HTMLElement): boolean {
  if (layout.classList.contains('admin-layout--reduce-motion')) return true;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function setHeaderHiddenAttr(header: HTMLElement, hidden: boolean) {
  if (hidden) header.setAttribute(HIDDEN_ATTR, '');
  else header.removeAttribute(HIDDEN_ATTR);
}

/** 收集顶栏下方参与纵向位移的流内兄弟（不含固定在底部的标签栏与脱离文档流的浮层）。 */
function collectSlidingSiblings(header: HTMLElement): { siblings: HTMLElement[]; flexSibling: HTMLElement | null } {
  const siblings: HTMLElement[] = [];
  let flexSibling: HTMLElement | null = null;
  let el = header.nextElementSibling;
  while (el) {
    if (el instanceof HTMLElement) {
      const pos = getComputedStyle(el).position;
      const isBottomTabs = el.classList.contains('admin-tabs-bar--bottom')
        || el.classList.contains('admin-tabs-autohide-anchor--bottom');
      if ((pos === 'static' || pos === 'relative' || pos === 'sticky') && !isBottomTabs) {
        siblings.push(el);
        if (
          el.classList.contains('admin-content')
          || el.classList.contains('admin-tabs-side-body')
          || el.classList.contains('admin-body')
        ) {
          flexSibling = el;
        }
      }
    }
    el = el.nextElementSibling;
  }
  return { siblings, flexSibling };
}

/**
 * 下滑隐藏顶栏：内容区向下滚动后收起顶栏，向上滚动或回到顶部时立即展开。
 *
 * 直接在顶栏 DOM 上切换 `data-header-hidden` 并通过 Web Animations API 的 `translate3d`
 * 在 GPU 合成器线程驱动过渡：不走 React state（避免整页重渲染），不改 `.admin-layout`
 * 根类名（避免长表格子树样式失效），也不走 `transition: margin-top`（避免每帧布局重排）。
 */
export function useAutoHideHeader(
  enabled: boolean,
  containerRef: RefObject<HTMLElement | null>,
  resetKey?: string,
): void {
  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    const layout = container?.closest<HTMLElement>('.admin-layout');
    if (!container || !layout) return;
    let hidden = false;
    let activeCleanup: (() => void) | null = null;
    const findHeader = () => layout.querySelector<HTMLElement>('.admin-header, .admin-topbar');

    const animateHeader = (next: boolean) => {
      const header = findHeader();
      const parent = header?.parentElement;
      if (!header || !parent) return;
      if (prefersReducedMotion(layout) || typeof header.animate !== 'function') {
        activeCleanup?.();
        setHeaderHiddenAttr(header, next);
        return;
      }

      // 读阶段集中在 DOM 写之前，避免切换属性后再读布局造成二次重排
      const parentTop = parent.getBoundingClientRect().top;
      const headerRect = header.getBoundingClientRect();
      const startTop = headerRect.top - parentTop;
      const headerHeight = headerRect.height;
      const startOpacity = Number.parseFloat(getComputedStyle(header).opacity) || (next ? 1 : 0);
      const { siblings, flexSibling } = collectSlidingSiblings(header);

      const targetTop = next ? -headerHeight : 0;
      const dy = startTop - targetTop;

      activeCleanup?.();
      setHeaderHiddenAttr(header, next);
      if (Math.abs(dy) < 1) return;

      // 展开（dy < 0）：同帧写负底边距保持内容区高度不变，消除动画期间底边空隙与高度重排
      if (dy < 0 && flexSibling) {
        flexSibling.style.marginBottom = `${dy}px`;
      }

      const animatedEls = [header, ...siblings];
      for (const el of animatedEls) el.style.willChange = 'transform';

      const animations: Animation[] = [];
      const targetOpacity = next ? 0 : 1;
      animations.push(
        header.animate(
          [
            { transform: `translate3d(0, ${dy}px, 0)`, opacity: startOpacity },
            { transform: 'translate3d(0, 0, 0)', opacity: targetOpacity },
          ],
          { duration: HEADER_TRANSITION_MS, easing: HEADER_TRANSITION_EASING },
        ),
      );
      for (const el of siblings) {
        animations.push(
          el.animate(
            [
              { transform: `translate3d(0, ${dy}px, 0)` },
              { transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: HEADER_TRANSITION_MS, easing: HEADER_TRANSITION_EASING },
          ),
        );
      }

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (activeCleanup === cleanup) activeCleanup = null;
        for (const anim of animations) anim.cancel();
        for (const el of animatedEls) el.style.willChange = '';
        if (flexSibling) flexSibling.style.marginBottom = '';
      };
      activeCleanup = cleanup;
      animations[0].onfinish = cleanup;
      animations[0].oncancel = cleanup;
    };

    const apply = (next: boolean, animate: boolean) => {
      hidden = next;
      if (animate) {
        animateHeader(next);
      } else {
        activeCleanup?.();
        const header = findHeader();
        if (header) setHeaderHiddenAttr(header, next);
      }
      // 收起使内容区变高时，页面底部的 scrollTop 可能被浏览器夹回，顺手同步基线避免误判成上滑
      last = container.scrollTop;
    };

    let last = container.scrollTop;
    apply(false, false);

    const handleScroll = () => {
      const top = container.scrollTop;
      const delta = top - last;
      last = top;
      const header = findHeader();
      if (header) setHeaderHiddenAttr(header, hidden);
      if (Math.abs(delta) > JUMP_THRESHOLD) return;
      if (top <= TOP_RESET) {
        if (hidden) apply(false, true);
        return;
      }
      if (delta > MIN_DELTA && top > HIDE_THRESHOLD) {
        if (!hidden) apply(true, true);
      } else if (delta < -MIN_DELTA) {
        if (hidden) apply(false, true);
      }
    };
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      activeCleanup?.();
      const header = findHeader();
      if (header) header.removeAttribute(HIDDEN_ATTR);
    };
    // resetKey 变化（切页）后重新订阅：从展开态开始，避免新页面一进来顶栏就是收起的
  }, [enabled, containerRef, resetKey]);
}
