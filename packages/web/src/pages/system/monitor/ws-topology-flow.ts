import {
  WS_CLIENT_KIND_LABELS,
  type WsTopoEdgeKind,
  type WsTopoNode,
  type WsTopoNodeKind,
  type WsTopology,
} from '@zenith/shared/platform';
import {
  flowEdgeId,
  type FlowBandKind,
  type FlowBandWeight,
  type FlowColumnInput,
  type FlowRouteInput,
  type FlowTone,
} from '@/components/flow-field/flow-field-layout';

export interface WsFlowCaps {
  gateways: number;
  users: number;
  topics: number;
}

export const WS_FLOW_CAPS_DESKTOP: WsFlowCaps = { gateways: 4, users: 10, topics: 8 };
export const WS_FLOW_CAPS_MOBILE: WsFlowCaps = { gateways: 3, users: 5, topics: 4 };

const NODE_TONES: Record<WsTopoNodeKind, FlowTone> = {
  bus: 'amber',
  gateway: 'blue',
  user: 'green',
  topic: 'cyan',
};

const EDGE_TONES: Record<WsTopoEdgeKind, FlowTone> = {
  fanout: 'neutral',
  attach: 'green',
  deliver: 'cyan',
};

export type WsFlowAction =
  | { type: 'none' }
  | { type: 'node'; nodeId: string }
  | { type: 'user'; userId: number }
  | { type: 'topic'; topic: string }
  | { type: 'topic-user'; topic: string; userId: number };

export interface WsFlowStationMeta {
  id: string;
  kind: WsTopoNodeKind;
  label: string;
  shortTitle: string;
  tone: FlowTone;
  badge?: number;
  summary: string;
  details: string[];
  action: WsFlowAction;
  actionHint?: string;
}

export interface WsTopologyFlowModel {
  columns: FlowColumnInput[];
  routes: FlowRouteInput[];
  weights: Map<string, FlowBandWeight>;
  stations: Map<string, WsFlowStationMeta>;
  edgeActions: Map<string, WsFlowAction>;
  adjacency: Map<string, Set<string>>;
  totals: { users: number; topics: number; gateways: number };
  visible: { users: number; topics: number; gateways: number };
  omitted: { users: number; topics: number; gateways: number };
}

function parseEdgeCount(label: string) {
  const match = /^(\d+)/.exec(label);
  return match ? Number(match[1]) : 1;
}

function shortGatewayLabel(label: string) {
  const colon = label.lastIndexOf(':');
  if (colon >= 0) {
    const suffix = label.slice(colon + 1);
    return suffix.length > 6 ? suffix.slice(0, 6) : suffix;
  }
  return label.slice(0, 6);
}

function shortTitleFor(node: WsTopoNode) {
  if (node.kind === 'bus') return '扇出';
  if (node.kind === 'gateway') return shortGatewayLabel(node.label);
  if (node.kind === 'user') return node.label.slice(0, 4);
  return node.label.slice(0, 6);
}

/**
 * 关系拓扑流场模型：扇出总线 + Topic → 网关节点 → 用户。
 * 连接 / 投递条数决定流带权重；只展示排序靠前的节点并在界面注明未进图数量。
 */
export function buildWsTopologyFlowModel(
  topology: WsTopology,
  nodeRates: Readonly<Record<string, { sentPerSec: number; recvPerSec: number }>>,
  caps: WsFlowCaps,
): WsTopologyFlowModel {
  const bus = topology.nodes.find((node) => node.kind === 'bus');
  const allGateways = topology.nodes.filter((node) => node.kind === 'gateway');
  const allUsers = topology.nodes.filter((node) => node.kind === 'user');
  const allTopics = topology.nodes.filter((node) => node.kind === 'topic');
  const gateways = allGateways.slice(0, caps.gateways);
  const users = allUsers.slice(0, caps.users);
  const topics = allTopics.slice(0, caps.topics);
  const nodeById = new Map(topology.nodes.map((node) => [node.id, node]));
  const visibleNodes = [...(bus ? [bus] : []), ...gateways, ...users, ...topics];
  const visibleIds = new Set(visibleNodes.map((node) => node.id));
  const visibleEdges = topology.edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target));

  const weights = new Map<string, FlowBandWeight>();
  const routes: FlowRouteInput[] = [];
  const edgeActions = new Map<string, WsFlowAction>();
  const adjacency = new Map<string, Set<string>>();
  const attachOut = new Map<string, number>();
  const attachIn = new Map<string, number>();
  const deliverOut = new Map<string, number>();

  for (const edge of visibleEdges) {
    const key = flowEdgeId(edge.source, edge.target);
    const source = nodeById.get(edge.source);
    const target = nodeById.get(edge.target);
    let count = parseEdgeCount(edge.label);
    let kind: FlowBandKind = 'live';
    if (edge.kind === 'fanout') {
      count = Math.max(1, target?.connections ?? 1);
      kind = 'sample';
    }
    const tone = EDGE_TONES[edge.kind];
    weights.set(key, { count, tone, kind });
    routes.push({ from: edge.source, to: edge.target, tone, kind });
    const related = adjacency.get(edge.source) ?? new Set<string>();
    related.add(edge.target);
    adjacency.set(edge.source, related);
    const reverse = adjacency.get(edge.target) ?? new Set<string>();
    reverse.add(edge.source);
    adjacency.set(edge.target, reverse);
    if (edge.kind === 'attach') {
      attachOut.set(edge.source, (attachOut.get(edge.source) ?? 0) + count);
      attachIn.set(edge.target, (attachIn.get(edge.target) ?? 0) + count);
      if (target?.userId !== undefined) edgeActions.set(key, { type: 'user', userId: target.userId });
    } else if (edge.kind === 'deliver') {
      deliverOut.set(edge.source, (deliverOut.get(edge.source) ?? 0) + count);
      if (source?.topic && target?.userId !== undefined) {
        edgeActions.set(key, { type: 'topic-user', topic: source.topic, userId: target.userId });
      }
    } else if (edge.kind === 'fanout' && target?.nodeId) {
      edgeActions.set(key, { type: 'node', nodeId: target.nodeId });
    }
  }

  const stations = new Map<string, WsFlowStationMeta>();
  const stationInput = (node: WsTopoNode) => ({ id: node.id, tone: NODE_TONES[node.kind] });
  if (bus) {
    stations.set(bus.id, {
      id: bus.id,
      kind: 'bus',
      label: bus.label,
      shortTitle: shortTitleFor(bus),
      tone: NODE_TONES.bus,
      summary: bus.sub,
      details: [`在线用户 ${bus.users} 人`, `扇出到 ${gateways.length} 个网关`],
      action: { type: 'none' },
    });
  }
  for (const node of gateways) {
    const rate = node.nodeId ? nodeRates[node.nodeId] : undefined;
    stations.set(node.id, {
      id: node.id,
      kind: 'gateway',
      label: node.label,
      shortTitle: shortTitleFor(node),
      tone: NODE_TONES.gateway,
      badge: attachOut.get(node.id) ?? 0,
      summary: node.sub,
      details: rate ? [`实时速率 ${rate.sentPerSec}↑ ${rate.recvPerSec}↓ 条/秒`] : [],
      action: node.nodeId ? { type: 'node', nodeId: node.nodeId } : { type: 'none' },
      actionHint: '点击筛选该节点连接',
    });
  }
  for (const node of users) {
    const details: string[] = [];
    if (node.connections > 1) details.push(`多端在线：${node.connections} 个连接`);
    if (node.reconnected) details.push('疑似重连（同 Token 推断）');
    if (node.idle) details.push('当前空闲');
    const kinds = node.kinds.map((kind) => WS_CLIENT_KIND_LABELS[kind]).join(' / ');
    stations.set(node.id, {
      id: node.id,
      kind: 'user',
      label: node.label,
      shortTitle: shortTitleFor(node),
      tone: NODE_TONES.user,
      badge: attachIn.get(node.id) ?? 0,
      summary: `${node.connections} 连接${kinds ? ` · ${kinds}` : ''}`,
      details,
      action: node.userId !== undefined ? { type: 'user', userId: node.userId } : { type: 'none' },
      actionHint: '点击查看连接详情',
    });
  }
  for (const node of topics) {
    stations.set(node.id, {
      id: node.id,
      kind: 'topic',
      label: node.label,
      shortTitle: shortTitleFor(node),
      tone: NODE_TONES.topic,
      badge: deliverOut.get(node.id) ?? 0,
      summary: node.sub,
      details: [`投递到 ${node.users} 个用户`],
      action: node.topic ? { type: 'topic', topic: node.topic } : { type: 'none' },
      actionHint: '点击查看相关消息',
    });
  }

  const columns: FlowColumnInput[] = [
    {
      title: '推送来源',
      shortTitle: '来源',
      stations: [...(bus ? [stationInput(bus)] : []), ...topics.map(stationInput)],
    },
    { title: '网关节点', shortTitle: '网关', stations: gateways.map(stationInput) },
    { title: '用户', shortTitle: '用户', stations: users.map(stationInput) },
  ];

  return {
    columns,
    routes,
    weights,
    stations,
    edgeActions,
    adjacency,
    totals: { users: topology.userCount, topics: topology.topicCount, gateways: allGateways.length },
    visible: { users: users.length, topics: topics.length, gateways: gateways.length },
    omitted: {
      users: Math.max(0, topology.userCount - users.length),
      topics: Math.max(0, topology.topicCount - topics.length),
      gateways: Math.max(0, allGateways.length - gateways.length),
    },
  };
}
