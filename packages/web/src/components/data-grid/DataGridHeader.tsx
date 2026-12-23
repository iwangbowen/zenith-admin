import { Dropdown } from '@douyinfe/semi-ui';
import { ArrowDown, ArrowUp, ArrowUpDown, Database, KeyRound, Link2, X } from 'lucide-react';
import { getNextSortTip } from '@/utils/table-sorters';
import type { DataGridColumn, DataGridProps, SortState } from './types';
import { shortTypeName } from './grid-format';
import { ROW_NUMBER_WIDTH } from './column-width';

export interface DataGridHeaderProps {
  visibleColumns: DataGridColumn[];
  widths: number[];
  pinnedLefts: Array<number | undefined>;
  totalWidth: number;
  sortState?: SortState | null;
  localSort: SortState | null;
  showSortTip: boolean;
  onSortChange: DataGridProps['onSortChange'];
  applySort: (mode: 'server' | 'local' | 'clear', name: string, dir?: 'asc' | 'desc') => void;
  onHeaderClick: (name: string) => void;
  headerFilterRender: DataGridProps['headerFilterRender'];
  resizingCol: string | null;
  onResizeStart: (e: React.MouseEvent, name: string) => void;
  onAutoFit: (name: string) => void;
  onSelectAll: () => void;
}

export function DataGridHeader({
  visibleColumns,
  widths,
  pinnedLefts,
  totalWidth,
  sortState,
  localSort,
  showSortTip,
  onSortChange,
  applySort,
  onHeaderClick,
  headerFilterRender,
  resizingCol,
  onResizeStart,
  onAutoFit,
  onSelectAll,
}: DataGridHeaderProps) {
  return (
    <div className="dg-header" style={{ width: totalWidth }}>
      <div
        className="dg-rownum"
        style={{ width: ROW_NUMBER_WIDTH, height: 34, cursor: 'pointer' }}
        title="全选"
        onClick={onSelectAll}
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
            >
              数据库升序排序
            </Dropdown.Item>
            <Dropdown.Item
              icon={<Database size={13} />}
              active={serverSorted === 'desc'}
              onClick={() => applySort('server', col.name, 'desc')}
            >
              数据库降序排序
            </Dropdown.Item>
            <Dropdown.Divider />
            <Dropdown.Item
              icon={<ArrowUp size={13} />}
              active={localSorted === 'asc'}
              onClick={() => applySort('local', col.name, 'asc')}
            >
              当前页升序排序
            </Dropdown.Item>
            <Dropdown.Item
              icon={<ArrowDown size={13} />}
              active={localSorted === 'desc'}
              onClick={() => applySort('local', col.name, 'desc')}
            >
              当前页降序排序
            </Dropdown.Item>
            <Dropdown.Divider />
            <Dropdown.Item
              icon={<X size={13} />}
              disabled={!serverSorted && !localSorted}
              onClick={() => applySort('clear', col.name)}
            >
              清除排序
            </Dropdown.Item>
          </Dropdown.Menu>
        );
        return (
          <div
            key={col.name}
            className={`dg-header-cell${pinned ? ' dg-header-cell--pinned' : ''}`}
            style={{ width: widths[ci], left: pinnedLefts[ci] }}
            title={sortTip ? `${columnTitle}\n${sortTip}` : columnTitle}
            onClick={() => onHeaderClick(col.name)}
          >
            {col.isPrimaryKey && <KeyRound size={11} className="dg-pk-icon" />}
            {col.fk && <Link2 size={11} style={{ color: 'var(--semi-color-info)', flexShrink: 0 }} />}
            <span className="dg-header-cell__name">{col.name}</span>
            {col.dataType && <span className="dg-header-cell__type">{shortTypeName(col.dataType)}</span>}
            <span className="dg-header-cell__icons" onClick={(e) => e.stopPropagation()}>
              {localSorted && <span className="dg-sort-badge">页</span>}
              <Dropdown
                trigger="click"
                position="bottomRight"
                render={sortMenu}
                getPopupContainer={() => document.body}
              >
                <button
                  type="button"
                  className="dg-cell-action dg-header-sort-btn"
                  aria-label={`排序 ${col.name}`}
                  title={showSortTip ? '打开排序菜单' : undefined}
                  style={
                    sorted
                      ? { color: 'var(--semi-color-primary)', background: 'var(--semi-color-primary-light-default)' }
                      : undefined
                  }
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
              onMouseDown={(e) => onResizeStart(e, col.name)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onAutoFit(col.name);
              }}
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        );
      })}
    </div>
  );
}
