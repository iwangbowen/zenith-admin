/**
 * 下滑隐藏顶栏的滚动判定。
 *
 * 四个容易出错的点：
 * 1. 关闭偏好时无论滚到哪里都不能收起；
 * 2. 向上滚动、回到顶部要立刻展开，不能等滚到底才恢复；
 * 3. 切页恢复滚动位置的程序化跳转不能被当成「下滑」；
 * 4. 收起态走布局根节点的 class（不是 React state），React 重建 className 后下次滚动要补回来。
 */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useAutoHideHeader } from './useAutoHideHeader';

const HIDDEN_CLASS = 'admin-layout--header-hidden';

function setup(enabled = true) {
  const layout = document.createElement('div');
  layout.className = 'admin-layout';
  const container = document.createElement('div');
  container.className = 'admin-content';
  layout.appendChild(container);
  document.body.appendChild(layout);
  const ref = { current: container };
  const hook = renderHook(
    ({ on, resetKey }: { on: boolean; resetKey: string }) => useAutoHideHeader(on, ref, resetKey),
    { initialProps: { on: enabled, resetKey: '/a' } },
  );
  const scrollTo = (top: number) => {
    act(() => {
      container.scrollTop = top;
      container.dispatchEvent(new Event('scroll'));
    });
  };
  const hidden = () => layout.classList.contains(HIDDEN_CLASS);
  return { hook, scrollTo, hidden, layout };
}

describe('useAutoHideHeader', () => {
  it('默认关闭时始终展开', () => {
    const { scrollTo, hidden } = setup(false);
    scrollTo(600);
    expect(hidden()).toBe(false);
  });

  it('下滑收起，上滑与回到顶部展开', () => {
    const { scrollTo, hidden } = setup();
    scrollTo(120);
    expect(hidden()).toBe(true);
    scrollTo(80);
    expect(hidden()).toBe(false);
    scrollTo(180);
    expect(hidden()).toBe(true);
    scrollTo(0);
    expect(hidden()).toBe(false);
  });

  it('少量滚动不触发收起', () => {
    const { scrollTo, hidden } = setup();
    scrollTo(40);
    expect(hidden()).toBe(false);
  });

  it('程序化跳转与路由切换后保持展开', () => {
    const { hook, scrollTo, hidden } = setup();
    scrollTo(120);
    expect(hidden()).toBe(true);
    hook.rerender({ on: true, resetKey: '/b' });
    expect(hidden()).toBe(false);

    scrollTo(1200);
    expect(hidden()).toBe(false);
  });

  it('React 重建 className 后下一次滚动补回收起态', () => {
    const { scrollTo, hidden, layout } = setup();
    scrollTo(120);
    expect(hidden()).toBe(true);
    // 模拟布局因其他状态重渲染：class 被覆盖回初始值
    layout.className = 'admin-layout admin-layout--auto-hide-header';
    expect(hidden()).toBe(false);
    scrollTo(200);
    expect(hidden()).toBe(true);
  });

  it('关闭偏好后移除收起态', () => {
    const { hook, scrollTo, hidden } = setup();
    scrollTo(120);
    expect(hidden()).toBe(true);
    hook.rerender({ on: false, resetKey: '/a' });
    expect(hidden()).toBe(false);
  });
});
