/**
 * 网格视图：基于 @tanstack/react-virtual 的按行虚拟滚动（行高固定，容器宽度自适应列数）。
 * 卡片高度 VG_CARD_H 与公共 `.file-grid-card` 的 height 保持一致。
 */
import React from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useElementSize } from '@/hooks/useElementSize';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { getFileIcon, getFolderIcon } from '@/utils/fileIcons';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { FileGridCardShell } from '@/components/file-views';
import type { FsEntry } from '../types';
import { formatBytes } from '@zenith/shared/core';

interface GridCardProps {
  entry: FsEntry;
  selected: boolean;
  cut?: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

function FsGridCard({ entry, selected, cut, onSelect, onOpen, onContextMenu }: Readonly<GridCardProps>) {
  const isDir = entry.type === 'dir';
  const iconId = isDir ? getFolderIcon(entry.name, false) : getFileIcon(entry.name);
  return (
    <FileGridCardShell
      selected={selected}
      muted={cut}
      ariaLabel={entry.name}
      title={entry.name}
      meta={isDir ? EMPTY_PLACEHOLDER : formatBytes(entry.size)}
      onActivate={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
      }}
      onContextMenu={onContextMenu}
      media={
        <span className="file-grid-card__icon">
          <FileTypeIcon icon={iconId} size={34} />
        </span>
      }
    />
  );
}

const VG_CARD_MIN_W = 104; // 每卡最小宽（px）
const VG_CARD_H = 112; // 每卡固定高度（必须与公共 .file-grid-card height 一致）
const VG_GAP = 6; // 横纵间距
const VG_PAD = 8; // 容器内边距
const VG_OVERSCAN = 2; // 上下额外渲染行数

interface VirtualGridProps {
  readonly entries: FsEntry[];
  readonly selectedPaths: Set<string>;
  readonly cutPaths?: Set<string>;
  readonly onSelect: (path: string) => void;
  readonly onOpen: (entry: FsEntry) => void;
  readonly onContextMenu: (e: React.MouseEvent, entry: FsEntry) => void;
}

export default function VirtualGrid({
  entries,
  selectedPaths,
  cutPaths,
  onSelect,
  onOpen,
  onContextMenu,
}: Readonly<VirtualGridProps>) {
  const { ref: containerRef, width } = useElementSize<HTMLDivElement>();
  const cols = width > 0 ? Math.max(1, Math.floor((width - VG_PAD * 2 + VG_GAP) / (VG_CARD_MIN_W + VG_GAP))) : 0;
  const rowCount = cols > 0 ? Math.ceil(entries.length / cols) : 0;
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => containerRef.current,
    estimateSize: () => VG_CARD_H,
    gap: VG_GAP,
    overscan: VG_OVERSCAN,
    paddingStart: VG_PAD,
    paddingEnd: VG_PAD,
  });

  return (
    <div ref={containerRef} style={{ height: '100%', overflowY: 'auto' }}>
      {cols > 0 && (
        <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
          {rowVirtualizer.getVirtualItems().map((row) => (
            <div
              key={row.key}
              style={{
                position: 'absolute',
                top: 0,
                left: VG_PAD,
                right: VG_PAD,
                height: VG_CARD_H,
                transform: `translateY(${row.start}px)`,
                display: 'grid',
                gridTemplateColumns: `repeat(${cols}, 1fr)`,
                gap: VG_GAP,
                justifyItems: 'center',
              }}
            >
              {Array.from({ length: cols }, (_, ci) => {
                const idx = row.index * cols + ci;
                if (idx >= entries.length) return <div key={`empty-${ci}`} />;
                const e = entries[idx];
                return (
                  <FsGridCard
                    key={e.path}
                    entry={e}
                    selected={selectedPaths.has(e.path)}
                    cut={cutPaths?.has(e.path)}
                    onSelect={() => onSelect(e.path)}
                    onOpen={() => onOpen(e)}
                    onContextMenu={(ev) => onContextMenu(ev, e)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
