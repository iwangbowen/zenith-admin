import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Collapse,
  Dropdown,
  Empty,
  List,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tabs,
  TabPane,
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
  Network,
  MoreHorizontal,
  Gauge,
  Boxes,
  Server,
  Pin,
  PinOff,
  X,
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
import { generateCreateTableDdl } from './sql-format';
import { OverviewPanel } from './OverviewPanel';
import type { SqlConsoleHandle } from './SqlConsole';
import { OpsPanel } from './OpsPanel';
import { ObjectsPanel } from './ObjectsPanel';
import { BackupsPanel } from './BackupsPanel';
import { QuickOpenDialog } from './QuickOpenDialog';
import {
  dbAdminKeys,
  dbAdminTableExportCsvUrl,
  dbAdminTableExportSqlUrl,
  fetchDbAdminTableStructure,
  useClearDbQueryHistory,
  useDbAdminErSchema,
  useDbAdminHistory,
  useDbAdminRefreshMatview,
  useDbAdminTables,
  useDbAdminTruncateTable,
  useDeleteDbQueryHistory,
} from '@/hooks/queries/db-admin';
import { type DbAdminSqlExportMode } from '@zenith/shared/ops';
import {
  EMPTY_TABLES, ErDiagram, ForeignKeyInfo, HistoryItem,
  lazyPanelFallback, SYSTEM_SCHEMAS, SYSTEM_TABLES,
  TableItem, TableStructure, tableSecondary, VALID_TABS,
} from './db-admin-helpers';
import { TableWorkspacePane, type PaneMeta } from './TableWorkspacePane';
import './db-admin.css';
import { EMPTY_PLACEHOLDER, dateTimeColumn } from '@/utils/table-columns';
import { request } from '@/utils/request';
import {
  applyForeignKeyNavigation,
  closeWorkspaceTab,
  foreignKeyTarget,
  openWorkspaceTab,
  parseStoredTableKeys,
  patchWorkspaceBrowse,
  patchWorkspaceTab,
  pushRecentTableKey,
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

const { Text } = Typography;

function readInitialInnerTab(): TableInnerTab {
  try {
    const saved = localStorage.getItem('db-admin:inner-tab');
    if (saved && (TABLE_INNER_TABS as readonly string[]).includes(saved)) return saved as TableInnerTab;
  } catch {
    /* ignore */
  }
  return 'structure';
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
      downloadBlob(blob, `${t.schema}_${t.name}_excel_${Date.now()}.csv`);
      Toast.success(`${fullName(t)} 导出成功（Excel 安全 CSV）`);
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
        <Dropdown.Item icon={isPinned ? <PinOff size={14} /> : <Pin size={14} />} onClick={() => togglePinnedTable(t)}>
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
              导出数据 CSV（Excel 安全）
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
