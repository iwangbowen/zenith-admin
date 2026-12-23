import { useCallback, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Empty, Input, SideSheet, Space, Spin, Typography } from '@douyinfe/semi-ui';
import { RefreshCw, Search } from 'lucide-react';
import {
  CellDetailDrawer,
  DataGrid,
  type CellPos,
  type DataGridColumn,
  type DataGridHandle,
  type SortState,
} from '@/components/data-grid';
import { useInfiniteTableRows } from './useInfiniteTableRows';

const { Text } = Typography;

export interface TableDataSheetPage {
  list: Array<Record<string, unknown>>;
  total: number;
  /** 首次加载返回列定义；后续页可省略 */
  columns?: DataGridColumn[];
}

export interface TableDataSheetQuery {
  page: number;
  pageSize: number;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
  search?: string;
}

export interface TableDataSheetProps {
  visible: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  /** 数据源身份（如表名）；变化时清空数据并重置排序 / 搜索 */
  identity: string;
  loadPage: (query: TableDataSheetQuery) => Promise<TableDataSheetPage | null>;
  initialColumns?: DataGridColumn[];
  initialSort?: SortState | null;
  storageKey?: string;
  emptyText?: string;
  searchPlaceholder?: string;
  pageSize?: number;
  maxRows?: number;
  width?: number | string;
  /** 搜索框左侧的附加操作 */
  headerExtra?: ReactNode;
}

interface CellDetailState {
  rowIndex: number;
  columnName: string | null;
}

/**
 * 表数据只读抽屉：侧滑展示一页表格数据，支持服务端排序、全列搜索、
 * 无限滚动与单元格详情。数据源由调用方通过 `loadPage` 注入，
 * 因此既能接 db-admin 的表数据契约，也能接域内受控的数据预览接口。
 */
export function TableDataSheet(props: TableDataSheetProps) {
  // 数据源切换直接重建内容：排序 / 搜索 / 详情 / 已加载页全部回到初始值，
  // 也避免旧排序参数先发一次新数据源的请求。
  return <TableDataSheetContent key={props.identity} {...props} />;
}

function TableDataSheetContent({
  visible,
  onClose,
  title,
  subtitle,
  identity,
  loadPage,
  initialColumns,
  initialSort,
  storageKey,
  emptyText = '暂无数据',
  searchPlaceholder = '全列模糊搜索…',
  pageSize = 200,
  maxRows = 5000,
  width = 1080,
  headerExtra,
}: TableDataSheetProps) {
  const [columns, setColumns] = useState<DataGridColumn[]>(initialColumns ?? []);
  const [sortState, setSortState] = useState<SortState | null>(initialSort ?? null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState<CellDetailState | null>(null);
  const gridRef = useRef<DataGridHandle>(null);

  const fetchPage = useCallback(
    async (page: number) => {
      const data = await loadPage({
        page,
        pageSize,
        ...(sortState ? { orderBy: sortState.column, orderDir: sortState.dir } : {}),
        ...(search ? { search } : {}),
      });
      if (!data) return null;
      const nextColumns = data.columns;
      if (nextColumns && nextColumns.length > 0) {
        setColumns((prev) => (prev.length > 0 ? prev : nextColumns));
      }
      return { list: data.list, total: data.total };
    },
    [loadPage, pageSize, sortState, search],
  );

  const rowsData = useInfiniteTableRows({ enabled: visible, identity, fetchPage, pageSize, maxRows });

  const applySearch = useCallback(() => {
    setSearch(searchInput.trim());
    gridRef.current?.scrollToTop();
  }, [searchInput]);

  const clearSearch = useCallback(() => {
    setSearchInput('');
    setSearch('');
    gridRef.current?.scrollToTop();
  }, []);

  const handleSortChange = useCallback((next: SortState | null) => {
    setSortState(next);
    gridRef.current?.scrollToTop();
  }, []);

  const handleOpenDetail = useCallback((pos: CellPos) => {
    const visibleColumns = gridRef.current?.getVisibleColumns();
    setDetail({ rowIndex: pos.row, columnName: visibleColumns?.[pos.col]?.name ?? null });
  }, []);

  const detailRow = detail ? ((gridRef.current?.getEffectiveRows() ?? rowsData.rows)[detail.rowIndex] ?? null) : null;

  return (
    <SideSheet
      visible={visible}
      onCancel={onClose}
      title={title}
      width={width}
      footer={null}
      closeOnEsc
      bodyStyle={{ padding: 16, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', gap: 12 }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          {subtitle && (
            <Text type="tertiary" size="small">
              {subtitle}
            </Text>
          )}
          <Text type="tertiary" size="small">
            {rowsData.loading && rowsData.rows.length === 0 ? '加载中…' : `共 ${rowsData.total.toLocaleString()} 行`}
            {sortState && (
              <>
                {' '}
                · 排序{' '}
                <Text code>
                  {sortState.column} {sortState.dir}
                </Text>
              </>
            )}
            {search && (
              <>
                {' '}
                · 搜索 <Text code>{search}</Text>
              </>
            )}
          </Text>
          {rowsData.error && rowsData.rows.length > 0 && (
            <Text type="danger" size="small">
              {rowsData.error}
            </Text>
          )}
        </div>
        <Space wrap>
          {headerExtra}
          <Input
            size="small"
            prefix={<Search size={14} />}
            placeholder={searchPlaceholder}
            value={searchInput}
            onChange={setSearchInput}
            onEnterPress={applySearch}
            showClear
            onClear={clearSearch}
            style={{ width: 220 }}
          />
          <Button size="small" onClick={applySearch}>
            搜索
          </Button>
          <Button
            size="small"
            icon={<RefreshCw size={14} />}
            loading={rowsData.refreshing}
            onClick={() => void rowsData.refresh()}
          >
            刷新
          </Button>
        </Space>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        {rowsData.loading && rowsData.rows.length === 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
            <Spin />
          </div>
        ) : rowsData.error && rowsData.rows.length === 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
            <Empty title="数据加载失败" description={rowsData.error} />
          </div>
        ) : (
          <DataGrid
            ref={gridRef}
            columns={columns}
            rows={rowsData.rows}
            totalRows={rowsData.total}
            hasMore={rowsData.hasMore}
            loadingMore={rowsData.loadingMore}
            refreshing={rowsData.refreshing}
            onLoadMore={rowsData.loadMore}
            sortState={sortState}
            onSortChange={handleSortChange}
            onOpenDetail={handleOpenDetail}
            storageKey={storageKey}
            emptyText={emptyText}
          />
        )}
      </div>

      <CellDetailDrawer
        visible={detail !== null}
        onClose={() => setDetail(null)}
        columns={columns}
        row={detailRow}
        rowNumber={detail ? detail.rowIndex + 1 : null}
        columnName={detail?.columnName ?? null}
      />
    </SideSheet>
  );
}
