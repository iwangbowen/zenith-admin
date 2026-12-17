import { Plus } from 'lucide-react';
import type { DataGridColumn } from './types';
import { ROW_NUMBER_WIDTH } from './column-width';

export interface DataGridQuickEntryRowProps {
  visibleColumns: DataGridColumn[];
  widths: number[];
  pinnedLefts: Array<number | undefined>;
  rowHeight: number;
  top: number;
  onStartEdit: (colIndex: number) => void;
}

export function DataGridQuickEntryRow({
  visibleColumns,
  widths,
  pinnedLefts,
  rowHeight,
  top,
  onStartEdit,
}: DataGridQuickEntryRowProps) {
  return (
    <div
      className="dg-row dg-quick-entry"
      style={{ transform: `translateY(${top}px)`, height: rowHeight }}
    >
      <div className="dg-rownum dg-quick-entry__rownum" style={{ width: ROW_NUMBER_WIDTH, height: rowHeight }}>
        <Plus size={13} />
      </div>
      {visibleColumns.map((col, ci) => {
        const pinned = pinnedLefts[ci] !== undefined;
        return (
          <div
            key={col.name}
            className={`dg-cell dg-quick-entry__cell${pinned ? ' dg-cell--pinned' : ''}`}
            style={{ width: widths[ci], height: rowHeight, left: pinnedLefts[ci] }}
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              onStartEdit(ci);
            }}
          >
            {ci === 0 && <span className="dg-quick-entry__placeholder">点击新增一行…</span>}
          </div>
        );
      })}
    </div>
  );
}
