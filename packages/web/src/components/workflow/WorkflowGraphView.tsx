/**
 * 流程图只读预览
 * 可投影为树结构的流程复用设计器的 FlowRenderer（强制 readOnly）；
 * 含回边、异常路径等无法投影的流程降级为 React Flow 图画布。
 * 当传入 tasks 时，会自动识别"驳回 → 回退到目标节点 → 重新推进"轨迹，
 * 在图顶部展示 Banner，并通过 data-fd-node-id 给相关节点卡片注入高亮样式。
 */
import { lazy, Suspense, useId, useMemo } from 'react';
import { Banner, Space, Typography } from '@douyinfe/semi-ui';
import { CornerUpLeft } from 'lucide-react';
import {
  projectWorkflowGraph,
  type WorkflowFlowData,
  type WorkflowTask,
  type WorkflowTaskConsult,
} from '@zenith/shared/workflow';
import FlowRenderer from '@/pages/workflow/designer/components/FlowRenderer';
import type { FlowProcess, FlowNode } from '@/pages/workflow/designer/types';
import { buildNodeRuntimeMap } from './workflow-runtime';
import PageLoading from '@/components/PageLoading';
import '@/pages/workflow/designer/styles/flow-designer.css';

const GraphCanvas = lazy(() => import('./WorkflowGraphCanvas'));

interface Props {
  flowData: WorkflowFlowData | null | undefined;
  tasks?: WorkflowTask[];
  /** 实例协办记录：按邀请任务折算到所属节点，在节点卡片上叠加协办运行态 */
  consults?: readonly WorkflowTaskConsult[];
  height?: number | string;
  /** 实例状态（用于 start/end 节点运行态标识） */
  instanceStatus?: string;
  /** 表单字段（用于路由分支等把字段 key 渲染为业务标签） */
  formFields?: ReadonlyArray<{ key: string; label: string; type?: string }>;
  /** 只读树形流程图的缩放比例，移动端抽屉使用 */
  zoom?: number;
  /** 只读树形流程图的平移偏移，移动端拖动画布使用 */
  pan?: { x: number; y: number };
  /** 正在拖动/双指缩放画布时关闭平移过渡，保持 1:1 跟手 */
  dragging?: boolean;
}

interface ReturnTrack {
  fromNodeId: string;
  fromNodeName: string;
  toNodeId: string;
  toNodeName: string;
}

/** 以运行态匹配键（node.key ?? node.id）索引节点，值为渲染用的 DOM id 与名称 */
function indexNodesByKey(process: FlowProcess): Map<string, { id: string; name: string }> {
  const map = new Map<string, { id: string; name: string }>();
  const visit = (node: FlowNode | undefined) => {
    if (!node) return;
    map.set(node.key ?? node.id, { id: node.id, name: node.name });
    node.branches?.forEach((b) => visit(b.children));
    visit(node.children);
  };
  visit(process.initiator);
  return map;
}

function computeReturnTracks(
  tasks: WorkflowTask[],
  nodeIndex: Map<string, { id: string; name: string }>,
): ReturnTrack[] {
  const sorted = [...tasks].sort((a, b) => a.id - b.id);
  const tracks: ReturnTrack[] = [];
  for (const t of sorted) {
    if (t.status !== 'rejected') continue;
    const next = sorted.find((n) => n.id > t.id && n.nodeType !== 'ccNode' && n.nodeKey !== t.nodeKey);
    if (!next) continue;
    const from = nodeIndex.get(t.nodeKey);
    const to = nodeIndex.get(next.nodeKey);
    if (!from || !to) continue;
    tracks.push({
      fromNodeId: from.id,
      fromNodeName: from.name || t.nodeName,
      toNodeId: to.id,
      toNodeName: to.name || next.nodeName,
    });
  }
  return tracks;
}

/** 收集某节点子链上所有节点的运行态匹配键（node.key ?? node.id） */
function collectDescendantKeys(node: FlowNode | undefined, acc: Set<string>): void {
  if (!node) return;
  acc.add(node.key ?? node.id);
  node.branches?.forEach((b) => collectDescendantKeys(b.children, acc));
  collectDescendantKeys(node.children, acc);
}

/** 计算未被实际命中（无任务）的分支 id —— 仅当同级已有分支被命中时才置灰 */
function computeDimmedBranches(process: FlowProcess, taskNodeKeys: Set<string>): Set<string> {
  const dimmed = new Set<string>();
  const visit = (node: FlowNode | undefined) => {
    if (!node) return;
    if (node.branches && node.branches.length > 0) {
      const taken = node.branches.map((b) => {
        const keys = new Set<string>();
        collectDescendantKeys(b.children, keys);
        return [...keys].some((k) => taskNodeKeys.has(k));
      });
      if (taken.some(Boolean)) {
        node.branches.forEach((b, i) => {
          if (!taken[i]) dimmed.add(b.id);
        });
      }
      node.branches.forEach((b) => visit(b.children));
    }
    visit(node.children);
  };
  visit(process.initiator);
  return dimmed;
}

export default function WorkflowGraphView({
  flowData,
  tasks,
  consults,
  height = 480,
  instanceStatus,
  formFields,
  zoom = 1,
  pan = { x: 0, y: 0 },
  dragging = false,
}: Readonly<Props>) {
  const scopeId = useId().replaceAll(':', '');
  const scopeClass = `fd-graph-scope-${scopeId}`;
  const projection = useMemo(() => (flowData?.nodes.length ? projectWorkflowGraph(flowData) : null), [flowData]);
  const process = projection?.kind === 'tree' ? (projection.process as FlowProcess) : undefined;

  const { tracks, css } = useMemo(() => {
    if (!process?.initiator || !tasks?.length) {
      return { tracks: [] as ReturnTrack[], css: '' };
    }
    const computed = computeReturnTracks(tasks, indexNodesByKey(process));
    const fromIds = new Set(computed.map((t) => t.fromNodeId));
    const toIds = new Set(computed.map((t) => t.toNodeId));
    const rules: string[] = [];
    for (const id of fromIds) {
      rules.push(
        `.${scopeClass} [data-fd-node-id="${CSS.escape(id)}"]{box-shadow:0 0 0 2px var(--semi-color-danger);border-radius:8px;}`,
      );
    }
    for (const id of toIds) {
      rules.push(
        `.${scopeClass} [data-fd-node-id="${CSS.escape(id)}"]{box-shadow:0 0 0 2px var(--semi-color-warning);border-radius:8px;}`,
      );
    }
    return { tracks: computed, css: rules.join('\n') };
  }, [process, tasks, scopeClass]);

  const runtimeMap = useMemo(
    () => (tasks?.length ? buildNodeRuntimeMap(tasks, consults ?? []) : undefined),
    [tasks, consults],
  );
  const dimmedBranches = useMemo(() => {
    if (!process?.initiator || !tasks?.length) return undefined;
    return computeDimmedBranches(process, new Set(tasks.map((t) => t.nodeKey)));
  }, [process, tasks]);

  if (projection?.kind === 'graph' && flowData) {
    return (
      <Suspense
        fallback={
          <div style={{ height }}>
            <PageLoading inline />
          </div>
        }
      >
        <GraphCanvas flowData={flowData} nodeRuntime={runtimeMap} height={height} instanceStatus={instanceStatus} />
      </Suspense>
    );
  }

  if (!process?.initiator) {
    return <div style={{ padding: 32, textAlign: 'center', color: 'var(--semi-color-text-2)' }}>无流程图数据</div>;
  }

  const hasReturns = tracks.length > 0;

  return (
    <div>
      {hasReturns && (
        <>
          <Banner
            type="warning"
            fullMode={false}
            closeIcon={null}
            style={{ marginBottom: 12 }}
            description={
              <div>
                <Typography.Text strong style={{ fontSize: 13 }}>
                  本流程曾发生 {tracks.length} 次驳回回退
                </Typography.Text>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--semi-color-text-1)' }}>
                  {tracks.map((t, idx) => (
                    <li key={`${t.fromNodeId}-${t.toNodeId}-${idx}`} style={{ marginBottom: 2 }}>
                      <span style={{ color: 'var(--semi-color-danger)' }}>{t.fromNodeName}</span>
                      <CornerUpLeft size={11} style={{ margin: '0 6px', verticalAlign: 'middle' }} />
                      <span style={{ color: 'var(--semi-color-warning)' }}>{t.toNodeName}</span>
                    </li>
                  ))}
                </ul>
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 11,
                    color: 'var(--semi-color-text-2)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <Space spacing={4}>
                    <span
                      style={{
                        display: 'inline-block',
                        width: 8,
                        height: 8,
                        background: 'var(--semi-color-danger)',
                        borderRadius: 'var(--semi-border-radius-small)',
                      }}
                    >
                      {''}
                    </span>
                    驳回节点
                  </Space>
                  <Space spacing={4}>
                    <span
                      style={{
                        display: 'inline-block',
                        width: 8,
                        height: 8,
                        background: 'var(--semi-color-warning)',
                        borderRadius: 'var(--semi-border-radius-small)',
                      }}
                    >
                      {''}
                    </span>
                    回退目标
                  </Space>
                </div>
              </div>
            }
          />
          <style>{css}</style>
        </>
      )}
      {/* block 布局而非 flex 居中：fit-content 收缩包裹 + margin auto，内容窄时居中、
          内容宽时左对齐，左右两端在任何缩放下都可滚动到达（flex 居中在溢出时会把
          起始边裁出可视区且滚不回来，zoom 参与时 auto 边距也不再可靠坍缩）。 */}
      <div
        className={scopeClass}
        style={{
          height: typeof height === 'number' ? `${height}px` : height,
          maxHeight: typeof height === 'number' ? `${height}px` : height,
          minHeight: 0,
          overflow: 'auto',
          padding: 16,
          boxSizing: 'border-box',
          background: 'var(--semi-color-fill-0)',
          borderRadius: 'var(--semi-border-radius-medium)',
        }}
      >
        {/* 缩放走 layout 生效的 zoom（而非 transform scale）：缩放后的尺寸计入滚动区，
            滚轮才能到达顶部/底部；translate 会被 zoom 等比放大，渲染时除回 zoom
            以保持拖拽 1:1 跟手（pan 始终按屏幕像素维护）。 */}
        <div
          style={{
            width: 'fit-content',
            margin: '0 auto',
            zoom,
            transform: `translate3d(${pan.x / zoom}px, ${pan.y / zoom}px, 0)`,
            transition: dragging ? 'none' : 'transform 160ms ease',
            willChange: dragging ? 'transform' : undefined,
          }}
        >
          <FlowRenderer
            process={process}
            readOnly
            nodeRuntime={runtimeMap}
            dimmedBranchIds={dimmedBranches}
            instanceStatus={instanceStatus}
            formFields={formFields}
          />
        </div>
      </div>
    </div>
  );
}
