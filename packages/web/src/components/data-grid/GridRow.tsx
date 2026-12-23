import { memo, useMemo } from 'react';
import type { CellPos, DataGridColumn, SelectionState } from './types';
import { isNumericKind, type CellKind } from './grid-format';
import { ROW_NUMBER_WIDTH } from './column-width';
import { EMPTY_SELECTION, isCellSelected } from './useGridSelection';
import { CellContent } from './cell-render';
import { previewColumnsOf } from './row-version';

// ─── 行组件 ───────────────────────────────────────────────────────────────────

export interface RowCallbacks {
  cellMouseDown: (pos: CellPos, shift: boolean, ctrl: boolean) => void;
  cellDragOver: (pos: CellPos) => void;
  cellDoubleClick: (rowIndex: number, columnName: string) => void;
  cellContextMenu: (e: React.MouseEvent, pos: CellPos) => void;
  rowNumMouseDown: (row: number, shift: boolean, ctrl: boolean) => void;
  rowNumContextMenu: (e: React.MouseEvent, row: number) => void;
  openDetail: (pos: CellPos) => void;
  fkClick: (columnName: string, value: unknown, rowIndex: number) => void;
}

export interface GridRowProps {
  rowIndex: number;
  row: Record<string, unknown>;
  columns: DataGridColumn[];
  kinds: CellKind[];
  widths: number[];
  pinnedLefts: Array<number | undefined>;
  rowHeight: number;
  /** 选中外观签名：变化才触发重渲染 */
  selSig: string;
  /** 暂存脏列签名（\u0001 分隔的列名），变化触发重渲染 */
  dirtySig: string;
  /** 行状态：新增行（绿）/ 删除标记行（红删除线） */
  rowStatus: 'clean' | 'new' | 'deleted';
  selectionRef: React.RefObject<SelectionState>;
  hasDetailHandler: boolean;
  hasFkHandler: boolean;
  cb: RowCallbacks;
}

export const GridRow = memo(
  function GridRow(props: GridRowProps) {
    const {
      rowIndex,
      row,
      columns,
      kinds,
      widths,
      pinnedLefts,
      rowHeight,
      dirtySig,
      rowStatus,
      selectionRef,
      hasDetailHandler,
      hasFkHandler,
      cb,
    } = props;
    const sel = selectionRef.current ?? EMPTY_SELECTION;
    const rowSelected = sel.rows.has(rowIndex);
    const previewColumns = previewColumnsOf(row);
    const dirtyCols = useMemo(() => (dirtySig ? new Set(dirtySig.split('\u0001')) : null), [dirtySig]);

    let rowCls = 'dg-row';
    if (rowIndex % 2 === 1) rowCls += ' dg-row--odd';
    if (rowStatus === 'new') rowCls += ' dg-row--new';
    else if (rowStatus === 'deleted') rowCls += ' dg-row--deleted';

    return (
      <div
        className={rowCls}
        style={{ transform: `translateY(${rowIndex * rowHeight}px)`, height: rowHeight }}
        data-row={rowIndex}
      >
        <div
          className={`dg-rownum${rowSelected ? ' dg-rownum--selected' : ''}`}
          style={{ width: ROW_NUMBER_WIDTH, height: rowHeight }}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            cb.rowNumMouseDown(rowIndex, e.shiftKey, e.ctrlKey || e.metaKey);
          }}
          onContextMenu={(e) => cb.rowNumContextMenu(e, rowIndex)}
        >
          {rowStatus === 'new' ? '+' : rowIndex + 1}
        </div>
        {columns.map((col, ci) => {
          const value = row[col.name];
          const selected = isCellSelected(sel, rowIndex, ci);
          const active = sel.anchor?.row === rowIndex && sel.anchor.col === ci;
          const pinned = pinnedLefts[ci] !== undefined;
          let cls = 'dg-cell';
          if (isNumericKind(kinds[ci])) cls += ' dg-cell--numeric';
          if (pinned) cls += ' dg-cell--pinned';
          if (selected) cls += ' dg-cell--selected';
          if (active) cls += ' dg-cell--active';
          if (rowStatus === 'clean' && dirtyCols?.has(col.name)) cls += ' dg-cell--dirty';
          return (
            <div
              key={col.name}
              className={cls}
              style={{ width: widths[ci], height: rowHeight, left: pinnedLefts[ci] }}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                cb.cellMouseDown({ row: rowIndex, col: ci }, e.shiftKey, e.ctrlKey || e.metaKey);
              }}
              onMouseEnter={() => cb.cellDragOver({ row: rowIndex, col: ci })}
              onDoubleClick={() => cb.cellDoubleClick(rowIndex, col.name)}
              onContextMenu={(e) => cb.cellContextMenu(e, { row: rowIndex, col: ci })}
            >
              <CellContent
                value={value}
                kind={kinds[ci]}
                preview={previewColumns.includes(col.name)}
                hasFk={Boolean(col.fk) && hasFkHandler}
                onDetail={hasDetailHandler ? () => cb.openDetail({ row: rowIndex, col: ci }) : undefined}
                onFk={hasFkHandler && col.fk ? () => cb.fkClick(col.name, value, rowIndex) : undefined}
              />
            </div>
          );
        })}
      </div>
    );
  },
  (prev, next) =>
    prev.row === next.row &&
    prev.rowIndex === next.rowIndex &&
    prev.columns === next.columns &&
    prev.widths === next.widths &&
    prev.pinnedLefts === next.pinnedLefts &&
    prev.selSig === next.selSig &&
    prev.dirtySig === next.dirtySig &&
    prev.rowStatus === next.rowStatus &&
    prev.rowHeight === next.rowHeight &&
    prev.hasDetailHandler === next.hasDetailHandler &&
    prev.hasFkHandler === next.hasFkHandler,
);
