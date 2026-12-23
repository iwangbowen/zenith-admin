/**
 * 发起人节点
 */
import { ChevronRight, User } from 'lucide-react';
import type { FlowNode, FieldPermission, NodeRuntimeInfo } from '../types';
import { RUNTIME_STATUS_HEADER_COLOR } from '../constants';

interface InitiatorNodeProps {
  node: FlowNode;
  onEdit: (node: FlowNode) => void;
  started?: boolean;
  runtime?: NodeRuntimeInfo;
  onSimulationNodeClick?: (node: FlowNode) => void;
  onSimulationNodeContextMenu?: (node: FlowNode) => void;
  simulationBreakpoint?: boolean;
  simulationDebug?: boolean;
}

export default function InitiatorNode({
  node,
  onEdit,
  started,
  runtime,
  onSimulationNodeClick,
  onSimulationNodeContextMenu,
  simulationBreakpoint = false,
  simulationDebug = false,
}: Readonly<InitiatorNodeProps>) {
  const desc = (node.props.initiatorDesc as string) || '所有人';

  // 表单权限摘要
  const fp = node.props.fieldPermissions as Record<string, FieldPermission> | undefined;
  const permSummary = fp
    ? (() => {
        const values = Object.values(fp);
        const editCount = values.filter((v) => v === 'edit').length;
        const readCount = values.filter((v) => v === 'read').length;
        const hiddenCount = values.filter((v) => v === 'hidden').length;
        const parts: string[] = [];
        if (editCount > 0) parts.push(`${editCount}可编辑`);
        if (readCount > 0) parts.push(`${readCount}只读`);
        if (hiddenCount > 0) parts.push(`${hiddenCount}隐藏`);
        return parts.length > 0 ? parts.join(' · ') : null;
      })()
    : null;

  return (
    <div className="fd-initiator-node">
      <button
        type="button"
        className={`fd-node-card fd-node-card--initiator${runtime ? ` fd-node-card--rt fd-node-card--rt-${runtime.status}` : ''}${runtime?.active ? ' fd-node-card--rt-active' : ''}${onSimulationNodeClick || onSimulationNodeContextMenu ? ' fd-node-card--sim-interactive' : ''}${simulationBreakpoint ? ' fd-node-card--sim-breakpoint' : ''}`}
        data-fd-node-id={node.id}
        data-fd-node-key={node.key ?? 'start'}
        onClick={() => (onSimulationNodeClick ? onSimulationNodeClick(node) : onEdit(node))}
        onContextMenu={
          onSimulationNodeContextMenu
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onSimulationNodeContextMenu(node);
              }
            : undefined
        }
        title={onSimulationNodeClick || onSimulationNodeContextMenu ? '点击跳转到仿真步骤；右键切换断点' : undefined}
      >
        {simulationDebug && onSimulationNodeContextMenu && (
          <span
            role="button"
            tabIndex={-1}
            aria-label={simulationBreakpoint ? '取消断点' : '设为断点'}
            className={`fd-node-card__bp-toggle${simulationBreakpoint ? ' is-active' : ''}`}
            title={simulationBreakpoint ? '取消断点' : '设为断点'}
            onClick={(e) => {
              e.stopPropagation();
              onSimulationNodeContextMenu(node);
            }}
          />
        )}
        <div
          className="fd-node-card__header"
          style={{
            background: runtime
              ? runtime.active
                ? 'var(--semi-color-primary)'
                : (RUNTIME_STATUS_HEADER_COLOR[runtime.status] ?? '#ff943e')
              : '#ff943e',
          }}
        >
          <span className="fd-node-card__header-icon">
            <User size={14} />
          </span>
          <span className="fd-node-card__header-title">{node.name}</span>
          {started && (
            <span className="fd-node-card__header-status" style={{ marginLeft: 'auto', fontSize: 12 }}>
              已发起
            </span>
          )}
        </div>
        {runtime ? (
          <div className="fd-node-card__body fd-node-card__body--rt">
            <div className="fd-node-card__rt-summary">
              {typeof runtime.step === 'number' && typeof runtime.totalSteps === 'number' && (
                <span>
                  第 {runtime.step} / {runtime.totalSteps} 步
                </span>
              )}
              {(runtime.active || runtime.statusLabel) && (
                <span>{runtime.active ? '当前步骤' : runtime.statusLabel}</span>
              )}
            </div>
            <span className="fd-node-card__body-text">{desc}</span>
            {(runtime.detail || runtime.reason) && (
              <div className="fd-node-card__rt-note" title={runtime.detail ?? runtime.reason ?? undefined}>
                {runtime.detail ?? runtime.reason}
              </div>
            )}
            {runtime.nextNodeNames && runtime.nextNodeNames.length > 0 && (
              <div className="fd-node-card__rt-next" title={runtime.nextNodeNames.join('、')}>
                下一步：{runtime.nextNodeNames.join('、')}
              </div>
            )}
          </div>
        ) : (
          <div className="fd-node-card__body">
            <div className="fd-node-card__body-content">
              <span className="fd-node-card__body-text">{desc}</span>
              {permSummary && (
                <div className="fd-node-card__body-tags">
                  <span className="fd-node-card__tag">{permSummary}</span>
                </div>
              )}
            </div>
            <ChevronRight size={16} className="fd-node-card__body-arrow" />
          </div>
        )}
      </button>
    </div>
  );
}
