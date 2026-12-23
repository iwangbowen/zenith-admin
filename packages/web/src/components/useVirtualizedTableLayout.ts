import { useEffect, useMemo, useRef, useState } from 'react';
import type { Data, TableProps } from '@douyinfe/semi-ui/lib/es/table';

export function useVirtualizedTableLayout<RecordType extends Data>(
  { virtualized, scroll: tableScroll, dataSource, expandedRowKeys }: TableProps<RecordType>,
  fitVirtualizedHeight: boolean,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fitted = Boolean(virtualized && fitVirtualizedHeight);
  const [virtualizedHeight, setVirtualizedHeight] = useState(1);
  const scroll = useMemo(
    () => (fitted ? { ...tableScroll, y: virtualizedHeight } : tableScroll),
    [fitted, tableScroll, virtualizedHeight],
  );
  // 虚拟化表格：Semi 把 scroll.x 写成 wrapper 宽度（非最小宽度），铺满容器必须量出容器宽度；
  // 各列之和要按 body 可视宽度（clientWidth）给——行宽等于各列之和，纵向滚动条又占在 body 内部。
  // 记「Semi wrapper 宽 − body 可视宽」为 chrome（边框 + 滚动条），容器变化时用它一次渲染到位；
  // body 观察器只在滚动条出现 / 消失时校正 chrome。
  const [virtualizedWrapperWidth, setVirtualizedWrapperWidth] = useState(0);
  const [virtualizedChrome, setVirtualizedChrome] = useState(0);
  useEffect(() => {
    const el = rootRef.current;
    if (!virtualized || !el) return;
    const observer = new ResizeObserver((entries) => {
      const width = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (width > 0) setVirtualizedWrapperWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [virtualized]);
  useEffect(() => {
    const root = rootRef.current;
    if (!virtualized || !root) return;
    let observedBody: HTMLElement | null = null;
    // 每次都重新查 body：Semi 在 scroll / 数据变化时可能重建 body 元素，缓存引用会指向已卸载节点
    const measure = () => {
      const body = root.querySelector<HTMLElement>('.semi-table-body');
      if (bodyObserver && body !== observedBody) {
        if (observedBody) bodyObserver.unobserve(observedBody);
        if (body) bodyObserver.observe(body, { box: 'border-box' });
        observedBody = body;
      }
      const wrapper = body?.closest<HTMLElement>('.semi-table-wrapper');
      if (!body || !wrapper) return;
      // 外层容器可能已因全屏或外部滚动条改变尺寸，Semi wrapper 仍是上一次渲染的宽度。
      // 从同一张表读取两端的宽度，避免把这个差值或全屏容器的内边距算成滚动条占位。
      setVirtualizedChrome(Math.max(0, wrapper.offsetWidth - body.clientWidth));
    };
    const bodyObserver = fitted
      ? new ResizeObserver(([entry]) => {
          const height = Math.floor(entry.borderBoxSize[0].blockSize);
          if (height > 0) setVirtualizedHeight(height);
          measure();
        })
      : undefined;
    measure();
    // 纵向滚动条随虚拟列表内容高度出现 / 消失，body 自身盒子尺寸不变、ResizeObserver 不会触发，
    // 靠子树变更（行渲染 / 数据到达 / body 重建）驱动重新度量，按帧节流
    let frame = 0;
    const mutationObserver = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    });
    mutationObserver.observe(root, { childList: true, subtree: true });
    return () => {
      mutationObserver.disconnect();
      bodyObserver?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [virtualized, fitted, dataSource, expandedRowKeys, tableScroll?.y]);

  return { rootRef, fitted, scroll, virtualizedWrapperWidth, virtualizedChrome };
}
