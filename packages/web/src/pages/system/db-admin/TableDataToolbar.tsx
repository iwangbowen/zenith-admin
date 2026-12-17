import {
  Button,
  Input,
  Radio,
  RadioGroup,
  Space,
  Tag,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import {
  ChevronDown,
  ChevronUp,
  Code,
  Plus,
  Search,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import type { DbAdminBrowseCriteria } from '@zenith/shared/ops';
import type { DataGridColumn, DataGridHandle } from '@/components/data-grid';
import { TableExportMenu } from './TableExportMenu';
import { TableStructure } from './db-admin-helpers';
import {
  browseRuleLabel,
  browseSortLabel,
  browseSortSummary,
  type TableBrowseState,
  type TableRowsView,
  type WorkspaceTableTab,
} from './table-workspace';

const { Text } = Typography;

export interface TableDataToolbarProps {
  tab: WorkspaceTableTab;
  tabKey: string;
  schema: string;
  name: string;
  browse: TableBrowseState;
  activeWhere: string;
  criteria: DbAdminBrowseCriteria;
  structure: TableStructure | null;
  rowsData: {
    rows: Array<Record<string, unknown>>;
    total: number | null;
    hasMore: boolean;
    limitReached: boolean;
  };
  gridRef: { current: DataGridHandle | null };
  gridColumns: DataGridColumn[];
  readOnlyReason: string | null;
  canEditRows: boolean;
  canQuery: boolean;
  canWrite: boolean;
  canExport: boolean;
  isWritableTable: boolean;
  canInsertRows: boolean;
  pendingCount: number;
  pendingSaving: boolean;
  reviewOpen: boolean;
  activeFilterCount: number;
  sqlLoading: boolean;
  findQuery: string;
  findMatches: number[];
  findIndex: number;
  onPatchTab: (key: string, patch: Partial<WorkspaceTableTab>) => void;
  onPatchBrowse: (key: string, patch: Partial<TableBrowseState>) => void;
  handleRunSearch: (kw: string) => void;
  handleOpenBrowseSql: () => Promise<void>;
  setFilterSheetOpen: (open: boolean) => void;
  openCreateRow: () => void;
  setImportOpen: (open: boolean) => void;
  handleRowsResetAll: () => void;
  handleRemoveRule: (index: number) => void;
  handleRemoveSort: (index: number) => void;
  setFindQuery: (query: string) => void;
  setFindCursor: (cursor: number) => void;
  handleStepFind: (delta: 1 | -1) => void;
}

export function TableDataToolbar({
  tab,
  tabKey,
  schema,
  name,
  browse,
  activeWhere,
  criteria,
  structure,
  rowsData,
  gridRef,
  gridColumns,
  readOnlyReason,
  canEditRows,
  canQuery,
  canWrite,
  canExport,
  isWritableTable,
  canInsertRows,
  pendingCount,
  pendingSaving,
  reviewOpen,
  activeFilterCount,
  sqlLoading,
  findQuery,
  findMatches,
  findIndex,
  onPatchTab,
  onPatchBrowse,
  handleRunSearch,
  handleOpenBrowseSql,
  setFilterSheetOpen,
  openCreateRow,
  setImportOpen,
  handleRowsResetAll,
  handleRemoveRule,
  handleRemoveSort,
  setFindQuery,
  setFindCursor,
  handleStepFind,
}: TableDataToolbarProps) {
  return (
    <>
      <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
        <Text type="tertiary" size="small">
          {rowsData.total === null ? `已加载 ${rowsData.rows.length.toLocaleString()} 行` : `共 ${rowsData.total.toLocaleString()} 行`}
          {browse.sort.length > 0 && (<> · 排序：<Text code>{browseSortSummary(browse.sort)}</Text></>)}
          {browse.search && (<> · 搜索：<Text code>{browse.search}</Text></>)}
          {readOnlyReason && (
            <> · <Text type="warning">{readOnlyReason}</Text></>
          )}
          {canEditRows && pendingCount === 0 && (
            <> · <Text type="tertiary">双击单元格可编辑（主键列除外）</Text></>
          )}
        </Text>
        <Space wrap>
          <RadioGroup
            aria-label="表数据查看方式"
            type="button"
            buttonSize="small"
            value={tab.view}
            disabled={pendingSaving}
            onChange={(event) => onPatchTab(tabKey, { view: event.target.value as TableRowsView })}
          >
            <Radio value="scroll">无限滚动</Radio>
            <Radio value="pagination">分页查看</Radio>
          </RadioGroup>
          <Button size="small" icon={<SlidersHorizontal size={14} />} disabled={!structure} onClick={() => setFilterSheetOpen(true)}>
            {activeFilterCount ? `筛选（${activeFilterCount}）` : '筛选'}
          </Button>
          <Input
            size="small"
            prefix={<Search size={14} />}
            placeholder="全列搜索…"
            value={tab.searchInput}
            onChange={(value) => onPatchTab(tabKey, { searchInput: value })}
            onEnterPress={() => handleRunSearch(tab.searchInput)}
            showClear
            onClear={() => {
              onPatchTab(tabKey, { searchInput: '' });
              onPatchBrowse(tabKey, { search: '' });
            }}
            style={{ width: 200 }}
          />
          <Button size="small" onClick={() => handleRunSearch(tab.searchInput)}>搜索</Button>
          <Button
            size="small"
            icon={<Code size={14} />}
            loading={sqlLoading}
            disabled={!canQuery}
            onClick={() => void handleOpenBrowseSql()}
          >查看 SQL</Button>
          {canExport && (
            <TableExportMenu
              schema={schema}
              table={name}
              criteria={criteria}
              rows={rowsData.rows}
              visibleColumns={gridRef.current?.getVisibleColumns() ?? gridColumns}
              getSelection={() => gridRef.current?.getSelectionSnapshot() ?? { mode: 'none', rowIndexes: [], matrix: [], cellCount: 0 }}
              getSelectionRows={() => gridRef.current?.getSourceRows() ?? rowsData.rows}
              hasMore={rowsData.hasMore || rowsData.limitReached}
              hasDrafts={pendingCount > 0}
              canExport={canExport}
            />
          )}
          {canInsertRows && (
            <Button
              size="small"
              theme="solid"
              type="primary"
              icon={<Plus size={14} />}
              onClick={() => {
                if (pendingSaving || reviewOpen) {
                  Toast.warning('正在保存或审阅，暂不可新增');
                  return;
                }
                // 统一由网格追加新增草稿（无主键表同样只开放新增行输入），审阅时一并走 batch
                if (gridRef.current) gridRef.current.addNewRow();
                else openCreateRow();
              }}
              disabled={!structure || pendingSaving || reviewOpen}
            >新增行</Button>
          )}
          {canWrite && isWritableTable && (
            <Button
              size="small"
              icon={<Upload size={14} />}
              onClick={() => setImportOpen(true)}
              disabled={!structure}
            >导入</Button>
          )}
          {(browse.sort.length > 0 || activeFilterCount > 0 || browse.search) && (
            <Button size="small" theme="borderless" onClick={handleRowsResetAll}>重置排序 / 筛选</Button>
          )}
        </Space>
      </div>
      {(activeFilterCount > 0 || browse.sort.length > 0) && (
        <div className="db-admin-active-filters" aria-label="生效条件">
          {browse.rules.length > 1 && (
            <Tag>{browse.join === 'and' ? '满足全部条件' : '满足任一条件'}</Tag>
          )}
          {browse.rules.map((rule, index) => {
            const label = browseRuleLabel(rule);
            return (
              <Tag key={`rule-${rule.column}-${rule.op}-${index}`} closable onClose={() => handleRemoveRule(index)}>
                <span className="db-admin-filter-tag" title={label}>{label}</span>
              </Tag>
            );
          })}
          {browse.sort.map((sort, index) => {
            const label = `排序 · ${browseSortLabel(sort)}`;
            return (
              <Tag key={`sort-${sort.column}-${sort.dir}-${index}`} closable onClose={() => handleRemoveSort(index)}>
                <span className="db-admin-filter-tag" title={label}>{label}</span>
              </Tag>
            );
          })}
          {activeWhere && (
            <Tag closable onClose={() => onPatchBrowse(tabKey, { where: '' })}>
              <span className="db-admin-filter-tag" title={activeWhere}>SQL · {activeWhere}</span>
            </Tag>
          )}
        </div>
      )}
      <div className="db-admin-find-bar" aria-label="在已加载行中查找">
        <Input
          size="small"
          prefix={<Search size={14} />}
          aria-label="在已加载行中查找"
          placeholder="在已加载行中查找…"
          value={findQuery}
          onChange={(value) => {
            setFindQuery(value);
            setFindCursor(0);
          }}
          onEnterPress={() => handleStepFind(1)}
          showClear
          onClear={() => {
            setFindQuery('');
            setFindCursor(0);
          }}
          style={{ width: 220 }}
        />
        <Button
          size="small"
          icon={<ChevronUp size={14} />}
          aria-label="上一处命中"
          disabled={findMatches.length === 0}
          onClick={() => handleStepFind(-1)}
        />
        <Button
          size="small"
          icon={<ChevronDown size={14} />}
          aria-label="下一处命中"
          disabled={findMatches.length === 0}
          onClick={() => handleStepFind(1)}
        />
        <Text type="tertiary" size="small" aria-live="polite">
          {findQuery.trim() ? (findMatches.length ? `${findIndex + 1} / ${findMatches.length}` : '0 条') : ''}
        </Text>
      </div>
    </>
  );
}
