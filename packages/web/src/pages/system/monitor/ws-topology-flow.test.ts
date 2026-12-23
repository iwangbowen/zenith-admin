import { describe, expect, it } from 'vitest';
import { flowEdgeId } from '@/components/flow-field/flow-field-layout';
import type { WsTopoNode, WsTopology } from '@zenith/shared/platform';
import { buildWsTopologyFlowModel } from './ws-topology-flow';

function node(kind: WsTopoNode['kind'], id: string, label: string, extra: Partial<WsTopoNode> = {}): WsTopoNode {
  return {
    id,
    kind,
    label,
    sub: `${label} 摘要`,
    connections: 0,
    users: 0,
    sent: 0,
    recv: 0,
    kinds: [],
    idle: false,
    reconnected: false,
    dimmed: false,
    ...extra,
  };
}

describe('buildWsTopologyFlowModel', () => {
  it('maps bus / gateway / user / topic nodes and three edge kinds with consistent badges and drilldown actions', () => {
    const topology: WsTopology = {
      nodes: [
        node('bus', 'bus', 'Redis 扇出总线', { users: 2 }),
        node('gateway', 'node:n1', 'gw-1', { nodeId: 'n1', connections: 2, users: 2, sub: '2 连接 · 2 用户' }),
        node('user', 'user:1', '管理员', { userId: 1, connections: 2, users: 1, kinds: ['web'], reconnected: true }),
        node('topic', 'topic:analytics', 'analytics', { topic: 'analytics', users: 1, sent: 3 }),
      ],
      edges: [
        { id: 'fanout:n1', source: 'bus', target: 'node:n1', label: 'wsStats / 推送', kind: 'fanout' },
        { id: 'attach:n1:1', source: 'node:n1', target: 'user:1', label: '2 连接', kind: 'attach' },
        { id: 'deliver:analytics:1', source: 'topic:analytics', target: 'user:1', label: '3 条', kind: 'deliver' },
      ],
      truncatedUsers: 0,
      truncatedTopics: 0,
      userCount: 1,
      topicCount: 1,
    };
    const model = buildWsTopologyFlowModel(
      topology,
      { n1: { sentPerSec: 1.5, recvPerSec: 2 } },
      {
        gateways: 4,
        users: 10,
        topics: 8,
      },
    );

    expect(model.columns.map((column) => column.stations.map((station) => station.id))).toEqual([
      ['bus', 'topic:analytics'],
      ['node:n1'],
      ['user:1'],
    ]);
    expect(Object.fromEntries(model.weights)).toEqual({
      [flowEdgeId('bus', 'node:n1')]: { count: 2, tone: 'neutral', kind: 'sample' },
      [flowEdgeId('node:n1', 'user:1')]: { count: 2, tone: 'green', kind: 'live' },
      [flowEdgeId('topic:analytics', 'user:1')]: { count: 3, tone: 'cyan', kind: 'live' },
    });
    expect(model.routes.map((route) => [route.from, route.to, route.tone])).toEqual([
      ['bus', 'node:n1', 'neutral'],
      ['node:n1', 'user:1', 'green'],
      ['topic:analytics', 'user:1', 'cyan'],
    ]);
    expect(model.stations.get('bus')).toMatchObject({ tone: 'amber', action: { type: 'none' } });
    expect(model.stations.get('node:n1')).toMatchObject({
      tone: 'blue',
      badge: 2,
      action: { type: 'node', nodeId: 'n1' },
    });
    expect(model.stations.get('node:n1')?.details).toEqual(['实时速率 1.5↑ 2↓ 条/秒']);
    expect(model.stations.get('user:1')).toMatchObject({
      tone: 'green',
      badge: 2,
      summary: '2 连接 · 网页',
      action: { type: 'user', userId: 1 },
    });
    expect(model.stations.get('user:1')?.details).toContain('疑似重连（同 Token 推断）');
    expect(model.stations.get('topic:analytics')).toMatchObject({
      tone: 'cyan',
      badge: 3,
      action: { type: 'topic', topic: 'analytics' },
    });
    expect(model.edgeActions.get(flowEdgeId('bus', 'node:n1'))).toEqual({ type: 'node', nodeId: 'n1' });
    expect(model.edgeActions.get(flowEdgeId('node:n1', 'user:1'))).toEqual({ type: 'user', userId: 1 });
    expect(model.edgeActions.get(flowEdgeId('topic:analytics', 'user:1'))).toEqual({
      type: 'topic-user',
      topic: 'analytics',
      userId: 1,
    });
    expect([...(model.adjacency.get('user:1') ?? [])].sort()).toEqual(['node:n1', 'topic:analytics']);
  });

  it('keeps only visible flow edges when caps omit tail nodes and reports omitted totals', () => {
    const topology: WsTopology = {
      nodes: [
        node('bus', 'bus', 'Redis 扇出总线', { users: 3 }),
        node('gateway', 'node:n1', 'gw-1', { nodeId: 'n1', connections: 3, users: 3 }),
        node('user', 'user:1', '活动用户', { userId: 1, connections: 1, users: 1 }),
        node('user', 'user:2', '长尾用户', { userId: 2, connections: 2, users: 1 }),
        node('topic', 'topic:a', 'a', { topic: 'a', users: 2, sent: 4 }),
        node('topic', 'topic:b', 'b', { topic: 'b', users: 1, sent: 2 }),
      ],
      edges: [
        { id: 'fanout:n1', source: 'bus', target: 'node:n1', label: 'wsStats / 推送', kind: 'fanout' },
        { id: 'attach:n1:1', source: 'node:n1', target: 'user:1', label: '1 连接', kind: 'attach' },
        { id: 'attach:n1:2', source: 'node:n1', target: 'user:2', label: '2 连接', kind: 'attach' },
        { id: 'deliver:a:1', source: 'topic:a', target: 'user:1', label: '3 条', kind: 'deliver' },
        { id: 'deliver:a:2', source: 'topic:a', target: 'user:2', label: '1 条', kind: 'deliver' },
        { id: 'deliver:b:1', source: 'topic:b', target: 'user:1', label: '2 条', kind: 'deliver' },
      ],
      truncatedUsers: 2,
      truncatedTopics: 1,
      userCount: 3,
      topicCount: 2,
    };
    const model = buildWsTopologyFlowModel(topology, {}, { gateways: 4, users: 1, topics: 1 });
    expect(model.visible).toEqual({ users: 1, topics: 1, gateways: 1 });
    // 长尾用户的 2 条连接不在图中，网关徽标只统计可见归属；Topic 徽标同理只统计可见投递
    expect(model.omitted).toEqual({ users: 2, topics: 1, gateways: 0 });
    expect(model.stations.get('node:n1')?.badge).toBe(1);
    expect(model.stations.get('topic:a')?.badge).toBe(3);
    expect([...model.weights.keys()].sort()).toEqual(
      [flowEdgeId('bus', 'node:n1'), flowEdgeId('node:n1', 'user:1'), flowEdgeId('topic:a', 'user:1')].sort(),
    );
    expect(model.edgeActions.size).toBe(3);
  });
});
