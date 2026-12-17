import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Collapse,
  Dropdown,
  Empty,
  Input,
  List,
  Pagination,
  Popconfirm,
  Radio,
  RadioGroup,
  Select,
  Space,
  Spin,
  Tabs,
  TabPane,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  Database,
  DatabaseBackup,
  Table as TableIcon,
  Play,
  Download,
  RefreshCw,
  History,
  Trash2,
  Copy,
  ArrowLeft,
  ArrowRight,
  Plus,
  Network,
  MoreHorizontal,
  Search,
  SlidersHorizontal,
  Gauge,
  Boxes,
  Server,
  Upload,
  Pin,
  X,
  ChevronUp,
  ChevronDown,
  Code,
} from 'lucide-react';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { api } from '@/lib/contract-query';
import { downloadBlob } from '@/utils/download';
import { useThemeController } from '@/providers/theme-controller';
import { usePermission } from '@/hooks/usePermission';
import { usePinyinReady } from '@/hooks/usePinyinReady';
import { textMatches } from '@/utils/pinyin';
import { usePreferences } from '@/hooks/usePreferences';
import { usePagination } from '@/hooks/usePagination';
import { useIsMobile } from '@/hooks/useMediaQuery';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { deleteAction, listTableProps } from '@/components/list-page';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { NavListPanel, NavListItem } from '@/components/NavListPanel';
import { confirmDanger } from '@/utils/confirm';
import { copyTextWithToast } from '@/utils/clipboard';
import { RowEditModal } from './RowEditModal';
import { ReviewSavePanel } from './ReviewSavePanel';
import { buildInsertSql, buildUpdateSql, generateCreateTableDdl } from './sql-format';
import {
  buildBatchMutateBody,
  createReviewSnapshot,
  snapshotCounts,
  snapshotKey,
  type ReviewDeleteItem,
  type ReviewSnapshot,
  type ReviewUpdateItem,
} from './batch-mutate';
import { OverviewPanel, KindTag } from './OverviewPanel';
import type { SqlConsoleHandle } from './SqlConsole';
import { OpsPanel } from './OpsPanel';
import { ObjectsPanel } from './ObjectsPanel';
import { BackupsPanel } from './BackupsPanel';
import { ImportModal } from './ImportModal';
import {
  DataGrid,
  CellDetailDrawer,
  previewColumnsOf,
  rowVersionOf,
  type CellPos,
  type DataGridColumn,
  type DataGridHandle,
} from '@/components/data-grid';
import { useTableRows, type TableRowsView } from './useTableRows';
import { fetchDbAdminCell } from './useDbAdminCell';
import { ColumnFilterButton } from './ColumnFilterButton';
import { TableFilterSheet } from './TableFilterSheet';
import { TableExportMenu } from './TableExportMenu';
import { GridContextMenu, type GridMenuState } from './GridContextMenu';
import { QuickOpenDialog } from './QuickOpenDialog';
import {
  dbAdminKeys,
  dbAdminTableExportCsvUrl,
  dbAdminTableExportSqlUrl,
  fetchDbAdminTableStructure,
  useClearDbQueryHistory,
  useDbAdminBatchMutateRows,
  useDbAdminErSchema,
  useDbAdminHistory,
  useDbAdminRefreshMatview,
  useDbAdminTables,
  useDbAdminTableStructure,
  useDbAdminTruncateTable,
  useDeleteDbQueryHistory,
} from '@/hooks/queries/db-admin';
import { dbAdminContract, type DbAdminSqlExportMode } from '@zenith/shared/ops';
import {
  ColumnInfo, EMPTY_TABLES, ErDiagram, ForeignKeyInfo, HistoryItem, IndexInfo,
  lazyPanelFallback, SYSTEM_SCHEMAS, SYSTEM_TABLES,
  TableItem, TableStructure, tableSecondary, VALID_TABS,
} from './db-admin-helpers';
import './db-admin.css';
import { EMPTY_PLACEHOLDER, dateTimeColumn, renderEllipsis } from '@/utils/table-columns';
import { request } from '@/utils/request';
import {
  applyForeignKeyNavigation,
  browseRuleLabel,
  browseSortLabel,
  browseSortSummary,
  closeWorkspaceTab,
  createBrowseCriteria,
  encodedFromRules,
  findLoadedRowMatches,
  foreignKeyTarget,
  isForeignKeyResolvable,
  nextFindIndex,
  openWorkspaceTab,
  parseStoredTableKeys,
  patchWorkspaceBrowse,
  patchWorkspaceTab,
  pushRecentTableKey,
  replaceColumnRules,
  ruleFromLegacyFilter,
  TABLE_INNER_TABS,
  tableKey,
  togglePinnedTableKey,
  type TableBrowseState,
  type TableInnerTab,
  type WorkspaceTableTab,
} from './table-workspace';

// SqlConsole 为 forwardRef 组件，懒加载类型需保留在本地定义（helpers 导出会触发 TS4023 未命名 props 类型）
const SqlConsole = lazy(() => import('./SqlConsole').then((module) => ({
  default: module.SqlConsole,
})));

const { Title, Text } = Typography;
const EMPTY_PRIMARY_KEY: string[] = [];

interface PaneMeta {
  pendingCount: number;
  pendingSaving: boolean;
  reviewOpen: boolean;
}

function readInitialInnerTab(): TableInnerTab {
  try {
    const saved = localStorage.getItem('db-admin:inner-tab');
    if (saved && (TABLE_INNER_TABS as readonly string[]).includes(saved)) return saved as TableInnerTab;
  } catch {
    /* ignore */
  }
  return 'structure';
}

function resolveDataCols(
  str: TableStructure | null,
  list: Array<Record<string, unknown>>,
  filterKeys: string[],
): Array<{ name: string; dataType?: string }> {
  if (str?.columns && str.columns.length > 0) {
    return str.columns.map((c) => ({ name: c.name, dataType: c.dataType }));
  }
  if (list[0]) return Object.keys(list[0]).map((n) => ({ name: n }));
  return filterKeys.map((n) => ({ name: n }));
}

interface TableWorkspacePaneProps {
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
  onReturnToSource: () => void;
  onCopyName: (t: TableItem) => void;
  onCopySelect: (t: TableItem) => void;
  onOpenInConsole: (t: TableItem) => void;
  onStructureLoaded: (key: string, columns: string[]) => void;
}

function TableWorkspacePane({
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
  const selected = tab.item;
  const key = tab.key;
  const schema = selected.schema;
  const name = selected.name;
  const browse = tab.browse;
  const activeWhere = canQuery ? browse.where : '';
  const criteria = useMemo(() => createBrowseCriteria({
    rules: browse.rules,
    join: browse.join,
    sort: browse.sort,
    search: browse.search,
    where: activeWhere,
  }), [browse.rules, browse.join, browse.sort, browse.search, activeWhere]);

  const structureQuery = useDbAdminTableStructure(schema, name, active);
  const structure = structureQuery.data ?? null;
  const structureLoading = structureQuery.isFetching;
  const primaryKeyCols = useMemo(() => structure?.primaryKey ?? EMPTY_PRIMARY_KEY, [structure]);
  const columnDefaults = useMemo(() => Object.fromEntries(
    (structure?.columns ?? []).map((column) => [column.name, column.defaultValue]),
  ), [structure]);

  const rowsData = useTableRows({
    schema,
    table: name,
    enabled: active && tab.innerTab === 'data',
    view: tab.view,
    criteria,
  });
  const rowsPagination = rowsData.pagination;
  const dataPage = rowsPagination?.currentPage;
  const dataPageSize = rowsPagination?.pageSize;

  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [selectedRowIndexes, setSelectedRowIndexes] = useState<Set<number>>(new Set());
  const gridRef = useRef<DataGridHandle | null>(null);
  const [gridMenu, setGridMenu] = useState<GridMenuState | null>(null);
  const [detailState, setDetailState] = useState<{ rowIndex: number; columnName: string | null } | null>(null);
  const detailRow = detailState ? (gridRef.current?.getEffectiveRows() ?? rowsData.rows)[detailState.rowIndex] ?? null : null;
  const fetchFullCell = useCallback(async (column: string, signal: AbortSignal) => {
    const version = rowVersionOf(detailRow);
    if (!detailRow || !version) throw new Error('该记录没有可用的行版本，请刷新');
    const pk = Object.fromEntries(primaryKeyCols.map((name) => [name, detailRow[name]]));
    return fetchDbAdminCell({ schema, table: name, pk, column, version, signal });
  }, [detailRow, name, primaryKeyCols, schema]);
  // 内联编辑暂存
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingCounts, setPendingCounts] = useState({ modified: 0, added: 0, deleted: 0, total: 0 });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewSnapshot, setReviewSnapshot] = useState<ReviewSnapshot | null>(null);
  // 行编辑 Modal（只暂存，不直发 API）
  const [rowModalOpen, setRowModalOpen] = useState(false);
  const [rowModalMode, setRowModalMode] = useState<'create' | 'edit'>('create');
  const [rowModalInitial, setRowModalInitial] = useState<Record<string, unknown> | undefined>(undefined);
  const [rowModalFocusField, setRowModalFocusField] = useState<string | undefined>(undefined);
  const [rowModalRowIndex, setRowModalRowIndex] = useState<number | null>(null);
  const [rowModalIsDraft, setRowModalIsDraft] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCursor, setFindCursor] = useState(0);
  const [sqlLoading, setSqlLoading] = useState(false);

  const batchMutateRowsMutation = useDbAdminBatchMutateRows();
  const pendingSaving = batchMutateRowsMutation.isPending;

  useEffect(() => {
    if (structure) onStructureLoaded(key, structure.columns.map((column) => column.name));
  }, [key, structure, onStructureLoaded]);

  useEffect(() => {
    onMetaChange(key, { pendingCount, pendingSaving, reviewOpen });
  }, [key, pendingCount, pendingSaving, reviewOpen, onMetaChange]);

  useEffect(() => {
    if (active) return;
    setFilterSheetOpen(false);
    setGridMenu(null);
    setDetailState(null);
    setRowModalOpen(false);
    setImportOpen(false);
  }, [active]);

  // 页码、视图或查询条件变化后，旧行下标不能再用于选区、详情和右键菜单。
  useLayoutEffect(() => {
    gridRef.current?.clearSelection();
    gridRef.current?.scrollToTop();
    setGridMenu(null);
    setDetailState(null);
  }, [
    schema, name, tab.view, dataPage, dataPageSize,
    browse.rules, browse.join, browse.sort, browse.search, activeWhere,
  ]);

  const isWritableTable = useMemo(() => {
    if (selected.kind !== 'table') return false;
    if (SYSTEM_SCHEMAS.has(selected.schema)) return false;
    if (SYSTEM_TABLES.has(`${selected.schema}.${selected.name}`)) return false;
    return true;
  }, [selected]);
  const hasPrimaryKey = (structure?.primaryKey.length ?? 0) > 0;
  const canInsertRows = canWrite && isWritableTable;
  const canEditRows = canInsertRows && hasPrimaryKey;
  // 无主键表也可新增草稿：DataGrid 对已有行的编辑仍按主键列判定，仅新增行开放输入
  const gridEditable = canInsertRows && !pendingSaving && !reviewOpen;

  /** 不可编辑的具体原因（结构加载完成后才判定，避免误报） */
  const readOnlyReason = useMemo<string | null>(() => {
    if (!canWrite) return '无编辑权限（system:db-admin:write）';
    if (selected.kind === 'view') return '视图只读';
    if (selected.kind === 'matview') return '物化视图只读';
    if (!isWritableTable) return '系统表只读';
    if (structure && structure.primaryKey.length === 0) return '无主键，无法定位行，仅可插入与查看';
    return null;
  }, [selected, canWrite, isWritableTable, structure]);

  const refreshRows = useCallback(() => {
    setSelectedRowIndexes(new Set());
    gridRef.current?.clearSelection();
    void rowsData.refresh();
  }, [rowsData]);

  const refreshRef = useRef(refreshRows);
  refreshRef.current = refreshRows;
  useEffect(() => registerRefresh(key, () => refreshRef.current()), [key, registerRefresh]);

  const handleGridSortChange = useCallback((sort: { column: string; dir: 'asc' | 'desc' } | null) => {
    gridRef.current?.clearSelection();
    onPatchBrowse(key, { sort: sort ? [{ column: sort.column, dir: sort.dir }] : [] });
  }, [key, onPatchBrowse]);

  const handleRowsResetAll = () => {
    onPatchTab(key, {
      searchInput: '',
      browse: { ...browse, rules: [], join: 'and', sort: [], where: '', search: '' },
    });
    setFindQuery('');
    setFindCursor(0);
  };

  const handleRunSearch = (kw: string) => {
    onPatchBrowse(key, { search: kw.trim() });
  };

  const handleGridFilterChange = useCallback((column: string, encoded: string | null) => {
    if (!encoded) {
      onPatchBrowse(key, { rules: replaceColumnRules(browse.rules, column, null) });
      return;
    }
    const rule = ruleFromLegacyFilter(column, encoded);
    if (rule) onPatchBrowse(key, { rules: replaceColumnRules(browse.rules, column, rule) });
  }, [key, browse.rules, onPatchBrowse]);

  const handleRemoveRule = (index: number) => {
    onPatchBrowse(key, { rules: browse.rules.filter((_, i) => i !== index) });
  };

  const handleRemoveSort = (index: number) => {
    onPatchBrowse(key, { sort: browse.sort.filter((_, i) => i !== index) });
  };

  const activeFilterCount = browse.rules.length + Number(Boolean(activeWhere));

  const findMatches = useMemo(() => findLoadedRowMatches(rowsData.rows, findQuery), [rowsData.rows, findQuery]);
  const findIndex = findMatches.length ? Math.min(findCursor, findMatches.length - 1) : -1;

  const savedScrollRef = useRef<{ top: number; left: number } | null>(null);
  const prevActiveRef = useRef(active);
  useEffect(() => {
    if (prevActiveRef.current === active) return;
    prevActiveRef.current = active;
    if (!active) {
      savedScrollRef.current = gridRef.current?.getScrollPosition() ?? null;
      return;
    }
    const saved = savedScrollRef.current;
    if (saved) {
      requestAnimationFrame(() => gridRef.current?.scrollToPosition(saved));
    }
  }, [active]);

  const scrollToFoundRow = useCallback((rowIndex: number) => {
    const grid = gridRef.current;
    if (!grid || rowIndex < 0) return;
    grid.focusCell({ row: rowIndex, col: 0 });
  }, []);

  const handleStepFind = (delta: 1 | -1) => {
    if (!findMatches.length) return;
    const current = Math.min(findCursor, findMatches.length - 1);
    const next = nextFindIndex(findMatches.length, current, delta);
    setFindCursor(next);
    scrollToFoundRow(findMatches[next]);
  };

  const handleGridFilterColumn = (column: string, encoded: string | null) => {
    handleGridFilterChange(column, encoded);
  };

  const handleGridOpenDetail = useCallback((pos: CellPos) => {
    const cols = gridRef.current?.getVisibleColumns();
    setDetailState({ rowIndex: pos.row, columnName: cols?.[pos.col]?.name ?? null });
  }, []);

  const handleGridDoubleClick = useCallback((rowIndex: number, columnName: string) => {
    // 可编辑列的双击已由 DataGrid 内联编辑消费；此处兜底打开详情（只读列 / 主键列）
    setDetailState({ rowIndex, columnName });
  }, []);

  const handleFkClick = useCallback((columnName: string, _value: unknown, rowIndex: number) => {
    const fks = structure?.foreignKeys.filter((fk) => fk.columns.includes(columnName)) ?? [];
    if (fks.length === 0) return;
    const effectiveRows = gridRef.current?.getEffectiveRows() ?? rowsData.rows;
    const row = effectiveRows[rowIndex];
    if (!row) return;
    const fk = fks.find((item) => isForeignKeyResolvable(item, row)) ?? fks[0];
    onFkJump(key, fk, row);
  }, [structure, rowsData.rows, key, onFkJump]);

  const gridColumns = useMemo<DataGridColumn[]>(() => {
    const fkByColumn = new Map<string, ForeignKeyInfo>();
    for (const fk of structure?.foreignKeys ?? []) {
      for (const column of fk.columns) {
        if (!fkByColumn.has(column)) fkByColumn.set(column, fk);
      }
    }
    const filterColumns = Array.from(new Set(browse.rules.map((rule) => rule.column)));
    const base = resolveDataCols(structure, rowsData.rows, filterColumns);
    return base.map((c) => {
      const info = structure?.columns.find((sc) => sc.name === c.name);
      const fk = fkByColumn.get(c.name);
      const isPk = structure?.primaryKey.includes(c.name) ?? false;
      return {
        name: c.name,
        dataType: c.dataType,
        isPrimaryKey: isPk,
        pinned: isPk,
        nullable: info?.isNullable,
        comment: info?.comment ?? null,
        enumValues: info?.enumValues ?? null,
        readOnly: info ? info.generated || info.identity === 'always' : false,
        hasDefault: info ? info.defaultValue !== null || info.identity !== null || info.generated : false,
        generated: info?.generated ?? false,
        identity: info?.identity ?? null,
        fk: fk
          ? { schema: fk.referencedSchema, table: fk.referencedTable, columns: fk.referencedColumns }
          : null,
      };
    });
  }, [structure, rowsData.rows, browse.rules]);

  const orderedGridColumns = useMemo(() => {
    const pinned = gridColumns.filter((c) => c.pinned);
    const normal = gridColumns.filter((c) => !c.pinned);
    return [...pinned, ...normal];
  }, [gridColumns]);

  // ─── 表数据写入（暂存审阅后统一提交） ────────────────────────────────────────
  const handleBatchDelete = useCallback(() => {
    gridRef.current?.stageDeleteRows(Array.from(selectedRowIndexes));
    setSelectedRowIndexes(new Set());
  }, [selectedRowIndexes]);

  const selectedRowsData = useCallback((): Array<Record<string, unknown>> => {
    return Array.from(selectedRowIndexes)
      .sort((a, b) => a - b)
      .map((i) => rowsData.rows[i])
      .filter((r): r is Record<string, unknown> => Boolean(r));
  }, [rowsData.rows, selectedRowIndexes]);

  const handleBatchCopyInsert = useCallback(async () => {
    const targets = selectedRowsData();
    if (targets.length === 0) return;
    const sqls = targets.map((row) => {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) if (!k.startsWith('__')) clean[k] = v;
      return buildInsertSql(schema, name, clean);
    });
    void copyTextWithToast(sqls.join('\n'), { success: `已复制 ${targets.length} 条 INSERT SQL`, error: '复制失败' });
  }, [schema, name, selectedRowsData]);

  const handleBatchCopyUpdate = useCallback(async () => {
    if (!structure || structure.primaryKey.length === 0) return;
    const pkCols = structure.primaryKey;
    const targets = selectedRowsData();
    if (targets.length === 0) return;
    const sqls = targets.map((row) => {
      const pk: Record<string, unknown> = {};
      for (const k of pkCols) pk[k] = row[k];
      const changes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k.startsWith('__') || pkCols.includes(k)) continue;
        changes[k] = v;
      }
      return buildUpdateSql(schema, name, pk, changes);
    });
    void copyTextWithToast(sqls.join('\n'), { success: `已复制 ${targets.length} 条 UPDATE SQL`, error: '复制失败' });
  }, [schema, name, structure, selectedRowsData]);

  const openCreateRow = () => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (reviewOpen) return;
    setRowModalMode('create');
    setRowModalInitial(undefined);
    setRowModalFocusField(undefined);
    setRowModalRowIndex(null);
    setRowModalIsDraft(false);
    setRowModalOpen(true);
  };

  const openEditRow = (rowIndex: number, focusField?: string) => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (reviewOpen) return;
    const effective = gridRef.current?.getEffectiveRows() ?? rowsData.rows;
    const row = effective[rowIndex];
    if (!row) return;
    setRowModalMode('edit');
    setRowModalInitial(row);
    setRowModalFocusField(focusField);
    setRowModalRowIndex(rowIndex);
    setRowModalIsDraft(rowIndex >= rowsData.rows.length);
    setRowModalOpen(true);
  };

  // ─── 内联编辑：审阅 / 保存 / 放弃 / 局部撤销 ─────────────────────────────────
  const handleCountsChange = useCallback((counts: { modified: number; added: number; deleted: number; total: number }) => {
    setPendingCounts(counts);
    setPendingCount(counts.total);
  }, []);

  const captureReviewSnapshot = useCallback((): ReviewSnapshot | null => {
    const mutations = gridRef.current?.getMutations();
    if (!mutations) return null;
    const snapshot = createReviewSnapshot(mutations);
    return snapshotCounts(snapshot).total > 0 ? snapshot : null;
  }, []);

  const handleOpenReview = useCallback(() => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    const snapshot = captureReviewSnapshot();
    if (!snapshot) return;
    setReviewSnapshot(snapshot);
    setReviewOpen(true);
  }, [pendingSaving, captureReviewSnapshot]);

  const handleCloseReview = useCallback(() => {
    if (pendingSaving) return;
    setReviewOpen(false);
    setReviewSnapshot(null);
  }, [pendingSaving]);

  const handleSaveReviewSnapshot = useCallback(async (snapshot: ReviewSnapshot) => {
    const built = buildBatchMutateBody(snapshot, primaryKeyCols);
    if (!built.ok) throw new Error(built.error);
    const d = await batchMutateRowsMutation.mutateAsync({
      params: { schema, name },
      body: built.body,
    });
    const parts = [
      d.inserted ? `新增 ${d.inserted}` : '',
      d.updated ? `更新 ${d.updated}` : '',
      d.deleted ? `删除 ${d.deleted}` : '',
    ].filter(Boolean);
    Toast.success(`已保存：${parts.join('，') || '完成'}`);
    const current = captureReviewSnapshot();
    if (current && snapshotKey(current) === snapshotKey(snapshot)) {
      gridRef.current?.discardPending();
      setPendingCount(0);
      setPendingCounts({ modified: 0, added: 0, deleted: 0, total: 0 });
      setReviewOpen(false);
      setReviewSnapshot(null);
    } else if (current) {
      // 保存期间出现了新的暂存草稿：保留草稿并刷新审阅内容，避免误清空
      setReviewSnapshot(current);
      Toast.warning('保存成功，但之后产生的暂存修改已保留，请重新审阅');
    } else {
      setReviewOpen(false);
      setReviewSnapshot(null);
    }
    await rowsData.refresh();
  }, [schema, name, primaryKeyCols, batchMutateRowsMutation, captureReviewSnapshot, rowsData]);

  const refreshReviewAfterUndo = useCallback(() => {
    const next = captureReviewSnapshot();
    if (!next) {
      setReviewSnapshot(null);
      setReviewOpen(false);
      Toast.success('已撤销，暂存修改已清空');
      return;
    }
    setReviewSnapshot(next);
    Toast.success('已撤销');
  }, [captureReviewSnapshot]);

  const handleUndoReviewUpdate = useCallback((update: ReviewUpdateItem) => {
    if (pendingSaving) return;
    gridRef.current?.discardMutation({ kind: 'update', pk: update.pk });
    refreshReviewAfterUndo();
  }, [pendingSaving, refreshReviewAfterUndo]);

  const handleUndoReviewDelete = useCallback((deletion: ReviewDeleteItem) => {
    if (pendingSaving) return;
    gridRef.current?.discardMutation({ kind: 'delete', pk: deletion.pk });
    refreshReviewAfterUndo();
  }, [pendingSaving, refreshReviewAfterUndo]);

  const handleUndoReviewInsert = useCallback((insertIndex: number) => {
    if (pendingSaving) return;
    gridRef.current?.discardMutation({ kind: 'insert', index: insertIndex });
    refreshReviewAfterUndo();
  }, [pendingSaving, refreshReviewAfterUndo]);

  const handleDiscardPending = useCallback(() => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    const doDiscard = () => {
      gridRef.current?.discardPending();
      setPendingCount(0);
      setPendingCounts({ modified: 0, added: 0, deleted: 0, total: 0 });
      setReviewOpen(false);
      setReviewSnapshot(null);
    };
    // 单处修改直接放弃；多处修改需确认，避免紧邻「审阅并保存」的误点造成批量丢失
    if (pendingCount <= 1) {
      doDiscard();
      return;
    }
    confirmDanger({
      title: '放弃全部暂存修改？',
      content: `当前有 ${pendingCount} 处暂存修改（含新增/修改/删除标记），放弃后无法恢复。`,
      okText: '放弃修改',
      onOk: doDiscard,
    });
  }, [pendingCount, pendingSaving]);

  const handleStageNull = useCallback((rowIndex: number, columnName: string) => {
    if (pendingSaving || reviewOpen) {
      Toast.warning('正在保存或审阅，暂不可编辑');
      return;
    }
    gridRef.current?.stageCellValue(rowIndex, columnName, null);
  }, [pendingSaving, reviewOpen]);

  const handleGridDeleteRows = useCallback((rowIndexes: number[]) => {
    if (!canEditRows) return;
    if (pendingSaving || reviewOpen) {
      Toast.warning('正在保存或审阅，暂不可编辑');
      return;
    }
    gridRef.current?.stageDeleteRows(rowIndexes);
  }, [canEditRows, pendingSaving, reviewOpen]);

  const handleOpenBrowseSql = async () => {
    if (!canQuery) return;
    setSqlLoading(true);
    try {
      const result = await api(dbAdminContract.tableBrowseSql, {
        params: { schema, name },
        body: criteria,
      }, { silent: true });
      openSqlInConsole(result.sql);
    } catch (reason) {
      Toast.error(reason instanceof Error ? reason.message : '生成 SQL 失败');
    } finally {
      setSqlLoading(false);
    }
  };

  const pendingBarText = [
    pendingCounts.added > 0 ? `新增 ${pendingCounts.added} 行` : '',
    pendingCounts.modified > 0 ? `修改 ${pendingCounts.modified} 格` : '',
    pendingCounts.deleted > 0 ? `删除 ${pendingCounts.deleted} 行` : '',
  ].filter(Boolean).join(' · ');

  const pendingBar = pendingCount > 0 ? (
    <Space spacing={4}>
      <Text type="warning" size="small" strong>{pendingBarText}</Text>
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
      <Button
        size="small"
        theme="borderless"
        disabled={pendingSaving || reviewOpen}
        onClick={handleDiscardPending}
      >
        放弃
      </Button>
    </Space>
  ) : undefined;

  const structureColumns: ColumnProps<ColumnInfo>[] = [
    { title: '列名', dataIndex: 'name', width: 200, render: (v: string, r) => (
      <Space>
        <Text strong>{v}</Text>
        {r.isPrimaryKey && <Tag color="orange" size="small">PK</Tag>}
      </Space>
    )},
    { title: '类型', dataIndex: 'dataType', width: 180 },
    { title: '可空', dataIndex: 'isNullable', width: 80, render: (v: boolean) => v ? '是' : '否' },
    { title: '默认值', dataIndex: 'defaultValue', width: 180, render: renderEllipsis },
    { title: '注释', dataIndex: 'comment', render: renderEllipsis },
  ];

  const indexColumns: ColumnProps<IndexInfo>[] = [
    { title: '索引名', dataIndex: 'name' },
    { title: '列', dataIndex: 'columns', render: (v: string[]) => v.join(', ') },
    { title: '类型', render: (_, r) => (
      <Space>
        {r.isPrimary && <Tag color="orange" size="small">PRIMARY</Tag>}
        {r.isUnique && !r.isPrimary && <Tag color="blue" size="small">UNIQUE</Tag>}
        {!r.isUnique && !r.isPrimary && <Tag size="small">INDEX</Tag>}
      </Space>
    )},
  ];

  const fkColumns: ColumnProps<ForeignKeyInfo>[] = [
    { title: '约束名', dataIndex: 'name' },
    { title: '本表列', dataIndex: 'columns', render: (v: string[]) => v.join(', ') },
    { title: '引用表', render: (_, r) => `${r.referencedSchema}.${r.referencedTable}` },
    { title: '引用列', dataIndex: 'referencedColumns', render: (v: string[]) => v.join(', ') },
    { title: 'ON DELETE', dataIndex: 'onDelete', width: 120 },
    { title: 'ON UPDATE', dataIndex: 'onUpdate', width: 120 },
  ];

  return (
    <div className="db-admin-pane__inner">
      <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--semi-color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Title heading={6} style={{ margin: 0, minWidth: 0, flex: 1 }} ellipsis={{ showTooltip: true }}>
          <KindTag kind={selected.kind} />
          <span style={{ marginLeft: 6 }}>{selected.schema}.{selected.name}</span>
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
            <Button size="small" theme="borderless" icon={<ArrowLeft size={14} />} onClick={onReturnToSource}>
              返回 {returnToLabel}
            </Button>
          )}
          <Tooltip content="复制表名">
            <Button size="small" theme="borderless" icon={<Copy size={14} />} onClick={() => onCopyName(selected)} />
          </Tooltip>
          <Tooltip content="复制 SELECT 语句">
            <Button size="small" theme="borderless" onClick={() => onCopySelect(selected)}>SELECT</Button>
          </Tooltip>
          <Tooltip content="在 SQL 控制台中查询">
            <Button size="small" theme="borderless" icon={<ArrowRight size={14} />} onClick={() => onOpenInConsole(selected)}>查询</Button>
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
          {structureLoading ? <Spin /> : structure && (
            <ConfigurableTable<ColumnInfo>
              bordered
              columns={structureColumns}
              dataSource={structure.columns}
              rowKey="name"
              pagination={false}
              size="small"
            />
          )}
        </TabPane>
        <TabPane tab="数据" itemKey="data" style={{ height: '100%' }}>
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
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
                  onChange={(event) => onPatchTab(key, { view: event.target.value as TableRowsView })}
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
                  onChange={(value) => onPatchTab(key, { searchInput: value })}
                  onEnterPress={() => handleRunSearch(tab.searchInput)}
                  showClear
                  onClear={() => {
                    onPatchTab(key, { searchInput: '' });
                    onPatchBrowse(key, { search: '' });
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
                  <Tag closable onClose={() => onPatchBrowse(key, { where: '' })}>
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
            {selectedRowIndexes.size > 0 && (
              <div style={{ marginBottom: 8, padding: '6px 12px', background: 'var(--semi-color-fill-0)', borderRadius: 'var(--semi-border-radius-small)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                <Text size="small">已选 <Text strong>{selectedRowIndexes.size}</Text> 行</Text>
                <Space>
                  {canEditRows && (
                    <Button
                      size="small"
                      type="danger"
                      theme="solid"
                      icon={<Trash2 size={14} />}
                      onClick={handleBatchDelete}
                    >标记删除</Button>
                  )}
                  <Button size="small" icon={<Copy size={14} />} onClick={() => void handleBatchCopyInsert()}>复制为 INSERT SQL</Button>
                  {hasPrimaryKey && (
                    <Button size="small" icon={<Copy size={14} />} onClick={() => void handleBatchCopyUpdate()}>复制为 UPDATE SQL</Button>
                  )}
                  <Button size="small" theme="borderless" onClick={() => { gridRef.current?.clearSelection(); }}>取消选择</Button>
                </Space>
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0 }}>
              {!rowsPagination && rowsData.loading && rowsData.rows.length === 0 && pendingCount === 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}><Spin /></div>
              ) : (
                <DataGrid
                  ref={gridRef}
                  columns={gridColumns}
                  rows={rowsData.rows}
                  totalRows={rowsPagination ? undefined : rowsData.total ?? undefined}
                  hasMore={rowsData.hasMore}
                  loadingMore={rowsData.loadingMore}
                  refreshing={rowsData.refreshing}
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
                  storageKey={`db-admin:grid:${key}`}
                  emptyText={rowsData.loading ? '正在加载…' : '无数据'}
                />
              )}
            </div>
            {(rowsData.error || rowsData.countError) && (
              <div className="db-admin-rows-pagination">
                <Text type="danger">{rowsData.error ?? rowsData.countError}</Text>
                <Button size="small" onClick={() => void rowsData.refresh()}>重新加载</Button>
              </div>
            )}
            <div className="db-admin-rows-pagination">
              {rowsData.total === null ? (
                <Button size="small" loading={rowsData.countLoading} onClick={() => void rowsData.countExact()}>计算精确总数</Button>
              ) : !rowsPagination ? <Text size="small">共 {rowsData.total.toLocaleString()} 行</Text> : null}
              {rowsData.limitReached && (
                <Text size="small">已到滚动加载上限。<Button size="small" theme="borderless" onClick={() => onPatchTab(key, { view: 'pagination' })}>切到分页</Button></Text>
              )}
              {rowsPagination && rowsData.total === null && (
                <Space>
                  <Button size="small" disabled={rowsData.page <= 1 || rowsData.loading} onClick={() => rowsData.setPage(rowsData.page - 1)}>上一页</Button>
                  <Text size="small">第 {rowsData.page} 页</Text>
                  <Button size="small" disabled={!rowsData.nextPage || rowsData.loading} onClick={rowsData.nextPage}>下一页</Button>
                  <Select size="small" aria-label="每页行数" value={rowsData.pageSize} onChange={(value) => {
                    rowsData.setPageSize(Number(value));
                    rowsData.setPage(1);
                  }} optionList={(rowsPagination.pageSizeOpts ?? [20]).map((value) => ({ value, label: `每页 ${value} 行` }))} />
                </Space>
              )}
            </div>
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
          {structureLoading && <Spin />}
          {!structureLoading && structure?.indexes.length === 0 && <Empty title="无索引" />}
          {!structureLoading && structure && structure.indexes.length > 0 && (
            <ConfigurableTable<IndexInfo>
              bordered
              columns={indexColumns}
              dataSource={structure.indexes}
              rowKey="name"
              pagination={false}
              size="small"
            />
          )}
        </TabPane>
        <TabPane tab={`外键（${structure?.foreignKeys.length ?? 0}）`} itemKey="foreignKeys">
          {structureLoading && <Spin />}
          {!structureLoading && structure?.foreignKeys.length === 0 && <Empty title="无外键" />}
          {!structureLoading && structure && structure.foreignKeys.length > 0 && (
            <ConfigurableTable<ForeignKeyInfo>
              bordered
              columns={fkColumns}
              dataSource={structure.foreignKeys}
              rowKey="name"
              pagination={false}
              size="small"
            />
          )}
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
          onClose={() => { setRowModalOpen(false); setRowModalRowIndex(null); }}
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
          onSuccess={() => { setImportOpen(false); refreshRows(); }}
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
        onNavigateRow={(delta) => setDetailState((current) => {
          if (!current) return current;
          const rowIndex = current.rowIndex + delta;
          return rowIndex >= 0 && rowIndex < rowsData.rows.length ? { ...current, rowIndex } : current;
        })}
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
        onCloneRows={canEditRows ? (rowIndexes) => {
          const n = gridRef.current?.cloneRows(rowIndexes) ?? 0;
          if (n > 0) Toast.success(`已克隆 ${n} 行为新增草稿（主键已清空）`);
        } : undefined}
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
        onUndoDelete={handleUndoReviewDelete}
        onUndoInsert={handleUndoReviewInsert}
      />
    </div>
  );
}

export default function DbAdminPage() {
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const { hasPermission } = usePermission();
  const { preferences: { syncPageStateToUrl } } = usePreferences();
  const canQuery = hasPermission('system:db-admin:query');
  const canExport = hasPermission('system:db-admin:export');
  const canWrite = hasPermission('system:db-admin:write');
  const canMaintain = hasPermission('system:db-admin:maintain');
  // psql 终端等价于服务器 shell（\!、\copy），入口与服务端 ws-terminal 权限一致：还需 system:terminal:execute
  const canTerminal = hasPermission('system:db-admin:terminal') && hasPermission('system:terminal:execute');
  const { isDark } = useThemeController();
  const monacoTheme = isDark ? 'vs-dark' : 'light';

  // Tab 与选中表同步到 URL（?tab=&table=schema.name），刷新恢复、可直接分享
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<string>(() => {
    const tab = searchParams.get('tab');
    return tab && VALID_TABS.has(tab) ? tab : 'overview';
  });
  const initialTableParamRef = useRef<string | null>(searchParams.get('table'));
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<string>>(() => new Set(['overview']));
  const sqlConsoleRef = useRef<SqlConsoleHandle | null>(null);
  const pendingConsoleSqlRef = useRef<string | null>(null);
  const [quickOpenVisible, setQuickOpenVisible] = useState(false);

  useEffect(() => {
    setVisitedTabs((current) => {
      if (current.has(activeTab)) return current;
      const next = new Set(current);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  const handleSqlConsoleRef = useCallback((instance: SqlConsoleHandle | null) => {
    sqlConsoleRef.current = instance;
    if (instance && pendingConsoleSqlRef.current !== null) {
      const sql = pendingConsoleSqlRef.current;
      pendingConsoleSqlRef.current = null;
      instance.loadSql(sql, { newTab: true });
    }
  }, []);

  const openSqlInConsole = useCallback((sql: string) => {
    setActiveTab('console');
    if (sqlConsoleRef.current) {
      sqlConsoleRef.current.loadSql(sql, { newTab: true });
    } else {
      pendingConsoleSqlRef.current = sql;
    }
  }, []);

  // 表浏览
  const tablesQuery = useDbAdminTables();
  const tables = tablesQuery.data ?? EMPTY_TABLES;
  const tablesLoading = tablesQuery.isFetching;
  const [tableFilter, setTableFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'table' | 'view'>('all');

  // 列名缓存：用于 SQL 控制台自动补全；表结构加载后写入，透传给 SqlConsole
  const structureColumnsCacheRef = useRef<Map<string, string[]>>(new Map());

  // 表工作台：多表标签；每表条件 / 搜索 / 排序 / 页码 / 滚动 / 草稿仅保存在本次会话内存中
  const [tabs, setTabs] = useState<WorkspaceTableTab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [paneMeta, setPaneMeta] = useState<Record<string, PaneMeta>>({});
  const refreshMapRef = useRef<Map<string, () => void>>(new Map());
  const defaultInnerTabRef = useRef<TableInnerTab>(readInitialInnerTab());
  const activeTableTab = useMemo(
    () => tabs.find((tab) => tab.key === activeKey) ?? null,
    [tabs, activeKey],
  );
  const selected = activeTableTab?.item ?? null;

  const [pinnedTableKeys, setPinnedTableKeys] = useState<string[]>(() => {
    try {
      return parseStoredTableKeys(localStorage.getItem('db-admin:pinned-tables'));
    } catch {
      return [];
    }
  });
  const pinnedKeySet = useMemo(() => new Set(pinnedTableKeys), [pinnedTableKeys]);

  // 最近打开的表（最多 8 张），展示在表清单顶部便于回访
  const [recentTableKeys, setRecentTableKeys] = useState<string[]>(() => {
    try {
      return parseStoredTableKeys(localStorage.getItem('db-admin:recent-tables')).slice(0, 8);
    } catch {
      return [];
    }
  });
  const recordRecentTable = useCallback((item: TableItem) => {
    setRecentTableKeys((prev) => {
      const key = tableKey(item.schema, item.name);
      const next = pushRecentTableKey(prev, key, 8);
      try {
        localStorage.setItem('db-admin:recent-tables', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const rememberInnerTab = useCallback((next: TableInnerTab) => {
    defaultInnerTabRef.current = next;
    try {
      localStorage.setItem('db-admin:inner-tab', next);
    } catch {
      /* ignore */
    }
  }, []);

  const patchTab = useCallback((key: string, patch: Partial<WorkspaceTableTab>) => {
    setTabs((current) => patchWorkspaceTab(current, key, patch));
  }, []);

  const patchBrowse = useCallback((key: string, patch: Partial<TableBrowseState>) => {
    setTabs((current) => patchWorkspaceBrowse(current, key, patch));
  }, []);

  const handleTableMetaChange = useCallback((key: string, meta: PaneMeta) => {
    setPaneMeta((prev) => {
      const current = prev[key];
      if (
        current
        && current.pendingCount === meta.pendingCount
        && current.pendingSaving === meta.pendingSaving
        && current.reviewOpen === meta.reviewOpen
      ) return prev;
      return { ...prev, [key]: meta };
    });
  }, []);

  const registerRefresh = useCallback((key: string, refresh: () => void) => {
    refreshMapRef.current.set(key, refresh);
    return () => {
      if (refreshMapRef.current.get(key) === refresh) refreshMapRef.current.delete(key);
    };
  }, []);

  const handleStructureLoaded = useCallback((key: string, columns: string[]) => {
    structureColumnsCacheRef.current.set(key, columns);
  }, []);

  const handleRequestInnerTab = useCallback((key: string, next: TableInnerTab) => {
    const tab = tabs.find((item) => item.key === key);
    if (!tab || tab.innerTab === next) return;
    const meta = paneMeta[key];
    if (meta?.pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    const apply = () => {
      patchTab(key, { innerTab: next });
      rememberInnerTab(next);
    };
    if (tab.innerTab === 'data' && (meta?.pendingCount ?? 0) > 0) {
      confirmDanger({
        title: '切换页签',
        content: `当前表有 ${meta?.pendingCount ?? 0} 处暂存修改，切换页签不会提交；确定切换？`,
        okText: '切换',
        onOk: apply,
      });
      return;
    }
    apply();
  }, [tabs, paneMeta, patchTab, rememberInnerTab]);

  const handleSelectTable = (item: TableItem, innerTab?: TableInnerTab) => {
    const key = tableKey(item.schema, item.name);
    const existing = tabs.find((tab) => tab.key === key);
    if (existing && activeKey === key) {
      setDetailOpen(true);
      if (innerTab && innerTab !== existing.innerTab) handleRequestInnerTab(key, innerTab);
      return;
    }
    const currentMeta = activeKey ? paneMeta[activeKey] : undefined;
    if (currentMeta?.pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (currentMeta?.reviewOpen) {
      Toast.warning('请先关闭审阅并保存面板');
      return;
    }
    const requested = innerTab ?? defaultInnerTabRef.current;
    const commit = () => {
      const override = Boolean(innerTab && existing && existing.innerTab !== innerTab);
      const result = openWorkspaceTab(tabs, item, requested, { overrideInnerTab: override });
      setTabs(result.tabs);
      setActiveKey(result.activeKey);
      setDetailOpen(true);
      recordRecentTable(item);
      if (innerTab) rememberInnerTab(innerTab);
    };
    if (existing && innerTab && existing.innerTab !== innerTab) {
      const targetMeta = paneMeta[key];
      if (targetMeta?.pendingSaving) {
        Toast.warning('正在保存，请稍候再操作');
        return;
      }
      if (existing.innerTab === 'data' && (targetMeta?.pendingCount ?? 0) > 0) {
        confirmDanger({
          title: '切换页签',
          content: `当前表有 ${targetMeta?.pendingCount ?? 0} 处暂存修改，切换页签不会提交；确定切换？`,
          okText: '切换',
          onOk: commit,
        });
        return;
      }
    }
    commit();
  };

  const handleActivateTab = (key: string) => {
    if (key === activeKey) {
      setDetailOpen(true);
      return;
    }
    const meta = activeKey ? paneMeta[activeKey] : undefined;
    if (meta?.pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (meta?.reviewOpen) {
      Toast.warning('请先关闭审阅并保存面板');
      return;
    }
    const tab = tabs.find((item) => item.key === key);
    setActiveKey(key);
    setDetailOpen(true);
    if (tab) recordRecentTable(tab.item);
  };

  const handleCloseTab = (key: string) => {
    const meta = paneMeta[key];
    if (meta?.pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (meta?.reviewOpen) {
      Toast.warning('请先关闭审阅并保存面板');
      return;
    }
    const doClose = () => {
      const result = closeWorkspaceTab(tabs, key, activeKey);
      setTabs(result.tabs);
      setActiveKey(result.activeKey);
      if (result.activeKey === null) setDetailOpen(false);
      setPaneMeta((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      refreshMapRef.current.delete(key);
    };
    if ((meta?.pendingCount ?? 0) > 0) {
      confirmDanger({
        title: '关闭表标签将放弃暂存修改',
        content: `当前表有 ${meta?.pendingCount ?? 0} 处暂存修改，关闭标签将全部放弃，确定继续？`,
        okText: '放弃并关闭',
        onOk: doClose,
      });
      return;
    }
    doClose();
  };

  const handleBackToList = useCallback(() => {
    const meta = activeKey ? paneMeta[activeKey] : undefined;
    if (meta?.pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (meta?.reviewOpen) {
      Toast.warning('请先关闭审阅并保存面板');
      return;
    }
    // 仅回到列表，标签页与暂存上下文保留在本次会话内
    setDetailOpen(false);
  }, [activeKey, paneMeta]);

  const handleFkJump = useCallback((
    sourceKey: string,
    fk: ForeignKeyInfo,
    row: Record<string, unknown>,
  ) => {
    const targetInfo = foreignKeyTarget(fk, row);
    if (!targetInfo) return;
    const target = tables.find(
      (item) => item.schema === targetInfo.schema && item.name === targetInfo.table,
    );
    if (!target) {
      Toast.warning(`未找到引用表 ${targetInfo.schema}.${targetInfo.table}`);
      return;
    }
    const sourceMeta = paneMeta[sourceKey];
    if (sourceMeta?.pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (sourceMeta?.reviewOpen) {
      Toast.warning('请先关闭审阅并保存面板');
      return;
    }
    const result = applyForeignKeyNavigation(tabs, sourceKey, target, targetInfo.rules);
    setTabs(result.tabs);
    setActiveKey(result.targetKey);
    setDetailOpen(true);
    recordRecentTable(target);
  }, [tables, paneMeta, tabs, recordRecentTable]);

  const handleReturnToSource = useCallback((targetKey: string) => {
    const target = tabs.find((tab) => tab.key === targetKey);
    const sourceKey = target?.returnTo;
    if (!sourceKey || !tabs.some((tab) => tab.key === sourceKey)) return;
    setTabs((current) => patchWorkspaceTab(current, targetKey, { returnTo: undefined }));
    setActiveKey(sourceKey);
    setDetailOpen(true);
    const source = tabs.find((tab) => tab.key === sourceKey);
    if (source) recordRecentTable(source.item);
  }, [tabs, recordRecentTable]);

  const togglePinnedTable = (item: TableItem) => {
    const key = tableKey(item.schema, item.name);
    setPinnedTableKeys((prev) => {
      const next = togglePinnedTableKey(prev, key);
      try {
        localStorage.setItem('db-admin:pinned-tables', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // 深链恢复：?table=schema.name 在表清单加载完成后打开表标签
  useEffect(() => {
    if (!initialTableParamRef.current || tablesQuery.isPending) return;
    const key = initialTableParamRef.current;
    initialTableParamRef.current = null;
    const dotIndex = key.indexOf('.');
    if (dotIndex <= 0) return;
    const schema = key.slice(0, dotIndex);
    const name = key.slice(dotIndex + 1);
    const item = tables.find((t) => t.schema === schema && t.name === name);
    if (item) {
      const result = openWorkspaceTab(tabs, item, defaultInnerTabRef.current);
      setTabs(result.tabs);
      setActiveKey(result.activeKey);
      setDetailOpen(true);
      recordRecentTable(item);
    }
  }, [tablesQuery.isPending, tables, recordRecentTable, tabs]);

  // 状态 → URL：仅写非默认值，replace 避免污染浏览器历史；
  // 深链表尚未解析完成时不接管，避免首轮渲染把 table 参数抹掉。
  // 偏好「页面状态同步到地址栏」关闭时消费即焚：深链应用后清参、不再写回
  useEffect(() => {
    if (initialTableParamRef.current) return;
    const current = new URLSearchParams(window.location.search);
    current.delete('redirect');
    const next = new URLSearchParams(current);
    next.delete('tab');
    next.delete('table');
    if (syncPageStateToUrl) {
      if (activeTab !== 'overview') next.set('tab', activeTab);
      if (selected) next.set('table', `${selected.schema}.${selected.name}`);
    }
    if (next.toString() !== current.toString()) setSearchParams(next, { replace: true });
  }, [activeTab, selected, setSearchParams, syncPageStateToUrl]);

  // 历史分页
  const {
    page: historyPage,
    pageSize: historyPageSize,
    setPage: setHistoryPage,
    buildPagination: buildHistoryPagination,
  } = usePagination(20);
  const historyQuery = useDbAdminHistory({ page: historyPage, pageSize: historyPageSize }, activeTab === 'history');
  const historyLoading = historyQuery.isFetching;
  const erQuery = useDbAdminErSchema(activeTab === 'er');
  const erSchema = erQuery.data ?? null;
  const erLoading = erQuery.isFetching;
  const deleteHistoryMutation = useDeleteDbQueryHistory();
  const clearHistoryMutation = useClearDbQueryHistory();
  const truncateTableMutation = useDbAdminTruncateTable();
  const refreshMatviewMutation = useDbAdminRefreshMatview();

  // 拼音词典就绪后重算表过滤，补上已输入关键字的拼音命中
  const pinyinReady = usePinyinReady();
  const filteredTables = useMemo(() => {
    const kw = tableFilter.trim();
    return tables.filter((t) => {
      if (kindFilter === 'table' && t.kind !== 'table') return false;
      if (kindFilter === 'view' && t.kind === 'table') return false;
      if (!kw) return true;
      // 表名 / schema.表名子串 + 中文注释拼音（首字母 / 全拼）
      return textMatches(`${t.schema}.${t.name}`, kw)
        || textMatches(t.comment ?? '', kw);
    });
  // 拼音词典就绪后重算过滤，补上已输入关键字的拼音命中；pinyinReady 仅作为重算信号
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tables, tableFilter, kindFilter, pinyinReady]);

  // 最近打开的表（按 key 还原为最新的表信息，已删除的表自动消失）
  const recentTables = useMemo(() => {
    if (tables.length === 0) return [];
    return recentTableKeys
      .map((key) => tables.find((t) => tableKey(t.schema, t.name) === key))
      .filter((t): t is TableItem => !!t && !pinnedKeySet.has(tableKey(t.schema, t.name)));
  }, [recentTableKeys, tables, pinnedKeySet]);

  const pinnedTables = useMemo(() => {
    if (tables.length === 0) return [];
    return pinnedTableKeys
      .map((key) => tables.find((t) => tableKey(t.schema, t.name) === key))
      .filter((t): t is TableItem => !!t);
  }, [pinnedTableKeys, tables]);

  const groupedTables = useMemo(() => {
    const map = new Map<string, TableItem[]>();
    for (const t of filteredTables) {
      const arr = map.get(t.schema) ?? [];
      arr.push(t);
      map.set(t.schema, arr);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filteredTables]);

  // Ctrl+P / Cmd+P 快速打开（拦截浏览器打印）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P') && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setQuickOpenVisible(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ─── 表名右侧快捷操作 ─────────────────────────────────────────────────────
  const fullName = (t: TableItem) => (t.schema === 'public' ? t.name : `${t.schema}.${t.name}`);
  const copyToClipboard = (text: string, msg: string) => copyTextWithToast(text, { success: msg, error: '复制失败' });
  const handleCopyName = (t: TableItem) => copyToClipboard(fullName(t), `已复制 ${fullName(t)}`);
  const handleCopySelect = (t: TableItem) =>
    copyToClipboard(`SELECT * FROM ${fullName(t)} LIMIT 50;`, '已复制 SELECT 语句');
  const handleOpenInConsole = (t: TableItem) => {
    openSqlInConsole(`SELECT * FROM ${fullName(t)} LIMIT 50;`);
  };

  // ─── 表右键上下文菜单操作 ────────────────────────────────────────────────────
  const handleExportTableCsv = async (t: TableItem) => {
    if (!canExport) return;
    try {
      const blob = await request.getBlob(dbAdminTableExportCsvUrl(t.schema, t.name));
      if (!blob) return;
      downloadBlob(blob, `${t.schema}_${t.name}_${Date.now()}.csv`);
      Toast.success(`${fullName(t)} 导出成功`);
    } catch (err) {
      Toast.error('导出失败：' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const handleExportTableSql = async (t: TableItem, mode: DbAdminSqlExportMode) => {
    if (!canExport) return;
    try {
      const blob = await request.getBlob(dbAdminTableExportSqlUrl(t.schema, t.name, mode));
      if (!blob) return;
      const suffixMap: Record<string, string> = { ddl: 'ddl', data: 'data', full: 'full' };
      const suffix = suffixMap[mode] ?? 'full';
      downloadBlob(blob, `${t.schema}_${t.name}_${suffix}_${Date.now()}.sql`);
      Toast.success(`${fullName(t)} SQL 导出成功`);
    } catch (err) {
      Toast.error('导出失败：' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const handleCopyDdl = async (t: TableItem) => {
    let str: TableStructure;
    try {
      str = await queryClient.fetchQuery({
        queryKey: dbAdminKeys.structure(t.schema, t.name),
        queryFn: () => fetchDbAdminTableStructure(t.schema, t.name),
      });
    } catch {
      Toast.error('获取结构失败');
      return;
    }
    if (!str) return;
    const ddl = generateCreateTableDdl(t.schema, t.name, str.columns, str.primaryKey);
    await copyToClipboard(ddl, '已复制 CREATE TABLE DDL');
  };

  const handleTruncateTable = async (t: TableItem) => {
    try {
      await truncateTableMutation.mutateAsync({ params: { schema: t.schema, name: t.name } });
      Toast.success(`已截断 ${fullName(t)}`);
      refreshMapRef.current.get(tableKey(t.schema, t.name))?.();
    }
    catch (err) { Toast.error(err instanceof Error ? err.message : '截断失败'); }
  };

  const handleRefreshMatview = async (t: TableItem) => {
    try {
      await refreshMatviewMutation.mutateAsync({ params: { schema: t.schema, name: t.name } });
      Toast.success(`已刷新 ${fullName(t)}`);
      refreshMapRef.current.get(tableKey(t.schema, t.name))?.();
    }
    catch (err) { Toast.error(err instanceof Error ? err.message : '刷新失败'); }
  };

  const renderTableContextMenu = (t: TableItem) => {
    const isWritable = t.kind === 'table' && !SYSTEM_SCHEMAS.has(t.schema) && !SYSTEM_TABLES.has(`${t.schema}.${t.name}`);
    const isPinned = pinnedKeySet.has(tableKey(t.schema, t.name));
    return (
      <Dropdown.Menu>
        <Dropdown.Item onClick={() => { handleSelectTable(t, 'structure'); }}>
          查看结构
        </Dropdown.Item>
        <Dropdown.Item onClick={() => { handleSelectTable(t, 'data'); }}>
          查看数据
        </Dropdown.Item>
        <Dropdown.Item icon={<Pin size={14} />} onClick={() => togglePinnedTable(t)}>
          {isPinned ? '取消固定表' : '固定到常用表'}
        </Dropdown.Item>
        <Dropdown.Divider />
        <Dropdown.Item onClick={() => handleOpenInConsole(t)}>
          在控制台查询
        </Dropdown.Item>
        {t.kind === 'matview' && canMaintain && (
          <Dropdown.Item icon={<RefreshCw size={14} />} onClick={() => void handleRefreshMatview(t)}>
            刷新物化视图
          </Dropdown.Item>
        )}
        {canExport && (
          <>
            <Dropdown.Divider />
            <Dropdown.Item icon={<Download size={14} />} onClick={() => void handleExportTableCsv(t)}>
              导出数据 CSV
            </Dropdown.Item>
            <Dropdown.Item icon={<Download size={14} />} onClick={() => void handleExportTableSql(t, 'ddl')}>
              导出表结构 SQL
            </Dropdown.Item>
            <Dropdown.Item icon={<Download size={14} />} onClick={() => void handleExportTableSql(t, 'data')}>
              导出数据 SQL (INSERT)
            </Dropdown.Item>
            <Dropdown.Item icon={<Download size={14} />} onClick={() => void handleExportTableSql(t, 'full')}>
              导出完整 SQL (结构 + 数据)
            </Dropdown.Item>
          </>
        )}
        <Dropdown.Divider />
        <Dropdown.Item onClick={() => void handleCopyName(t)}>复制表名</Dropdown.Item>
        <Dropdown.Item onClick={() => void handleCopySelect(t)}>复制 SELECT *</Dropdown.Item>
        <Dropdown.Item
          onClick={() => void copyToClipboard(`SELECT COUNT(*) FROM ${fullName(t)};`, '已复制 COUNT 语句')}
        >
          复制 COUNT 语句
        </Dropdown.Item>
        <Dropdown.Item onClick={() => void handleCopyDdl(t)}>
          复制 CREATE TABLE DDL
        </Dropdown.Item>
        {canWrite && isWritable && (
          <>
            <Dropdown.Divider />
            <Dropdown.Item
              type="danger"
              onClick={() => {
                confirmDanger({
                  title: `确定截断 ${fullName(t)} 吗？`,
                  content: '此操作将清空表内所有数据，且不可恢复！',
                  onOk: async () => { await handleTruncateTable(t); },
                });
              }}
            >
              截断表 (TRUNCATE)
            </Dropdown.Item>
          </>
        )}
      </Dropdown.Menu>
    );
  };

  // ─── 查询历史 ────────────────────────────────────────────────────────────────
  const applyHistorySql = (text: string) => {
    openSqlInConsole(text);
  };

  const clearHistory = async () => {
    await clearHistoryMutation.mutateAsync({});
    Toast.success('已清空');
    setHistoryPage(1);
  };

  const historyColumns: ColumnProps<HistoryItem>[] = [
    dateTimeColumn('时间', 'executedAt'),
    { title: '状态', dataIndex: 'success', width: 80, render: (v: boolean) =>
      v ? <Badge type="success" dot /> : <Badge type="danger" dot />,
    },
    { title: 'SQL', dataIndex: 'sqlText', ellipsis: { showTitle: false }, render: (v: string) => (
      <Tooltip content={<div style={{ maxWidth: 500, whiteSpace: 'pre-wrap' }}>{v}</div>}>
        <Text code>{v.length > 100 ? v.slice(0, 100) + '…' : v}</Text>
      </Tooltip>
    )},
    { title: '耗时', dataIndex: 'durationMs', width: 100, align: 'right', render: (v: number) => `${v}ms` },
    { title: '行数', dataIndex: 'rowCount', width: 80, align: 'right' },
    { title: '错误', dataIndex: 'errorMessage', ellipsis: { showTitle: false }, render: (v: string | null) =>
      v ? <Tooltip content={<div style={{ maxWidth: 400 }}>{v}</div>}><Text type="danger">{v.slice(0, 60)}</Text></Tooltip> : EMPTY_PLACEHOLDER,
    },
    createOperationColumn<HistoryItem>({
      width: 150,
      actions: (record) => [
        {
          key: 'use',
          label: '使用',
          onClick: () => applyHistorySql(record.sqlText),
        },
        deleteAction({
          title: '删除该记录？',
          run: () => deleteHistoryMutation.mutateAsync({ params: { id: record.id } }),
          successMessage: '已删除',
        }),
      ],
    }),
  ];

  const renderTableNavItem = (t: TableItem) => {
    const key = tableKey(t.schema, t.name);
    const isActive = selected?.schema === t.schema && selected?.name === t.name;
    const isPinned = pinnedKeySet.has(key);
    return (
      <NavListItem
        key={key}
        active={isActive}
        onClick={() => handleSelectTable(t)}
        primary={t.name}
        icon={isPinned ? <Pin size={12} /> : undefined}
        secondary={tableSecondary(t)}
        tooltip={`${fullName(t)} · ${tableSecondary(t)}${isPinned ? ' · 已固定' : ''}`}
        extra={
          <Dropdown
            trigger="click"
            position="bottomLeft"
            render={renderTableContextMenu(t)}
            getPopupContainer={() => document.body}
            clickToHide
            stopPropagation
          >
            <Button
              size="small"
              theme="borderless"
              icon={<MoreHorizontal size={14} />}
              onClick={(e) => { e.stopPropagation(); }}
              style={{ padding: '0 2px', minWidth: 24, height: 22 }}
            />
          </Dropdown>
        }
      />
    );
  };

  // ─── 主渲染 ──────────────────────────────────────────────────────────────────
  return (
    <div className="page-container page-tabs-page page-container--stretch">
      <Tabs
        collapsible="auto"
        activeKey={activeTab}
        onChange={setActiveTab}
        type="line"
        lazyRender={false}
        className="tabs-fill-height"
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        contentStyle={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
      >
        <TabPane tab={<span><Gauge size={14} style={{ verticalAlign: -2, marginRight: 4 }} />总览</span>} itemKey="overview" style={{ height: '100%' }}>
          <OverviewPanel
            onSelectTable={(s, n) => {
              const t = tables.find((x) => x.schema === s && x.name === n);
              if (t) { setActiveTab('browse'); handleSelectTable(t, 'data'); }
            }}
          />
        </TabPane>

        <TabPane tab={<span><TableIcon size={14} style={{ verticalAlign: -2, marginRight: 4 }} />表浏览</span>} itemKey="browse" style={{ height: '100%' }}>
          <div style={{ height: '100%' }}>
            <MasterDetailLayout
              defaultSize={320}
              minSize={240}
              maxSize={520}
              persistKey="db-admin-browse"
              showDetail={detailOpen && selected !== null}
              onBack={handleBackToList}
              master={(
                <NavListPanel
                  title="数据库表"
                  headerExtra={
                    <Space spacing={4}>
                      <Select
                        size="small"
                        value={kindFilter}
                        onChange={(v) => setKindFilter(v as 'all' | 'table' | 'view')}
                        style={{ width: 96 }}
                        optionList={[
                          { label: '全部', value: 'all' },
                          { label: '表', value: 'table' },
                          { label: '视图', value: 'view' },
                        ]}
                      />
                      <Tooltip content="刷新">
                        <Button icon={<RefreshCw size={14} />} onClick={() => void tablesQuery.refetch()} loading={tablesLoading} size="small" theme="borderless" />
                      </Tooltip>
                    </Space>
                  }
                  search={{
                    value: tableFilter,
                    onChange: setTableFilter,
                    placeholder: '搜索表名 / schema（Ctrl+P 快速打开）',
                  }}
                  loading={tablesLoading && tables.length === 0}
                  emptyText="无匹配的表"
                  bodyNoPadding
                  rawBody
                >
                  {pinnedTables.length > 0 && !tableFilter.trim() && (
                    <div style={{ padding: '0 8px 4px' }}>
                      <div style={{ padding: '8px 8px 2px' }}>
                        <Space>
                          <Pin size={13} style={{ color: 'var(--semi-color-text-2)', verticalAlign: -2 }} />
                          <Text type="tertiary" size="small" strong>固定表</Text>
                        </Space>
                      </div>
                      <List split={false} className="nav-list-panel__list">
                        {pinnedTables.map((t) => renderTableNavItem(t))}
                      </List>
                    </div>
                  )}
                  {recentTables.length > 0 && !tableFilter.trim() && (
                    <div style={{ padding: '0 8px 4px' }}>
                      <div style={{ padding: '8px 8px 2px' }}>
                        <Space>
                          <History size={13} style={{ color: 'var(--semi-color-text-2)', verticalAlign: -2 }} />
                          <Text type="tertiary" size="small" strong>常用表</Text>
                        </Space>
                      </div>
                      <List split={false} className="nav-list-panel__list">
                        {recentTables.map((t) => renderTableNavItem(t))}
                      </List>
                    </div>
                  )}
                  {filteredTables.length > 0 && (
                    <Collapse
                      className="db-admin-schema-collapse"
                      expandIconPosition="left"
                      defaultActiveKey={groupedTables.map(([s]) => s)}
                      keepDOM={false}
                    >
                      {groupedTables.map(([schema, list]) => (
                        <Collapse.Panel
                          key={schema}
                          itemKey={schema}
                          header={
                            <Space>
                              <Text strong>{schema}</Text>
                              <Text type="tertiary" size="small">{list.length} 张表</Text>
                            </Space>
                          }
                        >
                          <List split={false} className="nav-list-panel__list" style={{ padding: '0 8px 8px' }}>
                            {list.map((t) => renderTableNavItem(t))}
                          </List>
                        </Collapse.Panel>
                      ))}
                    </Collapse>
                  )}
                  {!tablesLoading && filteredTables.length === 0 && tables.length > 0 && (
                    <Empty title="无匹配的表" style={{ padding: 32 }} />
                  )}
                </NavListPanel>
              )}
              detail={(
                tabs.length > 0 ? (
                  <div className="db-admin-workspace">
                    <div className="db-admin-table-tabs" role="tablist" aria-label="已打开的表">
                      {tabs.map((tab) => {
                        const isActiveTab = tab.key === activeKey;
                        const meta = paneMeta[tab.key];
                        const label = `${tab.item.schema}.${tab.item.name}`;
                        return (
                          <div
                            key={tab.key}
                            className={`db-admin-table-tab${isActiveTab ? ' db-admin-table-tab--active' : ''}`}
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={isActiveTab}
                              className="db-admin-table-tab__main"
                              title={label}
                              onClick={() => handleActivateTab(tab.key)}
                            >
                              {pinnedKeySet.has(tab.key) && <Pin size={11} className="db-admin-table-tab__pin" />}
                              <span className="db-admin-table-tab__name">{label}</span>
                              {meta && meta.pendingCount > 0 && (
                                <span
                                  className="db-admin-table-tab__dirty"
                                  title={`${meta.pendingCount} 处暂存修改`}
                                />
                              )}
                              {meta?.pendingSaving && <Spin size="small" />}
                            </button>
                            <button
                              type="button"
                              className="db-admin-table-tab__close"
                              aria-label={`关闭 ${label}`}
                              onClick={() => handleCloseTab(tab.key)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    <div className="db-admin-panes">
                      {tabs.map((tab) => {
                        const paneActive = tab.key === activeKey && detailOpen;
                        const sourceTab = tab.returnTo
                          ? tabs.find((item) => item.key === tab.returnTo)
                          : undefined;
                        return (
                          <div
                            key={tab.key}
                            className={`db-admin-pane${paneActive ? ' db-admin-pane--active' : ''}`}
                            aria-hidden={!paneActive}
                          >
                            <TableWorkspacePane
                              tab={tab}
                              active={paneActive}
                              canQuery={canQuery}
                              canWrite={canWrite}
                              canExport={canExport}
                              isMobile={isMobile}
                              monacoTheme={monacoTheme}
                              openSqlInConsole={openSqlInConsole}
                              onMetaChange={handleTableMetaChange}
                              registerRefresh={registerRefresh}
                              onRequestInnerTab={handleRequestInnerTab}
                              onPatchTab={patchTab}
                              onPatchBrowse={patchBrowse}
                              onFkJump={handleFkJump}
                              returnToLabel={sourceTab ? `${sourceTab.item.schema}.${sourceTab.item.name}` : undefined}
                              onReturnToSource={() => handleReturnToSource(tab.key)}
                              onCopyName={handleCopyName}
                              onCopySelect={handleCopySelect}
                              onOpenInConsole={handleOpenInConsole}
                              onStructureLoaded={handleStructureLoaded}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Empty image={<Database size={48} />} title="请选择一张表" />
                  </div>
                )
              )}
            />
          </div>
        </TabPane>

        <TabPane tab={<span><Boxes size={14} style={{ verticalAlign: -2, marginRight: 4 }} />对象</span>} itemKey="objects" style={{ height: '100%' }}>
          <ObjectsPanel active={activeTab === 'objects'} />
        </TabPane>

        <TabPane tab={<span><Play size={14} style={{ verticalAlign: -2, marginRight: 4 }} />SQL 控制台</span>} itemKey="console" style={{ height: '100%' }}>
          <div style={{ height: '100%', padding: 4 }}>
            {(activeTab === 'console' || visitedTabs.has('console')) && (
              <Suspense fallback={lazyPanelFallback}>
                <SqlConsole
                  ref={handleSqlConsoleRef}
                  tables={tables}
                  structureColumnsCache={structureColumnsCacheRef}
                  canQuery={canQuery}
                  canExport={canExport}
                  canTerminal={canTerminal}
                  canWrite={canWrite}
                  monacoTheme={monacoTheme}
                />
              </Suspense>
            )}
          </div>
        </TabPane>

        <TabPane tab={<span><Server size={14} style={{ verticalAlign: -2, marginRight: 4 }} />运维</span>} itemKey="ops" style={{ height: '100%' }}>
          <OpsPanel canMaintain={canMaintain} active={activeTab === 'ops'} onOpenTable={(schema, name) => {
            const table = tables.find((item) => item.schema === schema && item.name === name);
            if (table) {
              setActiveTab('browse');
              handleSelectTable(table, 'structure');
            }
          }} />
        </TabPane>

        <TabPane tab={<span><DatabaseBackup size={14} style={{ verticalAlign: -2, marginRight: 4 }} />备份</span>} itemKey="backups" style={{ height: '100%' }}>
          <BackupsPanel canMaintain={canMaintain} active={activeTab === 'backups'} />
        </TabPane>

        <TabPane tab={<span><History size={14} style={{ verticalAlign: -2, marginRight: 4 }} />查询历史</span>} itemKey="history" style={{ height: '100%', overflow: 'auto' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Space>
              <Button icon={<RefreshCw size={14} />} onClick={() => void historyQuery.refetch()} loading={historyLoading}>刷新</Button>
              <Popconfirm title="确定清空所有历史？" onConfirm={clearHistory}>
                <Button type="danger" icon={<Trash2 size={14} />}>清空</Button>
              </Popconfirm>
            </Space>
            <ConfigurableTable<HistoryItem>
              columns={historyColumns}
              {...listTableProps(historyQuery, { pagination: buildHistoryPagination })}
            />
          </div>
        </TabPane>

        <TabPane tab={<span><Network size={14} style={{ verticalAlign: -2, marginRight: 4 }} />ER 图</span>} itemKey="er">
          <Space vertical align="start" style={{ width: '100%' }}>
            <Space>
              <Button icon={<RefreshCw size={14} />} onClick={() => void erQuery.refetch()} loading={erLoading}>刷新</Button>
              <Text type="tertiary" size="small">
                {erSchema ? `共 ${erSchema.tables.length} 张表，${erSchema.foreignKeys.length} 条外键关系` : ''}
              </Text>
            </Space>
            {(() => {
              if (erLoading && !erSchema) return <div style={{ padding: 24, textAlign: 'center' }}><Spin /></div>;
              if (!erSchema) return <Empty title="暂无数据" />;
              if (erSchema.tables.length === 0) return <Empty title="数据库内没有用户表" />;
              return (activeTab === 'er' || visitedTabs.has('er')) ? (
                <Suspense fallback={lazyPanelFallback}>
                  <ErDiagram
                    schema={erSchema}
                    onNodeDoubleClick={(full) => {
                      const [s, n] = full.split('.');
                      const t = tables.find((x) => x.schema === s && x.name === n);
                      if (t) {
                        setActiveTab('browse');
                        handleSelectTable(t, 'data');
                      }
                    }}
                  />
                </Suspense>
              ) : null;
            })()}
          </Space>
        </TabPane>
      </Tabs>

      <QuickOpenDialog
        visible={quickOpenVisible}
        tables={tables}
        onClose={() => setQuickOpenVisible(false)}
        onSelect={(t) => {
          const target = tables.find((x) => x.schema === t.schema && x.name === t.name);
          if (target) {
            setActiveTab('browse');
            handleSelectTable(target, 'data');
          }
        }}
      />
    </div>
  );
}
