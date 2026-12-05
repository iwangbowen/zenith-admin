import { useLayoutEffect, useRef, type RefObject } from 'react';

const SIDEBAR_TRANSITION_MS = 220;
const SIDEBAR_TRANSITION_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

function prefersReducedMotion(reduceMotion: boolean): boolean {
  if (reduceMotion) return true;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 侧边栏收起 / 展开的 GPU 合成过渡（FLIP）：
 * 传统 CSS `transition: width` 会在每一帧触发主内容区重排与表格 ResizeObserver 回调，
 * 在长表格页会连续阻塞主线程数百毫秒。
 * 改为侧边栏一次切换目标宽度，主内容区以 `translate3d` 在合成器线程滑动遮罩/掀开侧栏：
 * - 展开时锁定主内容区原宽至动画结束，动画期间零 ResizeObserver 触发；
 * - 收起时用负外边距临时延展侧栏底色带，主内容区滑过其上，右侧不露白边；
 * - 动画中途再次切换会从当前视觉位置平滑反向。
 */
export function useSidebarTransition(
  sidebarRef: RefObject<HTMLElement | null>,
  mainRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  transitionKey: string | boolean,
  reduceMotion: boolean,
) {
  const prevKeyRef = useRef(transitionKey);
  const prevSidebarElRef = useRef<HTMLElement | null>(null);
  const restingWidthRef = useRef<number | null>(null);
  const activeRef = useRef<{ anim: Animation; cleanup: () => void } | null>(null);

  useLayoutEffect(() => {
    const sidebar = sidebarRef.current;
    const main = mainRef.current;
    const content = contentRef.current;
    const prevKey = prevKeyRef.current;
    const prevSidebarEl = prevSidebarElRef.current;
    prevKeyRef.current = transitionKey;
    prevSidebarElRef.current = sidebar;

    if (!sidebar || !main) {
      activeRef.current?.cleanup();
      restingWidthRef.current = null;
      return;
    }

    // 侧边栏根节点替换（如切换单列 / 双列布局）或 key 未变化时只同步基准宽度，不做跨布局过渡
    if (prevSidebarEl !== sidebar || prevKey === transitionKey) {
      if (prevSidebarEl !== sidebar) activeRef.current?.cleanup();
      if (!activeRef.current) {
        restingWidthRef.current = sidebar.getBoundingClientRect().width;
      }
      return;
    }

    const parentLeft = main.parentElement?.getBoundingClientRect().left ?? 0;
    let startWidth: number;
    if (activeRef.current) {
      startWidth = main.getBoundingClientRect().left - parentLeft;
      activeRef.current.cleanup();
    } else {
      startWidth = restingWidthRef.current ?? sidebar.getBoundingClientRect().width;
    }

    const targetWidth = sidebar.getBoundingClientRect().width;
    restingWidthRef.current = targetWidth;
    const dx = startWidth - targetWidth;

    if (Math.abs(dx) < 1 || prefersReducedMotion(reduceMotion) || typeof main.animate !== 'function') {
      return;
    }

    const bodyWidth = main.parentElement?.getBoundingClientRect().width ?? 0;
    const borderColor = getComputedStyle(sidebar).borderRightColor;

    // 展开（dx < 0）：主内容区保持原宽度直到滑出结束，动画全程零布局重排与 ResizeObserver
    // 收起（dx > 0）：侧栏底色带临时补齐收起差值（负右边距不改变 flex 占位），顶栏/标签栏立即铺满，
    // 内容区则暂锁原宽度至滑入结束，避免长表格 ResizeObserver 抢在首帧前阻塞主线程。
    if (dx < 0 && bodyWidth > 0) {
      main.style.flex = 'none';
      main.style.width = `${Math.max(0, bodyWidth - startWidth)}px`;
    } else if (dx > 0) {
      sidebar.style.width = `${targetWidth + dx}px`;
      sidebar.style.marginRight = `${-dx}px`;
      if (content) {
        const prevContentWidth = content.getBoundingClientRect().width - dx;
        if (prevContentWidth > 0) {
          content.style.width = `${prevContentWidth}px`;
          if (content.parentElement !== main) {
            content.style.flex = 'none';
            content.style.marginRight = 'auto';
          }
        }
      }
    }

    main.style.position = 'relative';
    main.style.zIndex = '2';
    main.style.boxShadow = `-1px 0 0 ${borderColor}`;
    main.style.willChange = 'transform';

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener('resize', handleResize);
      if (activeRef.current?.cleanup === cleanup) activeRef.current = null;
      anim.cancel();
      sidebar.style.width = '';
      sidebar.style.marginRight = '';
      main.style.flex = '';
      main.style.width = '';
      main.style.position = '';
      main.style.zIndex = '';
      main.style.boxShadow = '';
      main.style.willChange = '';
      if (content) {
        content.style.width = '';
        content.style.flex = '';
        content.style.marginRight = '';
      }
      if (sidebarRef.current) {
        restingWidthRef.current = sidebarRef.current.getBoundingClientRect().width;
      }
    };
    const handleResize = () => cleanup();

    const anim = main.animate(
      [
        { transform: `translate3d(${dx}px, 0, 0)` },
        { transform: 'translate3d(0, 0, 0)' },
      ],
      { duration: SIDEBAR_TRANSITION_MS, easing: SIDEBAR_TRANSITION_EASING },
    );
    activeRef.current = { anim, cleanup };
    anim.onfinish = cleanup;
    anim.oncancel = cleanup;
    window.addEventListener('resize', handleResize, { passive: true });
  }, [sidebarRef, mainRef, contentRef, transitionKey, reduceMotion]);

  useLayoutEffect(() => () => {
    activeRef.current?.cleanup();
  }, []);
}
