import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 偏好面板里单行横向滚动的选择器（加载动画、标签页风格）：两侧翻页按钮的可用态与当前项定位。
 * scrollRef 用回调 ref：选择器随搜索 / 开关条件挂载时也能重新绑定滚动监听。
 */
export function useScrollPickerNav(activeValue: unknown) {
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [nav, setNav] = useState({ canPrev: false, canNext: false });

  useEffect(() => {
    if (!scrollEl) return;
    const update = () => setNav({
      canPrev: scrollEl.scrollLeft > 1,
      canNext: scrollEl.scrollLeft + scrollEl.clientWidth < scrollEl.scrollWidth - 1,
    });
    update();
    scrollEl.addEventListener('scroll', update, { passive: true });
    return () => scrollEl.removeEventListener('scroll', update);
  }, [scrollEl]);

  // 当前选中项始终滚入可见区（初次打开即定位，不做平滑滚动避免与抽屉动效打架）。
  // 这里只改选择器容器自身的 scrollLeft：scrollIntoView 会连带滚动每一个可滚动祖先，
  // 并推抽屉正文一起动——一打开偏好设置就被拽到选择器那一屏。
  useEffect(() => {
    const active = activeRef.current;
    if (!scrollEl || !active) return;
    const elRect = scrollEl.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.left < elRect.left) scrollEl.scrollLeft -= elRect.left - activeRect.left;
    else if (activeRect.right > elRect.right) scrollEl.scrollLeft += activeRect.right - elRect.right;
  }, [scrollEl, activeValue]);

  const scrollPage = useCallback((direction: 1 | -1) => {
    scrollEl?.scrollBy({ left: direction * scrollEl.clientWidth, behavior: 'smooth' });
  }, [scrollEl]);

  return { scrollRef: setScrollEl, activeRef, nav, scrollPage };
}
