import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import { api } from '@/lib/contract-query';
import { copyTextWithToast } from '@/utils/clipboard';
import { rowVersionOf, type CellPos, type DataGridColumn, type DataGridHandle } from '@/components/data-grid';
import { buildInsertSql, buildUpdateSql } from './sql-format';
import { useTableRows } from './useTableRows';
import { useTableWorkspaceEdits } from './useTableWorkspaceEdits';
import { fetchDbAdminCell } from './useDbAdminCell';
import { useDbAdminTableStructure } from '@/hooks/queries/db-admin';
import { dbAdminContract, isCmsGenerationSchema } from '@zenith/shared/ops';
import { GridMenuState } from './GridContextMenu';
import { ForeignKeyInfo, isWritableTable as isTableWritable, TableStructure } from './db-admin-helpers';
import {
  createBrowseCriteria,
  findLoadedRowMatches,
  isForeignKeyResolvable,
  nextFindIndex,
  replaceColumnRules,
  ruleFromLegacyFilter,
  type TableBrowseState,
  type WorkspaceTableTab,
} from './table-workspace';

const EMPTY_PRIMARY_KEY: string[] = [];

export interface PaneMeta {
  pendingCount: number;
  pendingSaving: boolean;
  reviewOpen: boolean;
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

interface UseTableWorkspacePaneOptions {
  tab: WorkspaceTableTab;
  active: boolean;
  canQuery: boolean;
  canWrite: boolean;
  openSqlInConsole: (sql: string) => void;
  onMetaChange: (key: string, meta: PaneMeta) => void;
  registerRefresh: (key: string, refresh: () => void) => () => void;
  onPatchTab: (key: string, patch: Partial<WorkspaceTableTab>) => void;
  onPatchBrowse: (key: string, patch: Partial<TableBrowseState>) => void;
  onFkJump: (sourceKey: string, fk: ForeignKeyInfo, row: Record<string, unknown>) => void;
  onStructureLoaded: (key: string, columns: string[]) => void;
}

export function useTableWorkspacePane({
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
}: UseTableWorkspacePaneOptions) {
  const selected = tab.item;
  const key = tab.key;
  const schema = selected.schema;
  const name = selected.name;
  const browse = tab.browse;
  const activeWhere = canQuery ? browse.where : '';
  const criteria = useMemo(
    () =>
      createBrowseCriteria({
        rules: browse.rules,
        join: browse.join,
        sort: browse.sort,
        search: browse.search,
        where: activeWhere,
      }),
    [browse.rules, browse.join, browse.sort, browse.search, activeWhere],
  );

  const structureQuery = useDbAdminTableStructure(schema, name, active);
  const structure = structureQuery.data ?? null;
  const primaryKeyCols = useMemo(() => structure?.primaryKey ?? EMPTY_PRIMARY_KEY, [structure]);
  const columnDefaults = useMemo(
    () => Object.fromEntries((structure?.columns ?? []).map((column) => [column.name, column.defaultValue])),
    [structure],
  );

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
  const detailRow = detailState
    ? ((gridRef.current?.getEffectiveRows() ?? rowsData.rows)[detailState.rowIndex] ?? null)
    : null;
  const fetchFullCell = useCallback(
    async (column: string, signal: AbortSignal) => {
      const version = rowVersionOf(detailRow);
      if (!detailRow || !version) throw new Error('该记录没有可用的行版本，请刷新');
      const pk = Object.fromEntries(primaryKeyCols.map((name) => [name, detailRow[name]]));
      return fetchDbAdminCell({ schema, table: name, pk, column, version, signal });
    },
    [detailRow, name, primaryKeyCols, schema],
  );
  const [importOpen, setImportOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCursor, setFindCursor] = useState(0);
  const [sqlLoading, setSqlLoading] = useState(false);

  const isWritableTable = isTableWritable(selected);
  const hasPrimaryKey = (structure?.primaryKey.length ?? 0) > 0;
  const canInsertRows = canWrite && isWritableTable;
  const canEditRows = canInsertRows && hasPrimaryKey;

  const {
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
    pendingSaving,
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
  } = useTableWorkspaceEdits({
    active,
    schema,
    name,
    primaryKeyCols,
    gridRef,
    rowsData,
    canEditRows,
  });
  // 无主键表也可新增草稿：DataGrid 对已有行的编辑仍按主键列判定，仅新增行开放输入
  const gridEditable = canInsertRows && !pendingSaving && !reviewOpen;

  useEffect(() => {
    if (structure)
      onStructureLoaded(
        key,
        structure.columns.map((column) => column.name),
      );
  }, [key, structure, onStructureLoaded]);

  useEffect(() => {
    onMetaChange(key, { pendingCount, pendingSaving, reviewOpen });
  }, [key, pendingCount, pendingSaving, reviewOpen, onMetaChange]);

  useEffect(() => {
    if (active) return;
    setFilterSheetOpen(false);
    setGridMenu(null);
    setDetailState(null);
    setImportOpen(false);
  }, [active]);

  // 页码、视图或查询条件变化后，旧行下标不能再用于选区、详情和右键菜单。
  useLayoutEffect(() => {
    gridRef.current?.clearSelection();
    gridRef.current?.scrollToTop();
    setGridMenu(null);
    setDetailState(null);
  }, [
    schema,
    name,
    tab.view,
    dataPage,
    dataPageSize,
    browse.rules,
    browse.join,
    browse.sort,
    browse.search,
    activeWhere,
  ]);

  /** 不可编辑的具体原因（结构加载完成后才判定，避免误报） */
  const readOnlyReason = useMemo<string | null>(() => {
    if (isCmsGenerationSchema(selected.schema)) return 'CMS 发布代次只读';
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

  const handleGridSortChange = useCallback(
    (sort: { column: string; dir: 'asc' | 'desc' } | null) => {
      gridRef.current?.clearSelection();
      onPatchBrowse(key, { sort: sort ? [{ column: sort.column, dir: sort.dir }] : [] });
    },
    [key, onPatchBrowse],
  );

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

  const handleGridFilterChange = useCallback(
    (column: string, encoded: string | null) => {
      if (!encoded) {
        onPatchBrowse(key, { rules: replaceColumnRules(browse.rules, column, null) });
        return;
      }
      const rule = ruleFromLegacyFilter(column, encoded);
      if (rule) onPatchBrowse(key, { rules: replaceColumnRules(browse.rules, column, rule) });
    },
    [key, browse.rules, onPatchBrowse],
  );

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

  const handleGridOpenDetail = useCallback((pos: CellPos) => {
    const cols = gridRef.current?.getVisibleColumns();
    setDetailState({ rowIndex: pos.row, columnName: cols?.[pos.col]?.name ?? null });
  }, []);

  const handleGridDoubleClick = useCallback((rowIndex: number, columnName: string) => {
    // 可编辑列的双击已由 DataGrid 内联编辑消费；此处兜底打开详情（只读列 / 主键列）
    setDetailState({ rowIndex, columnName });
  }, []);

  const handleFkClick = useCallback(
    (columnName: string, _value: unknown, rowIndex: number) => {
      const fks = structure?.foreignKeys.filter((fk) => fk.columns.includes(columnName)) ?? [];
      if (fks.length === 0) return;
      const effectiveRows = gridRef.current?.getEffectiveRows() ?? rowsData.rows;
      const row = effectiveRows[rowIndex];
      if (!row) return;
      const fk = fks.find((item) => isForeignKeyResolvable(item, row)) ?? fks[0];
      onFkJump(key, fk, row);
    },
    [structure, rowsData.rows, key, onFkJump],
  );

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
        preserveDateTimeText: true,
        isPrimaryKey: isPk,
        pinned: isPk,
        nullable: info?.isNullable,
        comment: info?.comment ?? null,
        enumValues: info?.enumValues ?? null,
        readOnly: info ? info.generated || info.identity === 'always' : false,
        hasDefault: info ? info.defaultValue !== null || info.identity !== null || info.generated : false,
        generated: info?.generated ?? false,
        identity: info?.identity ?? null,
        fk: fk ? { schema: fk.referencedSchema, table: fk.referencedTable, columns: fk.referencedColumns } : null,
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

  const handleOpenBrowseSql = async () => {
    if (!canQuery) return;
    setSqlLoading(true);
    try {
      const result = await api(
        dbAdminContract.tableBrowseSql,
        {
          params: { schema, name },
          body: criteria,
        },
        { silent: true },
      );
      openSqlInConsole(result.sql);
    } catch (reason) {
      Toast.error(reason instanceof Error ? reason.message : '生成 SQL 失败');
    } finally {
      setSqlLoading(false);
    }
  };

  return {
    selected,
    key,
    schema,
    name,
    browse,
    activeWhere,
    criteria,
    structure,
    structureLoading: structureQuery.isLoading,
    structureError: structureQuery.isError,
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
  };
}
