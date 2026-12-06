import { lazy, memo, Suspense, useCallback, type ReactNode } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { Spin, Tooltip } from '@douyinfe/semi-ui';
import { PanelRight, PanelBottom, X } from 'lucide-react';
import TerminalTab from './TerminalTab';
import { collectLeaves, type PaneLeaf, type PaneNode, type SplitDirection } from './paneTree';
import './terminal-split.css';

const EditorTab = lazy(() => import('./EditorTab'));

const editorFallback = (
  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
    <Spin />
  </div>
);

interface PaneTreeViewProps {
  /** 所属 tab 的标识，透传给稳定回调以避免每 tab 构造闭包 */
  readonly tabId: string;
  /** 当前 tab 的分屏树根 */
  readonly root: PaneNode;
  /** 所属 tab 是否处于激活态（用于 TerminalTab/EditorTab 的 active） */
  readonly sessionActive: boolean;
  /** 当前聚焦的叶子 id */
  readonly activePaneId: string;
  readonly onFocusPane: (tabId: string, paneId: string) => void;
  readonly onSplitPane: (tabId: string, paneId: string, direction: SplitDirection) => void;
  readonly onClosePane: (tabId: string, paneId: string) => void;
  readonly onDirtyChange: (paneId: string, dirty: boolean) => void;
  readonly onTitleChange?: (tabId: string, paneId: string, newTitle: string) => void;
  /** 服务端为某面板分配会话标识时回调，用于持久化进布局 */
  readonly onServerSessionId?: (tabId: string, paneId: string, serverSessionId: string) => void;
  readonly onOpenTerminalAt?: (cwd: string) => void;
}

interface PaneLeafViewProps {
  readonly tabId: string;
  readonly leaf: PaneLeaf;
  readonly sessionActive: boolean;
  readonly focused: boolean;
  readonly showFocus: boolean;
  readonly closeable: boolean;
  readonly onFocusPane: (tabId: string, paneId: string) => void;
  readonly onSplitPane: (tabId: string, paneId: string, direction: SplitDirection) => void;
  readonly onClosePane: (tabId: string, paneId: string) => void;
  readonly onDirtyChange: (paneId: string, dirty: boolean) => void;
  readonly onTitleChange?: (tabId: string, paneId: string, newTitle: string) => void;
  readonly onServerSessionId?: (tabId: string, paneId: string, serverSessionId: string) => void;
  readonly onOpenTerminalAt?: (cwd: string) => void;
}

const PaneLeafView = memo(function PaneLeafView({
  tabId,
  leaf,
  sessionActive,
  focused,
  showFocus,
  closeable,
  onFocusPane,
  onSplitPane,
  onClosePane,
  onDirtyChange,
  onTitleChange,
  onServerSessionId,
  onOpenTerminalAt,
}: PaneLeafViewProps) {
  const handleFocus = useCallback(() => onFocusPane(tabId, leaf.id), [onFocusPane, tabId, leaf.id]);
  const handleSplitH = useCallback(() => onSplitPane(tabId, leaf.id, 'horizontal'), [onSplitPane, tabId, leaf.id]);
  const handleSplitV = useCallback(() => onSplitPane(tabId, leaf.id, 'vertical'), [onSplitPane, tabId, leaf.id]);
  const handleClose = useCallback(() => onClosePane(tabId, leaf.id), [onClosePane, tabId, leaf.id]);
  const handleDirty = useCallback((d: boolean) => onDirtyChange(leaf.id, d), [onDirtyChange, leaf.id]);
  const handleTitle = useCallback(
    (title: string) => onTitleChange?.(tabId, leaf.id, title),
    [onTitleChange, tabId, leaf.id],
  );
  const handleServerSid = useCallback(
    (sid: string) => onServerSessionId?.(tabId, leaf.id, sid),
    [onServerSessionId, tabId, leaf.id],
  );

  return (
    <div
      className="terminal-pane"
      data-kind={leaf.kind}
      data-closeable={closeable ? 'true' : 'false'}
      data-focused={showFocus && focused ? 'true' : 'false'}
      onMouseDownCapture={handleFocus}
    >
      <div className="terminal-pane__toolbar">
        <Tooltip content="向右拆分">
          <button
            type="button"
            className="terminal-pane__btn"
            aria-label="向右拆分"
            onClick={handleSplitH}
          >
            <PanelRight size={13} />
          </button>
        </Tooltip>
        <Tooltip content="向下拆分">
          <button
            type="button"
            className="terminal-pane__btn"
            aria-label="向下拆分"
            onClick={handleSplitV}
          >
            <PanelBottom size={13} />
          </button>
        </Tooltip>
        {closeable && (
          <Tooltip content="关闭面板">
            <button
              type="button"
              className="terminal-pane__btn"
              aria-label="关闭面板"
              onClick={handleClose}
            >
              <X size={13} />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="terminal-pane__body">
        {leaf.kind === 'terminal' ? (
          <TerminalTab
            sessionId={leaf.stableSessionId}
            active={sessionActive}
            focused={focused}
            shell={leaf.shell ?? ''}
            label={leaf.title}
            cwd={leaf.cwd}
            serverSessionId={leaf.serverSessionId}
            onServerSessionId={onServerSessionId ? handleServerSid : undefined}
            onTitleChange={onTitleChange ? handleTitle : undefined}
            onOpenTerminalAt={onOpenTerminalAt}
          />
        ) : (
          <Suspense fallback={editorFallback}>
            <EditorTab
              filePath={leaf.filePath ?? ''}
              active={sessionActive}
              onDirtyChange={handleDirty}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
});

function PaneTreeView({
  tabId,
  root,
  sessionActive,
  activePaneId,
  onFocusPane,
  onSplitPane,
  onClosePane,
  onDirtyChange,
  onTitleChange,
  onServerSessionId,
  onOpenTerminalAt,
}: PaneTreeViewProps) {
  const leafCount = collectLeaves(root).length;
  const showFocus = leafCount > 1;
  const closeable = leafCount > 1;

  const renderLeaf = (leaf: PaneLeaf): ReactNode => (
    <PaneLeafView
      tabId={tabId}
      leaf={leaf}
      sessionActive={sessionActive}
      focused={leaf.id === activePaneId}
      showFocus={showFocus}
      closeable={closeable}
      onFocusPane={onFocusPane}
      onSplitPane={onSplitPane}
      onClosePane={onClosePane}
      onDirtyChange={onDirtyChange}
      onTitleChange={onTitleChange}
      onServerSessionId={onServerSessionId}
      onOpenTerminalAt={onOpenTerminalAt}
    />
  );

  const renderNode = (node: PaneNode): ReactNode => {
    if (node.type === 'leaf') return renderLeaf(node);
    return (
      <Group orientation={node.direction} className="terminal-panel-group">
        {node.children.flatMap((child, i) => {
          const panel = (
            // minSize 用字符串表示百分比（v4 起数字表示像素）
            <Panel key={child.id} id={child.id} minSize="8" className="terminal-panel">
              {renderNode(child)}
            </Panel>
          );
          if (i === 0) return [panel];
          const handle = (
            <Separator
              key={`handle-${child.id}`}
              className={`terminal-resize-handle terminal-resize-handle--${node.direction}`}
            />
          );
          return [handle, panel];
        })}
      </Group>
    );
  };

  return (
    <div className="terminal-pane-tree">
      {root.type === 'leaf' ? (
        // 单面板：始终包裹在 Group+Panel 中，保证分屏关闭后 Panel key 不变，
        // TerminalTab 不重建， WebSocket 不断线。
        <Group orientation="horizontal" className="terminal-panel-group">
          <Panel key={root.id} id={root.id} minSize="8" className="terminal-panel">
            {renderLeaf(root)}
          </Panel>
        </Group>
      ) : (
        renderNode(root)
      )}
    </div>
  );
}

export default memo(PaneTreeView);
