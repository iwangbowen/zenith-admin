import { useEffect, type RefObject } from 'react';

/** 收起态类名：加在布局根元素上，由 CSS 负责顶栏位移 */
const HIDDEN_CLASS = 'admin-layout--header-hidden';
/** 内容滚动超过该距离才允许收起，避免页面轻微滚动就抖动 */
const HIDE_THRESHOLD = 64;
/** 单次滚动事件跳动超过该值视为程序化跳转（切页恢复滚动位置），不改变显隐 */
const JUMP_THRESHOLD = 200;
/** 判定为「向下 / 向上滚动」的最小位移，过滤触控板抖动 */
const MIN_DELTA = 6;
/** 回到顶部附近始终展开 */
const TOP_RESET = 8;

/**
 * 下滑隐藏顶栏：内容区向下滚动后收起顶栏，向上滚动或回到顶部时立即展开。
 *
 * 这里刻意直接改布局根元素的 class，而不是走 React state：滚动过程中 setState 会让
 * AdminLayout 整棵树重渲染，正打开的重页面（如几十行的策略表）一次就要几百毫秒，
 * 滑动会明显卡顿。CSS 过渡只依赖这个 class，因此不需要经过 React。
 *
 * React 重渲染会按 className 重建布局根节点的 class，所以每次滚动都按期望值补一次
 * （同值 toggle 不会触发样式重算）。关闭偏好或卸载时清除。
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
    const apply = (next: boolean) => {
      hidden = next;
      layout.classList.toggle(HIDDEN_CLASS, next);
    };
    apply(false);

    let last = container.scrollTop;
    const handleScroll = () => {
      const top = container.scrollTop;
      const delta = top - last;
      last = top;
      layout.classList.toggle(HIDDEN_CLASS, hidden);
      if (Math.abs(delta) > JUMP_THRESHOLD) return;
      if (top <= TOP_RESET) {
        if (hidden) apply(false);
        return;
      }
      if (delta > MIN_DELTA && top > HIDE_THRESHOLD) {
        if (!hidden) apply(true);
      } else if (delta < -MIN_DELTA) {
        if (hidden) apply(false);
      }
    };
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      layout.classList.remove(HIDDEN_CLASS);
    };
    // resetKey 变化（切页）后重新订阅：从展开态开始，避免新页面一进来顶栏就是收起的
  }, [enabled, containerRef, resetKey]);
}
