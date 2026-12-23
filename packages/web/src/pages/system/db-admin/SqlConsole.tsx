import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Banner,
  Button,
  Dropdown,
  Empty,
  Form,
  Pagination,
  Space,
  Spin,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  Play,
  Eye,
  Download,
  Plus,
  Bookmark,
  BookmarkPlus,
  Sparkles,
  Copy,
  Code,
  Ban,
  BarChart3,
  ChevronDown,
  SquareTerminal,
} from 'lucide-react';
import type { editor as MonacoEditor, KeyMod as KeyModT, KeyCode as KeyCodeT, Position } from 'monaco-editor';
import Editor from '@/lib/monaco-editor';
import { format as formatSql } from 'sql-formatter';
import type { DbAdminQueryResult, DbQueryFavorite } from '@zenith/shared/ops';
import { downloadBlob } from '@/utils/download';
import { AppModal } from '@/components/AppModal';
import { useEditModal } from '@/hooks/useEditModal';
import { COMPACT_PAGINATION_PROPS } from '@/hooks/usePagination';
import { confirmDanger } from '@/utils/confirm';
import {
  DataGrid,
  CellDetailDrawer,
  type CellPos,
  type DataGridColumn,
  type DataGridHandle,
} from '@/components/data-grid';
import { formatDateTime } from '@/utils/date';
import { terminalSessionStore } from '../terminal/terminalSessionStore';
import { DbTerminalPane, type DbTerminalShell } from './DbTerminalPane';
import { ExplainView } from './ExplainView';
import { ResultChart } from './ResultChart';
import { SqlFavoriteList } from './SqlFavoriteList';
import { describeResultScope, rowsToJson, rowsToMarkdown } from './result-format';
import { isReadOnlySql } from './sql-format';
import { copyTextWithToast } from '@/utils/clipboard';
import {
  dbAdminQueryExportUrl,
  useDbAdminCancelQuery,
  useDbAdminExecuteQuery,
  useDbAdminExplain,
  useDbAdminTerminalAvailability,
  useDbQueryFavorites,
  useDeleteDbQueryFavorite,
  useSaveDbQueryFavorite,
} from '@/hooks/queries/db-admin';
import { request } from '@/utils/request';
import { EditFormModal } from '@/components/EditFormModal';
import { TabBar } from '@/components/tabs/TabBar';
import { closeTabs, tabCloseTarget, type TabCloseAction } from '@/utils/tab-list';

const PAGE_SIZE = 100;
const SAVE_FAVORITE_LABEL_WIDTH = 72;

const { Text } = Typography;

interface ConsoleTableRef {
  schema: string;
  name: string;
  kind?: string;
  sizeText?: string;
  comment?: string | null;
}

interface ConsoleTab {
  id: number;
  /** query = Monaco 查询标签；terminal = 内嵌 psql 终端标签 */
  type: 'query' | 'terminal';
  title: string;
  sql: string;
  result: DbAdminQueryResult | null;
  error: string | null;
  /** 产生当前结果的 SQL（服务端分页翻页时复用） */
  executedSql: string | null;
  /** 终端标签：终端会话 store 的面板句柄 */
  paneId?: string;
  /** 终端标签：shell 标识（决定只读 / 读写） */
  shell?: DbTerminalShell;
}

export interface SqlConsoleHandle {
  loadSql: (sql: string, opts?: { newTab?: boolean }) => void;
}

interface SqlConsoleProps {
  tables: ConsoleTableRef[];
  structureColumnsCache: React.RefObject<Map<string, string[]>>;
  canQuery: boolean;
  canExport: boolean;
  /** system:db-admin:terminal — 数据库终端入口 */
  canTerminal: boolean;
  /** system:db-admin:write — 读写终端额外要求 */
  canWrite: boolean;
  monacoTheme: string;
}

interface FavoriteFormValues {
  name: string;
  description?: string;
  tags?: string;
}

const DEFAULT_SQL = '-- 只读模式：仅允许 SELECT / EXPLAIN 等查询语句\nSELECT * FROM users LIMIT 50;';

// ─── Monaco SQL 自动补全（全局注册一次，读模块级最新数据，避免重复注册） ──────────
let completionTables: ConsoleTableRef[] = [];
let completionColumns: Map<string, string[]> = new Map();
let completionDisposable: { dispose: () => void } | null = null;

export const SqlConsole = forwardRef<SqlConsoleHandle, SqlConsoleProps>(function SqlConsole(props, ref) {
  const { tables, structureColumnsCache, canQuery, canExport, canTerminal, canWrite, monacoTheme } = props;

  const [tabs, setTabs] = useState<ConsoleTab[]>([
    { id: 1, type: 'query', title: '查询 1', sql: DEFAULT_SQL, result: null, error: null, executedSql: null },
  ]);
  const [activeId, setActiveId] = useState(1);
  const nextIdRef = useRef(2);

  const [runningQueryId, setRunningQueryId] = useState<string | null>(null);
  const [showChart, setShowChart] = useState(false);
  const [exportCsvLoading, setExportCsvLoading] = useState(false);
  const [exportJsonLoading, setExportJsonLoading] = useState(false);

  // EXPLAIN
  const [explainOpen, setExplainOpen] = useState(false);
  const [explainData, setExplainData] = useState<unknown>(null);
  const [explainAnalyzed, setExplainAnalyzed] = useState(false);
  const [explainDuration, setExplainDuration] = useState(0);

  const [favOpen, setFavOpen] = useState(false);
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const runQueryRef = useRef<() => void>(() => undefined);

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0];
  const executeQueryMutation = useDbAdminExecuteQuery();
  const cancelQueryMutation = useDbAdminCancelQuery();
  const explainMutation = useDbAdminExplain();
  const favoritesQuery = useDbQueryFavorites(favOpen);
  const saveFavoriteMutation = useSaveDbQueryFavorite();
  const deleteFavoriteMutation = useDeleteDbQueryFavorite();
  const queryLoading = executeQueryMutation.isPending;
  const cancelling = cancelQueryMutation.isPending;
  const explainLoading = explainMutation.isPending;
  const favLoading = favoritesQuery.isFetching;
  const favorites = favoritesQuery.data ?? [];
  // 终端可用性探测（服务端 psql 环境；无权限时不请求）
  const terminalAvailability = useDbAdminTerminalAvailability(canTerminal).data;
  const terminalReady = terminalAvailability?.available === true;
  const terminalDisabledReason = terminalAvailability
    ? (terminalAvailability.reason ?? undefined)
    : '正在检测服务端 psql 环境…';
  const saveFavoriteModal = useEditModal<
    DbQueryFavorite,
    FavoriteFormValues,
    { name: string; sql: string; description?: string; tags: string[] }
  >({
    save: saveFavoriteMutation,
    defaults: () => ({ name: formatDateTime(new Date()) }),
    toValues: (favorite) => ({
      name: favorite.name,
      description: favorite.description ?? '',
      tags: favorite.tags.join(', '),
    }),
    beforeSave: (values, { editing }) => ({
      name: values.name,
      sql: editing?.sql ?? editorRef.current?.getValue() ?? activeTab.sql,
      description: values.description,
      tags: values.tags
        ? values.tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : [],
    }),
    successMessage: ({ isEdit }) => (isEdit ? '已更新' : '已收藏'),
    labelWidth: SAVE_FAVORITE_LABEL_WIDTH,
  });

  useEffect(() => {
    completionTables = tables;
  }, [tables]);
  useEffect(() => {
    completionColumns = structureColumnsCache.current ?? new Map();
  }, [structureColumnsCache, tables]);

  const patchActive = useCallback(
    (patch: Partial<ConsoleTab>) => {
      setTabs((prev) => prev.map((t) => (t.id === activeId ? { ...t, ...patch } : t)));
    },
    [activeId],
  );

  const addTab = useCallback((sql = DEFAULT_SQL, title?: string) => {
    const id = nextIdRef.current++;
    setTabs((prev) => [
      ...prev,
      { id, type: 'query', title: title ?? `查询 ${id}`, sql, result: null, error: null, executedSql: null },
    ]);
    setActiveId(id);
    return id;
  }, []);

  const addTerminalTab = useCallback((mode: 'ro' | 'rw') => {
    const id = nextIdRef.current++;
    const paneId = `db-admin-term-${crypto.randomUUID()}`;
    setTabs((prev) => [
      ...prev,
      {
        id,
        type: 'terminal',
        title: `终端 ${id} · ${mode === 'ro' ? '只读' : '读写'}`,
        sql: '',
        result: null,
        error: null,
        executedSql: null,
        paneId,
        shell: mode === 'ro' ? 'db-psql' : 'db-psql:rw',
      },
    ]);
    setActiveId(id);
  }, []);

  const openRwTerminal = useCallback(() => {
    confirmDanger({
      title: '打开读写数据库终端',
      content:
        '读写终端直接以服务连接账号执行任意 SQL（含 DML / DDL），操作立即生效且不可撤销。会话全程录制审计，确认打开？',
      okText: '打开读写终端',
      onOk: () => addTerminalTab('rw'),
    });
  }, [addTerminalTab]);

  const applyCloseAction = useCallback(
    (action: TabCloseAction, key: number) => {
      const closable = tabs.length > 1;
      const result = closeTabs(tabs, activeId, tabCloseTarget(action, key), {
        keyOf: (tab) => tab.id,
        isClosable: () => closable,
      });
      if (result.removed.length === 0) return;
      // 终端标签关闭 = 结束 psql 会话（标记后由 TerminalTab 卸载时销毁）
      result.removed.forEach((tab) => {
        if (tab.type === 'terminal' && tab.paneId) terminalSessionStore.markForDestruction(tab.paneId);
      });
      setTabs(result.tabs);
      if (result.activeKey !== null && result.activeKey !== activeId) setActiveId(result.activeKey);
    },
    [tabs, activeId],
  );

  const closeTab = useCallback(
    (id: number) => {
      applyCloseAction('close', id);
    },
    [applyCloseAction],
  );

  // 离开页面（组件卸载）时结束所有 psql 会话，避免孤儿连接挂在隐藏根上
  const terminalPaneIdsRef = useRef<string[]>([]);
  useEffect(() => {
    terminalPaneIdsRef.current = tabs.filter((t) => t.type === 'terminal' && t.paneId).map((t) => t.paneId as string);
  }, [tabs]);
  useEffect(
    () => () => {
      for (const paneId of terminalPaneIdsRef.current) terminalSessionStore.destroy(paneId);
    },
    [],
  );

  useImperativeHandle(
    ref,
    () => ({
      loadSql: (sqlText: string, opts?: { newTab?: boolean }) => {
        // 活动标签是终端时不能就地替换 SQL，落到新查询标签
        if (opts?.newTab || activeTab.type === 'terminal') {
          addTab(sqlText);
        } else {
          setTabs((prev) => prev.map((t) => (t.id === activeId ? { ...t, sql: sqlText } : t)));
          editorRef.current?.setValue(sqlText);
        }
      },
    }),
    [activeId, activeTab.type, addTab],
  );

  const runPage = useCallback(
    async (sqlText: string, page: number, resetView: boolean) => {
      const queryId = crypto.randomUUID();
      setRunningQueryId(queryId);
      if (resetView) {
        patchActive({ error: null, result: null });
        setShowChart(false);
      }
      try {
        const data = await executeQueryMutation.mutateAsync({
          body: { sql: sqlText, queryId, page, pageSize: PAGE_SIZE },
        });
        patchActive({ result: data, error: null, executedSql: sqlText });
        if (resetView) {
          if (data.paginated)
            Toast.success(`共 ${data.total?.toLocaleString()} 行 · 第 ${data.page} 页 / ${data.durationMs}ms`);
          else if (data.truncated) Toast.warning('结果超出 5000 行已截断');
          else Toast.success(`返回 ${data.rowCount} 行 / ${data.durationMs}ms`);
        }
      } catch (err) {
        patchActive({
          error: err instanceof Error ? err.message : '执行失败',
          result: resetView ? null : activeTab.result,
        });
      } finally {
        setRunningQueryId(null);
      }
    },
    [executeQueryMutation, patchActive, activeTab.result],
  );

  const runQuery = useCallback(async () => {
    const text = editorRef.current?.getValue() ?? activeTab.sql;
    if (!text.trim()) {
      Toast.warning('请输入 SQL');
      return;
    }
    // 前置拦截非只读语句：即时反馈原因，避免请求往返与无意义的失败历史记录
    if (!isReadOnlySql(text)) {
      patchActive({
        result: null,
        error:
          'SQL 控制台为只读模式，仅允许 SELECT / WITH / EXPLAIN / SHOW 等查询语句。\n如需修改数据，请在「表浏览 → 数据」中双击单元格编辑（支持批量暂存与 SQL 预览）。',
      });
      return;
    }
    await runPage(text, 1, true);
  }, [activeTab.sql, runPage, patchActive]);

  const loadPage = useCallback(
    async (page: number) => {
      if (!activeTab.executedSql) return;
      await runPage(activeTab.executedSql, page, false);
    },
    [activeTab.executedSql, runPage],
  );

  const cancelRunning = useCallback(async () => {
    if (!runningQueryId) return;
    await cancelQueryMutation.mutateAsync({ body: { queryId: runningQueryId } });
    Toast.info('已请求取消查询');
  }, [cancelQueryMutation, runningQueryId]);

  useEffect(() => {
    runQueryRef.current = () => {
      void runQuery();
    };
  });

  const runExplain = useCallback(
    async (analyze: boolean) => {
      const text = editorRef.current?.getValue() ?? activeTab.sql;
      if (!text.trim()) {
        Toast.warning('请输入 SQL');
        return;
      }
      setExplainOpen(true);
      try {
        const data = await explainMutation.mutateAsync({ body: { sql: text, analyze } });
        setExplainData(data.plan);
        setExplainAnalyzed(data.analyzed);
        setExplainDuration(data.durationMs);
      } catch (err) {
        setExplainOpen(false);
        Toast.error(err instanceof Error ? err.message : 'EXPLAIN 失败');
      }
    },
    [activeTab.sql, explainMutation],
  );

  const formatCurrentSql = useCallback(() => {
    const text = editorRef.current?.getValue() ?? activeTab.sql;
    if (!text.trim()) return;
    try {
      const formatted = formatSql(text, { language: 'postgresql', keywordCase: 'upper', tabWidth: 2 });
      editorRef.current?.setValue(formatted);
      patchActive({ sql: formatted });
      Toast.success('已格式化');
    } catch {
      Toast.error('格式化失败：SQL 语法可能有误');
    }
  }, [activeTab.sql, patchActive]);

  const downloadStream = useCallback(
    async (kind: 'csv' | 'json', filename: string) => {
      const sqlText = activeTab.executedSql;
      if (!sqlText) {
        Toast.warning('请先成功执行查询后再导出');
        return;
      }
      const setLoading = kind === 'csv' ? setExportCsvLoading : setExportJsonLoading;
      setLoading(true);
      try {
        const blob = await request.getBlob(dbAdminQueryExportUrl(kind), {
          method: 'POST',
          body: JSON.stringify({ sql: sqlText }),
        });
        if (!blob) return;
        downloadBlob(blob, filename);
      } catch (err) {
        Toast.error('导出失败：' + (err instanceof Error ? err.message : String(err)));
      } finally {
        setLoading(false);
      }
    },
    [activeTab.executedSql],
  );

  // ─── 结果集复制 ──────────────────────────────────────────────────────────────
  const copyResultAs = useCallback(
    async (fmt: 'json' | 'markdown') => {
      const r = activeTab.result;
      if (!r || r.rows.length === 0) {
        Toast.warning('无结果可复制');
        return;
      }
      const text = fmt === 'json' ? rowsToJson(r.rows, r.columns) : rowsToMarkdown(r.columns, r.rows);
      await copyTextWithToast(text, { success: `已复制为 ${fmt === 'json' ? 'JSON' : 'Markdown'}`, error: '复制失败' });
    },
    [activeTab.result],
  );

  // ─── 收藏夹 ─────────────────────────────────────────────────────────────────
  const openFavorites = useCallback(() => {
    setFavOpen(true);
    void favoritesQuery.refetch();
  }, [favoritesQuery]);

  const handleDeleteFavorite = useCallback(
    async (id: number) => {
      await deleteFavoriteMutation.mutateAsync({ params: { id } });
      Toast.success('已删除');
    },
    [deleteFavoriteMutation],
  );

  const loadFavoriteToEditor = useCallback(
    (fav: DbQueryFavorite) => {
      addTab(fav.sql, fav.name.slice(0, 12));
      setFavOpen(false);
      Toast.success(`已加载「${fav.name}」`);
    },
    [addTab],
  );

  const resultGridColumns = useMemo<DataGridColumn[]>(() => {
    if (!activeTab.result) return [];
    return activeTab.result.columns.map((c) => ({ name: c.name, dataType: c.dataType, preserveDateTimeText: true }));
  }, [activeTab.result]);

  // 结果集单元格详情（Enter / 角标 / 双击）
  const resultGridRef = useRef<DataGridHandle | null>(null);
  const [resultDetail, setResultDetail] = useState<{ rowIndex: number; columnName: string | null } | null>(null);
  const openResultDetail = useCallback((pos: CellPos) => {
    const cols = resultGridRef.current?.getVisibleColumns();
    setResultDetail({ rowIndex: pos.row, columnName: cols?.[pos.col]?.name ?? null });
  }, []);

  const result = activeTab.result;
  const resultScope = describeResultScope(result);
  const exportSql = activeTab.executedSql;
  const exportDisabled = !canExport || !exportSql;
  const exportTooltip = !canExport
    ? '无导出权限'
    : !exportSql
      ? '请先成功执行查询；导出使用上次成功执行的 SQL 的全部结果'
      : '导出上次成功执行 SQL 的全部结果（重新执行，不受当前页限制）';
  const error = activeTab.error;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', overflow: 'auto' }}>
      {/* 标签页条 */}
      <TabBar
        variant="outline"
        ariaLabel="SQL 控制台标签"
        activeKey={activeId}
        items={tabs.map((t) => ({
          key: t.id,
          label: t.title,
          icon: t.type === 'terminal' ? <SquareTerminal size={13} /> : <Code size={13} />,
          closable: tabs.length > 1,
        }))}
        onActivate={setActiveId}
        onClose={closeTab}
        onContextMenuAction={applyCloseAction}
        style={{ marginBottom: 8 }}
        trailing={
          canTerminal ? (
            <Dropdown
              trigger="click"
              render={
                <Dropdown.Menu>
                  <Dropdown.Item icon={<Code size={14} />} onClick={() => addTab()}>
                    新建查询
                  </Dropdown.Item>
                  <Dropdown.Item
                    icon={<SquareTerminal size={14} />}
                    disabled={!terminalReady}
                    onClick={() => addTerminalTab('ro')}
                  >
                    <Tooltip content={terminalReady ? undefined : terminalDisabledReason}>
                      <span>数据库终端（只读）</span>
                    </Tooltip>
                  </Dropdown.Item>
                  {canWrite && (
                    <Dropdown.Item
                      icon={<SquareTerminal size={14} />}
                      type="danger"
                      disabled={!terminalReady}
                      onClick={openRwTerminal}
                    >
                      <Tooltip content={terminalReady ? undefined : terminalDisabledReason}>
                        <span>数据库终端（读写）</span>
                      </Tooltip>
                    </Dropdown.Item>
                  )}
                </Dropdown.Menu>
              }
            >
              <Button size="small" theme="borderless" icon={<Plus size={14} />} />
            </Dropdown>
          ) : (
            <Tooltip content="新建查询标签">
              <Button size="small" theme="borderless" icon={<Plus size={14} />} onClick={() => addTab()} />
            </Tooltip>
          )
        }
      />

      {/* 终端标签内容：常驻挂载保持会话，仅切换可见性 */}
      {tabs
        .filter((t) => t.type === 'terminal' && t.paneId)
        .map((t) => (
          <div
            key={t.paneId}
            style={{
              display: t.id === activeId ? 'flex' : 'none',
              flexDirection: 'column',
              flex: 1,
              minHeight: 420,
            }}
          >
            <DbTerminalPane paneId={t.paneId as string} shell={t.shell as DbTerminalShell} active={t.id === activeId} />
          </div>
        ))}

      {/* 查询标签内容：终端激活时整体隐藏（display:contents 不引入额外布局层） */}
      <div style={{ display: activeTab.type === 'query' ? 'contents' : 'none' }}>
        <div
          style={{
            width: '100%',
            border: '1px solid var(--semi-color-border)',
            borderRadius: 'var(--semi-border-radius-medium)',
            overflow: 'hidden',
          }}
        >
          <Editor
            key="db-admin-sql-editor"
            height="240px"
            defaultLanguage="sql"
            theme={monacoTheme}
            value={activeTab.sql}
            onChange={(v) => patchActive({ sql: v ?? '' })}
            onMount={(ed, monaco) => {
              editorRef.current = ed;
              const KeyMod = monaco.KeyMod as typeof KeyModT;
              const KeyCode = monaco.KeyCode as typeof KeyCodeT;
              ed.addCommand(KeyMod.CtrlCmd | KeyCode.Enter, () => runQueryRef.current());
              ed.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyF, () => formatCurrentSql());
              completionDisposable?.dispose();
              completionDisposable = monaco.languages.registerCompletionItemProvider('sql', {
                triggerCharacters: ['.', ' '],
                provideCompletionItems: (model: MonacoEditor.ITextModel, position: Position) => {
                  if (model !== ed.getModel()) return { suggestions: [] };
                  const word = model.getWordUntilPosition(position);
                  const range = {
                    startLineNumber: position.lineNumber,
                    endLineNumber: position.lineNumber,
                    startColumn: word.startColumn,
                    endColumn: word.endColumn,
                  };
                  const lineUpToCursor = model.getValueInRange({
                    startLineNumber: position.lineNumber,
                    startColumn: 1,
                    endLineNumber: position.lineNumber,
                    endColumn: position.column,
                  });
                  const dotMatch = /([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)?)\.$/.exec(lineUpToCursor);
                  if (dotMatch) {
                    const refName = dotMatch[1];
                    const cache = completionColumns;
                    let cols: string[] | undefined;
                    if (refName.includes('.')) {
                      cols = cache.get(refName);
                    } else {
                      cols = cache.get(`public.${refName}`) ?? cache.get(refName);
                      if (!cols) {
                        for (const [k, v] of cache.entries()) {
                          if (k.endsWith(`.${refName}`)) {
                            cols = v;
                            break;
                          }
                        }
                      }
                    }
                    if (cols && cols.length > 0) {
                      return {
                        suggestions: cols.map((col) => ({
                          label: col,
                          kind: monaco.languages.CompletionItemKind.Field,
                          insertText: col,
                          detail: `${refName} 字段`,
                          range,
                        })),
                      };
                    }
                  }
                  const suggestions = completionTables.flatMap((t) => {
                    const full = `${t.schema}.${t.name}`;
                    const detail = t.comment ? `${t.sizeText ?? ''} · ${t.comment}` : (t.sizeText ?? '');
                    const items = [
                      {
                        label: full,
                        kind: monaco.languages.CompletionItemKind.Class,
                        insertText: full,
                        detail,
                        range,
                      },
                    ];
                    if (t.schema === 'public') {
                      items.push({
                        label: t.name,
                        kind: monaco.languages.CompletionItemKind.Class,
                        insertText: t.name,
                        detail,
                        range,
                      });
                    }
                    return items;
                  });
                  return { suggestions };
                },
              });
            }}
            options={{
              minimap: { enabled: false },
              renderLineHighlight: 'none',
              fontSize: 13,
              automaticLayout: true,
              wordWrap: 'on',
            }}
          />
        </div>

        <Space wrap style={{ marginTop: 8 }}>
          <Tooltip content="只读模式，仅允许 SELECT / EXPLAIN 等查询语句">
            <Button
              type="primary"
              icon={<Play size={14} />}
              onClick={() => void runQuery()}
              loading={queryLoading}
              disabled={!canQuery}
            >
              执行
            </Button>
          </Tooltip>
          {queryLoading && runningQueryId && (
            <Button
              type="danger"
              theme="solid"
              icon={<Ban size={14} />}
              onClick={() => void cancelRunning()}
              loading={cancelling}
            >
              取消
            </Button>
          )}
          <Dropdown
            trigger="click"
            render={
              <Dropdown.Menu>
                <Dropdown.Item onClick={() => void runExplain(false)}>EXPLAIN（估算计划）</Dropdown.Item>
                <Dropdown.Item onClick={() => void runExplain(true)}>EXPLAIN ANALYZE（实际执行）</Dropdown.Item>
              </Dropdown.Menu>
            }
          >
            <Button icon={<Eye size={14} />} disabled={!canQuery}>
              查询计划 <ChevronDown size={12} style={{ verticalAlign: -1, marginLeft: 2 }} />
            </Button>
          </Dropdown>
          <Tooltip content="格式化 SQL（Ctrl+Shift+F）">
            <Button icon={<Sparkles size={14} />} onClick={formatCurrentSql}>
              格式化
            </Button>
          </Tooltip>
          <Tooltip content={exportTooltip}>
            <span style={{ display: 'inline-block' }}>
              <Dropdown
                trigger="click"
                render={
                  <Dropdown.Menu>
                    <Dropdown.Title>
                      <div style={{ fontSize: 12, lineHeight: 1.6, maxWidth: 320, whiteSpace: 'normal' }}>
                        <div style={{ fontWeight: 600 }}>{resultScope?.exportScopeLabel ?? '导出范围：全部结果'}</div>
                        {resultScope && (
                          <>
                            <div>{resultScope.currentPageLabel}</div>
                            <div>{resultScope.allResultsLabel}</div>
                            <div>{resultScope.truncatedLabel}</div>
                          </>
                        )}
                        <div style={{ color: 'var(--semi-color-text-3)' }}>
                          {resultScope?.exportScopeNote ?? '基于上次成功执行的 SQL 重新执行，导出全部结果'}
                        </div>
                      </div>
                    </Dropdown.Title>
                    <Dropdown.Divider />
                    <Dropdown.Item
                      icon={<Download size={14} />}
                      onClick={() => void downloadStream('csv', `query_${Date.now()}.csv`)}
                    >
                      导出全部结果 CSV
                    </Dropdown.Item>
                    <Dropdown.Item
                      icon={<Download size={14} />}
                      onClick={() => void downloadStream('json', `query_${Date.now()}.json`)}
                    >
                      导出全部结果 JSON
                    </Dropdown.Item>
                  </Dropdown.Menu>
                }
              >
                <Button
                  icon={<Download size={14} />}
                  disabled={exportDisabled}
                  loading={exportCsvLoading || exportJsonLoading}
                >
                  导出全部结果 <ChevronDown size={12} style={{ verticalAlign: -1, marginLeft: 2 }} />
                </Button>
              </Dropdown>
            </span>
          </Tooltip>
          <Button icon={<BookmarkPlus size={14} />} onClick={saveFavoriteModal.openCreate} disabled={!canQuery}>
            收藏
          </Button>
          <Button icon={<Bookmark size={14} />} onClick={openFavorites}>
            收藏夹{favorites.length > 0 ? ` (${favorites.length})` : ''}
          </Button>
          <Text type="tertiary" size="small">
            Ctrl+Enter 执行 · Ctrl+Shift+F 格式化 · SELECT 自动服务端分页
          </Text>
        </Space>

        {error && (
          <Text type="danger" style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>
            {error}
          </Text>
        )}

        {result && (
          <div style={{ width: '100%', marginTop: 8 }}>
            {result.truncated && (
              <Banner
                type="warning"
                fullMode={false}
                closeIcon={null}
                description={`结果已截断：当前仅显示前 ${result.rows.length.toLocaleString()} 行（共 ${result.rowCount.toLocaleString()} 行），请在 SQL 中加 LIMIT 或缩窄筛选条件以查看完整数据；导出全部结果会重新执行 SQL。`}
                style={{ marginBottom: 8 }}
              />
            )}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Space wrap>
                {resultScope && (
                  <>
                    <Tag color="blue">{resultScope.currentPageLabel}</Tag>
                    <Tag color="blue">{resultScope.allResultsLabel}</Tag>
                  </>
                )}
                <Tag color="grey">{result.durationMs}ms</Tag>
                {result.paginated && <Tag color="green">服务端分页</Tag>}
                {resultScope && <Tag color={result.truncated ? 'orange' : 'green'}>{resultScope.truncatedLabel}</Tag>}
              </Space>
              {result.rows.length > 0 && (
                <Space>
                  <Button
                    size="small"
                    icon={<BarChart3 size={14} />}
                    type={showChart ? 'primary' : 'tertiary'}
                    onClick={() => setShowChart((v) => !v)}
                  >
                    图表
                  </Button>
                  <Dropdown
                    trigger="click"
                    position="bottomRight"
                    render={
                      <Dropdown.Menu>
                        <Dropdown.Item icon={<Copy size={14} />} onClick={() => void copyResultAs('json')}>
                          复制为 JSON
                        </Dropdown.Item>
                        <Dropdown.Item icon={<Copy size={14} />} onClick={() => void copyResultAs('markdown')}>
                          复制为 Markdown 表格
                        </Dropdown.Item>
                      </Dropdown.Menu>
                    }
                  >
                    <Button size="small" icon={<Copy size={14} />}>
                      复制
                    </Button>
                  </Dropdown>
                </Space>
              )}
            </div>
            {showChart && result.rows.length > 0 && (
              <div
                style={{
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  padding: 12,
                  marginBottom: 8,
                }}
              >
                <ResultChart columns={result.columns} rows={result.rows} />
              </div>
            )}
            {result.rows.length === 0 ? (
              <Empty title="无结果" />
            ) : (
              <>
                {result.paginated && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <Pagination
                      currentPage={result.page ?? 1}
                      pageSize={result.pageSize ?? PAGE_SIZE}
                      total={result.total ?? 0}
                      disabled={queryLoading}
                      onPageChange={(next) => void loadPage(next)}
                      {...COMPACT_PAGINATION_PROPS}
                    />
                  </div>
                )}
                <div style={{ height: 'min(560px, 62vh)' }}>
                  <DataGrid
                    ref={resultGridRef}
                    columns={resultGridColumns}
                    rows={result.rows}
                    totalRows={result.paginated ? (result.total ?? result.rowCount) : result.rowCount}
                    onOpenDetail={openResultDetail}
                    onRowDoubleClick={(rowIndex, columnName) => setResultDetail({ rowIndex, columnName })}
                    emptyText="无结果"
                  />
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* EXPLAIN 结果 */}
      <AppModal
        title="查询计划 (EXPLAIN)"
        visible={explainOpen}
        onCancel={() => setExplainOpen(false)}
        footer={null}
        width={860}
      >
        {explainLoading ? (
          <div style={{ textAlign: 'center', padding: 48 }}>
            <Spin />
          </div>
        ) : (
          <ExplainView plan={explainData} analyzed={explainAnalyzed} durationMs={explainDuration} />
        )}
      </AppModal>

      <SqlFavoriteList
        open={favOpen}
        loading={favLoading}
        favorites={favorites}
        onClose={() => setFavOpen(false)}
        onCreate={saveFavoriteModal.openCreate}
        onLoad={loadFavoriteToEditor}
        onEdit={saveFavoriteModal.openEdit}
        onDelete={handleDeleteFavorite}
      />

      {/* 保存 / 编辑收藏 */}
      <EditFormModal
        modal={saveFavoriteModal}
        title={saveFavoriteModal.isEdit ? '编辑收藏' : '收藏 SQL'}
        okText="保存"
        cancelText="取消"
        width={480}
      >
        <Form.Input
          field="name"
          label="名称"
          rules={[{ required: true, message: '请输入名称' }]}
          placeholder="为这条 SQL 起个名字"
          style={{ width: '100%' }}
        />
        <Form.TextArea
          field="description"
          label="备注"
          placeholder="可选，描述这条 SQL 的用途"
          style={{ width: '100%' }}
        />
        <Form.Input
          field="tags"
          label="标签"
          placeholder="多个标签用逗号分隔，如：报表, 监控"
          style={{ width: '100%' }}
        />
        {!saveFavoriteModal.isEdit && (
          <Typography.Text
            type="tertiary"
            size="small"
            style={{ display: 'block', marginLeft: SAVE_FAVORITE_LABEL_WIDTH }}
          >
            将收藏当前编辑器中的 SQL 内容
          </Typography.Text>
        )}
      </EditFormModal>

      <CellDetailDrawer
        visible={resultDetail !== null}
        onClose={() => setResultDetail(null)}
        columns={resultGridColumns}
        row={resultDetail !== null ? (result?.rows[resultDetail.rowIndex] ?? null) : null}
        rowNumber={resultDetail !== null ? resultDetail.rowIndex + 1 : null}
        columnName={resultDetail?.columnName ?? null}
      />
    </div>
  );
});

SqlConsole.displayName = 'SqlConsole';
