import { useCallback, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Tag, Typography } from '@douyinfe/semi-ui';
import { buildFlowFieldLayout, findFlowBandAt } from '@/components/flow-field/flow-field-layout';
import type { FlowFocusState } from '@/components/flow-field/flow-field-renderer';
import { useFlowFieldScene } from '@/components/flow-field/useFlowFieldScene';
import { useElementSize } from '@/hooks/useElementSize';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { buildWsTopology, type MonitorWsMetrics } from '@zenith/shared/platform';
import {
  WS_FLOW_CAPS_DESKTOP,
  WS_FLOW_CAPS_MOBILE,
  buildWsTopologyFlowModel,
  type WsFlowAction,
  type WsFlowStationMeta,
} from './ws-topology-flow';

const { Text } = Typography;
const POPOVER_WIDTH = 240;

export interface WsTopologyFlowProps {
  metrics: MonitorWsMetrics;
  nodeRates: Readonly<Record<string, { sentPerSec: number; recvPerSec: number }>>;
  paused?: boolean;
  onSelectUser: (userId: number) => void;
  onInspectTopic: (topic: string) => void;
  onSelectNode: (nodeId: string) => void;
}

export default function WsTopologyFlow({
  metrics,
  nodeRates,
  paused = false,
  onSelectUser,
  onInspectTopic,
  onSelectNode,
}: WsTopologyFlowProps) {
  const vertical = useIsMobile();
  const field = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const topology = useMemo(() => buildWsTopology(metrics), [metrics]);
  const caps = vertical ? WS_FLOW_CAPS_MOBILE : WS_FLOW_CAPS_DESKTOP;
  const model = useMemo(() => buildWsTopologyFlowModel(topology, nodeRates, caps), [topology, nodeRates, caps]);

  const layout = useMemo(
    () =>
      buildFlowFieldLayout({
        columns: model.columns,
        routes: model.routes,
        weights: model.weights,
        width: field.width,
        height: field.height,
        orientation: vertical ? 'vertical' : 'horizontal',
        fullPillWidth: 140,
        compactPillMax: 82,
      }),
    [model, field.width, field.height, vertical],
  );

  const geometryById = useMemo(() => new Map(layout.stations.map((station) => [station.id, station])), [layout]);
  const effectiveSelected = selectedId && model.stations.has(selectedId) ? selectedId : null;
  const effectiveHovered = hoveredId && model.stations.has(hoveredId) ? hoveredId : null;

  const focus = useMemo<FlowFocusState>(
    () => ({
      selectedId: effectiveSelected,
      hoveredId: effectiveHovered,
      sourceId: null,
    }),
    [effectiveSelected, effectiveHovered],
  );
  const { reducedMotion } = useFlowFieldScene({
    canvasRef,
    fieldRef: field.ref,
    layout,
    focus,
    paused,
  });

  const dimmedStations = useMemo(() => {
    const dimmed = new Set<string>();
    if (!effectiveSelected) return dimmed;
    const related = new Set<string>([effectiveSelected, ...(model.adjacency.get(effectiveSelected) ?? [])]);
    for (const id of model.stations.keys()) if (!related.has(id)) dimmed.add(id);
    return dimmed;
  }, [effectiveSelected, model]);

  const runAction = useCallback(
    (action: WsFlowAction) => {
      if (action.type === 'user') onSelectUser(action.userId);
      else if (action.type === 'node') onSelectNode(action.nodeId);
      else if (action.type === 'topic') onInspectTopic(action.topic);
      else if (action.type === 'topic-user') {
        onInspectTopic(action.topic);
        onSelectUser(action.userId);
      }
    },
    [onInspectTopic, onSelectNode, onSelectUser],
  );

  const selectStation = useCallback(
    (meta: WsFlowStationMeta) => {
      setSelectedId((current) => (current === meta.id ? null : meta.id));
      runAction(meta.action);
    },
    [runAction],
  );

  const handleFieldClick = (event: MouseEvent<HTMLDivElement>) => {
    const element = field.ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const band = findFlowBandAt(layout, event.clientX - rect.left, event.clientY - rect.top);
    if (band) {
      const action = model.edgeActions.get(band.id);
      setSelectedId(null);
      if (action) runAction(action);
      return;
    }
    if (effectiveSelected) setSelectedId(null);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const element = field.ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const band = findFlowBandAt(layout, event.clientX - rect.left, event.clientY - rect.top);
    element.style.cursor = band && model.edgeActions.has(band.id) ? 'pointer' : '';
  };

  const hoveredMeta = effectiveHovered ? model.stations.get(effectiveHovered) : undefined;
  const hoveredGeometry = effectiveHovered ? geometryById.get(effectiveHovered) : undefined;
  const popoverStyle = useMemo(() => {
    if (!hoveredGeometry) return undefined;
    const box = hoveredGeometry.box;
    const maxLeft = Math.max(8, field.width - POPOVER_WIDTH - 8);
    const left = Math.min(maxLeft, Math.max(8, box.x + box.width / 2 - POPOVER_WIDTH / 2));
    const below = box.y + box.height / 2 < field.height * 0.52;
    const top = below ? box.y + box.height + 7 : box.y - 7;
    return { left, top, transform: below ? 'none' : 'translateY(-100%)' };
  }, [hoveredGeometry, field.width, field.height]);

  const omitted = model.omitted;
  const hasOmitted = omitted.users > 0 || omitted.topics > 0 || omitted.gateways > 0;

  return (
    <div
      className="ws-topo-flow"
      data-vertical={vertical}
      data-paused={paused}
      data-reduced-motion={reducedMotion || undefined}
    >
      <div className="ws-topo-bar">
        <Tag size="small" color="green">
          用户 {model.totals.users}
        </Tag>
        <Tag size="small" color="blue">
          Topic {model.totals.topics}
        </Tag>
        <Tag size="small">网关 {model.totals.gateways}</Tag>
        {hasOmitted && (
          <Tag size="small" color="orange">
            另有 {omitted.users} 用户 / {omitted.topics} Topic
            {omitted.gateways > 0 ? ` / ${omitted.gateways} 网关` : ''} 未进图
          </Tag>
        )}
        <Text type="tertiary" size="small" className="ws-topo-bar__hint">
          灰带 = 扇出，绿带 = 归属，蓝带 = 业务投递（已排除 ping /
          pong）；带宽与粒子按连接或投递条数，点击节点或连线可下钻
        </Text>
      </div>
      <div
        ref={field.ref}
        className="ws-topo-field"
        onClick={handleFieldClick}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => {
          if (field.ref.current) field.ref.current.style.cursor = '';
        }}
      >
        <canvas ref={canvasRef} className="ws-topo-field__canvas" aria-hidden="true" />
        {layout.labels.map((label) => (
          <span
            key={label.columnIndex}
            className="ws-topo-stage-label"
            aria-hidden="true"
            style={{ left: label.box.x, top: label.box.y, width: label.box.width, textAlign: label.align }}
          >
            {label.title}
          </span>
        ))}
        {layout.stations.map((geometry) => {
          const meta = model.stations.get(geometry.id);
          if (!meta) return null;
          const titleText = geometry.showTitle ? (geometry.useShortTitle ? meta.shortTitle : meta.label) : undefined;
          const selected = effectiveSelected === geometry.id;
          const accessible = `${meta.label}：${meta.summary}${meta.actionHint ? `，${meta.actionHint}` : ''}`;
          return (
            <button
              key={geometry.id}
              type="button"
              className="ws-topo-pill"
              data-tone={meta.tone}
              data-selected={selected || undefined}
              data-dimmed={dimmedStations.has(geometry.id) || undefined}
              data-compact={geometry.compact || undefined}
              aria-label={accessible}
              aria-current={selected ? 'true' : undefined}
              style={{
                left: geometry.box.x,
                top: geometry.box.y,
                width: geometry.box.width,
                height: geometry.box.height,
              }}
              onClick={(event) => {
                event.stopPropagation();
                selectStation(meta);
              }}
              onMouseEnter={() => setHoveredId(geometry.id)}
              onMouseLeave={() => setHoveredId((current) => (current === geometry.id ? null : current))}
              onFocus={() => setHoveredId(geometry.id)}
              onBlur={() => setHoveredId((current) => (current === geometry.id ? null : current))}
            >
              <i className="ws-topo-pill__dot" aria-hidden="true" />
              {titleText && <span className="ws-topo-pill__title">{titleText}</span>}
              {meta.badge !== undefined && <span className="ws-topo-pill__badge">{meta.badge}</span>}
            </button>
          );
        })}
        <p className="ws-topo-sr">
          关系拓扑：扇出总线经 {model.visible.gateways} 个网关节点连接 {model.visible.users} 个用户；
          {model.visible.topics} 个 Topic 向用户投递。点击节点或连线可下钻。
          {hasOmitted
            ? `另有 ${omitted.users} 用户、${omitted.topics} Topic${omitted.gateways > 0 ? `、${omitted.gateways} 网关` : ''} 未进图。`
            : ''}
        </p>
        {hoveredMeta && hoveredGeometry && effectiveHovered !== effectiveSelected && popoverStyle && (
          <div className="ws-topo-popover" role="tooltip" style={popoverStyle}>
            <strong>{hoveredMeta.label}</strong>
            <span className="ws-topo-popover__line">{hoveredMeta.summary}</span>
            {hoveredMeta.details.map((line) => (
              <span key={line} className="ws-topo-popover__line" data-muted="true">
                {line}
              </span>
            ))}
            {hoveredMeta.actionHint && <span className="ws-topo-popover__hint">{hoveredMeta.actionHint}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
