import { memo } from 'react';
import {
  Button,
  Empty,
  Pagination,
  Radio,
  RadioGroup,
  Select,
  Space,
  Tabs,
  TabPane,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import { ArrowLeft, ArrowRight, Copy, Trash2 } from 'lucide-react';
import { DataGrid, CellDetailDrawer, previewColumnsOf } from '@/components/data-grid';
import PageLoading from '@/components/PageLoading';
import { ColumnFilterButton } from './ColumnFilterButton';
import { TableDataToolbar } from './TableDataToolbar';
import { GridContextMenu } from './GridContextMenu';
import { ImportModal } from './ImportModal';
import { ReviewSavePanel } from './ReviewSavePanel';
import { RowEditModal } from './RowEditModal';
import { TableFilterSheet } from './TableFilterSheet';
import { KindTag } from './OverviewPanel';
import {
  TableForeignKeysTabContent,
  TableIndexesTabContent,
  TableStructureTabContent,
} from './TableWorkspaceStructureTabs';
import { useTableWorkspacePane, type PaneMeta } from './useTableWorkspacePane';

export type { PaneMeta } from './useTableWorkspacePane';
import { ForeignKeyInfo, TableItem } from './db-admin-helpers';
import {
  encodedFromRules,
  type TableBrowseState,
  type TableInnerTab,
  type TableRowsView,
  type WorkspaceTableTab,
} from './table-workspace';
import './db-admin.css';

const { Title, Text } = Typography;

export interface TableWorkspacePaneProps {
  tab: WorkspaceTableTab;
  active: boolean;
  canQuery: boolean;
  canWrite: boolean;
  canExport: boolean;
  isMobile: boolean;
  monacoTheme: string;
  openSqlInConsole: (sql: string) => void;
  onMetaChange: (key: string, meta: PaneMeta) => void;
  registerRefresh: (key: string, refresh: () => void) => () => void;
  onRequestInnerTab: (key: string, next: TableInnerTab) => void;
  onPatchTab: (key: string, patch: Partial<WorkspaceTableTab>) => void;
  onPatchBrowse: (key: string, patch: Partial<TableBrowseState>) => void;
  onFkJump: (sourceKey: string, fk: ForeignKeyInfo, row: Record<string, unknown>) => void;
  returnToLabel?: string;
  onReturnToSource: (key: string) => void;
  onCopyName: (t: TableItem) => void;
  onCopySelect: (t: TableItem) => void;
  onOpenInConsole: (t: TableItem) => void;
  onStructureLoaded: (key: string, columns: string[]) => void;
}

export const TableWorkspacePane = memo(function TableWorkspacePane({
  tab,
  active,
  canQuery,
  canWrite,
  canExport,
  isMobile,
  monacoTheme,
  openSqlInConsole,
  onMetaChange,
  registerRefresh,
  onRequestInnerTab,
  onPatchTab,
  onPatchBrowse,
  onFkJump,
  returnToLabel,
  onReturnToSource,
  onCopyName,
  onCopySelect,
  onOpenInConsole,
  onStructureLoaded,
}: TableWorkspacePaneProps) {
  const {
    selected,
    key,
    schema,
    name,
    browse,
    activeWhere,
    criteria,
    structure,
    structureLoading,
    structureError,
    primaryKeyCols,
    columnDefaults,
    rowsData,
    rowsPagination,
    filterSheetOpen,
    setFilterSheetOpen,
    selectedRowIndexes,
    setSelectedRowIndexes,
    gridRef,
    gridMenu,
    setGridMenu,
    detailState,
    setDetailState,
    detailRow,
    fetchFullCell,
    pendingCount,
    pendingCounts,
    reviewOpen,
    reviewSnapshot,
    rowModalOpen,
    rowModalMode,
    rowModalInitial,
    rowModalFocusField,
    rowModalRowIndex,
    rowModalIsDraft,
    setRowModalOpen,
    setRowModalRowIndex,
    importOpen,
    setImportOpen,
    findQuery,
    setFindQuery,
    setFindCursor,
    sqlLoading,
    pendingSaving,
    isWritableTable,
    hasPrimaryKey,
    canInsertRows,
    canEditRows,
    gridEditable,
    readOnlyReason,
    refreshRows,
    handleGridSortChange,
    handleRowsResetAll,
    handleRunSearch,
    handleGridFilterChange,
    handleRemoveRule,
    handleRemoveSort,
    activeFilterCount,
    findMatches,
    findIndex,
    handleStepFind,
    handleGridOpenDetail,
    handleGridDoubleClick,
    handleFkClick,
    gridColumns,
    orderedGridColumns,
    handleBatchDelete,
    handleBatchCopyInsert,
    handleBatchCopyUpdate,
    openCreateRow,
    openEditRow,
    handleCountsChange,
    handleOpenReview,
    handleCloseReview,
    handleSaveReviewSnapshot,
    handleUndoReviewUpdate,
    handleResolveReviewCell,
    handleUndoReviewDelete,
    handleUndoReviewInsert,
    handleDiscardPending,
    handleStageNull,
    handleGridDeleteRows,
    handleOpenBrowseSql,
  } = useTableWorkspacePane({
    tab,
    active,
    canQuery,
    canWrite,
    openSqlInConsole,
    onMetaChange,
    registerRefresh,
    onPatchTab,
    onPatchBrowse,
    onFkJump,
    onStructureLoaded,
  });

  const handleGridFilterColumn = (column: string, encoded: string | null) => {
    handleGridFilterChange(column, encoded);
  };

  const pendingBarText = [
    pendingCounts.added > 0 ? `新增 ${pendingCounts.added} 行` : '',
    pendingCounts.modified > 0 ? `修改 ${pendingCounts.modified} 格` : '',
    pendingCounts.deleted > 0 ? `删除 ${pendingCounts.deleted} 行` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const viewSwitcher = (
    <RadioGroup
      aria-label="表数据查看方式"
      type="button"
      buttonSize="small"
      value={tab.view}
      disabled={pendingSaving}
      onChange={(event) => onPatchTab(key, { view: event.target.value as TableRowsView })}
    >
      <Radio value="scroll">无限滚动</Radio>
      <Radio value="pagination">分页查看</Radio>
    </RadioGroup>
  );

  const pendingBar =
    pendingCount > 0 ? (
      <Space spacing={4}>
        <Text type="warning" size="small" strong>
          {pendingBarText}
        </Text>
        <Button
          size="small"
          theme="solid"
          type="primary"
          loading={pendingSaving}
          disabled={pendingSaving || reviewOpen}
          onClick={handleOpenReview}
        >
          审阅并保存
        </Button>
        <Button size="small" theme="borderless" disabled={pendingSaving || reviewOpen} onClick={handleDiscardPending}>
          放弃
        </Button>
      </Space>
    ) : undefined;

  const structureFallback = structureLoading ? (
    <PageLoading inline />
  ) : structureError ? (
    <Empty description="表结构加载失败" />
  ) : null;

  return (
    <div className="db-admin-pane__inner">
      <div
        style={{
          padding: '8px 16px',
          borderBottom: '1px solid var(--semi-color-border)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Title heading={6} style={{ margin: 0, minWidth: 0, flex: 1 }} ellipsis={{ showTooltip: true }}>
          <KindTag kind={selected.kind} />
          <span style={{ marginLeft: 6 }}>
            {selected.schema}.{selected.name}
          </span>
          {selected.comment && (
            <Text type="tertiary" size="small" style={{ marginLeft: 8 }}>
              {selected.comment}
            </Text>
          )}
          <Text type="tertiary" size="small" style={{ marginLeft: 8 }}>
            约 {selected.rowEstimate.toLocaleString()} 行 / {selected.sizeText}
          </Text>
        </Title>
        <Space spacing={4} style={{ flexShrink: 0 }}>
          {returnToLabel && (
            <Button
              size="small"
              theme="borderless"
              icon={<ArrowLeft size={14} />}
              onClick={() => onReturnToSource(key)}
            >
              返回 {returnToLabel}
            </Button>
          )}
          <Tooltip content="复制表名">
            <Button size="small" theme="borderless" icon={<Copy size={14} />} onClick={() => onCopyName(selected)} />
          </Tooltip>
          <Tooltip content="复制 SELECT 语句">
            <Button size="small" theme="borderless" onClick={() => onCopySelect(selected)}>
              SELECT
            </Button>
          </Tooltip>
          <Tooltip content="在 SQL 控制台中查询">
            <Button
              size="small"
              theme="borderless"
              icon={<ArrowRight size={14} />}
              onClick={() => onOpenInConsole(selected)}
            >
              查询
            </Button>
          </Tooltip>
        </Space>
      </div>
      <Tabs
        collapsible="auto"
        activeKey={tab.innerTab}
        onChange={(nextKey) => onRequestInnerTab(key, nextKey as TableInnerTab)}
        type="line"
        style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}
        contentStyle={{ flex: 1, overflow: 'auto', padding: 12, minHeight: 0, minWidth: 0 }}
      >
        <TabPane tab={`结构（${structure?.columns.length ?? 0}）`} itemKey="structure">
          {structure ? <TableStructureTabContent structure={structure} /> : structureFallback}
        </TabPane>
        <TabPane tab="数据" itemKey="data" style={{ height: '100%' }}>
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <TableDataToolbar
              tab={tab}
              tabKey={key}
              schema={schema}
              name={name}
              browse={browse}
              activeWhere={activeWhere}
              criteria={criteria}
              structure={structure}
              rowsData={rowsData}
              gridRef={gridRef}
              gridColumns={gridColumns}
              canQuery={canQuery}
              canWrite={canWrite}
              canExport={canExport}
              isWritableTable={isWritableTable}
              canInsertRows={canInsertRows}
              pendingCount={pendingCount}
              pendingSaving={pendingSaving}
              reviewOpen={reviewOpen}
              activeFilterCount={activeFilterCount}
              sqlLoading={sqlLoading}
              findQuery={findQuery}
              findMatches={findMatches}
              findIndex={findIndex}
              onPatchTab={onPatchTab}
              onPatchBrowse={onPatchBrowse}
              handleRunSearch={handleRunSearch}
              handleOpenBrowseSql={handleOpenBrowseSql}
              setFilterSheetOpen={setFilterSheetOpen}
              openCreateRow={openCreateRow}
              setImportOpen={setImportOpen}
              handleRowsResetAll={handleRowsResetAll}
              handleRemoveRule={handleRemoveRule}
              handleRemoveSort={handleRemoveSort}
              setFindQuery={setFindQuery}
              setFindCursor={setFindCursor}
              handleStepFind={handleStepFind}
            />
            {selectedRowIndexes.size > 0 && (
              <div
                style={{
                  marginBottom: 8,
                  padding: '6px 12px',
                  background: 'var(--semi-color-fill-0)',
                  borderRadius: 'var(--semi-border-radius-small)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexShrink: 0,
                }}
              >
                <Text size="small">
                  已选 <Text strong>{selectedRowIndexes.size}</Text> 行
                </Text>
                <Space>
                  {canEditRows && (
                    <Button
                      size="small"
                      type="danger"
                      theme="solid"
                      icon={<Trash2 size={14} />}
                      onClick={handleBatchDelete}
                    >
                      标记删除
                    </Button>
                  )}
                  <Button size="small" icon={<Copy size={14} />} onClick={() => void handleBatchCopyInsert()}>
                    复制为 INSERT SQL
                  </Button>
                  {hasPrimaryKey && (
                    <Button size="small" icon={<Copy size={14} />} onClick={() => void handleBatchCopyUpdate()}>
                      复制为 UPDATE SQL
                    </Button>
                  )}
                  <Button
                    size="small"
                    theme="borderless"
                    onClick={() => {
                      gridRef.current?.clearSelection();
                    }}
                  >
                    取消选择
                  </Button>
                </Space>
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0 }}>
              <DataGrid
                suspendRows={!active}
                ref={gridRef}
                columns={gridColumns}
                rows={rowsData.rows}
                totalRows={rowsPagination ? undefined : (rowsData.total ?? undefined)}
                hasMore={rowsData.hasMore}
                loadingMore={rowsData.loadingMore}
                refreshing={rowsData.refreshing || rowsData.loading}
                onLoadMore={rowsData.loadMore}
                sortState={browse.sort[0] ? { column: browse.sort[0].column, dir: browse.sort[0].dir } : null}
                onSortChange={handleGridSortChange}
                onOpenDetail={handleGridOpenDetail}
                onRowDoubleClick={handleGridDoubleClick}
                onCellContextMenu={(e, pos, snapshot) => {
                  setGridMenu({
                    x: e.clientX,
                    y: e.clientY,
                    pos,
                    snapshot,
                    columns: gridRef.current?.getVisibleColumns() ?? orderedGridColumns,
                  });
                }}
                headerFilterRender={(col) => (
                  <ColumnFilterButton
                    column={col}
                    value={encodedFromRules(browse.rules, col.name)}
                    onChange={(encoded) => handleGridFilterColumn(col.name, encoded)}
                  />
                )}
                onFkClick={handleFkClick}
                onSelectedRowsChange={setSelectedRowIndexes}
                editable={gridEditable}
                onPendingCountChange={handleCountsChange}
                statusExtra={pendingBar}
                statusActions={viewSwitcher}
                statusHint={
                  readOnlyReason ? (
                    <Text size="small" type="warning">
                      {readOnlyReason}
                    </Text>
                  ) : canEditRows && pendingCount === 0 ? (
                    '双击编辑（主键列只读）'
                  ) : undefined
                }
                storageKey={`db-admin:grid:${key}`}
                emptyText={rowsData.loading ? '正在加载…' : '无数据'}
              />
            </div>
            {(rowsData.error || rowsData.countError) && (
              <div className="db-admin-rows-pagination">
                <Text type="danger">{rowsData.error ?? rowsData.countError}</Text>
                <Button size="small" onClick={() => void rowsData.refresh()}>
                  重新加载
                </Button>
              </div>
            )}
            {(rowsData.total === null || rowsData.limitReached) && (
              <div className="db-admin-rows-pagination">
                {rowsData.total === null && (
                  <Button size="small" loading={rowsData.countLoading} onClick={() => void rowsData.countExact()}>
                    计算精确总数
                  </Button>
                )}
                {rowsData.limitReached && (
                  <Text size="small">
                    已到滚动加载上限。
                    <Button size="small" theme="borderless" onClick={() => onPatchTab(key, { view: 'pagination' })}>
                      切到分页
                    </Button>
                  </Text>
                )}
                {rowsPagination && rowsData.total === null && (
                  <Space>
                    <Button
                      size="small"
                      disabled={rowsData.page <= 1 || rowsData.loading}
                      onClick={() => rowsData.setPage(rowsData.page - 1)}
                    >
                      上一页
                    </Button>
                    <Text size="small">第 {rowsData.page} 页</Text>
                    <Button size="small" disabled={!rowsData.nextPage || rowsData.loading} onClick={rowsData.nextPage}>
                      下一页
                    </Button>
                    <Select
                      size="small"
                      aria-label="每页行数"
                      value={rowsData.pageSize}
                      onChange={(value) => {
                        rowsData.setPageSize(Number(value));
                        rowsData.setPage(1);
                      }}
                      optionList={(rowsPagination.pageSizeOpts ?? [20]).map((value) => ({
                        value,
                        label: `每页 ${value} 行`,
                      }))}
                    />
                  </Space>
                )}
              </div>
            )}
            {rowsPagination && rowsData.total !== null && (
              <div className="db-admin-rows-pagination">
                <Pagination
                  currentPage={rowsPagination.currentPage}
                  pageSize={rowsPagination.pageSize}
                  pageSizeOpts={rowsPagination.pageSizeOpts}
                  total={rowsPagination.total}
                  onPageChange={rowsPagination.onPageChange}
                  onPageSizeChange={rowsPagination.onPageSizeChange}
                  size="small"
                  hoverShowPageSelect
                  showSizeChanger
                  showTotal={!isMobile}
                  showQuickJumper={!isMobile}
                  disabled={rowsData.loading || pendingSaving}
                />
              </div>
            )}
          </div>
        </TabPane>
        <TabPane tab={`索引（${structure?.indexes.length ?? 0}）`} itemKey="indexes">
          {structure ? <TableIndexesTabContent structure={structure} /> : structureFallback}
        </TabPane>
        <TabPane tab={`外键（${structure?.foreignKeys.length ?? 0}）`} itemKey="foreignKeys">
          {structure ? <TableForeignKeysTabContent structure={structure} /> : structureFallback}
        </TabPane>
      </Tabs>

      {structure && (
        <RowEditModal
          open={rowModalOpen}
          mode={rowModalMode}
          schema={schema}
          table={name}
          columns={structure.columns}
          primaryKey={structure.primaryKey}
          initial={rowModalInitial}
          focusField={rowModalFocusField}
          isDraftRow={rowModalIsDraft}
          disabled={pendingSaving || reviewOpen}
          onClose={() => {
            setRowModalOpen(false);
            setRowModalRowIndex(null);
          }}
          onStage={(values) => {
            if (rowModalMode === 'create') {
              const rowIndex = gridRef.current?.addNewRow(values);
              if (rowIndex === undefined) {
                Toast.error('网格尚未就绪，无法暂存新增行');
                return;
              }
              Toast.success('已加入暂存新增行，保存时统一提交');
              return;
            }
            if (rowModalRowIndex === null) return;
            gridRef.current?.stageRowValues(rowModalRowIndex, values);
            Toast.success('已暂存整行修改');
          }}
        />
      )}

      {structure && isWritableTable && (
        <ImportModal
          open={importOpen}
          schema={schema}
          table={name}
          columns={structure.columns}
          onClose={() => setImportOpen(false)}
          onSuccess={() => {
            setImportOpen(false);
            refreshRows();
          }}
        />
      )}

      {active && filterSheetOpen && structure && (
        <TableFilterSheet
          columns={structure.columns}
          rules={browse.rules}
          join={browse.join}
          sort={browse.sort}
          where={activeWhere}
          canQuery={canQuery}
          theme={monacoTheme}
          onCheck={rowsData.checkFilters}
          onApply={(draft) => {
            onPatchTab(key, {
              browse: {
                ...browse,
                rules: draft.filters,
                join: draft.join,
                sort: draft.sort,
                where: draft.where,
              },
            });
            setFilterSheetOpen(false);
          }}
          onClose={() => setFilterSheetOpen(false)}
        />
      )}
      <CellDetailDrawer
        visible={detailState !== null}
        onClose={() => setDetailState(null)}
        columns={gridColumns}
        defaults={columnDefaults}
        row={detailRow}
        previewColumns={previewColumnsOf(detailRow)}
        loadFullValue={fetchFullCell}
        rowNumber={detailState !== null ? detailState.rowIndex + 1 : null}
        columnName={detailState?.columnName ?? null}
        canPreviousRow={(detailState?.rowIndex ?? 0) > 0}
        canNextRow={detailState !== null && detailState.rowIndex + 1 < rowsData.rows.length}
        onNavigateRow={(delta) =>
          setDetailState((current) => {
            if (!current) return current;
            const rowIndex = current.rowIndex + delta;
            return rowIndex >= 0 && rowIndex < rowsData.rows.length ? { ...current, rowIndex } : current;
          })
        }
      />

      <GridContextMenu
        menu={gridMenu}
        onClose={() => setGridMenu(null)}
        rows={gridMenu !== null ? (gridRef.current?.getEffectiveRows() ?? rowsData.rows) : rowsData.rows}
        schema={schema}
        table={name}
        primaryKey={structure?.primaryKey ?? []}
        canEditRows={canEditRows}
        canExport={canExport}
        sourceRows={gridRef.current?.getSourceRows() ?? rowsData.rows}
        hasDrafts={pendingCount > 0}
        onFilterByValue={(column, encoded) => handleGridFilterChange(column, encoded)}
        onOpenDetail={handleGridOpenDetail}
        onEditRow={(rowIndex, focusField) => openEditRow(rowIndex, focusField)}
        onDeleteRows={handleGridDeleteRows}
        onCloneRows={
          canEditRows
            ? (rowIndexes) => {
                const n = gridRef.current?.cloneRows(rowIndexes) ?? 0;
                if (n > 0) Toast.success(`已克隆 ${n} 行为新增草稿（主键已清空）`);
              }
            : undefined
        }
        onSetNull={handleStageNull}
      />

      <ReviewSavePanel
        visible={reviewOpen}
        schema={schema}
        table={name}
        columns={structure?.columns ?? []}
        primaryKey={primaryKeyCols}
        snapshot={reviewSnapshot}
        visibleRows={rowsData.rows}
        saving={pendingSaving}
        monacoTheme={monacoTheme}
        onClose={handleCloseReview}
        onSave={handleSaveReviewSnapshot}
        onUndoUpdate={handleUndoReviewUpdate}
        onResolveCell={handleResolveReviewCell}
        onUndoDelete={handleUndoReviewDelete}
        onUndoInsert={handleUndoReviewInsert}
      />
    </div>
  );
});
