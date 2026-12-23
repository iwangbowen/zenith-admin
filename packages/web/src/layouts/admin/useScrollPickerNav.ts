import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 偏好面板里单行横向滚动的选择器（加载动画、标签页风格）：两侧翻页按钮的可用态与当前项定位。
 * scrollRef 用回调 ref：选择器随搜索 / 开关条件挂载时也能重新绑定滚动监听。
 * pauseOffscreen 开启时用 IntersectionObserver 直接在 DOM 上标记视口外条目（不触发 React 重渲染），
 * 让画廊中不可见的加载动画停止运行。
 */
export function useScrollPickerNav(activeValue: unknown, options?: Readonly<{ pauseOffscreen?: boolean }>) {
  const pauseOffscreen = options?.pauseOffscreen ?? false;
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [nav, setNav] = useState({ canPrev: false, canNext: false });

  useEffect(() => {
    if (!scrollEl) return;
    const update = () => {
      const canPrev = scrollEl.scrollLeft > 1;
      const canNext = scrollEl.scrollLeft + scrollEl.clientWidth < scrollEl.scrollWidth - 1;
      setNav((prev) => (prev.canPrev === canPrev && prev.canNext === canNext ? prev : { canPrev, canNext }));
    };
    update();
    scrollEl.addEventListener('scroll', update, { passive: true });
    return () => scrollEl.removeEventListener('scroll', update);
  }, [scrollEl]);

  // 视口与横向滚条裁切之外的预览项关闭动画；直接写 data-offscreen，滚动期间零 React 重渲染。
  useEffect(() => {
    if (!scrollEl || !pauseOffscreen || typeof IntersectionObserver !== 'function') return;
    const items = Array.from(scrollEl.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    for (const item of items) item.dataset.offscreen = 'true';
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const target = entry.target as HTMLElement;
          if (entry.isIntersecting) delete target.dataset.offscreen;
          else target.dataset.offscreen = 'true';
        }
      },
      { root: null, rootMargin: '40px 40px', threshold: 0 },
    );
    for (const item of items) observer.observe(item);
    return () => {
      observer.disconnect();
      for (const item of items) delete item.dataset.offscreen;
    };
  }, [scrollEl, pauseOffscreen]);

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

  const scrollPage = useCallback(
    (direction: 1 | -1) => {
      scrollEl?.scrollBy({ left: direction * scrollEl.clientWidth, behavior: 'smooth' });
    },
    [scrollEl],
  );

  return { scrollRef: setScrollEl, activeRef, nav, scrollPage };
}
