import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Dropdown, Spin, Toast } from '@douyinfe/semi-ui';
import { ArrowDown, ArrowUp, ArrowUpDown, Database, KeyRound, Link2, Plus, X } from 'lucide-react';
import { getNextSortTip } from '@/utils/table-sorters';

import type {
  CellPos,
  DataGridColumn,
  DataGridHandle,
  DataGridProps,
  SelectionSnapshot,
  SelectionState,
  SortState,
} from './types';
import { columnKind, isNumericKind, shortTypeName, type CellKind } from './grid-format';
import { coerceCellInput } from './cell-coercion';
import { sortRowsLocally } from './local-sort';
import { COL_MIN_WIDTH, ROW_NUMBER_WIDTH, estimateColumnWidths } from './column-width';
import {
  EMPTY_SELECTION,
  buildSelectionSnapshot,
  isCellSelected,
  rowSelectionSignature,
  selectionCellCount,
  selectionReducer,
} from './useGridSelection';
import { useGridKeyboard } from './useGridKeyboard';
import { COPY_CONFIRM_THRESHOLD, snapshotToTsv } from './clipboard-format';
import { copyText } from '@/utils/clipboard';
import { CellContent } from './cell-render';
import { GridStatusBar } from './GridStatusBar';
import { useGridEditor } from './useGridEditor';
import { CellEditorOverlay, type CommitMove } from './CellEditorOverlay';
import './data-grid.css';

const DEFAULT_ROW_HEIGHT = 32;
const LOAD_MORE_THRESHOLD = 40;
const DEFAULT_COL_WIDTH = 140;

interface StoredColState {
  widths?: Record<string, number>;
  hidden?: string[];
}

function loadStored(storageKey?: string): StoredColState | null {
  if (!storageKey) return null;
  try {
    const raw = localStorage.getItem(`dg:${storageKey}`);
    if (!raw) return null;
    return JSON.parse(raw) as StoredColState;
  } catch {
    return null;
  }
}

function saveStored(storageKey: string | undefined, state: StoredColState): void {
  if (!storageKey) return;
  try {
    localStorage.setItem(`dg:${storageKey}`, JSON.stringify(state));
  } catch {
    // localStorage 不可用时静默忽略
  }
}

// ─── 行组件 ───────────────────────────────────────────────────────────────────

interface RowCallbacks {
  cellMouseDown: (pos: CellPos, shift: boolean, ctrl: boolean) => void;
  cellDragOver: (pos: CellPos) => void;
  cellDoubleClick: (rowIndex: number, columnName: string) => void;
  cellContextMenu: (e: React.MouseEvent, pos: CellPos) => void;
  rowNumMouseDown: (row: number, shift: boolean, ctrl: boolean) => void;
  rowNumContextMenu: (e: React.MouseEvent, row: number) => void;
  openDetail: (pos: CellPos) => void;
  fkClick: (columnName: string, value: unknown, rowIndex: number) => void;
}

interface GridRowProps {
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

const GridRow = memo(function GridRow(props: GridRowProps) {
  const {
    rowIndex, row, columns, kinds, widths, pinnedLefts, rowHeight,
    dirtySig, rowStatus, selectionRef, hasDetailHandler, hasFkHandler, cb,
  } = props;
  const sel = selectionRef.current ?? EMPTY_SELECTION;
  const rowSelected = sel.rows.has(rowIndex);
  const dirtyCols = useMemo(
    () => (dirtySig ? new Set(dirtySig.split('\u0001')) : null),
    [dirtySig],
  );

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
              hasFk={Boolean(col.fk) && hasFkHandler}
              onDetail={hasDetailHandler ? () => cb.openDetail({ row: rowIndex, col: ci }) : undefined}
              onFk={hasFkHandler && col.fk ? () => cb.fkClick(col.name, value, rowIndex) : undefined}
            />
          </div>
        );
      })}
    </div>
  );
}, (prev, next) => (
  prev.row === next.row
  && prev.rowIndex === next.rowIndex
  && prev.columns === next.columns
  && prev.widths === next.widths
  && prev.pinnedLefts === next.pinnedLefts
  && prev.selSig === next.selSig
  && prev.dirtySig === next.dirtySig
  && prev.rowStatus === next.rowStatus
  && prev.rowHeight === next.rowHeight
  && prev.hasDetailHandler === next.hasDetailHandler
  && prev.hasFkHandler === next.hasFkHandler
));

// ─── 主组件 ───────────────────────────────────────────────────────────────────

export const DataGrid = forwardRef<DataGridHandle, DataGridProps>(function DataGrid(props, ref) {
  const {
    columns, rows: rawRows, totalRows, hasMore, loadingMore, onLoadMore,
    sortState, onSortChange, showSortTip = true, refreshing,
    onOpenDetail, onRowDoubleClick, onCellContextMenu,
    headerFilterRender, onFkClick, onSelectedRowsChange,
    editable, isColumnEditable, onPendingCountChange,
    rowHeight = DEFAULT_ROW_HEIGHT,
    storageKey, statusExtra, showStatusBar = true,
    className, emptyText = '暂无数据',
  } = props;

  const scrollRef = useRef<HTMLDivElement>(null);

  // ── 内联编辑：暂存层（需先于行管线声明，行状态筛选依赖它） ──
  const pkColumns = useMemo(
    () => columns.filter((c) => c.isPrimaryKey).map((c) => c.name),
    [columns],
  );
  const gridEditor = useGridEditor({ pkColumns, onCountsChange: onPendingCountChange });
  const gridEditorRef = useRef(gridEditor);
  gridEditorRef.current = gridEditor;
  const pkColumnsRef = useRef(pkColumns);
  pkColumnsRef.current = pkColumns;

  // ── 当前页本地排序（与服务端排序互斥；纯内存重排，零请求零闪烁） ──
  const [localSort, setLocalSort] = useState<SortState | null>(null);
  // ── 行状态筛选（借鉴 dbx rowStatusFilter：审查暂存变更时聚焦） ──
  const [rowStatusFilter, setRowStatusFilter] = useState<'all' | 'modified' | 'new' | 'deleted'>('all');
  const rows = useMemo(() => {
    let out = rawRows;
    if (rowStatusFilter === 'new') {
      out = [];
    } else if (rowStatusFilter === 'modified') {
      out = out.filter((r) => gridEditor.dirtyColumnsOfRow(r) !== undefined);
    } else if (rowStatusFilter === 'deleted') {
      out = out.filter((r) => gridEditor.isRowDeleted(r));
    }
    if (!localSort) return out;
    const col = columns.find((c) => c.name === localSort.column);
    return sortRowsLocally(out, col, localSort.dir);
    // gridEditor.state 驱动过滤重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawRows, localSort, columns, rowStatusFilter, gridEditor.state]);

  // ── 列状态：隐藏 + 宽度（storageKey 持久化） ──
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const estimatedRef = useRef(false);
  const columnsKey = useMemo(() => columns.map((c) => c.name).join('\u0001'), [columns]);

  useEffect(() => {
    estimatedRef.current = false;
    const stored = loadStored(storageKey);
    setHiddenColumns(new Set(stored?.hidden ?? []));
    if (stored?.widths && Object.keys(stored.widths).length > 0) {
      setColWidths(stored.widths);
      estimatedRef.current = true;
    } else {
      setColWidths({});
    }
  }, [storageKey, columnsKey]);

  useEffect(() => {
    if (estimatedRef.current) return;
    if (columns.length === 0) return;
    setColWidths(estimateColumnWidths(columns, rows));
    if (rows.length > 0) estimatedRef.current = true;
  }, [columns, rows]);

  const persistColState = useCallback((widths: Record<string, number>, hidden: Set<string>) => {
    saveStored(storageKey, { widths, hidden: Array.from(hidden) });
  }, [storageKey]);

  // ── 可见列：pinned 优先 ──
  const visibleColumns = useMemo(() => {
    const shown = columns.filter((c) => !hiddenColumns.has(c.name));
    const pinned = shown.filter((c) => c.pinned);
    const normal = shown.filter((c) => !c.pinned);
    return [...pinned, ...normal];
  }, [columns, hiddenColumns]);

  const kinds = useMemo(
    () => visibleColumns.map((c) => columnKind(c.dataType)),
    [visibleColumns],
  );

  const widths = useMemo(
    () => visibleColumns.map((c) => Math.round(colWidths[c.name] ?? DEFAULT_COL_WIDTH)),
    [visibleColumns, colWidths],
  );

  /** 各列左偏移（含行号列）；pinned 列的 sticky left */
  const { colOffsets, pinnedLefts, pinnedTotalWidth } = useMemo(() => {
    const offsets: number[] = [];
    const lefts: Array<number | undefined> = [];
    let x = ROW_NUMBER_WIDTH;
    let pinnedW = ROW_NUMBER_WIDTH;
    for (let i = 0; i < visibleColumns.length; i++) {
      offsets.push(x);
      if (visibleColumns[i].pinned) {
        lefts.push(pinnedW);
        pinnedW += widths[i];
      } else {
        lefts.push(undefined);
      }
      x += widths[i];
    }
    return { colOffsets: offsets, pinnedLefts: lefts, pinnedTotalWidth: pinnedW };
  }, [visibleColumns, widths]);

  const visibleColCountRef = useRef(visibleColumns.length);
  visibleColCountRef.current = visibleColumns.length;
  const visibleColumnsRef = useRef(visibleColumns);
  visibleColumnsRef.current = visibleColumns;

  // ── 选区 ──
  const [selection, dispatchSel] = useReducer(selectionReducer, EMPTY_SELECTION, () => ({ ...EMPTY_SELECTION }));
  const selectionRef = useRef<SelectionState>(selection);
  selectionRef.current = selection;
  const draggingRef = useRef(false);

  useEffect(() => {
    const stop = () => { draggingRef.current = false; };
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
  }, []);

  // 数据源变化（换表 / 重新筛选导致行数收缩）时清空选区
  const prevRowsRef = useRef(rows);
  useEffect(() => {
    if (prevRowsRef.current !== rows && rows.length < prevRowsRef.current.length) {
      dispatchSel({ type: 'clear' });
    }
    prevRowsRef.current = rows;
  }, [rows]);

  useEffect(() => {
    dispatchSel({ type: 'clear' });
  }, [columnsKey, storageKey]);

  // 行选择同步到外部
  const onSelectedRowsChangeRef = useRef(onSelectedRowsChange);
  onSelectedRowsChangeRef.current = onSelectedRowsChange;
  useEffect(() => {
    onSelectedRowsChangeRef.current?.(new Set(selection.rows));
  }, [selection.rows]);

  // ── 内联编辑：编辑态 ──
  /** 编辑态：新增行草稿用 clientId 跟随（滚动加载追加数据后仍指向同一草稿行） */
  const [editing, setEditing] = useState<{ pos: CellPos; initialText?: string; newRowClientId?: number } | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // 换表时清空暂存与编辑态与本地排序与行状态筛选
  useEffect(() => {
    gridEditor.discardAll();
    setEditing(null);
    setLocalSort(null);
    setRowStatusFilter('all');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnsKey, storageKey]);

  // 切换行状态筛选：下标语义变化，清空选区与编辑态
  const handleRowStatusFilterChange = useCallback((v: 'all' | 'modified' | 'new' | 'deleted') => {
    setRowStatusFilter(v);
    setEditing(null);
    dispatchSel({ type: 'clear' });
  }, []);

  // 暂存全部清空（保存/放弃后）自动回到「全部」视图
  useEffect(() => {
    if (gridEditor.counts.total === 0 && rowStatusFilter !== 'all') {
      setRowStatusFilter('all');
    }
  }, [gridEditor.counts.total, rowStatusFilter]);

  // 数据重载时关闭编辑器（滚动加载的纯追加不打断编辑）
  const prevRowsForEditRef = useRef(rows);
  useEffect(() => {
    const prev = prevRowsForEditRef.current;
    prevRowsForEditRef.current = rows;
    if (prev === rows) return;
    const isAppend = rows.length >= prev.length
      && prev.length > 0
      && rows[0] === prev[0]
      && rows[prev.length - 1] === prev[prev.length - 1];
    if (!isAppend) setEditing(null);
  }, [rows]);

  /** 应用暂存后的有效行（含新增行草稿拼接在尾部）：渲染 / 选区 / 复制统一坐标系 */
  const displayRows = useMemo(() => {
    const base = gridEditor.effectiveRows(rows);
    if (gridEditor.state.newRows.length === 0) return base;
    return [...base, ...gridEditor.state.newRows.map((d) => d.values)];
    // gridEditor.state 驱动重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, gridEditor.state]);
  const displayRowsRef = useRef(displayRows);
  displayRowsRef.current = displayRows;
  /** 数据行数（新增行区间起点） */
  const dataRowCount = rows.length;
  const dataRowCountRef = useRef(dataRowCount);
  dataRowCountRef.current = dataRowCount;
  const totalRowCount = displayRows.length;

  /** 行下标 → 新增行草稿（不在新增区间返回 undefined） */
  const newRowAt = useCallback((rowIndex: number): { clientId: number; values: Record<string, unknown> } | undefined => {
    const idx = rowIndex - dataRowCountRef.current;
    return idx >= 0 ? gridEditor.state.newRows[idx] : undefined;
  }, [gridEditor.state.newRows]);
  const newRowAtRef = useRef(newRowAt);
  newRowAtRef.current = newRowAt;

  const canEditColumn = useCallback((col: DataGridColumn | undefined): boolean => {
    if (!editable || !col || pkColumns.length === 0) return false;
    if (isColumnEditable) return isColumnEditable(col);
    return !col.isPrimaryKey;
  }, [editable, pkColumns, isColumnEditable]);

  // ── 虚拟滚动 ──
  const rowVirtualizer = useVirtualizer({
    count: totalRowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });
  const virtualItems = rowVirtualizer.getVirtualItems();

  // 滚近底部加载更多（正在编辑新增行草稿时抑制：追加数据会推移草稿行位置）
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;
  const lastVisibleIndex = virtualItems.length > 0 ? virtualItems[virtualItems.length - 1].index : -1;
  useEffect(() => {
    if (!hasMore || loadingMore || rows.length === 0) return;
    if (editingRef.current?.newRowClientId !== undefined) return;
    if (rowStatusFilter !== 'all') return;
    if (lastVisibleIndex >= rows.length - LOAD_MORE_THRESHOLD) {
      onLoadMoreRef.current?.();
    }
  }, [lastVisibleIndex, hasMore, loadingMore, rows.length, rowStatusFilter]);

  // ── 滚动定位 ──
  const ensureCellVisible = useCallback((pos: CellPos) => {
    rowVirtualizer.scrollToIndex(pos.row);
    const el = scrollRef.current;
    if (!el) return;
    if (visibleColumns[pos.col]?.pinned) return;
    const left = colOffsets[pos.col];
    const right = left + (widths[pos.col] ?? DEFAULT_COL_WIDTH);
    const viewLeft = el.scrollLeft + pinnedTotalWidth;
    const viewRight = el.scrollLeft + el.clientWidth;
    if (left < viewLeft) el.scrollLeft = Math.max(0, left - pinnedTotalWidth);
    else if (right > viewRight) el.scrollLeft = right - el.clientWidth;
  }, [rowVirtualizer, visibleColumns, colOffsets, widths, pinnedTotalWidth]);

  // ── 复制 ──
  const doCopySelection = useCallback(async (): Promise<boolean> => {
    const snap = buildSelectionSnapshot(selectionRef.current, visibleColumns.length);
    if (snap.cellCount === 0) return false;
    if (snap.cellCount > COPY_CONFIRM_THRESHOLD) {
      Toast.warning('选区过大，请缩小选择范围后复制');
      return false;
    }
    const text = snapshotToTsv({ snapshot: snap, rows: displayRowsRef.current, columns: visibleColumns });
    const ok = await copyText(text);
    if (ok) Toast.success(`已复制 ${snap.cellCount} 个单元格`);
    else Toast.warning('复制失败');
    return ok;
  }, [visibleColumns]);

  // ── 编辑生命周期 ──
  const canEditColumnRef = useRef(canEditColumn);
  canEditColumnRef.current = canEditColumn;

  const startEdit = useCallback((pos: CellPos, initialText?: string): boolean => {
    if (!editable) return false;
    const col = visibleColumnsRef.current[pos.col];
    if (!col) return false;
    const isNewRow = pos.row >= dataRowCountRef.current;
    let newRowClientId: number | undefined;
    if (isNewRow) {
      // 新增行草稿：所有列可编辑（含主键，留空由 DB 默认值生成）；记录 clientId 跟随
      const draft = newRowAtRef.current(pos.row);
      if (!draft) return false;
      newRowClientId = draft.clientId;
    } else {
      if (!canEditColumnRef.current(col)) return false;
      const row = rowsRef.current[pos.row];
      if (!row) return false;
      // 已标记删除的行不可编辑
      if (gridEditorRef.current.isRowDeleted(row)) return false;
    }
    ensureCellVisible(pos);
    dispatchSel({ type: 'moveTo', pos, shift: false });
    setEditing({ pos, initialText, newRowClientId });
    return true;
  }, [ensureCellVisible, editable]);

  const totalRowCountRef = useRef(totalRowCount);
  totalRowCountRef.current = totalRowCount;

  const finishEdit = useCallback((move: CommitMove) => {
    setEditing(null);
    const el = scrollRef.current;
    el?.focus({ preventScroll: true });
    if (move === 'none') return;
    const cur = selectionRef.current.anchor;
    if (!cur) return;
    const next: CellPos = move === 'down'
      ? { row: Math.min(cur.row + 1, totalRowCountRef.current - 1), col: cur.col }
      : { row: cur.row, col: Math.min(cur.col + 1, visibleColCountRef.current - 1) };
    dispatchSel({ type: 'moveTo', pos: next, shift: false });
    ensureCellVisible(next);
  }, [ensureCellVisible]);

  const handleEditorCommit = useCallback((value: unknown, move: CommitMove) => {
    const cur = editingRef.current;
    if (cur) {
      const col = visibleColumnsRef.current[cur.pos.col];
      if (col && cur.newRowClientId !== undefined) {
        // 新增行草稿：clientId 直达，免疫行下标漂移
        gridEditorRef.current.updateNewRowCell(cur.newRowClientId, col.name, value);
      } else if (col) {
        const row = rowsRef.current[cur.pos.row];
        if (row) gridEditorRef.current.stageCell(row, col.name, value);
      }
    }
    finishEdit(move);
  }, [finishEdit]);

  const handleEditorCancel = useCallback(() => {
    finishEdit('none');
  }, [finishEdit]);

  // ── 键盘 ──
  const gridKeyDown = useGridKeyboard({
    rowCount: totalRowCount,
    colCount: visibleColumns.length,
    state: selection,
    dispatch: dispatchSel,
    ensureCellVisible,
    visibleRowCount: () => {
      const el = scrollRef.current;
      return el ? Math.max(1, Math.floor(el.clientHeight / rowHeight) - 1) : 20;
    },
    onCopy: () => { void doCopySelection(); },
    onOpenDetail,
    isEditing: () => editingRef.current !== null,
    onStartEdit: startEdit,
  });

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // 撤销 / 重做（编辑器打开时交给编辑器）
    if (editable && !editingRef.current && (e.ctrlKey || e.metaKey)) {
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        if (gridEditorRef.current.undo()) Toast.success('已撤销');
        return;
      }
      if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        if (gridEditorRef.current.redo()) Toast.success('已重做');
        return;
      }
    }
    gridKeyDown(e);
  }, [editable, gridKeyDown]);

  // ── 粘贴：TSV → 选区（Excel 往返；逐格类型 coercion） ──
  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    if (!editable || editingRef.current) return;
    const anchor = selectionRef.current.anchor;
    if (!anchor) return;
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();

    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length === 0) return;
    const matrix = lines.map((l) => l.split('\t'));

    // 单格粘贴 + 多格选区 → 填充整个选区（Excel 行为）
    let targets: CellPos[] = [];
    const snap = buildSelectionSnapshot(selectionRef.current, visibleColCountRef.current);
    if (matrix.length === 1 && matrix[0].length === 1 && snap.cellCount > 1) {
      targets = snap.matrix.flat();
    } else {
      for (let r = 0; r < matrix.length; r++) {
        for (let c = 0; c < matrix[r].length; c++) {
          targets.push({ row: anchor.row + r, col: anchor.col + c });
        }
      }
    }
    if (targets.length > 5000) {
      Toast.warning('粘贴区域过大（上限 5000 格）');
      return;
    }

    const cols = visibleColumnsRef.current;
    const editor = gridEditorRef.current;
    const batch: Array<
      { kind: 'existing'; row: Record<string, unknown>; columnName: string; value: unknown }
      | { kind: 'new'; clientId: number; columnName: string; value: unknown }
    > = [];
    let skipped = 0;
    for (const pos of targets) {
      if (pos.row >= totalRowCountRef.current || pos.col >= cols.length) { skipped++; continue; }
      const col = cols[pos.col];
      const srcR = matrix.length === 1 && matrix[0].length === 1 ? 0 : pos.row - anchor.row;
      const srcC = matrix.length === 1 && matrix[0].length === 1 ? 0 : pos.col - anchor.col;
      const textValue = matrix[srcR]?.[srcC];
      if (textValue === undefined) { skipped++; continue; }
      const draft = newRowAtRef.current(pos.row);
      if (!draft && !canEditColumnRef.current(col)) { skipped++; continue; }
      const row = draft ? draft.values : rowsRef.current[pos.row];
      if (!row) { skipped++; continue; }
      if (!draft && editor.isRowDeleted(row)) { skipped++; continue; }
      const result = coerceCellInput(textValue, {
        kind: columnKind(col.dataType),
        original: row[col.name],
        nullable: col.nullable,
      });
      if (!result.ok) { skipped++; continue; }
      if (draft) batch.push({ kind: 'new', clientId: draft.clientId, columnName: col.name, value: result.value });
      else batch.push({ kind: 'existing', row: rowsRef.current[pos.row], columnName: col.name, value: result.value });
    }
    // 单快照提交：一次 Ctrl+Z 撤销整次粘贴
    if (batch.length > 0) editor.stageCellsBatch(batch);
    const staged = batch.length;
    if (staged > 0 && skipped === 0) Toast.success(`已粘贴 ${staged} 格（暂存）`);
    else if (staged > 0) Toast.warning(`已粘贴 ${staged} 格，跳过 ${skipped} 格（只读列 / 类型不符）`);
    else Toast.warning('没有可粘贴的目标（检查列类型与只读限制）');
  }, [editable]);

  // ── 行内回调（stable） ──
  const onOpenDetailRef = useRef(onOpenDetail);
  onOpenDetailRef.current = onOpenDetail;
  const onRowDoubleClickRef = useRef(onRowDoubleClick);
  onRowDoubleClickRef.current = onRowDoubleClick;
  const onCellContextMenuRef = useRef(onCellContextMenu);
  onCellContextMenuRef.current = onCellContextMenu;
  const onFkClickRef = useRef(onFkClick);
  onFkClickRef.current = onFkClick;
  const startEditRef = useRef(startEdit);
  startEditRef.current = startEdit;

  const rowCallbacks = useMemo<RowCallbacks>(() => ({
    cellMouseDown: (pos, shift, ctrl) => {
      // 点击其他单元格时关闭未提交的编辑器（单行编辑器已先经 blur 提交）
      if (editingRef.current) setEditing(null);
      scrollRef.current?.focus({ preventScroll: true });
      draggingRef.current = !shift && !ctrl;
      dispatchSel({ type: 'cellMouseDown', pos, shift, ctrl });
    },
    cellDragOver: (pos) => {
      if (draggingRef.current) dispatchSel({ type: 'cellDragOver', pos });
    },
    cellDoubleClick: (rowIndex, columnName) => {
      // 可编辑列：双击进入内联编辑；否则交给外部（详情等）
      const colIdx = visibleColumnsRef.current.findIndex((c) => c.name === columnName);
      if (colIdx >= 0 && startEditRef.current({ row: rowIndex, col: colIdx })) return;
      onRowDoubleClickRef.current?.(rowIndex, columnName);
    },
    cellContextMenu: (e, pos) => {
      const handler = onCellContextMenuRef.current;
      if (!handler) return;
      e.preventDefault();
      scrollRef.current?.focus({ preventScroll: true });
      // 同步计算 ensure 后的选区快照，避免 setState 异步导致菜单读到旧选区
      const nextState = selectionReducer(selectionRef.current, { type: 'ensureCellSelected', pos });
      dispatchSel({ type: 'ensureCellSelected', pos });
      handler(e, pos, buildSelectionSnapshot(nextState, visibleColCountRef.current));
    },
    rowNumMouseDown: (row, shift, ctrl) => {
      if (editingRef.current) setEditing(null);
      scrollRef.current?.focus({ preventScroll: true });
      dispatchSel({ type: 'rowClick', row, shift, ctrl });
    },
    rowNumContextMenu: (e, row) => {
      const handler = onCellContextMenuRef.current;
      if (!handler) return;
      e.preventDefault();
      let st = selectionRef.current;
      if (!st.rows.has(row)) {
        st = selectionReducer(st, { type: 'rowClick', row, shift: false, ctrl: false });
        dispatchSel({ type: 'rowClick', row, shift: false, ctrl: false });
      }
      handler(e, { row, col: 0 }, buildSelectionSnapshot(st, visibleColCountRef.current));
    },
    openDetail: (pos) => {
      dispatchSel({ type: 'moveTo', pos, shift: false });
      onOpenDetailRef.current?.(pos);
    },
    fkClick: (columnName, value, rowIndex) => {
      onFkClickRef.current?.(columnName, value, rowIndex);
    },
  }), []);

  // ── 列宽拖拽 ──
  const [resizingCol, setResizingCol] = useState<string | null>(null);
  const resizeRef = useRef<{ name: string; startX: number; startW: number } | null>(null);

  const handleResizeStart = useCallback((e: React.MouseEvent, name: string) => {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = { name, startX: e.clientX, startW: colWidths[name] ?? DEFAULT_COL_WIDTH };
    setResizingCol(name);

    const onMove = (me: MouseEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      const w = Math.max(COL_MIN_WIDTH, r.startW + (me.clientX - r.startX));
      setColWidths((prev) => ({ ...prev, [r.name]: w }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      resizeRef.current = null;
      setResizingCol(null);
      setColWidths((prev) => {
        persistColState(prev, hiddenColumns);
        return prev;
      });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [colWidths, hiddenColumns, persistColState]);

  const handleAutoFit = useCallback((name: string) => {
    const col = columns.find((c) => c.name === name);
    if (!col) return;
    const est = estimateColumnWidths([col], rows.slice(0, 200))[name];
    setColWidths((prev) => {
      const next = { ...prev, [name]: est };
      persistColState(next, hiddenColumns);
      return next;
    });
  }, [columns, rows, hiddenColumns, persistColState]);

  // ── 排序 ──
  const handleHeaderClick = useCallback((name: string) => {
    if (!onSortChange) return;
    setLocalSort(null);
    dispatchSel({ type: 'clear' });
    if (sortState?.column === name) {
      if (sortState.dir === 'asc') onSortChange({ column: name, dir: 'desc' });
      else onSortChange(null);
    } else {
      onSortChange({ column: name, dir: 'asc' });
    }
  }, [sortState, onSortChange]);

  /** 排序菜单动作：server（数据库排序）/ local（当前页排序）/ 清除 */
  const applySort = useCallback((mode: 'server' | 'local' | 'clear', name: string, dir?: 'asc' | 'desc') => {
    dispatchSel({ type: 'clear' });
    if (mode === 'clear') {
      setLocalSort(null);
      onSortChange?.(null);
      return;
    }
    if (mode === 'server') {
      setLocalSort(null);
      onSortChange?.(dir ? { column: name, dir } : null);
      return;
    }
    // 本地排序与服务端排序互斥
    if (sortState) onSortChange?.(null);
    setLocalSort(dir ? { column: name, dir } : null);
  }, [onSortChange, sortState]);

  // ── 列设置 ──
  const handleToggleColumn = useCallback((name: string, visible: boolean) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (visible) next.delete(name);
      else next.add(name);
      persistColState(colWidths, next);
      return next;
    });
  }, [colWidths, persistColState]);

  const handleResetColumns = useCallback(() => {
    setHiddenColumns(new Set());
    const est = estimateColumnWidths(columns, rows);
    setColWidths(est);
    if (storageKey) {
      try { localStorage.removeItem(`dg:${storageKey}`); } catch { /* ignore */ }
    }
  }, [columns, rows, storageKey]);

  // ── 快速输入草稿行（借鉴 dbx quickEntry：表尾常驻空行，点击即升级为正式新增行） ──
  const startNewRowEditAt = useCallback((col: number, initialText?: string) => {
    const clientId = gridEditorRef.current.addNewRow({});
    requestAnimationFrame(() => {
      // 用 clientId 实时解析行下标：期间若滚动加载追加了数据也不会漂移
      const draftIdx = gridEditorRef.current.state.newRows.findIndex((d) => d.clientId === clientId);
      if (draftIdx === -1) return;
      const liveRow = dataRowCountRef.current + draftIdx;
      const pos = { row: liveRow, col };
      rowVirtualizer.scrollToIndex(liveRow);
      dispatchSel({ type: 'moveTo', pos, shift: false });
      setEditing({ pos, initialText, newRowClientId: clientId });
    });
    return clientId;
  }, [rowVirtualizer]);

  const quickEntryEnabled = editable && pkColumns.length > 0 && rowStatusFilter === 'all' && !loadingMore && rawRows.length > 0;

  // ── 对外句柄 ──
  useImperativeHandle(ref, () => ({
    getSelectionSnapshot: (): SelectionSnapshot =>
      buildSelectionSnapshot(selectionRef.current, visibleColCountRef.current),
    getVisibleColumns: () => visibleColumnsRef.current,
    clearSelection: () => dispatchSel({ type: 'clear' }),
    scrollToTop: () => { scrollRef.current?.scrollTo({ top: 0 }); },
    copySelection: doCopySelection,
    getMutations: () => gridEditorRef.current.getMutations(),
    discardPending: () => {
      gridEditorRef.current.discardAll();
      setEditing(null);
    },
    stageCellValue: (rowIndex: number, columnName: string, value: unknown) => {
      const draft = newRowAtRef.current(rowIndex);
      if (draft) {
        gridEditorRef.current.updateNewRowCell(draft.clientId, columnName, value);
        return;
      }
      const row = rowsRef.current[rowIndex];
      if (row) gridEditorRef.current.stageCell(row, columnName, value);
    },
    getEffectiveRows: () => displayRowsRef.current,
    addNewRow: (initial?: Record<string, unknown>) => {
      const targetRow = dataRowCountRef.current + gridEditorRef.current.state.newRows.length;
      const clientId = gridEditorRef.current.addNewRow(initial ?? {});
      requestAnimationFrame(() => {
        // 用 clientId 实时解析行下标：期间若滚动加载追加了数据也不会漂移
        const draftIdx = gridEditorRef.current.state.newRows.findIndex((d) => d.clientId === clientId);
        if (draftIdx === -1) return;
        const liveRow = dataRowCountRef.current + draftIdx;
        const firstEditable = visibleColumnsRef.current.findIndex((c) => !c.isPrimaryKey);
        const pos = { row: liveRow, col: Math.max(0, firstEditable) };
        rowVirtualizer.scrollToIndex(liveRow);
        dispatchSel({ type: 'moveTo', pos, shift: false });
        setEditing({ pos, newRowClientId: clientId });
      });
      return targetRow;
    },
    stageDeleteRows: (rowIndexes: number[]) => {
      const existing: Array<Record<string, unknown>> = [];
      const draftIds: number[] = [];
      for (const idx of rowIndexes) {
        const draft = newRowAtRef.current(idx);
        if (draft) draftIds.push(draft.clientId);
        else if (rowsRef.current[idx]) existing.push(rowsRef.current[idx]);
      }
      if (draftIds.length > 0) gridEditorRef.current.removeNewRows(draftIds);
      if (existing.length > 0) gridEditorRef.current.stageDeleteRows(existing);
      dispatchSel({ type: 'clear' });
    },
    unstageDeleteRows: (rowIndexes: number[]) => {
      const existing = rowIndexes
        .map((idx) => rowsRef.current[idx])
        .filter((r): r is Record<string, unknown> => Boolean(r));
      if (existing.length > 0) gridEditorRef.current.unstageDeleteRows(existing);
    },
    cloneRows: (rowIndexes: number[]) => {
      // 克隆自暂存后的有效值，清空主键列（由 DB 默认值生成）
      const pkSet = new Set(pkColumnsRef.current);
      let cloned = 0;
      for (const idx of rowIndexes.slice().sort((a, b) => a - b)) {
        const src = displayRowsRef.current[idx];
        if (!src) continue;
        const initial: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(src)) {
          if (!pkSet.has(k) && v !== undefined) initial[k] = v;
        }
        gridEditorRef.current.addNewRow(initial);
        cloned++;
      }
      if (cloned > 0) {
        requestAnimationFrame(() => {
          rowVirtualizer.scrollToIndex(dataRowCountRef.current + gridEditorRef.current.state.newRows.length - 1);
        });
      }
      return cloned;
    },
    undo: () => gridEditorRef.current.undo(),
    redo: () => gridEditorRef.current.redo(),
  }), [doCopySelection, rowVirtualizer]);

  // ── 渲染 ──
  const totalWidth = pinnedTotalWidth + widths.reduce(
    (sum, w, i) => (visibleColumns[i].pinned ? sum : sum + w),
    0,
  );
  const bodyHeight = rowVirtualizer.getTotalSize() + (loadingMore ? 36 : 0) + (quickEntryEnabled ? rowHeight : 0);

  return (
    <div className={`dg-root${className ? ` ${className}` : ''}`}>
      <div
        ref={scrollRef}
        className="dg-scroll"
        tabIndex={0}
        role="grid"
        aria-rowcount={totalRows ?? totalRowCount}
        aria-colcount={visibleColumns.length}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
      >
        <div className="dg-header" style={{ width: totalWidth }}>
          <div
            className="dg-rownum"
            style={{ width: ROW_NUMBER_WIDTH, height: 34, cursor: 'pointer' }}
            title="全选"
            onClick={() => dispatchSel({ type: 'selectAll', rowCount: totalRowCount })}
          >
            #
          </div>
          {visibleColumns.map((col, ci) => {
            const serverSorted = sortState?.column === col.name ? sortState.dir : null;
            const localSorted = localSort?.column === col.name ? localSort.dir : null;
            const sorted = serverSorted ?? localSorted;
            const pinned = pinnedLefts[ci] !== undefined;
            const columnTitle = col.comment ? `${col.name} · ${col.comment}` : col.name;
            const sortTip = showSortTip && onSortChange ? getNextSortTip(serverSorted) : undefined;
            const sortMenu = (
              <Dropdown.Menu>
                <Dropdown.Item
                  icon={<Database size={13} />}
                  active={serverSorted === 'asc'}
                  onClick={() => applySort('server', col.name, 'asc')}
                >数据库升序排序</Dropdown.Item>
                <Dropdown.Item
                  icon={<Database size={13} />}
                  active={serverSorted === 'desc'}
                  onClick={() => applySort('server', col.name, 'desc')}
                >数据库降序排序</Dropdown.Item>
                <Dropdown.Divider />
                <Dropdown.Item
                  icon={<ArrowUp size={13} />}
                  active={localSorted === 'asc'}
                  onClick={() => applySort('local', col.name, 'asc')}
                >当前页升序排序</Dropdown.Item>
                <Dropdown.Item
                  icon={<ArrowDown size={13} />}
                  active={localSorted === 'desc'}
                  onClick={() => applySort('local', col.name, 'desc')}
                >当前页降序排序</Dropdown.Item>
                <Dropdown.Divider />
                <Dropdown.Item
                  icon={<X size={13} />}
                  disabled={!serverSorted && !localSorted}
                  onClick={() => applySort('clear', col.name)}
                >清除排序</Dropdown.Item>
              </Dropdown.Menu>
            );
            return (
              <div
                key={col.name}
                className={`dg-header-cell${pinned ? ' dg-header-cell--pinned' : ''}`}
                style={{ width: widths[ci], left: pinnedLefts[ci] }}
                title={sortTip ? `${columnTitle}\n${sortTip}` : columnTitle}
                onClick={() => handleHeaderClick(col.name)}
              >
                {col.isPrimaryKey && <KeyRound size={11} className="dg-pk-icon" />}
                {col.fk && <Link2 size={11} style={{ color: 'var(--semi-color-info)', flexShrink: 0 }} />}
                <span className="dg-header-cell__name">{col.name}</span>
                {col.dataType && (
                  <span className="dg-header-cell__type">{shortTypeName(col.dataType)}</span>
                )}
                <span className="dg-header-cell__icons" onClick={(e) => e.stopPropagation()}>
                  {localSorted && <span className="dg-sort-badge">页</span>}
                  <Dropdown trigger="click" position="bottomRight" render={sortMenu} getPopupContainer={() => document.body}>
                    <button
                      type="button"
                      className="dg-cell-action dg-header-sort-btn"
                      aria-label={`排序 ${col.name}`}
                      title={showSortTip ? '打开排序菜单' : undefined}
                      style={sorted ? { color: 'var(--semi-color-primary)', background: 'var(--semi-color-primary-light-default)' } : undefined}
                    >
                      {(() => {
                        if (sorted === 'asc') return <ArrowUp size={12} />;
                        if (sorted === 'desc') return <ArrowDown size={12} />;
                        return <ArrowUpDown size={12} />;
                      })()}
                    </button>
                  </Dropdown>
                  {headerFilterRender?.(col)}
                </span>
                <span
                  className={`dg-resize-handle${resizingCol === col.name ? ' dg-resize-handle--active' : ''}`}
                  onMouseDown={(e) => handleResizeStart(e, col.name)}
                  onDoubleClick={(e) => { e.stopPropagation(); handleAutoFit(col.name); }}
                  onClick={(e) => e.stopPropagation()}
                />
              </div>
            );
          })}
        </div>

        {totalRowCount === 0 && !loadingMore ? (
          <div className="dg-empty">{emptyText}</div>
        ) : (
          <div className="dg-body" style={{ height: bodyHeight, width: totalWidth }}>
            {virtualItems.map((vi) => {
              const isNew = vi.index >= dataRowCount;
              const rawRow = isNew ? undefined : rows[vi.index];
              const dirtyCols = rawRow ? gridEditor.dirtyColumnsOfRow(rawRow) : undefined;
              let rowStatus: 'clean' | 'new' | 'deleted' = 'clean';
              if (isNew) rowStatus = 'new';
              else if (rawRow && gridEditor.isRowDeleted(rawRow)) rowStatus = 'deleted';
              return (
                <GridRow
                  key={vi.index}
                  rowIndex={vi.index}
                  row={displayRows[vi.index]}
                  columns={visibleColumns}
                  kinds={kinds}
                  widths={widths}
                  pinnedLefts={pinnedLefts}
                  rowHeight={rowHeight}
                  selSig={rowSelectionSignature(selection, vi.index, visibleColumns.length)}
                  dirtySig={dirtyCols ? Array.from(dirtyCols).sort((a, b) => a.localeCompare(b)).join('\u0001') : ''}
                  rowStatus={rowStatus}
                  selectionRef={selectionRef}
                  hasDetailHandler={Boolean(onOpenDetail)}
                  hasFkHandler={Boolean(onFkClick)}
                  cb={rowCallbacks}
                />
              );
            })}
            {editing && (() => {
              const col = visibleColumns[editing.pos.col];
              if (!col) return null;
              // 新增行草稿按 clientId 实时解析行下标（免疫滚动加载导致的下标漂移）
              let liveRow = editing.pos.row;
              if (editing.newRowClientId !== undefined) {
                const draftIdx = gridEditor.state.newRows.findIndex((d) => d.clientId === editing.newRowClientId);
                if (draftIdx === -1) return null; // 草稿已被移除
                liveRow = dataRowCount + draftIdx;
              }
              const displayRow = displayRows[liveRow];
              if (!displayRow) return null;
              const pinned = pinnedLefts[editing.pos.col] !== undefined;
              const left = pinned
                ? (scrollRef.current?.scrollLeft ?? 0) + (pinnedLefts[editing.pos.col] ?? 0)
                : colOffsets[editing.pos.col];
              return (
                <CellEditorOverlay
                  key={`${editing.newRowClientId ?? liveRow}:${col.name}`}
                  column={col}
                  kind={kinds[editing.pos.col]}
                  value={displayRow[col.name]}
                  rect={{
                    left,
                    top: liveRow * rowHeight,
                    width: widths[editing.pos.col],
                    height: rowHeight,
                  }}
                  initialText={editing.initialText}
                  onCommit={handleEditorCommit}
                  onCancel={handleEditorCancel}
                />
              );
            })()}
            {quickEntryEnabled && (
              <div
                className="dg-row dg-quick-entry"
                style={{ transform: `translateY(${rowVirtualizer.getTotalSize()}px)`, height: rowHeight }}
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
                        scrollRef.current?.focus({ preventScroll: true });
                        startNewRowEditAt(ci);
                      }}
                    >
                      {ci === 0 && <span className="dg-quick-entry__placeholder">点击新增一行…</span>}
                    </div>
                  );
                })}
              </div>
            )}
            {loadingMore && (
              <div className="dg-loadmore" style={{ top: rowVirtualizer.getTotalSize() }}>
                <Spin size="small" />
                <span>加载中…</span>
              </div>
            )}
          </div>
        )}
      </div>

      {showStatusBar && (
        <GridStatusBar
          loaded={rows.length}
          total={totalRows}
          hasMore={hasMore}
          loadingMore={loadingMore}
          refreshing={refreshing}
          selectedRowCount={selection.rows.size}
          selectedCellCount={selectionCellCount(selection, visibleColumns.length)}
          columns={columns}
          hiddenColumns={hiddenColumns}
          onToggleColumn={handleToggleColumn}
          onResetColumns={handleResetColumns}
          rowStatusFilter={editable ? rowStatusFilter : undefined}
          onRowStatusFilterChange={editable ? handleRowStatusFilterChange : undefined}
          pendingCounts={gridEditor.counts}
          extra={statusExtra}
        />
      )}
    </div>
  );
});
