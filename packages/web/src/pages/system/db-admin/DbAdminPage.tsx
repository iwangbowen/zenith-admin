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
} from 'lucide-react';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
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
  type CellPos,
  type DataGridColumn,
  type DataGridHandle,
} from '@/components/data-grid';
import { useTableRows, type TableRowsView } from './useTableRows';
import { ColumnFilterButton } from './ColumnFilterButton';
import { TableFilterSheet } from './TableFilterSheet';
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
import {
  DB_ADMIN_FILTER_OPERATOR_LABELS,
  parseDbAdminColumnFilter,
  parseDbAdminFilterRange,
  type DbAdminSqlExportMode,
} from '@zenith/shared/ops';
import {
  ColumnInfo, EMPTY_TABLES, ErDiagram, ForeignKeyInfo, HistoryItem, IndexInfo,
  lazyPanelFallback, SYSTEM_SCHEMAS, SYSTEM_TABLES,
  TableItem, TableStructure, tableSecondary, VALID_TABS,
} from './db-admin-helpers';
import './db-admin.css';
import { EMPTY_PLACEHOLDER, dateTimeColumn, renderEllipsis } from '@/utils/table-columns';
import { request } from '@/utils/request';

// SqlConsole 为 forwardRef 组件，懒加载类型需保留在本地定义（helpers 导出会触发 TS4023 未命名 props 类型）
const SqlConsole = lazy(() => import('./SqlConsole').then((module) => ({
  default: module.SqlConsole,
})));

const { Title, Text } = Typography;
const EMPTY_PRIMARY_KEY: string[] = [];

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
  const [tableFilter, setTableFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'table' | 'view'>('all');
  const [selected, setSelected] = useState<TableItem | null>(null);

  // 记住表详情内层 Tab（结构/数据/索引/外键）：按上次使用习惯打开
  const [innerTab, setInnerTabState] = useState<string>(() => {
    const saved = localStorage.getItem('db-admin:inner-tab');
    return saved && ['structure', 'data', 'indexes', 'foreignKeys'].includes(saved) ? saved : 'structure';
  });
  const setInnerTab = useCallback((key: string) => {
    setInnerTabState(key);
    localStorage.setItem('db-admin:inner-tab', key);
  }, []);

  // 最近打开的表（最多 8 张），展示在表清单顶部便于回访
  const [recentTableKeys, setRecentTableKeys] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('db-admin:recent-tables') ?? '[]') as unknown;
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').slice(0, 8) : [];
    } catch {
      return [];
    }
  });
  const recordRecentTable = useCallback((item: TableItem) => {
    setRecentTableKeys((prev) => {
      const key = `${item.schema}.${item.name}`;
      const next = [key, ...prev.filter((k) => k !== key)].slice(0, 8);
      localStorage.setItem('db-admin:recent-tables', JSON.stringify(next));
      return next;
    });
  }, []);

  const [rowsOrderBy, setRowsOrderBy] = useState<string | undefined>(undefined);
  const [rowsOrderDir, setRowsOrderDir] = useState<'asc' | 'desc' | undefined>(undefined);
  const [rowsFilters, setRowsFilters] = useState<Record<string, string>>({});
  const [rowsSearch, setRowsSearch] = useState('');
  const [rowsSearchInput, setRowsSearchInput] = useState('');
  const [rowsWhere, setRowsWhere] = useState('');
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [rowsView, setRowsView] = useState<TableRowsView>('scroll');
  const [selectedRowIndexes, setSelectedRowIndexes] = useState<Set<number>>(new Set());
  const gridRef = useRef<DataGridHandle | null>(null);
  const [gridMenu, setGridMenu] = useState<GridMenuState | null>(null);
  const [detailState, setDetailState] = useState<{ rowIndex: number; columnName: string | null } | null>(null);
  // 内联编辑暂存
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingCounts, setPendingCounts] = useState({ modified: 0, added: 0, deleted: 0, total: 0 });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewSnapshot, setReviewSnapshot] = useState<ReviewSnapshot | null>(null);

  // 历史
  const {
    page: historyPage,
    pageSize: historyPageSize,
    setPage: setHistoryPage,
    buildPagination: buildHistoryPagination,
  } = usePagination(20);

  // 行编辑 Modal（只暂存，不直发 API）
  const [rowModalOpen, setRowModalOpen] = useState(false);
  const [rowModalMode, setRowModalMode] = useState<'create' | 'edit'>('create');
  const [rowModalInitial, setRowModalInitial] = useState<Record<string, unknown> | undefined>(undefined);
  const [rowModalFocusField, setRowModalFocusField] = useState<string | undefined>(undefined);
  const [rowModalRowIndex, setRowModalRowIndex] = useState<number | null>(null);
  const [rowModalIsDraft, setRowModalIsDraft] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const tablesQuery = useDbAdminTables();
  const tables = tablesQuery.data ?? EMPTY_TABLES;
  const tablesLoading = tablesQuery.isFetching;

  // 深链恢复：?table=schema.name 在表清单加载完成后解析选中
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
      setSelected(item);
      recordRecentTable(item);
    }
  }, [tablesQuery.isPending, tables, recordRecentTable]);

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

  const structureQuery = useDbAdminTableStructure(selected?.schema, selected?.name, selected !== null);
  const structure = structureQuery.data ?? null;
  const structureLoading = structureQuery.isFetching;
  const primaryKeyCols = useMemo(() => structure?.primaryKey ?? EMPTY_PRIMARY_KEY, [structure]);
  const historyQuery = useDbAdminHistory({ page: historyPage, pageSize: historyPageSize }, activeTab === 'history');
  const historyLoading = historyQuery.isFetching;
  const erQuery = useDbAdminErSchema(activeTab === 'er');
  const erSchema = erQuery.data ?? null;
  const erLoading = erQuery.isFetching;
  const deleteHistoryMutation = useDeleteDbQueryHistory();
  const clearHistoryMutation = useClearDbQueryHistory();
  const truncateTableMutation = useDbAdminTruncateTable();
  const refreshMatviewMutation = useDbAdminRefreshMatview();
  const batchMutateRowsMutation = useDbAdminBatchMutateRows();
  const pendingSaving = batchMutateRowsMutation.isPending;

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
      .map((key) => tables.find((t) => `${t.schema}.${t.name}` === key))
      .filter((t): t is TableItem => !!t);
  }, [recentTableKeys, tables]);

  const groupedTables = useMemo(() => {
    const map = new Map<string, TableItem[]>();
    for (const t of filteredTables) {
      const arr = map.get(t.schema) ?? [];
      arr.push(t);
      map.set(t.schema, arr);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filteredTables]);

  // 列名缓存：用于 SQL 控制台自动补全；按需在 loadStructure 后追加，透传给 SqlConsole
  const structureColumnsCacheRef = useRef<Map<string, string[]>>(new Map());

  const rowsData = useTableRows({
    schema: selected?.schema,
    table: selected?.name,
    enabled: innerTab === 'data' && selected !== null,
    view: rowsView,
    orderBy: rowsOrderBy,
    orderDir: rowsOrderDir,
    filters: rowsFilters,
    search: rowsSearch,
    whereRaw: canQuery ? rowsWhere : '',
  });
  const activeColumnFilters = Object.entries(rowsFilters);
  const activeWhere = canQuery ? rowsWhere : '';
  const activeFilterCount = activeColumnFilters.length + Number(Boolean(activeWhere));
  const rowsPagination = rowsData.pagination;
  const dataPage = rowsPagination?.currentPage;
  const dataPageSize = rowsPagination?.pageSize;

  // 页码、视图或查询条件变化后，旧行下标不能再用于选区、详情和右键菜单。
  useLayoutEffect(() => {
    gridRef.current?.clearSelection();
    gridRef.current?.scrollToTop();
    setGridMenu(null);
    setDetailState(null);
  }, [selected, rowsView, dataPage, dataPageSize, rowsOrderBy, rowsOrderDir, rowsFilters, rowsSearch, rowsWhere]);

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

  useEffect(() => {
    if (!selected || !structure) return;
    structureColumnsCacheRef.current.set(
      `${selected.schema}.${selected.name}`,
      structure.columns.map((c) => c.name),
    );
  }, [selected, structure]);

  /** 离开当前表的暂存上下文：清空表格状态、草稿与版本映射 */
  const resetTableTransientState = useCallback(() => {
    setRowsOrderBy(undefined);
    setRowsOrderDir(undefined);
    setRowsFilters({});
    setRowsSearch('');
    setRowsSearchInput('');
    setRowsWhere('');
    setFilterSheetOpen(false);
    setSelectedRowIndexes(new Set());
    setPendingCount(0);
    setPendingCounts({ modified: 0, added: 0, deleted: 0, total: 0 });
    setReviewOpen(false);
    setReviewSnapshot(null);
    setRowModalOpen(false);
    setRowModalRowIndex(null);
    setRowModalIsDraft(false);
    gridRef.current?.discardPending();
    gridRef.current?.clearSelection();
  }, []);

  /** 切换表 / 外键跳转 / 移动端返回 / 切页签 / 保存前的统一保护 */
  const guardPendingNavigation = useCallback((
    action: () => void,
    options?: { title?: string; content?: string; okText?: string },
  ) => {
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (reviewOpen) {
      Toast.warning('请先关闭审阅并保存面板');
      return;
    }
    if (pendingCount <= 0) {
      action();
      return;
    }
    confirmDanger({
      title: options?.title ?? '有未保存的暂存修改',
      content: options?.content ?? `当前表有 ${pendingCount} 处暂存修改，继续操作将放弃全部暂存，确定继续？`,
      okText: options?.okText ?? '放弃并继续',
      onOk: action,
    });
  }, [pendingSaving, reviewOpen, pendingCount]);

  const handleSelectTable = (item: TableItem, afterSelect?: () => void) => {
    // 重复选中同一张表（如双击）直接忽略：setSelected 同引用不会重跑加载 effect，
    // 若继续执行清理会把已加载的结构清空且不再恢复
    if (selected && selected.schema === item.schema && selected.name === item.name) {
      if (!afterSelect) return;
      if (pendingSaving) {
        Toast.warning('正在保存，请稍候再操作');
        return;
      }
      if (innerTab === 'data' && pendingCount > 0) {
        guardPendingNavigation(afterSelect, {
          title: '切换页签',
          content: `当前表有 ${pendingCount} 处暂存修改，切换页签不会提交；确定切换？`,
          okText: '切换',
        });
        return;
      }
      afterSelect();
      return;
    }
    const doSelect = () => {
      resetTableTransientState();
      setSelected(item);
      recordRecentTable(item);
      afterSelect?.();
    };
    guardPendingNavigation(doSelect, {
      title: '切换表将放弃暂存修改',
      content: `当前表有 ${pendingCount} 处暂存修改，切换表将全部放弃，确定继续？`,
    });
  };

  /** 表详情内层页签切换：保存期间冻结；离开数据页签时统一确认（暂存保留） */
  const handleInnerTabChange = useCallback((key: string) => {
    if (key === innerTab) return;
    if (pendingSaving) {
      Toast.warning('正在保存，请稍候再操作');
      return;
    }
    if (innerTab === 'data' && pendingCount > 0) {
      guardPendingNavigation(() => setInnerTab(key), {
        title: '切换页签',
        content: `当前表有 ${pendingCount} 处暂存修改，切换页签不会提交；确定切换？`,
        okText: '切换',
      });
      return;
    }
    setInnerTab(key);
  }, [innerTab, pendingSaving, pendingCount, guardPendingNavigation, setInnerTab]);

  /** 移动端返回表列表：先清空当前表暂存上下文 */
  const handleBackToList = useCallback(() => {
    guardPendingNavigation(() => {
      resetTableTransientState();
      setSelected(null);
    }, {
      title: '返回列表将放弃暂存修改',
      content: `当前表有 ${pendingCount} 处暂存修改，返回将全部放弃，确定继续？`,
    });
  }, [guardPendingNavigation, resetTableTransientState, pendingCount]);

  const handleRowsSort = (col: string, dir: 'asc' | 'desc' | undefined) => {
    // 服务端重排后行下标语义失效，清空选区（暂存按主键定位不受影响）
    gridRef.current?.clearSelection();
    setRowsOrderBy(dir ? col : undefined);
    setRowsOrderDir(dir);
  };

  const handleRowsResetAll = () => {
    setRowsOrderBy(undefined);
    setRowsOrderDir(undefined);
    setRowsFilters({});
    setRowsSearch('');
    setRowsSearchInput('');
    setRowsWhere('');
  };

  const handleRunSearch = (kw: string) => {
    setRowsSearch(kw.trim());
  };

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
    let str: TableStructure | null =
      (selected?.schema === t.schema && selected?.name === t.name) ? structure : null;
    if (!str) {
      try {
        str = await queryClient.fetchQuery({
          queryKey: dbAdminKeys.structure(t.schema, t.name),
          queryFn: () => fetchDbAdminTableStructure(t.schema, t.name),
        });
      } catch {
        Toast.error('获取结构失败');
        return;
      }
    }
    if (!str) return;
    const ddl = generateCreateTableDdl(t.schema, t.name, str.columns, str.primaryKey);
    await copyToClipboard(ddl, '已复制 CREATE TABLE DDL');
  };

  const handleTruncateTable = async (t: TableItem) => {
    try {
      await truncateTableMutation.mutateAsync({ params: { schema: t.schema, name: t.name } });
      Toast.success(`已截断 ${fullName(t)}`);
      if (selected?.schema === t.schema && selected?.name === t.name) refreshRows();
    }
    catch (err) { Toast.error(err instanceof Error ? err.message : '截断失败'); }
  };

  const handleRefreshMatview = async (t: TableItem) => {
    try {
      await refreshMatviewMutation.mutateAsync({ params: { schema: t.schema, name: t.name } });
      Toast.success(`已刷新 ${fullName(t)}`);
      if (selected?.schema === t.schema && selected?.name === t.name) refreshRows();
    }
    catch (err) { Toast.error(err instanceof Error ? err.message : '刷新失败'); }
  };

  const renderTableContextMenu = (t: TableItem) => {
    const isWritable = t.kind === 'table' && !SYSTEM_SCHEMAS.has(t.schema) && !SYSTEM_TABLES.has(`${t.schema}.${t.name}`);
    return (
      <Dropdown.Menu>
        <Dropdown.Item onClick={() => { handleSelectTable(t, () => setInnerTab('structure')); }}>
          查看结构
        </Dropdown.Item>
        <Dropdown.Item onClick={() => { handleSelectTable(t, () => setInnerTab('data')); }}>
          查看数据
        </Dropdown.Item>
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

  // ─── 渲染辅助 ────────────────────────────────────────────────────────────────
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

  // ─── 表数据写入（INSERT / UPDATE / DELETE）─────────────────────────────────
  const isWritableTable = useMemo(() => {
    if (!selected) return false;
    if (selected.kind !== 'table') return false;
    if (SYSTEM_SCHEMAS.has(selected.schema)) return false;
    if (SYSTEM_TABLES.has(`${selected.schema}.${selected.name}`)) return false;
    return true;
  }, [selected]);
  const hasPrimaryKey = (structure?.primaryKey.length ?? 0) > 0;

  const refreshRows = useCallback(() => {
    setSelectedRowIndexes(new Set());
    gridRef.current?.clearSelection();
    void rowsData.refresh();
  }, [rowsData]);

  const handleBatchDelete = useCallback(() => {
    // 暂存删除标记（红色删除线），随「保存」统一事务提交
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
    if (!selected) return;
    const targets = selectedRowsData();
    if (targets.length === 0) return;
    const sqls = targets.map((row) => {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) if (!k.startsWith('__')) clean[k] = v;
      return buildInsertSql(selected.schema, selected.name, clean);
    });
    void copyToClipboard(sqls.join('\n'), `已复制 ${targets.length} 条 INSERT SQL`);
  }, [selected, selectedRowsData]);

  const handleBatchCopyUpdate = useCallback(async () => {
    if (!selected || !structure || structure.primaryKey.length === 0) return;
    const pkCols = structure.primaryKey;
    const targets = selectedRowsData();
    if (targets.length === 0) return;
    const sqls = targets.map((row) => {
      const pk: Record<string, unknown> = {};
      for (const k of pkCols) pk[k] = row[k];
      const changes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k.startsWith('__')) continue;
        if (pkCols.includes(k)) continue;
        changes[k] = v;
      }
      return buildUpdateSql(selected.schema, selected.name, pk, changes);
    });
    void copyToClipboard(sqls.join('\n'), `已复制 ${targets.length} 条 UPDATE SQL`);
  }, [selected, structure, selectedRowsData]);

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

  const resolveDataCols = (
    str: TableStructure | null,
    list: Array<Record<string, unknown>>,
    filterKeys: string[],
  ): Array<{ name: string; dataType?: string }> => {
    if (str?.columns && str.columns.length > 0) {
      return str.columns.map((c) => ({ name: c.name, dataType: c.dataType }));
    }
    if (list[0]) return Object.keys(list[0]).map((n) => ({ name: n }));
    return filterKeys.map((n) => ({ name: n }));
  };

  const handleFkJump = useCallback((fk: ForeignKeyInfo, value?: unknown) => {
    const target = tables.find((t) => t.schema === fk.referencedSchema && t.name === fk.referencedTable);
    if (!target) {
      Toast.warning(`未找到引用表 ${fk.referencedSchema}.${fk.referencedTable}`);
      return;
    }
    const doJump = () => {
      resetTableTransientState();
      setSelected(target);
      recordRecentTable(target);
      if (value != null && fk.referencedColumns.length === 1) {
        let strVal: string;
        if (typeof value === 'string') strVal = value;
        else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') strVal = value.toString();
        else strVal = JSON.stringify(value);
        setRowsFilters({ [fk.referencedColumns[0]]: `eq|${strVal}` });
      }
      setInnerTab('data');
    };
    guardPendingNavigation(doJump, {
      title: '外键跳转将放弃暂存修改',
      content: `当前表有 ${pendingCount} 处暂存修改，跳转到 ${fk.referencedSchema}.${fk.referencedTable} 将全部放弃，确定继续？`,
    });
  }, [tables, guardPendingNavigation, resetTableTransientState, recordRecentTable, setInnerTab, pendingCount]);

  // ─── 数据网格接线 ────────────────────────────────────────────────────────────
  const canInsertRows = canWrite && isWritableTable;
  const canEditRows = canInsertRows && hasPrimaryKey;
  // 无主键表也可新增草稿：DataGrid 对已有行的编辑仍按主键列判定，仅新增行开放输入
  const gridEditable = canInsertRows && !pendingSaving && !reviewOpen;

  /** 不可编辑的具体原因（结构加载完成后才判定，避免误报） */
  const readOnlyReason = useMemo<string | null>(() => {
    if (!selected) return null;
    if (!canWrite) return '无编辑权限（system:db-admin:write）';
    if (selected.kind === 'view') return '视图只读';
    if (selected.kind === 'matview') return '物化视图只读';
    if (!isWritableTable) return '系统表只读';
    if (structure && structure.primaryKey.length === 0) return '无主键，无法定位行，仅可插入与查看';
    return null;
  }, [selected, canWrite, isWritableTable, structure]);

  const gridColumns = useMemo<DataGridColumn[]>(() => {
    const fkByColumn = new Map<string, ForeignKeyInfo>();
    if (structure?.foreignKeys) {
      for (const fk of structure.foreignKeys) {
        if (fk.columns.length === 1) fkByColumn.set(fk.columns[0], fk);
      }
    }
    const base = resolveDataCols(structure, rowsData.rows, Object.keys(rowsFilters));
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
  }, [structure, rowsData.rows, rowsFilters]);

  const handleGridFilterChange = useCallback((column: string, encoded: string | null) => {
    setRowsFilters((prev) => {
      if (encoded) return { ...prev, [column]: encoded };
      const next = { ...prev };
      delete next[column];
      return next;
    });
  }, []);

  const handleGridFkClick = useCallback((columnName: string, value: unknown) => {
    const fk = structure?.foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === columnName);
    if (fk) handleFkJump(fk, value);
  }, [structure, handleFkJump]);

  const handleGridOpenDetail = useCallback((pos: CellPos) => {
    const cols = gridRef.current?.getVisibleColumns();
    setDetailState({ rowIndex: pos.row, columnName: cols?.[pos.col]?.name ?? null });
  }, []);

  const handleGridDoubleClick = useCallback((rowIndex: number, columnName: string) => {
    // 可编辑列的双击已由 DataGrid 内联编辑消费；此处兜底打开详情（只读列 / 主键列）
    setDetailState({ rowIndex, columnName });
  }, []);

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
    if (!selected) throw new Error('未选择表');
    const built = buildBatchMutateBody(snapshot, primaryKeyCols);
    if (!built.ok) throw new Error(built.error);
    const schema = selected.schema;
    const table = selected.name;
    const d = await batchMutateRowsMutation.mutateAsync({
      params: { schema, name: table },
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
  }, [selected, primaryKeyCols, batchMutateRowsMutation, captureReviewSnapshot, rowsData]);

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

  const handleGridDeleteRows = useCallback((rowIndexes: number[]) => {
    if (!canEditRows) return;
    if (pendingSaving || reviewOpen) {
      Toast.warning('正在保存或审阅，暂不可编辑');
      return;
    }
    // 暂存删除标记（红色删除线），随「审阅并保存」统一事务提交，可撤销
    gridRef.current?.stageDeleteRows(rowIndexes);
  }, [canEditRows, pendingSaving, reviewOpen]);

  /** 可见列顺序（pinned 优先，与 DataGrid 内部一致），供菜单/详情按 col 下标取列 */
  const orderedGridColumns = useMemo(() => {
    const pinned = gridColumns.filter((c) => c.pinned);
    const normal = gridColumns.filter((c) => !c.pinned);
    return [...pinned, ...normal];
  }, [gridColumns]);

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
              if (t) { setActiveTab('browse'); handleSelectTable(t, () => setInnerTab('data')); }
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
              showDetail={selected !== null}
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
                  {recentTables.length > 0 && !tableFilter.trim() && (
                    <div style={{ padding: '0 8px 4px' }}>
                      <div style={{ padding: '8px 8px 2px' }}>
                        <Space>
                          <History size={13} style={{ color: 'var(--semi-color-text-2)', verticalAlign: -2 }} />
                          <Text type="tertiary" size="small" strong>最近打开</Text>
                        </Space>
                      </div>
                      <List split={false} className="nav-list-panel__list">
                        {recentTables.map((t: TableItem) => (
                          <NavListItem
                            key={`recent:${t.schema}.${t.name}`}
                            active={selected?.schema === t.schema && selected?.name === t.name}
                            onClick={() => handleSelectTable(t)}
                            primary={t.name}
                            secondary={tableSecondary(t, true)}
                            tooltip={`${fullName(t)} · ${tableSecondary(t)}`}
                          />
                        ))}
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
                            {list.map((t: TableItem) => {
                              const isActive = selected?.schema === t.schema && selected?.name === t.name;
                              return (
                                <NavListItem
                                  key={`${t.schema}.${t.name}`}
                                  active={isActive}
                                  onClick={() => handleSelectTable(t)}
                                  primary={t.name}
                                  secondary={tableSecondary(t)}
                                  tooltip={`${fullName(t)} · ${tableSecondary(t)}`}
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
                            })}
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
                <>
              {selected ? (
                <>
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
                      <Tooltip content="复制表名">
                        <Button size="small" theme="borderless" icon={<Copy size={14} />} onClick={() => handleCopyName(selected)} />
                      </Tooltip>
                      <Tooltip content="复制 SELECT 语句">
                        <Button size="small" theme="borderless" onClick={() => handleCopySelect(selected)}>SELECT</Button>
                      </Tooltip>
                      <Tooltip content="在 SQL 控制台中查询">
                        <Button size="small" theme="borderless" icon={<ArrowRight size={14} />} onClick={() => handleOpenInConsole(selected)}>查询</Button>
                      </Tooltip>
                    </Space>
                  </div>
                  <Tabs collapsible="auto" activeKey={innerTab} onChange={handleInnerTabChange} type="line" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }} contentStyle={{ flex: 1, overflow: 'auto', padding: 12, minHeight: 0, minWidth: 0 }}>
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
                            共 {rowsData.total.toLocaleString()} 行
                            {rowsOrderBy && (<> · 排序：<Text code>{rowsOrderBy} {rowsOrderDir}</Text></>)}
                            {rowsSearch && (<> · 搜索：<Text code>{rowsSearch}</Text></>)}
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
                              value={rowsView}
                              disabled={pendingSaving}
                              onChange={(event) => setRowsView(event.target.value as TableRowsView)}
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
                              value={rowsSearchInput}
                              onChange={setRowsSearchInput}
                              onEnterPress={() => handleRunSearch(rowsSearchInput)}
                              showClear
                              onClear={() => { setRowsSearchInput(''); handleRunSearch(''); }}
                              style={{ width: 200 }}
                            />
                            <Button size="small" onClick={() => handleRunSearch(rowsSearchInput)}>搜索</Button>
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
                            {(rowsOrderBy || activeFilterCount > 0 || rowsSearch) && (
                              <Button size="small" theme="borderless" onClick={handleRowsResetAll}>重置排序 / 筛选</Button>
                            )}
                          </Space>
                        </div>
                        {activeFilterCount > 0 && (
                          <div className="db-admin-active-filters" aria-label="生效筛选条件">
                            {activeColumnFilters.map(([column, encoded]) => {
                              const { op, value } = parseDbAdminColumnFilter(encoded);
                              const operand = op === 'between' ? parseDbAdminFilterRange(value)?.join(' 至 ') : value;
                              const label = [column, DB_ADMIN_FILTER_OPERATOR_LABELS[op], operand].filter(Boolean).join(' ');
                              return (
                                <Tag key={column} closable onClose={() => handleGridFilterChange(column, null)}>
                                  <span className="db-admin-filter-tag" title={label}>{label}</span>
                                </Tag>
                              );
                            })}
                            {activeWhere && (
                              <Tag closable onClose={() => setRowsWhere('')}>
                                <span className="db-admin-filter-tag" title={activeWhere}>SQL · {activeWhere}</span>
                              </Tag>
                            )}
                          </div>
                        )}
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
                              totalRows={rowsPagination ? undefined : rowsData.total}
                              hasMore={rowsData.hasMore}
                              loadingMore={rowsData.loadingMore}
                              refreshing={rowsData.refreshing}
                              onLoadMore={rowsData.loadMore}
                              sortState={rowsOrderBy && rowsOrderDir ? { column: rowsOrderBy, dir: rowsOrderDir } : null}
                              onSortChange={(s) => handleRowsSort(s?.column ?? rowsOrderBy ?? '', s?.dir)}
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
                                  value={rowsFilters[col.name] ?? ''}
                                  onChange={(encoded) => handleGridFilterChange(col.name, encoded)}
                                />
                              )}
                              onFkClick={handleGridFkClick}
                              onSelectedRowsChange={setSelectedRowIndexes}
                              editable={gridEditable}
                              onPendingCountChange={handleCountsChange}
                              statusExtra={pendingBar}
                              storageKey={selected ? `db-admin:grid:${selected.schema}.${selected.name}` : undefined}
                              emptyText={rowsData.loading ? '正在加载…' : '无数据'}
                            />
                          )}
                        </div>
                        {rowsPagination && (
                          <div className="db-admin-rows-pagination">
                            <Pagination
                              currentPage={rowsPagination.currentPage}
                              pageSize={rowsPagination.pageSize}
                              total={rowsPagination.total}
                              onPageChange={rowsPagination.onPageChange}
                              size="small"
                              hoverShowPageSelect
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
                </>
              ) : (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Empty image={<Database size={48} />} title="请选择一张表" />
                </div>
              )}
                </>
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
          <OpsPanel canMaintain={canMaintain} active={activeTab === 'ops'} />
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
                        handleSelectTable(t, () => setInnerTab('data'));
                      }
                    }}
                  />
                </Suspense>
              ) : null;
            })()}
          </Space>
        </TabPane>
      </Tabs>

      {selected && structure && (
        <RowEditModal
          open={rowModalOpen}
          mode={rowModalMode}
          schema={selected.schema}
          table={selected.name}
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

      {selected && structure && isWritableTable && (
        <ImportModal
          open={importOpen}
          schema={selected.schema}
          table={selected.name}
          columns={structure.columns}
          onClose={() => setImportOpen(false)}
          onSuccess={() => { setImportOpen(false); refreshRows(); }}
        />
      )}

      {filterSheetOpen && structure && (
        <TableFilterSheet
          columns={structure.columns}
          filters={rowsFilters}
          where={activeWhere}
          canQuery={canQuery}
          theme={monacoTheme}
          onCheck={rowsData.checkFilters}
          onApply={(filters, where) => {
            setRowsFilters(filters);
            setRowsWhere(where);
            setFilterSheetOpen(false);
          }}
          onClose={() => setFilterSheetOpen(false)}
        />
      )}
      <CellDetailDrawer
        visible={detailState !== null}
        onClose={() => setDetailState(null)}
        columns={gridColumns}
        row={detailState !== null
          ? ((gridRef.current?.getEffectiveRows() ?? rowsData.rows)[detailState.rowIndex] ?? null)
          : null}
        rowNumber={detailState !== null ? detailState.rowIndex + 1 : null}
        columnName={detailState?.columnName ?? null}
      />

      <GridContextMenu
        menu={gridMenu}
        onClose={() => setGridMenu(null)}
        rows={gridMenu !== null ? (gridRef.current?.getEffectiveRows() ?? rowsData.rows) : rowsData.rows}
        schema={selected?.schema}
        table={selected?.name}
        primaryKey={structure?.primaryKey ?? []}
        canEditRows={canEditRows}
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
        schema={selected?.schema ?? ''}
        table={selected?.name ?? ''}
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

      <QuickOpenDialog
        visible={quickOpenVisible}
        tables={tables}
        onClose={() => setQuickOpenVisible(false)}
        onSelect={(t) => {
          const target = tables.find((x) => x.schema === t.schema && x.name === t.name);
          if (target) {
            setActiveTab('browse');
            handleSelectTable(target, () => setInnerTab('data'));
          }
        }}
      />
    </div>
  );
}
