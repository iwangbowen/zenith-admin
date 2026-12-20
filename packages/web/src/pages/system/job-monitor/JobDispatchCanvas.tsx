import {
  createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { ChevronRight } from 'lucide-react';
import {
  Background, BaseEdge, Controls, Handle, Position, ReactFlowProvider, getSmoothStepPath, getViewportForBounds,
  useReactFlow,
  type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react';
import { useIsResizing } from 'react-resizable-panels';
import { ThemedReactFlow } from '@/components/ThemedReactFlow';
import { useElementSize } from '@/hooks/useElementSize';
import { useGraphSelectionHighlight } from '@/hooks/useGraphSelectionHighlight';
import { useIsMobile } from '@/hooks/useMediaQuery';
import {
  dispatchEdgeId, type DispatchFlow, type DispatchMotion, type DispatchNodeId, type DispatchRoute, type DispatchTone,
} from './job-dispatch-model';
import { formatAge } from './job-monitor-shared';

export type DispatchTrigger = { title: string; atMs: number };

export type DispatchStation = {
  id: DispatchNodeId;
  title: string;
  summary: string;
  secondary?: string;
  nextTrigger?: DispatchTrigger;
  tone: DispatchTone;
  state?: 'running' | 'stale' | 'queued';
};

export type DispatchColumn = { title?: string; stations: readonly DispatchStation[] };

type StationData = {
  title: string;
  summary: string;
  secondary?: string;
  nextTrigger?: DispatchTrigger;
  tone: DispatchTone;
  state?: DispatchStation['state'];
  vertical: boolean;
  dimmed: boolean;
  selected?: boolean;
  open: () => void;
};
type StageData = { title: string; vertical: boolean; dimmed: boolean; selected?: boolean };
type StationNode = Node<StationData, 'station'>;
type StageNode = Node<StageData, 'stage'>;
type FlowNode = StationNode | StageNode;
type MotionEdgeData = { tone: DispatchTone; motions: readonly DispatchMotion[]; flow?: DispatchFlow };
type MotionEdge = Edge<MotionEdgeData, 'dispatch'>;

const DispatchClockContext = createContext(0);

/** 客户端时钟：以快照 `asOfMs` 为基准、按刷新间隔内的客户端流逝补齐。 */
export function DispatchClockProvider({ asOfMs, syncedAt, running, children }: Readonly<{
  asOfMs: number;
  syncedAt: number;
  running: boolean;
  children: ReactNode;
}>) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const now = asOfMs + (running ? Math.max(0, Date.now() - syncedAt) : 0);
  return <DispatchClockContext.Provider value={now}>{children}</DispatchClockContext.Provider>;
}

function NextTrigger({ trigger }: Readonly<{ trigger: DispatchTrigger }>) {
  const now = useContext(DispatchClockContext);
  const seconds = Math.ceil((trigger.atMs - now) / 1000);
  const text = seconds > 0 ? `${trigger.title} · ${formatAge(seconds)}` : `${trigger.title} · 等待触发`;
  return <span className="job-dispatch-station__line job-dispatch-station__secondary" title={text}>{text}</span>;
}

const Station = memo(function Station({ data }: NodeProps<StationNode>) {
  return (
    <div className="job-dispatch-station" data-tone={data.tone} data-status={data.state}
      data-selected={data.selected || undefined} data-dimmed={data.dimmed || undefined}>
      <Handle type="target" position={data.vertical ? Position.Top : Position.Left} isConnectable={false} />
      <button className="job-dispatch-station__content nodrag" type="button" onClick={(event) => {
        event.stopPropagation();
        data.open();
      }}>
        <span className="job-dispatch-station__heading" title={data.title}>
          <i className="job-dispatch-station__dot" aria-hidden="true" />
          <strong>{data.title}</strong>
          <ChevronRight size={13} aria-hidden="true" className="job-dispatch-station__caret" />
        </span>
        <span className="job-dispatch-station__line job-dispatch-station__summary" title={data.summary}>{data.summary}</span>
        {data.nextTrigger ? <NextTrigger trigger={data.nextTrigger} />
          : data.secondary ? <span className="job-dispatch-station__line job-dispatch-station__secondary" title={data.secondary}>{data.secondary}</span> : null}
      </button>
      <Handle type="source" position={data.vertical ? Position.Bottom : Position.Right} isConnectable={false} />
    </div>
  );
});

const StageHeader = memo(function StageHeader({ data }: NodeProps<StageNode>) {
  return <div className="job-dispatch-stage" data-vertical={data.vertical}>{data.title}</div>;
});

const JOB_MOTION_DURATION = '820ms';

function DispatchMarker({ path, motion }: Readonly<{ path: string; motion: DispatchMotion }>) {
  const move = useRef<SVGAnimateMotionElement>(null);
  const fade = useRef<SVGAnimateElement>(null);
  const delaySeconds = motion.delay / 1000;
  useLayoutEffect(() => {
    move.current?.beginElementAt(delaySeconds);
    fade.current?.beginElementAt(delaySeconds);
  }, [delaySeconds]);

  return (
    <g data-tone={motion.tone} opacity={0} className="job-dispatch-edge__job" aria-hidden="true">
      <animateMotion ref={move} path={path} begin="indefinite" dur={JOB_MOTION_DURATION}
        calcMode="spline" keyPoints="0;1" keyTimes="0;1" keySplines="0.42 0 0.58 1" />
      <animate ref={fade} attributeName="opacity" begin="indefinite" dur={JOB_MOTION_DURATION}
        values="0;1;1;0" keyTimes="0;0.12;0.85;1" />
      <circle className="job-dispatch-edge__job-halo" r={8} />
      <circle className="job-dispatch-edge__job-core" r={3.6} />
    </g>
  );
}

const DispatchEdge = memo(function DispatchEdge(props: EdgeProps<MotionEdge>) {
  const [path] = getSmoothStepPath({ ...props, borderRadius: 16 });
  const { data, style } = props;
  return (
    <g className="job-dispatch-edge" data-tone={data?.tone} data-flow={data?.flow?.state} style={style}>
      <BaseEdge id={props.id} path={path} interactionWidth={0} className="job-dispatch-edge__track" />
      {data?.flow && <path d={path} pathLength={100} className="job-dispatch-edge__flow" aria-hidden="true" />}
      {data?.motions.map((motion) => <DispatchMarker key={motion.id} path={path} motion={motion} />)}
    </g>
  );
});

const NODE_TYPES = { station: Station, stage: StageHeader };
const EDGE_TYPES = { dispatch: DispatchEdge };

const NODE_WIDTH = 158;
const NODE_HEIGHT = 72;
const NODE_STEP = 90;
const COLUMN_STEP = 218;
const STAGE_HEIGHT = 22;
const HEADER_GAP = 16;
const VERTICAL_GAP_X = 14;
const VERTICAL_NODE_STEP = 84;
const VERTICAL_COLUMN_GAP = 18;
const VERTICAL_HEADER_GAP = 6;
const FIT_PADDING = '5%' as const;
const FIT_DURATION = 240;
const FIT_OPTIONS = { padding: FIT_PADDING, maxZoom: 1, duration: FIT_DURATION };

const EMPTY_FLOWS: ReadonlyMap<string, DispatchFlow> = new Map();

function layoutBounds(nodes: readonly FlowNode[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const width = node.width ?? NODE_WIDTH;
    const height = node.height ?? NODE_HEIGHT;
    minX = Math.min(minX, node.position.x);
    minY = Math.min(minY, node.position.y);
    maxX = Math.max(maxX, node.position.x + width);
    maxY = Math.max(maxY, node.position.y + height);
  }
  return Number.isFinite(minX)
    ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    : { x: 0, y: 0, width: 0, height: 0 };
}

export type DispatchGraphProps = Readonly<{
  columns: readonly DispatchColumn[];
  routes: readonly DispatchRoute[];
  motions: ReadonlyMap<string, readonly DispatchMotion[]>;
  flows?: ReadonlyMap<string, DispatchFlow>;
  paused: boolean;
  selectedId?: DispatchNodeId | null;
  onSelect?: (id: DispatchNodeId | null) => void;
  /** 容器或分栏状态变化时触发重新适配视野，数据快照刷新不会重置用户的缩放与平移。 */
  fitKey?: string;
}>;

function layoutOverview(
  { columns, routes, motions, flows, paused, onSelect }: DispatchGraphProps, vertical: boolean,
) {
  const activeFlows = flows ?? EMPTY_FLOWS;
  const nodes: FlowNode[] = [];
  if (vertical) {
    const gridWidth = NODE_WIDTH * 2 + VERTICAL_GAP_X;
    let cursorY = 0;
    columns.forEach((column, columnIndex) => {
      const rowCount = Math.max(1, Math.ceil(column.stations.length / 2));
      if (column.title) {
        nodes.push({
          id: `stage:${columnIndex}`, type: 'stage', position: { x: 0, y: cursorY },
          width: column.stations.length > 1 ? gridWidth : NODE_WIDTH, height: STAGE_HEIGHT,
          measured: { width: column.stations.length > 1 ? gridWidth : NODE_WIDTH, height: STAGE_HEIGHT },
          selectable: false, focusable: false, draggable: false, style: { pointerEvents: 'none' },
          data: { title: column.title, vertical: true, dimmed: false },
        });
        cursorY += STAGE_HEIGHT + VERTICAL_HEADER_GAP;
      }
      column.stations.forEach((item, row) => {
        nodes.push({
          id: item.id, type: 'station',
          position: { x: (row % 2) * (NODE_WIDTH + VERTICAL_GAP_X), y: cursorY + Math.floor(row / 2) * VERTICAL_NODE_STEP },
          width: NODE_WIDTH, height: NODE_HEIGHT, measured: { width: NODE_WIDTH, height: NODE_HEIGHT },
          selectable: false, focusable: false,
          data: {
            title: item.title, summary: item.summary, secondary: item.secondary, nextTrigger: item.nextTrigger,
            tone: item.tone, state: item.state, vertical: true, dimmed: false, open: () => onSelect?.(item.id),
          },
        });
      });
      const blockHeight = rowCount * VERTICAL_NODE_STEP - (VERTICAL_NODE_STEP - NODE_HEIGHT);
      cursorY += blockHeight + VERTICAL_COLUMN_GAP;
    });
  } else {
    const maxCount = Math.max(1, ...columns.map((column) => column.stations.length));
    const contentHeight = (maxCount - 1) * NODE_STEP + NODE_HEIGHT;
    columns.forEach((column, columnIndex) => {
      const x = columnIndex * COLUMN_STEP;
      if (column.title) {
        nodes.push({
          id: `stage:${columnIndex}`, type: 'stage', position: { x, y: -(HEADER_GAP + STAGE_HEIGHT) },
          width: NODE_WIDTH, height: STAGE_HEIGHT, measured: { width: NODE_WIDTH, height: STAGE_HEIGHT },
          selectable: false, focusable: false, draggable: false, style: { pointerEvents: 'none' },
          data: { title: column.title, vertical: false, dimmed: false },
        });
      }
      const columnHeight = (column.stations.length - 1) * NODE_STEP + NODE_HEIGHT;
      const offsetY = (contentHeight - columnHeight) / 2;
      column.stations.forEach((item, row) => {
        nodes.push({
          id: item.id, type: 'station', position: { x, y: offsetY + row * NODE_STEP },
          width: NODE_WIDTH, height: NODE_HEIGHT, measured: { width: NODE_WIDTH, height: NODE_HEIGHT },
          selectable: false, focusable: false,
          data: {
            title: item.title, summary: item.summary, secondary: item.secondary, nextTrigger: item.nextTrigger,
            tone: item.tone, state: item.state, vertical: false, dimmed: false, open: () => onSelect?.(item.id),
          },
        });
      });
    });
  }
  const edges = routes.map(({ from, to, tone }): MotionEdge => {
    const id = dispatchEdgeId(from, to);
    const flow = activeFlows.get(id);
    return {
      id, source: from, target: to, type: 'dispatch', selectable: false, focusable: false,
      data: { tone: flow?.tone ?? tone, motions: paused ? [] : motions.get(id) ?? [], flow },
    };
  });
  return { nodes, edges };
}

export default function JobDispatchCanvas(props: DispatchGraphProps) {
  const vertical = useIsMobile();
  return (
    <div className="job-dispatch-graph" data-vertical={vertical} data-paused={props.paused}>
      <div className="job-dispatch-graph__bar">
        <span className="job-dispatch-live" data-live={!props.paused}><i aria-hidden="true" />{props.paused ? '动效已暂停' : '实时流动'}</span>
        <span className="job-dispatch-graph__hint">亮线表示执行中或排队链路 · 光点表示近期调度事件</span>
        <span className="job-dispatch-graph__tip">点击节点查看明细</span>
      </div>
      <div className="job-dispatch-graph__viewport">
        <JobDispatchFlow {...props} vertical={vertical} />
      </div>
    </div>
  );
}

export function JobDispatchFlow({ vertical, fitKey, ...props }: DispatchGraphProps & Readonly<{ vertical: boolean }>) {
  return (
    <ReactFlowProvider>
      <DispatchFlowView {...props} vertical={vertical} fitKey={fitKey} />
    </ReactFlowProvider>
  );
}

function DispatchFlowView({ vertical, fitKey, ...props }: DispatchGraphProps & Readonly<{ vertical: boolean }>) {
  const { columns, routes, motions, flows, paused, selectedId = null, onSelect } = props;
  const { nodes: laidOutNodes, edges: baseEdges } = useMemo(
    () => layoutOverview({ columns, routes, motions, flows, paused, onSelect }, vertical),
    [columns, routes, motions, flows, paused, onSelect, vertical],
  );
  const handleSelectedChange = useCallback((id: string | null) => onSelect?.(id as DispatchNodeId | null), [onSelect]);
  const { nodes, edges, onNodesChange, onEdgesChange, handlePaneClick } = useGraphSelectionHighlight<{
    dimmed: boolean; selected?: boolean;
  }>(laidOutNodes, baseEdges, {
    edgeStyle: (state) => (state === 'unrelated' ? { opacity: 0.12 } : { opacity: 1 }),
    selectedId,
    onSelectedIdChange: handleSelectedChange,
    preserveSelection: true,
  });
  const { setViewport } = useReactFlow();
  const container = useElementSize<HTMLDivElement>();
  const resizing = useIsResizing();
  const structureKey = useMemo(() => [
    vertical ? 'v' : 'h',
    columns.map((column) => `${column.title ?? ''}:${column.stations.map((station) => station.id).join(',')}`).join('|'),
    routes.map((route) => `${route.from}>${route.to}`).join('|'),
    fitKey ?? '',
  ].join('::'), [columns, routes, vertical, fitKey]);
  const bounds = useMemo(() => layoutBounds(laidOutNodes), [laidOutNodes]);
  const fittedSignature = useRef<string | null>(null);
  const fitSignature = `${structureKey}:${container.width}x${container.height}`;

  useEffect(() => {
    if (resizing || container.width === 0 || container.height === 0 || bounds.width === 0 || bounds.height === 0) return;
    if (fittedSignature.current === fitSignature) return;
    fittedSignature.current = fitSignature;
    const frame = requestAnimationFrame(() => {
      void setViewport(getViewportForBounds(bounds, container.width, container.height, 0.3, 1, FIT_PADDING), {
        duration: FIT_DURATION,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [setViewport, resizing, container.width, container.height, bounds, fitSignature]);

  return (
    <div ref={container.ref} className="job-dispatch-flow-container">
      <ThemedReactFlow<FlowNode, MotionEdge> nodes={nodes as FlowNode[]} edges={edges as MotionEdge[]} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
        nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} elementsSelectable={false}
        onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
        onNodeClick={(_event, node) => {
          if (node.type === 'station') (node.data as StationData).open();
        }}
        onPaneClick={handlePaneClick}
        panOnDrag paneDragThreshold={4}
        fitView fitViewOptions={FIT_OPTIONS} minZoom={0.3} maxZoom={1.6} zoomOnScroll={false}
        ariaLabelConfig={{ 'controls.zoomIn.ariaLabel': '放大调度图', 'controls.zoomOut.ariaLabel': '缩小调度图',
          'controls.fitView.ariaLabel': '适应调度图' }}>
        <Background gap={18} size={1.2} color="var(--semi-color-border)" />
        <Controls showInteractive={false} fitViewOptions={FIT_OPTIONS} />
      </ThemedReactFlow>
    </div>
  );
}
