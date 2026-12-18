import { memo, useDeferredValue, useMemo } from 'react';
import { Spin } from '@douyinfe/semi-ui';
import { TableWorkspacePane, type TableWorkspacePaneProps } from './TableWorkspacePane';
import type { WorkspaceTableTab } from './table-workspace';

interface TableWorkspacePanesProps extends Omit<TableWorkspacePaneProps, 'tab' | 'active' | 'returnToLabel'> {
  tabs: WorkspaceTableTab[];
  paneKey: string | null;
}

export const TableWorkspacePanes = memo(function TableWorkspacePanes({
  tabs,
  paneKey,
  ...paneProps
}: TableWorkspacePanesProps) {
  // 先更新页签选中态，再渲染可能含有宽表的内容区。
  const workspace = useMemo(() => ({ tabs, paneKey }), [tabs, paneKey]);
  const deferredWorkspace = useDeferredValue(workspace);
  const switchingPane = paneKey !== deferredWorkspace.paneKey;
  const renderedTabs = switchingPane ? deferredWorkspace.tabs : tabs;
  const tabsByKey = useMemo(() => new Map(renderedTabs.map((tab) => [tab.key, tab])), [renderedTabs]);

  return (
    <div className="db-admin-panes" aria-busy={switchingPane}>
      <div className="db-admin-panes__viewport" inert={switchingPane} aria-hidden={switchingPane}>
        {renderedTabs.map((tab) => {
          const active = tab.key === deferredWorkspace.paneKey;
          const source = tab.returnTo ? tabsByKey.get(tab.returnTo)?.item : undefined;
          return (
            <div
              key={tab.key}
              className={`db-admin-pane${active ? ' db-admin-pane--active' : ''}`}
              aria-hidden={!active}
              inert={!active}
            >
              <TableWorkspacePane
                {...paneProps}
                tab={tab}
                active={active}
                returnToLabel={source ? `${source.schema}.${source.name}` : undefined}
              />
            </div>
          );
        })}
      </div>
      {switchingPane && paneKey !== null && (
        <div className="db-admin-panes__loading" role="status" aria-label="正在切换表">
          <Spin />
        </div>
      )}
    </div>
  );
});
