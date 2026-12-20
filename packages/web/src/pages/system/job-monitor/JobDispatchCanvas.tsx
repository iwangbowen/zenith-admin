import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  Background, BaseEdge, Controls, Handle, Position, ReactFlowProvider, getSmoothStepPath, useViewport,
  type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react';
import { ThemedReactFlow } from '@/components/ThemedReactFlow';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { dispatchEdgeId, type DispatchMotion, type DispatchNodeId, type DispatchRoute, type DispatchTone } from './job-dispatch-model';

export type DispatchStation = {
  id: DispatchNodeId;
  title: string;
  summary: string;
  secondary?: string;
  tone: DispatchTone;
  state?: 'running' | 'stale' | 'queued';
};

export type DispatchColumn = { title: string; stations: readonly DispatchStation[] };

type StationData = {
  title: string;
  lines: readonly ReactNode[];
  tone: DispatchTone;
  state?: DispatchStation['state'];
  vertical: boolean;
  open: () => void;
};
type StationNode = Node<StationData, 'station'>;
type MotionEdge = Edge<{ tone: DispatchTone; motions: readonly DispatchMotion[] }, 'dispatch'>;

const Station = memo(function Station({ data }: NodeProps<StationNode>) {
  const content = <>
    <span className="job-dispatch-station__heading" title={data.title}><i aria-hidden="true" />{data.title}</span>
    {data.lines.map((line, index) => <span key={index} className="job-dispatch-station__line"
      title={typeof line === 'string' ? line : undefined}>{line}</span>)}
  </>;
  return (
    <div className="job-dispatch-station" data-tone={data.tone} data-status={data.state}>
      <Handle type="target" position={data.vertical ? Position.Top : Position.Left} isConnectable={false} />
      <button className="job-dispatch-station__content nodrag" type="button" onClick={event => {
        event.stopPropagation();
        data.open();
      }}>{content}</button>
      <Handle type="source" position={data.vertical ? Position.Bottom : Position.Right} isConnectable={false} />
    </div>
  );
});

const JOB_MOTION_DURATION = '850ms';

function DispatchMarker({ path, motion }: Readonly<{ path: string; motion: DispatchMotion }>) {
  const move = useRef<SVGAnimateMotionElement>(null);
  const fade = useRef<SVGAnimateElement>(null);
  const delaySeconds = motion.delay / 1000;
  useLayoutEffect(() => {
    move.current?.beginElementAt(delaySeconds);
    fade.current?.beginElementAt(delaySeconds);
  }, [delaySeconds]);

  return (
    <circle data-tone={motion.tone} r={4.5} opacity={0} className="job-dispatch-edge__job" aria-hidden="true">
      <animateMotion ref={move} path={path} begin="indefinite" dur={JOB_MOTION_DURATION}
        calcMode="spline" keyPoints="0;1" keyTimes="0;1" keySplines="0.42 0 0.58 1" />
      <animate ref={fade} attributeName="opacity" begin="indefinite" dur={JOB_MOTION_DURATION}
        values="0;1;1;0" keyTimes="0;0.12;0.85;1" />
    </circle>
  );
}

const DispatchEdge = memo(function DispatchEdge(props: EdgeProps<MotionEdge>) {
  const [path] = getSmoothStepPath({ ...props, borderRadius: 15 });
  return (
    <g className="job-dispatch-edge" data-tone={props.data?.tone}>
      <BaseEdge id={props.id} path={path} interactionWidth={0} className="job-dispatch-edge__track" />
      {props.data?.motions.map(motion => <DispatchMarker key={motion.id} path={path} motion={motion} />)}
    </g>
  );
});

const NODE_TYPES = { station: Station };
const EDGE_TYPES = { dispatch: DispatchEdge };
const NODE_WIDTH = 140;
const NODE_HEIGHT = 66;
const NODE_STEP = 82;
const COLUMN_STEP = 220;
const FIT_OPTIONS = { padding: 0.12, maxZoom: 1 };

// React Flow retains the measured handle bounds when a snapshot replaces a fixed-size node.
const OVERVIEW_SIZE = { width: NODE_WIDTH, height: NODE_HEIGHT };

type OverviewGraph = Readonly<{
  columns: readonly DispatchColumn[];
  routes: readonly DispatchRoute[];
  motions: ReadonlyMap<string, readonly DispatchMotion[]>;
  paused: boolean;
  onOpen: (id: DispatchNodeId) => void;
}>;

type DetailList = Readonly<{ list: { toolbar: ReactNode; content: ReactNode; viewKey: string } }>;

function layoutOverview({ columns, routes, motions, paused, onOpen }: OverviewGraph, vertical: boolean) {
  const height = Math.max(...columns.map(column => column.stations.length)) * NODE_STEP;
  const rowOffsets = columns.map((_items, column) => columns.slice(0, column)
    .reduce((offset, group) => offset + Math.ceil(group.stations.length / 2) * NODE_STEP + 34, 0));
  const nodes = columns.flatMap(({ stations }, column) => stations.map((item, row): StationNode => ({
    id: item.id, type: 'station',
    position: vertical ? { x: (row % 2) * 186, y: rowOffsets[column] + Math.floor(row / 2) * NODE_STEP }
      : { x: column * COLUMN_STEP, y: (height - stations.length * NODE_STEP) / 2 + row * NODE_STEP },
    ...OVERVIEW_SIZE, measured: OVERVIEW_SIZE, selectable: false, focusable: false,
    data: { title: item.title, lines: [item.summary, item.secondary].filter(Boolean), tone: item.tone, state: item.state,
      vertical, open: () => onOpen(item.id) },
  })));
  const edges = routes.map(({ from, to, tone }): MotionEdge => {
    const id = dispatchEdgeId(from, to);
    return { id, source: from, target: to, type: 'dispatch', selectable: false, focusable: false,
      data: { tone, motions: paused ? [] : motions.get(id) ?? [] } };
  });
  return { nodes, edges };
}

function ColumnHeadings({ columns }: Readonly<{ columns: readonly DispatchColumn[] }>) {
  const { x, zoom } = useViewport();
  return <div className="job-dispatch-graph__labels" aria-hidden="true">
    {columns.map(({ title }, index) => <span key={title} style={{ left: x + (index * COLUMN_STEP + NODE_WIDTH / 2) * zoom }}>{title}</span>)}
  </div>;
}

export default function JobDispatchCanvas(props: OverviewGraph | DetailList) {
  const vertical = useIsMobile();
  const columns = 'columns' in props ? props.columns : null;
  const layout = useMemo(() => 'list' in props ? null : layoutOverview(props, vertical), [props, vertical]);
  if ('list' in props) {
    return <div className="job-dispatch-graph" data-vertical={vertical}>
      {props.list.toolbar}
      <div key={props.list.viewKey} className="job-dispatch-graph__viewport job-dispatch-graph__list">{props.list.content}</div>
    </div>;
  }
  return (
    <div className="job-dispatch-graph" data-vertical={vertical}>
      <ReactFlowProvider key={`overview:${columns?.length}:${vertical}`}>
        {columns && !vertical && <ColumnHeadings columns={columns} />}
        <div className="job-dispatch-graph__viewport">
          <ThemedReactFlow<StationNode, MotionEdge> nodes={layout?.nodes} edges={layout?.edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
            nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} elementsSelectable={false}
            onNodeClick={(_event, node) => node.data.open()}
            panOnDrag paneDragThreshold={4}
            fitView fitViewOptions={FIT_OPTIONS} minZoom={0.3} maxZoom={1.6} zoomOnScroll={false}
            ariaLabelConfig={{ 'controls.zoomIn.ariaLabel': '放大调度图', 'controls.zoomOut.ariaLabel': '缩小调度图',
              'controls.fitView.ariaLabel': '适应调度图' }}>
            <Background gap={16} color="var(--semi-color-border)" />
            <Controls showInteractive={false} fitViewOptions={FIT_OPTIONS} />
          </ThemedReactFlow>
        </div>
      </ReactFlowProvider>
    </div>
  );
}
