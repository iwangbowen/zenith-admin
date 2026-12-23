import { memo, useEffect, useRef, useState } from 'react';
import { Image as SemiImage, Tooltip } from '@douyinfe/semi-ui';
import { ArrowUpRight, Image as ImageIcon, Maximize2 } from 'lucide-react';
import type { CellKind } from './grid-format';
import { displayValue, hasDetail, isImageUrl } from './grid-format';

interface TooltipOwner {
  close: () => void;
}

/**
 * 悬浮提示全局单例：指针在两格之间移动时，浏览器可能漏发 mouseleave，
 * 因此任一单元格开始悬浮就主动关掉上一个，保证同一时刻只存在一个浮层。
 */
let activeTooltipOwner: TooltipOwner | null = null;

function activateTooltip(owner: TooltipOwner) {
  if (activeTooltipOwner && activeTooltipOwner !== owner) activeTooltipOwner.close();
  activeTooltipOwner = owner;
}

function releaseTooltip(owner: TooltipOwner) {
  if (activeTooltipOwner === owner) activeTooltipOwner = null;
}

interface CellContentProps {
  value: unknown;
  kind: CellKind;
  preview?: boolean;
  hasFk: boolean;
  onDetail?: () => void;
  onFk?: () => void;
}

/** 单元格内容：类型化展示 + hover 角标（详情 / FK 跳转 / 图片预览） */
export const CellContent = memo(function CellContent({
  value,
  kind,
  preview,
  hasFk,
  onDetail,
  onFk,
}: CellContentProps) {
  const [previewVisible, setPreviewVisible] = useState(false);
  const [activeTooltip, setActiveTooltip] = useState<string | null>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const ownerRef = useRef<TooltipOwner | null>(null);
  // owner 只创建一次；close 通过稳定的 setState 关闭自身浮层
  ownerRef.current ??= { close: () => setActiveTooltip(null) };
  const owner = ownerRef.current;

  useEffect(() => () => releaseTooltip(owner), [owner]);

  // 滚动或滚轮时锚点会失效，直接收起当前提示
  useEffect(() => {
    if (!activeTooltip) return;
    const close = () => {
      setActiveTooltip(null);
      releaseTooltip(owner);
    };
    window.addEventListener('wheel', close, { passive: true });
    document.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('wheel', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [activeTooltip, owner]);

  let body: React.ReactNode;
  if (value === null || value === undefined) {
    body = <span className="dg-null">NULL</span>;
  } else if (kind === 'bool') {
    body = <span className={`dg-bool dg-bool--${value ? 'true' : 'false'}`}>{value ? 'true' : 'false'}</span>;
  } else if (kind === 'json' || typeof value === 'object') {
    body = <span className="dg-json">{displayValue(value, kind)}</span>;
  } else {
    body = displayValue(value, kind);
  }

  const showDetail = onDetail && hasDetail(value, kind);
  const showFk = onFk && hasFk && value !== null && value !== undefined;
  const showImage = isImageUrl(value);
  const fullText = value === null || value === undefined ? '' : displayValue(value, kind);

  const handleTextEnter = (e: React.MouseEvent<HTMLSpanElement>) => {
    // 拖选单元格时收起提示
    if (e.buttons !== 0) {
      setActiveTooltip(null);
      releaseTooltip(owner);
      return;
    }
    // 当前已是本单元格的浮层，无需重复测量
    if (activeTooltipOwner === owner) return;
    // 进入任意单元格先关掉上一个浮层，避免快速移动时残留
    activateTooltip(owner);
    const el = textRef.current;
    if (!el || !fullText) return;
    if (preview) setActiveTooltip('长字段预览 · 打开详情查看完整值');
    else if (el.scrollWidth > el.clientWidth + 1) setActiveTooltip(fullText);
  };

  const handleTextLeave = () => {
    setActiveTooltip(null);
    releaseTooltip(owner);
  };

  const textNode = (
    <span
      ref={textRef}
      className="dg-cell-text"
      tabIndex={-1}
      onMouseEnter={handleTextEnter}
      onMouseMove={handleTextEnter}
      onMouseLeave={handleTextLeave}
    >
      {body}
    </span>
  );

  return (
    <>
      {activeTooltip ? (
        <Tooltip trigger="custom" visible content={activeTooltip} position="top" className="dg-cell-tooltip">
          {textNode}
        </Tooltip>
      ) : (
        textNode
      )}
      {(showDetail || showFk || showImage) && (
        <span className="dg-cell-actions">
          {showImage && (
            <button
              type="button"
              className="dg-cell-action"
              title="预览图片"
              onClick={(e) => {
                e.stopPropagation();
                setPreviewVisible(true);
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <ImageIcon size={12} />
            </button>
          )}
          {showFk && (
            <button
              type="button"
              className="dg-cell-action"
              title="跳转到引用表"
              onClick={(e) => {
                e.stopPropagation();
                onFk();
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <ArrowUpRight size={12} />
            </button>
          )}
          {showDetail && (
            <button
              type="button"
              className="dg-cell-action"
              title="查看详情"
              onClick={(e) => {
                e.stopPropagation();
                onDetail();
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <Maximize2 size={12} />
            </button>
          )}
        </span>
      )}
      {showImage && previewVisible && (
        <SemiImage
          src={value}
          style={{ display: 'none' }}
          preview={{
            visible: true,
            src: value,
            onVisibleChange: (v: boolean) => {
              if (!v) setPreviewVisible(false);
            },
          }}
        />
      )}
    </>
  );
});
