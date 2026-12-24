import PageLoading from '@/components/PageLoading';
import { lazy, Suspense, useState, useCallback, useEffect, useRef } from 'react';
import { optionalStringField, usePageSearch } from '@/lib/page-search';
import { Button, Typography, Space, Dropdown, Tooltip } from '@douyinfe/semi-ui';
import { Plus, TerminalSquare, ChevronDown, ChevronLeft, ChevronRight, X, Settings, Server } from 'lucide-react';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import PaneTreeView from './PaneTreeView';
import type { SshProfile } from './SshProfilesManager';
import { useTerminalPreferences } from './useTerminalPreferences';

const FileExplorer = lazy(() => import('./FileExplorer'));
const TerminalSettings = lazy(() => import('./TerminalSettings'));
const SshProfilesManager = lazy(() => import('./SshProfilesManager'));
const SftpExplorer = lazy(() => import('./SftpExplorer'));
const DockerExplorer = lazy(() => import('./DockerExplorer'));

const panelFallback = (
  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
    <PageLoading inline />
  </div>
);
import { usePreferences } from '@/hooks/usePreferences';
import { useEventCallback } from '@/hooks/useEventCallback';
import { useSideTabsTransition } from '@/layouts/admin/useSideTabsTransition';
import { terminalFileContract, type TerminalShellInfo } from '@zenith/shared/ops';
import { api } from '@/lib/contract-query';
import { TOKEN_KEY } from '@zenith/shared/core';
import { getShellIcon } from '@/utils/fileIcons';
import { TabBar } from '@/components/tabs/TabBar';
import { TabContextMenu, type TabContextMenuState } from '@/components/tabs/TabContextMenu';
import { closeTabs, reorderTabList, type CloseTabsResult, type TabCloseAction } from '@/utils/tab-list';
import { terminalSessionStore } from './terminalSessionStore';
import { useOpsHosts } from '@/hooks/queries/ops-hosts';
import { usePermission } from '@/hooks/usePermission';
import {
  closePane,
  collectLeaves,
  collectAllIds,
  createLeaf,
  ensurePaneCounterFloor,
  findLeaf,
  firstLeaf,
  splitPane,
  updateLeafTitle,
  updateLeafServerSessionId,
  type PaneLeaf,
  type PaneNode,
  type SplitDirection,
} from './paneTree';
import { confirmDanger } from '@/utils/confirm';
import { TerminalPanelButton, TerminalTabIcon, type TerminalPanelKey } from './TerminalTabChrome';

const IS_DEMO = import.meta.env.VITE_DEMO_MODE === 'true';

/** 侧栏（文件 / SSH / SFTP / Docker）统一宽度，避免切换面板时终端区宽度跳变 */
const SIDE_PANEL_WIDTH = 260;

interface Session {
  id: string;
  root: PaneNode;
  activePaneId: string;
}

let tabCounter = 0;
function nextTabId(): string {
  tabCounter += 1;
  return `tab-${tabCounter}`;
}

// ─── 刷新恢复：将 Tab/分屏布局持久化到 localStorage ──────────────────────────────

// 键名带版本：v1 布局里的 stableSessionId 是会跨用户撞号的 pane-N 计数器，
// 必须整体作废而不是继续恢复。
const LAYOUT_STORAGE_KEY = 'zenith_terminal_layout_v2';

interface PersistedLayout {
  sessions: Session[];
  activeId: string;
}

/** 按当前登录用户隔离布局存储，避免共享浏览器时跨用户串台 */
function layoutStorageKey(): string {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) {
      const payload = JSON.parse(atob(token.split('.')[1])) as { userId?: number };
      if (payload?.userId) return `${LAYOUT_STORAGE_KEY}:${payload.userId}`;
    }
  } catch {
    /* ignore */
  }
  return LAYOUT_STORAGE_KEY;
}

function maxNumericSuffix(ids: string[]): number {
  let max = 0;
  for (const id of ids) {
    const m = /-(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** 读取并校验持久化布局；同时把 id 计数器抬高到已恢复 id 之上，防止新建节点 id 冲突 */
function loadPersistedLayout(): PersistedLayout | null {
  if (IS_DEMO) return null;
  try {
    const raw = localStorage.getItem(layoutStorageKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedLayout;
    if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0) return null;
    // 简单结构校验
    for (const s of parsed.sessions) {
      if (!s || typeof s.id !== 'string' || !s.root) return null;
    }
    const tabIds = parsed.sessions.map((s) => s.id);
    const paneIds = parsed.sessions.flatMap((s) => collectAllIds(s.root));
    tabCounter = Math.max(tabCounter, maxNumericSuffix(tabIds));
    ensurePaneCounterFloor(maxNumericSuffix(paneIds));
    return parsed;
  } catch {
    return null;
  }
}

/** 取 tab 当前聚焦的叶子（兜底取第一个叶子） */
function activeLeafOf(session: Session): PaneLeaf {
  return findLeaf(session.root, session.activePaneId) ?? firstLeaf(session.root);
}

function DemoNotice() {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        gap: 12,
        color: 'var(--semi-color-text-2)',
      }}
    >
      <TerminalSquare size={48} strokeWidth={1.2} style={{ opacity: 0.4 }} />
      <Typography.Title heading={5} style={{ margin: 0 }}>
        Web 终端
      </Typography.Title>
      <Typography.Text type="tertiary">演示模式下终端功能不可用</Typography.Text>
    </div>
  );
}

const terminalPageSearch = {
  open: optionalStringField(),
  cwd: optionalStringField(),
  title: optionalStringField(),
};

export default function TerminalPage() {
  const { terminal, setTerminalPref, canEditTerminalPreferences } = useTerminalPreferences();
  const { preferences, canEditPreference } = usePreferences();
  const terminalSidebarRef = useRef<HTMLDivElement>(null);
  const terminalContentRef = useRef<HTMLDivElement>(null);
  const { hasPermission } = usePermission();
  const canUseRemoteHosts = hasPermission('system:host:use');
  const opsHostsQuery = useOpsHosts(canUseRemoteHosts);
  const opsHosts = (opsHostsQuery.data ?? []).filter((host) => host.enabled);
  const tabPosition = terminal.tabPosition ?? 'top';
  const tabCollapsed = terminal.tabCollapsed ?? false;
  useSideTabsTransition(
    terminalSidebarRef,
    terminalContentRef,
    tabPosition,
    tabCollapsed,
    false,
    Boolean(preferences.reduceMotion),
  );
  // 刷新恢复：首次渲染时从 localStorage 还原布局（并抬高 id 计数器）
  const restoredRef = useRef<PersistedLayout | null>(null);
  const [restoreDone] = useState(() => {
    restoredRef.current = loadPersistedLayout();
    return true;
  });
  void restoreDone;
  const [sessions, setSessions] = useState<Session[]>(() => restoredRef.current?.sessions ?? []);
  const [activeId, setActiveId] = useState<string>(() => {
    const r = restoredRef.current;
    if (!r) return '';
    return r.sessions.some((s) => s.id === r.activeId) ? r.activeId : (r.sessions[0]?.id ?? '');
  });
  const [showExplorer, setShowExplorer] = useState(false);
  const [showSshProfiles, setShowSshProfiles] = useState(false);
  const [showDocker, setShowDocker] = useState(false);
  const [showSftp, setShowSftp] = useState(false);
  const [sftpProfile, setSftpProfile] = useState<SshProfile | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const openSettings = useCallback(() => {
    setSettingsLoaded(true);
    setShowSettings(true);
  }, []);
  const [shells, setShells] = useState<TerminalShellInfo[]>([]);
  const [serverDefaultShell, setServerDefaultShell] = useState('');
  const [dirtyIds, setDirtyIds] = useState<Set<string>>(() => new Set());
  const [ctxMenu, setCtxMenu] = useState<TabContextMenuState<string> | null>(null);

  // 拉取当前平台可用 shell 列表
  useEffect(() => {
    if (IS_DEMO) return;
    void api(terminalFileContract.shells, { silent: true })
      .then((res) => {
        setShells(res.shells);
        setServerDefaultShell(res.defaultShell);
      })
      .catch(() => undefined);
  }, []);

  const defaultShellId =
    terminal.defaultShell && shells.some((s) => s.id === terminal.defaultShell)
      ? terminal.defaultShell
      : serverDefaultShell;

  const addTerminal = useCallback(
    (shellId?: string, cwd?: string) => {
      const id = shellId && shells.some((s) => s.id === shellId) ? shellId : defaultShellId;
      if (!id) return;
      const baseLabel = shells.find((s) => s.id === id)?.label ?? id;
      const title = cwd ? `${baseLabel}: ${cwd.split(/[\\/]/).findLast(Boolean) ?? cwd}` : baseLabel;
      const leaf = createLeaf({ kind: 'terminal', shell: id, cwd, title });
      const tabId = nextTabId();
      setSessions((prev) => [...prev, { id: tabId, root: leaf, activePaneId: leaf.id }]);
      setActiveId(tabId);
    },
    [shells, defaultShellId],
  );

  // 深链:其他运维页跳转打开指定终端。
  // ?open=docker-exec:<id>:sh / ssh:<profileId> 立即打开;
  // 普通 shell 或仅 ?cwd= 需等 shells 白名单就绪。消费后清空参数避免刷新重复开。
  const pageSearch = usePageSearch(terminalPageSearch);
  const openParam = pageSearch.values.open;
  const cwdParam = pageSearch.values.cwd;
  const titleParam = pageSearch.values.title;
  const clearSearch = pageSearch.clear;
  const deepLinkDoneRef = useRef(false);

  // shell 就绪后自动创建首个终端；关闭到空时也自动补一个。
  // 深链待消费时先不补默认终端，否则一次进入会同时打开默认标签和目标标签。
  useEffect(() => {
    if (IS_DEMO || shells.length === 0 || sessions.length > 0) return;
    if (!deepLinkDoneRef.current && (openParam || cwdParam)) return;
    addTerminal();
  }, [shells.length, sessions.length, openParam, cwdParam, addTerminal]);
  useEffect(() => {
    if (IS_DEMO || deepLinkDoneRef.current) return;
    if (!openParam && !cwdParam) return;
    if (
      openParam &&
      (openParam.startsWith('docker-exec:') || openParam.startsWith('ssh:') || openParam.startsWith('host:'))
    ) {
      const title = titleParam ?? openParam;
      const leaf = createLeaf({ kind: 'terminal', shell: openParam, cwd: cwdParam, title });
      const tabId = nextTabId();
      setSessions((prev) => [...prev, { id: tabId, root: leaf, activePaneId: leaf.id }]);
      setActiveId(tabId);
    } else {
      if (shells.length === 0) return;
      addTerminal(openParam ?? undefined, cwdParam);
    }
    deepLinkDoneRef.current = true;
    clearSearch({ replace: true });
  }, [openParam, cwdParam, titleParam, clearSearch, shells.length, addTerminal]);

  // 持久化 Tab/分屏布局，刷新后可恢复（终端面板由 stableSessionId 重连存活的 PTY）
  useEffect(() => {
    if (IS_DEMO) return;
    try {
      if (sessions.length === 0) {
        localStorage.removeItem(layoutStorageKey());
      } else {
        localStorage.setItem(layoutStorageKey(), JSON.stringify({ sessions, activeId }));
      }
    } catch {
      /* 配额不足等忽略 */
    }
  }, [sessions, activeId]);

  const openEditor = useCallback((filePath: string) => {
    setSessions((prev) => {
      // 去重：若任意 tab 的某个面板已打开该文件，则聚焦之
      for (const s of prev) {
        const leaf = collectLeaves(s.root).find((l) => l.kind === 'editor' && l.filePath === filePath);
        if (leaf) {
          setActiveId(s.id);
          return prev.map((x) => (x.id === s.id ? { ...x, activePaneId: leaf.id } : x));
        }
      }
      const name = filePath.split(/[\\/]/).pop() ?? filePath;
      const leaf = createLeaf({ kind: 'editor', filePath, title: name });
      const tabId = nextTabId();
      setActiveId(tabId);
      return [...prev, { id: tabId, root: leaf, activePaneId: leaf.id }];
    });
  }, []);

  const openTerminalAt = useCallback((path: string) => addTerminal(undefined, path), [addTerminal]);

  const setDirty = useCallback((id: string, dirty: boolean) => {
    setDirtyIds((prev) => {
      const next = new Set(prev);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const confirmClosingDirtyEditors = (leaves: PaneLeaf[], onConfirm: () => void) => {
    const dirtyEditors = leaves.filter((l) => l.kind === 'editor' && dirtyIds.has(l.id));
    if (dirtyEditors.length === 0) {
      onConfirm();
      return;
    }

    const fileNames = dirtyEditors.map((l) => l.filePath ?? l.title);
    const preview = fileNames.slice(0, 3).join('、');
    const content =
      dirtyEditors.length === 1
        ? `文件「${preview}」有未保存修改，关闭后未保存内容将丢失。`
        : `以下 ${dirtyEditors.length} 个文件有未保存修改：${preview}${dirtyEditors.length > 3 ? ' 等' : ''}。关闭后未保存内容将丢失。`;

    confirmDanger({
      title: '关闭未保存文件？',
      content,
      okText: '仍然关闭',
      cancelText: '取消',
      onOk: onConfirm,
    });
  };

  const markSessionsForDestruction = (targetSessions: readonly Session[]) => {
    targetSessions.forEach((target) => {
      collectLeaves(target.root).forEach((leaf) => {
        if (leaf.kind === 'terminal') terminalSessionStore.markForDestruction(leaf.stableSessionId);
      });
    });
  };

  const applyCloseResult = (result: CloseTabsResult<Session, string>) => {
    if (result.removed.length === 0) return;
    const removedLeafIds = new Set(
      result.removed.flatMap((target) => collectLeaves(target.root).map((leaf) => leaf.id)),
    );
    markSessionsForDestruction(result.removed);
    if (removedLeafIds.size > 0) {
      setDirtyIds((prev) => {
        const next = new Set(prev);
        removedLeafIds.forEach((leafId) => next.delete(leafId));
        return next;
      });
    }
    setSessions(result.tabs);
    setActiveId(result.activeKey ?? '');
  };

  const removeSessionNow = (id: string) => {
    applyCloseResult(
      closeTabs(
        sessions,
        activeId,
        { scope: 'one', key: id },
        {
          keyOf: (session) => session.id,
        },
      ),
    );
  };

  const removeSession = (id: string) => {
    const target = sessions.find((s) => s.id === id);
    if (!target) {
      removeSessionNow(id);
      return;
    }
    confirmClosingDirtyEditors(collectLeaves(target.root), () => removeSessionNow(id));
  };

  const handleFocusPane = useCallback((tabId: string, paneId: string) => {
    setSessions((prev) => {
      const target = prev.find((s) => s.id === tabId);
      if (!target || target.activePaneId === paneId) return prev;
      return prev.map((s) => (s.id === tabId ? { ...s, activePaneId: paneId } : s));
    });
  }, []);

  const handleTitleChange = useCallback((tabId: string, paneId: string, newTitle: string) => {
    setSessions((prev) => {
      let changed = false;
      const next = prev.map((s) => {
        if (s.id !== tabId) return s;
        const leaf = findLeaf(s.root, paneId);
        if (!leaf || leaf.title === newTitle) return s;
        changed = true;
        return { ...s, root: updateLeafTitle(s.root, paneId, newTitle) };
      });
      return changed ? next : prev;
    });
  }, []);

  /** 记录服务端分配的会话标识，随布局持久化，刷新后可重连到存活进程 */
  const handleServerSessionId = useCallback((tabId: string, paneId: string, serverSessionId: string) => {
    setSessions((prev) => {
      // 标识未变化时返回原 state,React bail out——阻断「补发回调 → setState → 重渲染」循环
      let changed = false;
      const next = prev.map((s) => {
        if (s.id !== tabId) return s;
        const root = updateLeafServerSessionId(s.root, paneId, serverSessionId);
        if (root === s.root) return s;
        changed = true;
        return { ...s, root };
      });
      return changed ? next : prev;
    });
  }, []);

  const handleSshConnect = (profile: SshProfile) => {
    const shellId = `ssh:${profile.id}`;
    const title = `SSH: ${profile.name}`;
    const leaf = createLeaf({ kind: 'terminal', shell: shellId, title });
    const tabId = nextTabId();
    setSessions((prev) => [...prev, { id: tabId, root: leaf, activePaneId: leaf.id }]);
    setActiveId(tabId);
    setShowSshProfiles(false);
  };

  /** 打开远程 SFTP 文件面板（替换左侧其他面板） */
  const openSftp = (profile: SshProfile) => {
    setSftpProfile(profile);
    setShowSftp(true);
    setShowExplorer(false);
    setShowDocker(false);
    setShowSshProfiles(false);
  };

  const handleDockerAttach = (shellId: string, title: string) => {
    const leaf = createLeaf({ kind: 'terminal', shell: shellId, title });
    const tabId = nextTabId();
    setSessions((prev) => [...prev, { id: tabId, root: leaf, activePaneId: leaf.id }]);
    setActiveId(tabId);
  };

  const handleHostConnect = (hostId: number, title: string) => {
    const leaf = createLeaf({ kind: 'terminal', shell: `host:${hostId}`, title: `主机: ${title}` });
    const tabId = nextTabId();
    setSessions((prev) => [...prev, { id: tabId, root: leaf, activePaneId: leaf.id }]);
    setActiveId(tabId);
  };

  const handleSplitPane = useCallback((tabId: string, paneId: string, direction: SplitDirection) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== tabId) return s;
        const target = findLeaf(s.root, paneId);
        if (!target) return s;
        const newLeaf =
          target.kind === 'terminal'
            ? createLeaf({ kind: 'terminal', shell: target.shell, cwd: target.cwd, title: target.title })
            : createLeaf({ kind: 'editor', filePath: target.filePath, title: target.title });
        return { ...s, root: splitPane(s.root, paneId, direction, newLeaf), activePaneId: newLeaf.id };
      }),
    );
  }, []);

  const handleClosePaneNow = (tabId: string, paneId: string) => {
    const target = sessions.find((s) => s.id === tabId);
    if (!target) return;
    // 明确关闭前，先标记该面板的 session 待销毁
    const closedLeaf = findLeaf(target.root, paneId);
    if (closedLeaf?.kind === 'terminal') {
      terminalSessionStore.markForDestruction(closedLeaf.stableSessionId);
    }
    const result = closePane(target.root, paneId);
    setDirtyIds((prev) => {
      const n = new Set(prev);
      n.delete(paneId);
      // 若折叠导致叶子 id 被重命名，同步更新脏标记集合
      if (result.renamedPaneId && n.has(result.renamedPaneId.from)) {
        n.delete(result.renamedPaneId.from);
        n.add(result.renamedPaneId.to);
      }
      return n;
    });
    if (result.root === null) {
      removeSessionNow(tabId);
      return;
    }
    const nextRoot = result.root;
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== tabId) return s;
        let newActivePaneId = s.activePaneId;
        if (s.activePaneId === paneId) {
          // 关闭了当前激活面板 → 移至邻近面板
          newActivePaneId = result.nextActiveId ?? s.activePaneId;
        } else if (result.renamedPaneId?.from === s.activePaneId) {
          // 当前激活面板的 id 被重命名 → 更新为新 id
          newActivePaneId = result.renamedPaneId.to;
        }
        return { ...s, root: nextRoot, activePaneId: newActivePaneId };
      }),
    );
  };

  const handleClosePane = useEventCallback((tabId: string, paneId: string) => {
    const target = sessions.find((s) => s.id === tabId);
    if (!target) return;
    const closedLeaf = findLeaf(target.root, paneId);
    confirmClosingDirtyEditors(closedLeaf ? [closedLeaf] : [], () => handleClosePaneNow(tabId, paneId));
  });

  const reorderSessions = useCallback((fromId: string, toId: string) => {
    setSessions((prev) => reorderTabList(prev, fromId, toId, { keyOf: (session) => session.id }));
  }, []);

  const closeOthersNow = (id: string) => {
    applyCloseResult(
      closeTabs(
        sessions,
        activeId,
        { scope: 'others', key: id },
        {
          keyOf: (session) => session.id,
        },
      ),
    );
  };

  const closeOthers = (id: string) => {
    const closingLeaves = sessions.filter((s) => s.id !== id).flatMap((s) => collectLeaves(s.root));
    confirmClosingDirtyEditors(closingLeaves, () => closeOthersNow(id));
  };

  const closeRightNow = (id: string) => {
    applyCloseResult(
      closeTabs(
        sessions,
        activeId,
        { scope: 'right', key: id },
        {
          keyOf: (session) => session.id,
        },
      ),
    );
  };

  const closeRight = (id: string) => {
    const idx = sessions.findIndex((s) => s.id === id);
    const closingLeaves = idx >= 0 ? sessions.slice(idx + 1).flatMap((s) => collectLeaves(s.root)) : [];
    confirmClosingDirtyEditors(closingLeaves, () => closeRightNow(id));
  };

  const closeLeftNow = (id: string) => {
    applyCloseResult(
      closeTabs(
        sessions,
        activeId,
        { scope: 'left', key: id },
        {
          keyOf: (session) => session.id,
        },
      ),
    );
  };

  const closeLeft = (id: string) => {
    const idx = sessions.findIndex((s) => s.id === id);
    const closingLeaves = idx >= 0 ? sessions.slice(0, idx).flatMap((s) => collectLeaves(s.root)) : [];
    confirmClosingDirtyEditors(closingLeaves, () => closeLeftNow(id));
  };

  const closeAllNow = () => {
    applyCloseResult(
      closeTabs(
        sessions,
        activeId,
        { scope: 'all' },
        {
          keyOf: (session) => session.id,
        },
      ),
    );
  };

  const closeAll = () => {
    const closingLeaves = sessions.flatMap((s) => collectLeaves(s.root));
    confirmClosingDirtyEditors(closingLeaves, closeAllNow);
  };

  const handleTabCloseAction = (action: TabCloseAction, id: string) => {
    switch (action) {
      case 'close':
        removeSession(id);
        break;
      case 'closeOthers':
        closeOthers(id);
        break;
      case 'closeLeft':
        closeLeft(id);
        break;
      case 'closeRight':
        closeRight(id);
        break;
      case 'closeAll':
        closeAll();
        break;
    }
  };

  if (IS_DEMO) return <DemoNotice />;

  const shellMenu = (
    <Dropdown.Menu>
      {shells.length === 0 ? (
        <Dropdown.Item disabled>无可用 Shell</Dropdown.Item>
      ) : (
        shells.map((sh) => (
          <Dropdown.Item
            key={sh.id}
            icon={<FileTypeIcon icon={getShellIcon(sh.id)} size={14} />}
            onClick={() => addTerminal(sh.id)}
          >
            {sh.label}
          </Dropdown.Item>
        ))
      )}
      {opsHosts.length > 0 && (
        <>
          <Dropdown.Divider />
          <Dropdown.Title>运维主机</Dropdown.Title>
          {opsHosts.map((host) => (
            <Dropdown.Item
              key={`host:${host.id}`}
              icon={<Server size={14} />}
              onClick={() => handleHostConnect(host.id, host.name)}
            >
              {host.name} ({host.username}@{host.host})
            </Dropdown.Item>
          ))}
        </>
      )}
    </Dropdown.Menu>
  );

  const activePanel: TerminalPanelKey | null = showExplorer
    ? 'explorer'
    : showSshProfiles
      ? 'ssh'
      : showDocker
        ? 'docker'
        : null;
  const togglePanel = (panel: TerminalPanelKey) => {
    if (panel === 'explorer') setShowExplorer((v) => !v);
    else setShowExplorer(false);
    if (panel === 'ssh') setShowSshProfiles((v) => !v);
    else setShowSshProfiles(false);
    if (panel === 'docker') setShowDocker((v) => !v);
    else setShowDocker(false);
    setShowSftp(false);
  };

  /** 渲染单个 tab 的图标+标题+脏标记 */
  const renderTabInfo = (s: Session) => {
    const leaf = activeLeafOf(s);
    const tabDirty = collectLeaves(s.root).some((l) => dirtyIds.has(l.id));
    return { leaf, tabDirty };
  };

  /** 横向标签栏（top / bottom） */
  const horizontalTabBar = (
    <TabBar
      variant="line"
      ariaLabel="已打开的终端"
      activeKey={activeId}
      items={sessions.map((s) => {
        const { leaf, tabDirty } = renderTabInfo(s);
        return {
          key: s.id,
          label: leaf.title,
          icon: <TerminalTabIcon leaf={leaf} size={13} />,
          dirty: tabDirty,
          dirtyTitle: '有未保存修改',
        };
      })}
      onActivate={setActiveId}
      onClose={removeSession}
      onReorder={reorderSessions}
      onContextMenuAction={handleTabCloseAction}
      style={{
        borderBottom: tabPosition === 'top' ? '1px solid var(--semi-color-border)' : undefined,
        borderTop: tabPosition === 'bottom' ? '1px solid var(--semi-color-border)' : undefined,
      }}
      leading={
        <>
          <TerminalPanelButton
            panel="explorer"
            activePanel={activePanel}
            onToggle={togglePanel}
            style={{ margin: '0 2px 0 4px', flexShrink: 0, alignSelf: 'center' }}
          />
          <TerminalPanelButton
            panel="ssh"
            activePanel={activePanel}
            onToggle={togglePanel}
            style={{ marginRight: 2, flexShrink: 0, alignSelf: 'center' }}
          />
          <TerminalPanelButton
            panel="docker"
            activePanel={activePanel}
            onToggle={togglePanel}
            style={{ marginRight: 4, flexShrink: 0, alignSelf: 'center' }}
          />
        </>
      }
      trailing={
        <Space
          spacing={2}
          style={{ padding: '0 8px', borderLeft: '1px solid var(--semi-color-border)', flexShrink: 0 }}
        >
          <Button
            icon={<Plus size={13} />}
            size="small"
            theme="borderless"
            type="tertiary"
            onClick={() => addTerminal()}
            title="新建终端"
          />
          <Dropdown trigger="click" position="bottomRight" render={shellMenu}>
            <Button
              icon={<ChevronDown size={13} />}
              size="small"
              theme="borderless"
              type="tertiary"
              title="选择 Shell 类型"
            />
          </Dropdown>
          {canEditTerminalPreferences && (
            <Tooltip content="终端设置">
              <Button
                icon={<Settings size={13} />}
                size="small"
                theme="borderless"
                type="tertiary"
                onClick={openSettings}
              />
            </Tooltip>
          )}
        </Space>
      }
    />
  );

  /** 右侧 / 左侧竖向标签栏 */
  const isLeft = tabPosition === 'left';
  const verticalSidebar = (
    <div
      ref={terminalSidebarRef}
      className={`terminal-sidebar ${isLeft ? 'terminal-sidebar--left' : ''} ${tabCollapsed ? 'terminal-sidebar--collapsed' : 'terminal-sidebar--expanded'}`}
    >
      {/* 工具行 */}
      <div className="terminal-sidebar__tools">
        {tabCollapsed ? (
          /* 折叠态：折叠按鈕 */
          canEditPreference('terminal.tabCollapsed') && (
            <Tooltip content="展开标签栏" position={isLeft ? 'right' : 'left'}>
              <Button
                icon={isLeft ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
                size="small"
                theme="borderless"
                type="tertiary"
                onClick={() => setTerminalPref({ tabCollapsed: false })}
              />
            </Tooltip>
          )
        ) : (
          /* 展开态：横排按钮 */
          <>
            <TerminalPanelButton panel="explorer" activePanel={activePanel} onToggle={togglePanel} />
            <TerminalPanelButton panel="ssh" activePanel={activePanel} onToggle={togglePanel} />
            <TerminalPanelButton panel="docker" activePanel={activePanel} onToggle={togglePanel} />
            <div style={{ flex: 1 }} />
            <Button
              icon={<Plus size={13} />}
              size="small"
              theme="borderless"
              type="tertiary"
              onClick={() => addTerminal()}
              title="新建终端"
            />
            <Dropdown trigger="click" position="bottomLeft" render={shellMenu}>
              <Button
                icon={<ChevronDown size={13} />}
                size="small"
                theme="borderless"
                type="tertiary"
                title="选择 Shell 类型"
              />
            </Dropdown>
            {canEditTerminalPreferences && (
              <Tooltip content="终端设置">
                <Button
                  icon={<Settings size={13} />}
                  size="small"
                  theme="borderless"
                  type="tertiary"
                  onClick={openSettings}
                />
              </Tooltip>
            )}
            {canEditPreference('terminal.tabCollapsed') && (
              <Tooltip content="折叠标签栏">
                <Button
                  icon={isLeft ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                  size="small"
                  theme="borderless"
                  type="tertiary"
                  onClick={() => setTerminalPref({ tabCollapsed: true })}
                />
              </Tooltip>
            )}
          </>
        )}
      </div>

      {/* 标签列表 */}
      <div className="terminal-sidebar__list">
        {sessions.map((s) => {
          const isActive = s.id === activeId;
          const { leaf, tabDirty } = renderTabInfo(s);
          const title = `${tabDirty ? '● ' : ''}${leaf.title}`;
          return (
            <Tooltip key={s.id} content={tabCollapsed ? title : undefined} position={isLeft ? 'right' : 'left'}>
              <div
                className={`terminal-sidebar__item ${isActive ? 'terminal-sidebar__item--active' : ''}`}
                role="tab"
                tabIndex={0}
                aria-selected={isActive}
                onClick={() => setActiveId(s.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtxMenu({ key: s.id, x: e.clientX, y: e.clientY });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveId(s.id);
                  }
                }}
              >
                <span className="terminal-sidebar__item__icon">
                  <TerminalTabIcon leaf={leaf} size={14} />
                </span>
                {!tabCollapsed && (
                  <>
                    <span className="terminal-sidebar__item__text">{title}</span>
                    <button
                      className="terminal-sidebar__item__close"
                      aria-label="关闭标签"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeSession(s.id);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </>
                )}
              </div>
            </Tooltip>
          );
        })}
      </div>

      {tabCollapsed && !isLeft && (
        <div
          style={{
            padding: '4px 0',
            borderTop: '1px solid var(--semi-color-border)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 2,
          }}
        >
          <TerminalPanelButton
            panel="explorer"
            activePanel={showExplorer ? 'explorer' : null}
            onToggle={() => setShowExplorer((v) => !v)}
            tooltipPosition="left"
          />
          <Tooltip content="新建终端" position="left">
            <Button
              icon={<Plus size={13} />}
              size="small"
              theme="borderless"
              type="tertiary"
              onClick={() => addTerminal()}
            />
          </Tooltip>
          {canEditTerminalPreferences && (
            <Tooltip content="终端设置" position="left">
              <Button
                icon={<Settings size={13} />}
                size="small"
                theme="borderless"
                type="tertiary"
                onClick={openSettings}
              />
            </Tooltip>
          )}
        </div>
      )}
      {tabCollapsed && isLeft && (
        <div
          style={{
            padding: '4px 0',
            borderTop: '1px solid var(--semi-color-border)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 2,
          }}
        >
          <TerminalPanelButton
            panel="explorer"
            activePanel={showExplorer ? 'explorer' : null}
            onToggle={() => setShowExplorer((v) => !v)}
            tooltipPosition="right"
          />
          <Tooltip content="新建终端" position="right">
            <Button
              icon={<Plus size={13} />}
              size="small"
              theme="borderless"
              type="tertiary"
              onClick={() => addTerminal()}
            />
          </Tooltip>
          {canEditTerminalPreferences && (
            <Tooltip content="终端设置" position="right">
              <Button
                icon={<Settings size={13} />}
                size="small"
                theme="borderless"
                type="tertiary"
                onClick={openSettings}
              />
            </Tooltip>
          )}
        </div>
      )}
    </div>
  );

  /** 内容区：文件浏览器 + SSH 面板 + 终端面板 */
  const contentArea = (
    <div
      ref={terminalContentRef}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: 'flex',
        position: 'relative',
        background: 'var(--color-content-bg)',
      }}
    >
      {showExplorer && (
        <div style={{ width: SIDE_PANEL_WIDTH, flexShrink: 0, borderRight: '1px solid var(--semi-color-border)' }}>
          <Suspense fallback={panelFallback}>
            <FileExplorer active={showExplorer} onOpenFile={openEditor} onOpenTerminalAt={openTerminalAt} />
          </Suspense>
        </div>
      )}
      {showSshProfiles && (
        <div
          style={{
            width: SIDE_PANEL_WIDTH,
            flexShrink: 0,
            borderRight: '1px solid var(--semi-color-border)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <Suspense fallback={panelFallback}>
            <SshProfilesManager onConnect={handleSshConnect} onBrowseSftp={openSftp} />
          </Suspense>
        </div>
      )}
      {showSftp && sftpProfile && (
        <div
          style={{
            width: SIDE_PANEL_WIDTH,
            flexShrink: 0,
            borderRight: '1px solid var(--semi-color-border)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <Suspense fallback={panelFallback}>
            <SftpExplorer key={sftpProfile.id} profile={sftpProfile} onOpenFile={openEditor} />
          </Suspense>
        </div>
      )}
      {showDocker && (
        <div
          style={{
            width: SIDE_PANEL_WIDTH,
            flexShrink: 0,
            borderRight: '1px solid var(--semi-color-border)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <Suspense fallback={panelFallback}>
            <DockerExplorer active={showDocker} onOpenFile={openEditor} onAttachShell={handleDockerAttach} />
          </Suspense>
        </div>
      )}
      <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>
        {sessions.map((s) => {
          const isActive = s.id === activeId;
          return (
            <div
              key={s.id}
              style={{
                position: 'absolute',
                inset: 0,
                visibility: isActive ? 'visible' : 'hidden',
                contentVisibility: isActive ? 'visible' : 'hidden',
                pointerEvents: isActive ? 'auto' : 'none',
                zIndex: isActive ? 1 : 0,
                padding: '8px 4px 4px',
              }}
            >
              <PaneTreeView
                tabId={s.id}
                root={s.root}
                sessionActive={isActive}
                activePaneId={s.activePaneId}
                onFocusPane={handleFocusPane}
                onSplitPane={handleSplitPane}
                onClosePane={handleClosePane}
                onDirtyChange={setDirty}
                onTitleChange={handleTitleChange}
                onServerSessionId={handleServerSessionId}
                onOpenTerminalAt={openTerminalAt}
              />
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: tabPosition === 'right' || tabPosition === 'left' ? 'row' : 'column',
        overflow: 'hidden',
      }}
    >
      {tabPosition === 'top' && horizontalTabBar}

      {tabPosition === 'left' && (
        <>
          {verticalSidebar}
          {contentArea}
        </>
      )}
      {tabPosition === 'right' && (
        <>
          {contentArea}
          {verticalSidebar}
        </>
      )}
      {(tabPosition === 'top' || tabPosition === 'bottom') && contentArea}

      {tabPosition === 'bottom' && horizontalTabBar}

      {settingsLoaded && (
        <Suspense fallback={null}>
          <TerminalSettings visible={showSettings} onClose={() => setShowSettings(false)} shells={shells} />
        </Suspense>
      )}

      <TabContextMenu
        menu={ctxMenu}
        tabs={sessions}
        keyOf={(session) => session.id}
        onAction={handleTabCloseAction}
        onClose={() => setCtxMenu(null)}
      />
    </div>
  );
}
