import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useEdgesState, useNodesState, type Edge as RFEdge, type Node as RFNode } from '@xyflow/react';

export type GraphEdgeHighlightState = 'reset' | 'related' | 'unrelated';

export interface UseGraphSelectionHighlightOptions {
  /**
   * 边在三种状态下要合并进 `edge.style` 的样式：
   * `reset` = 无选中，`related` = 与选中节点相邻，`unrelated` = 其余边（通常压低 opacity）。
   */
  readonly edgeStyle: (state: GraphEdgeHighlightState) => CSSProperties;
  /**
   * 受控选中节点 ID。传入时选中状态由调用方维护；不传则沿用 hook 内部状态。
   */
  readonly selectedId?: string | null;
  readonly onSelectedIdChange?: (id: string | null) => void;
  /**
   * 输入节点 / 边重建时是否保留仍然存在的选中节点，默认 false（输入变化即清空）。
   * 适用于定时快照刷新、但选中态由外部面板承接的图。
   */
  readonly preserveSelection?: boolean;
}

/**
 * React Flow 关系图的「点选节点 → 高亮相邻、淡化其余」交互状态。
 *
 * 封装了三段每张关系图都要抄一遍的逻辑：
 * 1. 以布局后的节点 / 边初始化 `useNodesState` / `useEdgesState`，输入变化时同步并处理选中态；
 * 2. 选中变化时把 `data.dimmed` / `data.selected` 写回每个节点、按 `edgeStyle` 重写每条边样式；
 * 3. 节点点击切换选中、画布点击清空。
 *
 * 节点 `data` 需带 `dimmed: boolean` 字段（由节点组件负责渲染淡化效果），可选读取 `selected: boolean`。
 */
export function useGraphSelectionHighlight<TNodeData extends { dimmed: boolean; selected?: boolean }>(
  laidOutNodes: RFNode[],
  baseEdges: RFEdge[],
  {
    edgeStyle,
    selectedId: controlledSelectedId,
    onSelectedIdChange,
    preserveSelection = false,
  }: UseGraphSelectionHighlightOptions,
) {
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);
  const controlled = controlledSelectedId !== undefined;
  const selectedId = controlled ? controlledSelectedId : internalSelectedId;
  const setSelectedId = useCallback(
    (id: string | null) => {
      if (controlled) onSelectedIdChange?.(id);
      else setInternalSelectedId(id);
    },
    [controlled, onSelectedIdChange],
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<RFNode>(laidOutNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RFEdge>(baseEdges);

  useEffect(() => {
    setNodes(laidOutNodes);
    setEdges(baseEdges);
    if (preserveSelection) {
      if (controlled) {
        if (controlledSelectedId && !laidOutNodes.some((node) => node.id === controlledSelectedId))
          onSelectedIdChange?.(null);
      } else {
        setInternalSelectedId((prev) => (prev && laidOutNodes.some((node) => node.id === prev) ? prev : null));
      }
      return;
    }
    if (controlled) {
      if (controlledSelectedId !== null && controlledSelectedId !== undefined) onSelectedIdChange?.(null);
    } else {
      setInternalSelectedId(null);
    }
    // 选中值与回调只在输入重建时读取，不纳入依赖：选中变化不应重置图数据。
    // oxlint-disable-next-line react/exhaustive-deps
  }, [laidOutNodes, baseEdges, setNodes, setEdges, preserveSelection, controlled]);

  useEffect(() => {
    if (!selectedId) {
      setNodes((ns) =>
        ns.map((node) => {
          const data = node.data as TNodeData;
          return data.dimmed || data.selected ? { ...node, data: { ...data, dimmed: false, selected: false } } : node;
        }),
      );
      setEdges((es) => es.map((edge) => ({ ...edge, style: { ...edge.style, ...edgeStyle('reset') } })));
      return;
    }
    const related = new Set<string>([selectedId]);
    const relatedEdges = new Set<string>();
    baseEdges.forEach((edge) => {
      if (edge.source === selectedId || edge.target === selectedId) {
        related.add(edge.source);
        related.add(edge.target);
        relatedEdges.add(edge.id);
      }
    });
    setNodes((ns) =>
      ns.map((node) => {
        const data = node.data as TNodeData;
        const dimmed = !related.has(node.id);
        const selected = node.id === selectedId;
        if (data.dimmed === dimmed && Boolean(data.selected) === selected) return node;
        return { ...node, data: { ...data, dimmed, selected } };
      }),
    );
    setEdges((es) =>
      es.map((edge) => ({
        ...edge,
        style: { ...edge.style, ...edgeStyle(relatedEdges.has(edge.id) ? 'related' : 'unrelated') },
      })),
    );
    // edgeStyle 通常是页面里的字面量函数，每次渲染引用都不同；它只依赖状态参数，不纳入依赖
    // oxlint-disable-next-line react/exhaustive-deps
  }, [selectedId, laidOutNodes, baseEdges, setNodes, setEdges]);

  const handleNodeClick = useCallback(
    (_: unknown, node: RFNode) => {
      setSelectedId(selectedId === node.id ? null : node.id);
    },
    [selectedId, setSelectedId],
  );
  const handlePaneClick = useCallback(() => setSelectedId(null), [setSelectedId]);

  return { selectedId, setSelectedId, nodes, edges, onNodesChange, onEdgesChange, handleNodeClick, handlePaneClick };
}
