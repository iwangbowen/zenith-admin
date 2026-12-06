import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@douyinfe/semi-ui', async () => {
  const React = await import('react');
  return {
    // 只保留 Tooltip 的显隐语义，避免单元测试加载完整 Semi 组件树。
    Tooltip: ({ children, visible, content }: { children: ReactNode; visible?: boolean; content?: ReactNode }) =>
      React.createElement(
        React.Fragment,
        null,
        visible ? React.createElement('span', { 'data-testid': 'cell-tooltip' }, content) : null,
        children,
      ),
    Image: () => null,
  };
});

import { CellContent } from './cell-render';

function mockTruncation(el: Element) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: 200 });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: 100 });
}

describe('CellContent tooltip', () => {
  afterEach(() => cleanup());

  it('完整文本被截断时，悬浮展示全量内容', async () => {
    render(<CellContent value="一段会被截断的完整单元格文本" kind="text" hasFk={false} />);

    const text = document.querySelector('.dg-cell-text');
    expect(text).not.toBeNull();
    mockTruncation(text!);

    fireEvent.mouseEnter(text!);
    await waitFor(() => expect(document.querySelector('[data-testid="cell-tooltip"]')).not.toBeNull());
    expect(document.querySelector('[data-testid="cell-tooltip"]')?.textContent).toContain('一段会被截断的完整单元格文本');

    fireEvent.mouseLeave(document.querySelector('.dg-cell-text')!);
    await waitFor(() => expect(document.querySelector('[data-testid="cell-tooltip"]')).toBeNull());
  });

  it('内容未溢出时不展示提示', async () => {
    render(<CellContent value="短文本" kind="text" hasFk={false} />);

    const text = document.querySelector('.dg-cell-text');
    expect(text).not.toBeNull();
    Object.defineProperty(text!, 'scrollWidth', { configurable: true, value: 80 });
    Object.defineProperty(text!, 'clientWidth', { configurable: true, value: 100 });

    fireEvent.mouseEnter(text!);
    await waitFor(() => expect(document.querySelector('.dg-cell-text')).not.toBeNull());
    expect(document.querySelector('[data-testid="cell-tooltip"]')).toBeNull();
  });

  it('移动到另一个单元格时，上一个浮层立即关闭', async () => {
    render(
      <>
        <CellContent value="第一个被截断的单元格文本" kind="text" hasFk={false} />
        <CellContent value="第二个被截断的单元格文本" kind="text" hasFk={false} />
      </>,
    );

    const cells = Array.from(document.querySelectorAll('.dg-cell-text'));
    expect(cells).toHaveLength(2);
    cells.forEach((el) => mockTruncation(el));

    fireEvent.mouseEnter(cells[0]);
    await waitFor(() =>
      expect(document.querySelector('[data-testid="cell-tooltip"]')?.textContent).toContain('第一个被截断的单元格文本'),
    );

    // 不触发 mouseleave，直接进入第二个单元格，验证旧浮层被主动关闭
    fireEvent.mouseEnter(cells[1]);
    await waitFor(() => expect(document.querySelectorAll('[data-testid="cell-tooltip"]')).toHaveLength(1));
    expect(document.querySelector('[data-testid="cell-tooltip"]')?.textContent).toContain('第二个被截断的单元格文本');
  });

  it('未收到 mouseenter 时，mousemove 也能展示提示', async () => {
    render(<CellContent value="只有移动事件也能触发的完整文本" kind="text" hasFk={false} />);

    const text = document.querySelector('.dg-cell-text')!;
    mockTruncation(text);

    fireEvent.mouseMove(text);
    await waitFor(() =>
      expect(document.querySelector('[data-testid="cell-tooltip"]')?.textContent).toContain(
        '只有移动事件也能触发的完整文本',
      ),
    );
  });
});
