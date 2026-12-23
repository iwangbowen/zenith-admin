import { enumField, stringField, usePageSearch } from '@/lib/page-search';
import PageLoading from '@/components/PageLoading';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner, Button, Empty, Input, Select, SideSheet, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Activity, Copy, RadioTower, RefreshCw, Search, X } from 'lucide-react';
import { useMonitorWsMetrics } from '@/hooks/queries/monitor';
import { usePagination } from '@/hooks/usePagination';
import ConfigurableTable from '@/components/ConfigurableTable';
import DateTimeText from '@/components/DateTimeText';
import { EMPTY_PLACEHOLDER, dateTimeColumn, overflowTagColumn } from '@/utils/table-columns';
import { copyTextWithToast } from '@/utils/clipboard';
import { formatSecondsHuman } from '@/utils/format';
import { useNowTick } from '@/hooks/useNowTick';
import {
  WS_CLIENT_KIND_LABELS,
  describeWsClient,
  groupWsDisconnectReasons,
  inferWsReconnects,
  statWsClients,
  statWsTopicDirections,
  summarizeWsHealth,
  type MonitorWsConnection,
  type MonitorWsDisconnect,
  type MonitorWsMetrics,
  type MonitorWsFanoutNode,
  type MonitorWsNode,
  type WsTopicDirectionStat,
} from '@zenith/shared/platform';
import type { WsNodeRate } from './WsTopologyView';
import { WsReconnectSection } from './WsTopologyInsights';
import WsOverviewPane from './WsOverviewPane';
import WsMonitorTabs, { type WsMonitorView } from './WsMonitorTabs';
import { WsConnectionStatusTag, toStatus } from './WsConnectionStatus';
import WsMessageFlow, { wsMessageSearch } from './WsMessageFlow';
import './WebSocketMonitorPage.css';

const { Title, Text } = Typography;

const numberFormatter = new Intl.NumberFormat('zh-CN');
const formatNumber = (value: number) => numberFormatter.format(value);
const formatRate = (value: number) => (Number.isInteger(value) ? formatNumber(value) : value.toFixed(1));

/** 扇出订阅状态展示：只有 `subscribed` 才代表跨进程推送可达 */
type WsFanoutState = MonitorWsFanoutNode['state'];

const WS_FANOUT_STATE_LABELS: Record<WsFanoutState, string> = {
  subscribed: '正常',
  degraded: '降级',
  idle: '未订阅',
};

const WS_FANOUT_STATE_COLORS: Record<WsFanoutState, 'green' | 'red' | 'grey'> = {
  subscribed: 'green',
  degraded: 'red',
  idle: 'grey',
};

/** 租户分布的分组键：平台侧用户（tenantId 为空）单独一组 */
const PLATFORM_TENANT_KEY = 'platform';
const wsMonitorSearch = {
  ...wsMessageSearch,
  tab: enumField(['overview', 'connections', 'disconnects', 'messages', 'topology'] as const, 'overview'),
  'connections.keyword': stringField(),
  'connections.status': enumField(['all', 'active', 'idle'] as const, 'all'),
  'connections.node': stringField('all'),
  'connections.tenant': stringField('all'),
  'disconnects.reason': stringField('all'),
  'disconnects.node': stringField('all'),
};
const connectionKey = (connection: { nodeId: string; connId: string }) => `${connection.nodeId}:${connection.connId}`;
const tenantKey = (tenantId: number | null) => (tenantId === null ? PLATFORM_TENANT_KEY : String(tenantId));

/** 详情面板的数据来源说明：仍在线的连接是实时数据，已断开的是断开前最后一次采集 */
function describeDetailSource(liveSelected: MonitorWsConnection | null, live: boolean): string {
  if (!liveSelected) return '以下为断开前最后一次采集到的数据';
  return `实时数据 · ${live ? '每 5 秒刷新' : '已暂停'}`;
}

/**
 * 指标缺失时的兜底：加载失败 / 首次加载 / 空数据三态互斥。
 * 用早返回表达，避免在 JSX 里串成嵌套三元（Sonar S3358）。
 */
function MonitorFallback({ query }: Readonly<{ query: ReturnType<typeof useMonitorWsMetrics> }>) {
  if (query.isError) {
    return (
      <div className="ws-monitor-empty">
        <Empty
          title="WebSocket 监控数据加载失败"
          description={query.error instanceof Error ? query.error.message : '请稍后重试'}
        >
          <Button icon={<RefreshCw size={14} />} loading={query.isFetching} onClick={() => void query.refetch()}>
            重试
          </Button>
        </Empty>
      </div>
    );
  }
  if (query.isFetching)
    return (
      <div className="ws-monitor-empty">
        <PageLoading inline />
      </div>
    );
  return (
    <div className="ws-monitor-empty">
      <Empty title="暂无 WebSocket 监控数据" />
    </div>
  );
}

export default function WebSocketMonitorPage() {
  const [live, setLive] = useState(true);
  const query = useMonitorWsMetrics(live ? 5000 : false);
  const [frozen, setFrozen] = useState<{ metrics: MonitorWsMetrics | null; at: number } | null>(null);
  const metrics = live ? (query.data ?? null) : (frozen?.metrics ?? null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const { values, set: setSearch } = usePageSearch(wsMonitorSearch);
  const {
    'connections.keyword': keyword,
    'connections.status': status,
    'connections.node': nodeFilter,
    'connections.tenant': tenantFilter,
    'disconnects.reason': reasonFilter,
    'disconnects.node': disconnectNode,
    tab: activeView,
  } = values;
  const setActiveView = (tab: WsMonitorView) => setSearch({ tab }, { replace: true });
  const setKeyword = (value: string) =>
    setSearch({ 'connections.keyword': value }, { replace: true, resetListPages: 'connections' });
  const setStatus = (value: typeof status) =>
    setSearch({ 'connections.status': value }, { resetListPages: 'connections' });
  const setNodeFilter = (value: string) => setSearch({ 'connections.node': value }, { resetListPages: 'connections' });
  const setTenantFilter = (value: string | ((previous: string) => string)) =>
    setSearch(
      (prev) => ({ 'connections.tenant': typeof value === 'string' ? value : value(prev['connections.tenant']) }),
      { resetListPages: 'connections' },
    );
  const setReasonFilter = (value: string | ((previous: string) => string)) =>
    setSearch(
      (prev) => ({ 'disconnects.reason': typeof value === 'string' ? value : value(prev['disconnects.reason']) }),
      { resetListPages: 'disconnects' },
    );
  const setDisconnectNode = (value: string) =>
    setSearch({ 'disconnects.node': value }, { resetListPages: 'disconnects' });
  /** 节点与连接复合身份，避免跨节点的进程内连接序号碰撞。 */
  const [selectedConnKey, setSelectedConnKey] = useState<string | null>(null);
  /** 连接断开后仍可查看的最后一次快照（配合「已断开」提示） */
  const [selectedSnapshot, setSelectedSnapshot] = useState<MonitorWsConnection | null>(null);
  const connectionsPagination = usePagination({ pageSize: 20, urlKey: 'connections' });
  const disconnectsPagination = usePagination({ pageSize: 20, urlKey: 'disconnects' });
  const tickingNow = useNowTick();
  const now = live ? tickingNow : (frozen?.at ?? tickingNow);

  const messages = useMemo(() => metrics?.messages ?? [], [metrics]);
  const nodes = useMemo(() => metrics?.nodes ?? [], [metrics]);
  /** 租户分布（服务端按可见连接现算），同时供表格列取租户名 */
  const tenantStats = useMemo(() => metrics?.tenants ?? [], [metrics]);
  const tenantNames = useMemo(
    () =>
      new Map(
        tenantStats
          .filter((t) => t.tenantId !== null)
          .map((t) => [t.tenantId as number, t.tenantName ?? `#${t.tenantId}`]),
      ),
    [tenantStats],
  );
  /** 扇出画像按节点索引：节点表要按 nodeId 取本节点的订阅状态与投递计数 */
  const fanoutByNode = useMemo(
    () => new Map((metrics?.fanout.nodes ?? []).map((node) => [node.nodeId, node])),
    [metrics],
  );

  const health = useMemo(
    () => (metrics ? summarizeWsHealth(metrics.connections, metrics.currentUsers, messages, now) : null),
    [metrics, messages, now],
  );
  const reasonStats = useMemo(() => groupWsDisconnectReasons(metrics?.recentDisconnects ?? []), [metrics]);
  const topicStats = useMemo(() => statWsTopicDirections(messages), [messages]);
  const reconnects = useMemo(
    () => (metrics ? inferWsReconnects(metrics.connections, metrics.recentDisconnects) : []),
    [metrics],
  );
  const clientStats = useMemo(() => statWsClients(metrics?.connections ?? []), [metrics]);

  /** 累计收发差值换算实时速率；进程重启导致计数回退时丢弃本轮 */
  const [rates, setRates] = useState<{ sentPerSec: number; recvPerSec: number } | null>(null);
  const prevTotalsRef = useRef<{ at: number; sent: number; recv: number } | null>(null);
  useEffect(() => {
    if (!metrics) return;
    const now = Date.now();
    const prev = prevTotalsRef.current;
    prevTotalsRef.current = { at: now, sent: metrics.totalSent, recv: metrics.totalRecv };
    if (!prev || now <= prev.at) return;
    const seconds = (now - prev.at) / 1000;
    const deltaSent = metrics.totalSent - prev.sent;
    const deltaRecv = metrics.totalRecv - prev.recv;
    if (deltaSent < 0 || deltaRecv < 0) {
      setRates(null);
      return;
    }
    setRates({
      sentPerSec: Math.round((deltaSent / seconds) * 10) / 10,
      recvPerSec: Math.round((deltaRecv / seconds) * 10) / 10,
    });
  }, [metrics]);

  /** 各网关节点收发速率（轮询差值换算，进程重启回退时丢弃本轮） */
  const [nodeRates, setNodeRates] = useState<Record<string, WsNodeRate>>({});
  const prevNodesRef = useRef<{ at: number; byId: Map<string, { sent: number; recv: number }> } | null>(null);
  useEffect(() => {
    if (!metrics) return;
    const now = Date.now();
    const byId = new Map(metrics.nodes.map((n) => [n.nodeId, { sent: n.sent, recv: n.recv }]));
    const prev = prevNodesRef.current;
    prevNodesRef.current = { at: now, byId };
    if (!prev || now <= prev.at) return;
    const seconds = (now - prev.at) / 1000;
    const next: Record<string, WsNodeRate> = {};
    for (const [nodeId, cur] of byId) {
      const p = prev.byId.get(nodeId);
      if (!p) continue;
      const deltaSent = cur.sent - p.sent;
      const deltaRecv = cur.recv - p.recv;
      if (deltaSent < 0 || deltaRecv < 0) continue;
      next[nodeId] = {
        sentPerSec: Math.round((deltaSent / seconds) * 10) / 10,
        recvPerSec: Math.round((deltaRecv / seconds) * 10) / 10,
      };
    }
    setNodeRates(next);
  }, [metrics]);

  const toggleLive = () => {
    if (live) setFrozen({ metrics, at: Date.now() });
    else {
      prevTotalsRef.current = null;
      prevNodesRef.current = null;
      setRates(null);
      setNodeRates({});
    }
    setLive((value) => !value);
  };
  const refresh = async () => {
    const result = await query.refetch();
    if (!liveRef.current && result.data) setFrozen({ metrics: result.data, at: Date.now() });
  };

  const nodeOptions = useMemo(() => nodes.map((n) => ({ value: n.nodeId, label: n.nodeId })), [nodes]);
  const siblingCounts = useMemo(() => {
    const byToken = new Map<string, number>();
    const byUser = new Map<number, number>();
    for (const c of metrics?.connections ?? []) {
      byToken.set(c.tokenId, (byToken.get(c.tokenId) ?? 0) + 1);
      byUser.set(c.userId, (byUser.get(c.userId) ?? 0) + 1);
    }
    return { byToken, byUser };
  }, [metrics]);

  const filteredConnections = useMemo(() => {
    if (!metrics) return [];
    const normalized = keyword.trim().toLowerCase();
    return metrics.connections.filter((connection) => {
      const matchesKeyword =
        !normalized ||
        [
          connection.connId,
          connection.tokenId,
          connection.nodeId ?? '',
          connection.username ?? '',
          connection.nickname ?? '',
          String(connection.userId),
        ].some((value) => value.toLowerCase().includes(normalized));
      return (
        matchesKeyword &&
        (status === 'all' || toStatus(connection, now) === status) &&
        (nodeFilter === 'all' || connection.nodeId === nodeFilter) &&
        (tenantFilter === 'all' || tenantKey(connection.tenantId) === tenantFilter)
      );
    });
  }, [keyword, metrics, now, status, nodeFilter, tenantFilter]);

  const filteredDisconnects = useMemo(() => {
    if (!metrics) return [];
    return metrics.recentDisconnects.filter(
      (d) =>
        (reasonFilter === 'all' || d.reason === reasonFilter) &&
        (disconnectNode === 'all' || d.nodeId === disconnectNode),
    );
  }, [disconnectNode, metrics, reasonFilter]);

  /** 仍在线的那条连接（断开后为 null），详情面板据此在「实时数据」与「已断开」两种形态间切换 */
  const liveSelected = useMemo(
    () =>
      selectedConnKey === null
        ? null
        : (metrics?.connections.find((c) => connectionKey(c) === selectedConnKey) ?? null),
    [metrics, selectedConnKey],
  );
  useEffect(() => {
    if (liveSelected) setSelectedSnapshot(liveSelected);
  }, [liveSelected]);
  /** 展示用记录：优先取在线快照，连接消失后退回断开前那一次 */
  const selectedConnection = liveSelected ?? selectedSnapshot;
  const selectedDisconnect = useMemo(
    () =>
      liveSelected || selectedConnKey === null
        ? null
        : (metrics?.recentDisconnects.find((d) => connectionKey(d) === selectedConnKey) ?? null),
    [liveSelected, metrics, selectedConnKey],
  );
  const openConnection = (record: MonitorWsConnection) => {
    setSelectedConnKey(connectionKey(record));
    setSelectedSnapshot(record);
  };

  const selectedSiblings = useMemo(() => {
    if (!selectedConnection || !metrics) return { sameToken: [], sameUser: [] };
    return {
      sameToken: metrics.connections.filter(
        (c) => c.tokenId === selectedConnection.tokenId && connectionKey(c) !== connectionKey(selectedConnection),
      ),
      sameUser: metrics.connections.filter(
        (c) => c.userId === selectedConnection.userId && c.tokenId !== selectedConnection.tokenId,
      ),
    };
  }, [metrics, selectedConnection]);
  const selectedMessages = useMemo(() => {
    if (!selectedConnection) return [];
    return messages
      .filter((m) => m.connId === selectedConnection.connId && m.nodeId === selectedConnection.nodeId)
      .slice(0, 5);
  }, [messages, selectedConnection]);

  const nodeColumns: ColumnProps<MonitorWsNode>[] = [
    // 弹性主列：节点 ID 长度不定，容器更宽时由它吸收剩余空间
    { title: '服务节点', dataIndex: 'nodeId', minWidth: 240 },
    {
      title: '连接数',
      dataIndex: 'connections',
      width: 100,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
    {
      title: '在线用户',
      dataIndex: 'users',
      width: 100,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
    {
      title: '发送',
      dataIndex: 'sent',
      width: 100,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
    {
      title: '接收',
      dataIndex: 'recv',
      width: 100,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
    // 扇出画像：跨进程推送是否可达、发出去多少、收到多少、丢了多少
    {
      title: '扇出订阅',
      dataIndex: 'fanoutState',
      key: 'fanoutState',
      width: 110,
      render: (_: unknown, record: MonitorWsNode) => (
        <Tag size="small" color={WS_FANOUT_STATE_COLORS[fanoutByNode.get(record.nodeId)?.state ?? 'idle']}>
          {WS_FANOUT_STATE_LABELS[fanoutByNode.get(record.nodeId)?.state ?? 'idle']}
        </Tag>
      ),
    },
    {
      title: '扇出发布',
      dataIndex: 'fanoutPublished',
      key: 'fanoutPublished',
      width: 110,
      align: 'right' as const,
      render: (_: unknown, record: MonitorWsNode) => formatNumber(fanoutByNode.get(record.nodeId)?.published ?? 0),
    },
    {
      title: '跨进程投递',
      dataIndex: 'fanoutDelivered',
      key: 'fanoutDelivered',
      width: 120,
      align: 'right' as const,
      render: (_: unknown, record: MonitorWsNode) => formatNumber(fanoutByNode.get(record.nodeId)?.delivered ?? 0),
    },
    {
      title: '扇出丢弃',
      dataIndex: 'fanoutDropped',
      key: 'fanoutDropped',
      width: 110,
      align: 'right' as const,
      render: (_: unknown, record: MonitorWsNode) => {
        const dropped = fanoutByNode.get(record.nodeId)?.dropped ?? 0;
        return dropped > 0 ? (
          <Text type="danger" strong>
            {formatNumber(dropped)}
          </Text>
        ) : (
          formatNumber(dropped)
        );
      },
    },
  ];

  const topicColumns: ColumnProps<WsTopicDirectionStat>[] = [
    // 弹性主列：Topic / 类型名长度差异最大
    { title: 'Topic / 类型', dataIndex: 'topic', minWidth: 240 },
    {
      title: '入站',
      dataIndex: 'inbound',
      width: 90,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
    {
      title: '出站',
      dataIndex: 'outbound',
      width: 90,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
    {
      title: '失败',
      dataIndex: 'failed',
      width: 90,
      align: 'right' as const,
      render: (value: number) =>
        value > 0 ? (
          <Text type="danger" strong>
            {formatNumber(value)}
          </Text>
        ) : (
          formatNumber(value)
        ),
    },
    {
      title: '采样消息数',
      dataIndex: 'messages',
      width: 110,
      align: 'right' as const,
      render: (_: unknown, r: WsTopicDirectionStat) => formatNumber(r.inbound + r.outbound),
    },
    {
      title: '采样字节数',
      dataIndex: 'bytes',
      width: 130,
      align: 'right' as const,
      render: (value: number) => `${formatNumber(value)} B`,
    },
  ];

  const connectionColumns: ColumnProps<MonitorWsConnection>[] = [
    {
      title: '连接',
      dataIndex: 'connId',
      // 弹性主列：连接 ID 与 Token 都是定长技术标识，不换行，容器更宽时吸收剩余空间
      minWidth: 220,
      render: (value: string, record: MonitorWsConnection) => (
        <span className="ws-monitor-connection-cell">
          <Text strong>{value}</Text>
          <Text type="tertiary" size="small">
            Token {record.tokenId.slice(0, 10)}…
          </Text>
        </span>
      ),
    },
    {
      title: '节点',
      dataIndex: 'nodeId',
      width: 180,
      render: (value: string | undefined) => value ?? EMPTY_PLACEHOLDER,
    },
    {
      title: '租户',
      dataIndex: 'tenantId',
      width: 140,
      ellipsis: { showTitle: true },
      render: (_: unknown, record: MonitorWsConnection) =>
        record.tenantId === null ? (
          <Text type="tertiary" size="small">
            平台
          </Text>
        ) : (
          (tenantNames.get(record.tenantId) ?? `#${record.tenantId}`)
        ),
    },
    {
      title: '用户',
      dataIndex: 'userId',
      width: 150,
      render: (_value: number, record: MonitorWsConnection) => (
        <span>
          {record.nickname || record.username || EMPTY_PLACEHOLDER}{' '}
          <Text type="tertiary" size="small">
            #{record.userId}
          </Text>
        </span>
      ),
    },
    // 端形态 / IP / 最近消息：服务端已采集，此处补进列表列
    {
      title: '客户端',
      dataIndex: 'userAgent',
      width: 170,
      ellipsis: { showTitle: true },
      render: (_: unknown, record: MonitorWsConnection) => {
        const client = describeWsClient(record.userAgent);
        return `${WS_CLIENT_KIND_LABELS[client.kind]} · ${client.browser} · ${client.os}`;
      },
    },
    {
      title: 'IP',
      dataIndex: 'ip',
      width: 130,
      className: 'table-cell-muted',
      ellipsis: { showTitle: true },
      render: (value: string | null) => value ?? EMPTY_PLACEHOLDER,
    },
    {
      title: '最近业务消息',
      dataIndex: 'lastMessageType',
      width: 210,
      ellipsis: { showTitle: true },
      render: (_: unknown, record: MonitorWsConnection) => {
        if (!record.lastMessageType) return EMPTY_PLACEHOLDER;
        const ago =
          record.lastMessageAt === null ? '' : ` · ${formatSecondsHuman((now - record.lastMessageAt) / 1000)}前`;
        return `${record.lastDirection === 'inbound' ? '入' : '出'} · ${record.lastMessageType}${ago}`;
      },
    },
    overflowTagColumn<MonitorWsConnection>({
      title: '多端',
      dataIndex: 'presence',
      width: 130,
      contentWidth: 98,
      getItems: (_: unknown, record: MonitorWsConnection) => {
        const tokenCount = siblingCounts.byToken.get(record.tokenId) ?? 0;
        const userCount = siblingCounts.byUser.get(record.userId) ?? 0;
        const items: { key: string; label: string; color: 'blue' | 'violet' }[] = [];
        if (tokenCount > 1) items.push({ key: 'token', label: `${tokenCount} 标签页`, color: 'blue' });
        if (userCount > 1) items.push({ key: 'user', label: `${userCount} 连接`, color: 'violet' });
        return items;
      },
      tagSize: 'small',
      popoverWidth: 200,
      empty: (
        <Text type="tertiary" size="small">
          单端
        </Text>
      ),
    }),
    {
      title: '状态',
      dataIndex: 'connectionStatus',
      key: 'connectionStatus',
      width: 80,
      render: (_: unknown, record: MonitorWsConnection) => <WsConnectionStatusTag status={toStatus(record, now)} />,
    },
    dateTimeColumn('建立时间', 'connectedAt'),
    dateTimeColumn('最近活动', 'lastActivityAt'),
    {
      title: '持续时间',
      dataIndex: 'connectionDuration',
      key: 'connectionDuration',
      width: 110,
      align: 'right' as const,
      sorter: (a?: MonitorWsConnection, b?: MonitorWsConnection) => (a?.connectedAt ?? 0) - (b?.connectedAt ?? 0),
      render: (_: unknown, record: MonitorWsConnection) => formatSecondsHuman((now - record.connectedAt) / 1000),
    },
    {
      title: '发送',
      dataIndex: 'sent',
      width: 90,
      align: 'right' as const,
      sorter: (a?: MonitorWsConnection, b?: MonitorWsConnection) => (a?.sent ?? 0) - (b?.sent ?? 0),
      render: (value: number) => formatNumber(value),
    },
    {
      title: '接收',
      dataIndex: 'recv',
      width: 90,
      align: 'right' as const,
      sorter: (a?: MonitorWsConnection, b?: MonitorWsConnection) => (a?.recv ?? 0) - (b?.recv ?? 0),
      render: (value: number) => formatNumber(value),
    },
  ];

  const disconnectColumns: ColumnProps<MonitorWsDisconnect>[] = [
    // 弹性主列：连接 ID 在断开记录里同样是最长且最重要的技术标识
    { title: '连接', dataIndex: 'connId', minWidth: 140 },
    {
      title: '节点',
      dataIndex: 'nodeId',
      width: 180,
      render: (value: string | undefined) => value ?? EMPTY_PLACEHOLDER,
    },
    {
      title: '用户',
      dataIndex: 'userId',
      width: 150,
      render: (_value: number, record: MonitorWsDisconnect) => (
        <span>
          {record.nickname || record.username || EMPTY_PLACEHOLDER}{' '}
          <Text type="tertiary" size="small">
            #{record.userId}
          </Text>
        </span>
      ),
    },
    dateTimeColumn('断开时间', 'at'),
    {
      title: '原因',
      dataIndex: 'reason',
      width: 140,
      render: (value: string) => <Tag size="small">{value || EMPTY_PLACEHOLDER}</Tag>,
    },
    {
      title: '持续时间',
      dataIndex: 'duration',
      width: 110,
      render: (value: number) => formatSecondsHuman(value / 1000),
    },
    {
      title: '发送',
      dataIndex: 'sent',
      width: 90,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
    {
      title: '接收',
      dataIndex: 'recv',
      width: 90,
      align: 'right' as const,
      render: (value: number) => formatNumber(value),
    },
  ];

  const hasConnectionFilter = keyword !== '' || status !== 'all' || nodeFilter !== 'all' || tenantFilter !== 'all';
  const hasDisconnectFilter = reasonFilter !== 'all' || disconnectNode !== 'all';

  return (
    <div className="page-container ws-monitor-page">
      <div className="ws-monitor-header">
        <div className="ws-monitor-heading">
          <Title heading={5}>
            <RadioTower size={18} />
            WebSocket 连接
          </Title>
          <Text type="tertiary">
            实时查看连接状态、活动情况、消息计数和断开记录{live ? ' · 每 5 秒刷新' : ' · 已暂停'}
          </Text>
        </div>
        <div className="ws-monitor-header__actions">
          <Button size="small" onClick={toggleLive}>
            {live ? '暂停刷新' : '继续刷新'}
          </Button>
          <Button icon={<RefreshCw size={14} />} size="small" loading={query.isFetching} onClick={() => void refresh()}>
            刷新
          </Button>
        </div>
      </div>

      {metrics ? (
        <>
          <div className="ws-monitor-metrics">
            <div>
              <Text type="tertiary" size="small">
                当前连接
              </Text>
              <strong>{formatNumber(metrics.currentConnections)}</strong>
              <Text type="tertiary" size="small">
                条
              </Text>
            </div>
            <div>
              <Text type="tertiary" size="small">
                在线用户
              </Text>
              <strong>{formatNumber(metrics.currentUsers)}</strong>
              <Text type="tertiary" size="small">
                人
              </Text>
            </div>
            <div>
              <Text type="tertiary" size="small">
                累计连接
              </Text>
              <strong>{formatNumber(metrics.totalConnects)}</strong>
              <Text type="tertiary" size="small">
                次
              </Text>
            </div>
            <div>
              <Text type="tertiary" size="small">
                累计发送
              </Text>
              <strong>{formatNumber(metrics.totalSent)}</strong>
              <Text type="tertiary" size="small">
                帧（含心跳）{rates ? ` · ${formatRate(rates.sentPerSec)} 条/秒` : ''}
              </Text>
            </div>
            <div>
              <Text type="tertiary" size="small">
                累计接收
              </Text>
              <strong>{formatNumber(metrics.totalRecv)}</strong>
              <Text type="tertiary" size="small">
                帧（含心跳）{rates ? ` · ${formatRate(rates.recvPerSec)} 条/秒` : ''}
              </Text>
            </div>
            <div>
              <Text type="tertiary" size="small">
                累计断开
              </Text>
              <strong>{formatNumber(metrics.totalDisconnects)}</strong>
              <Text type="tertiary" size="small">
                次
              </Text>
            </div>
          </div>

          {health && (
            <div className="ws-monitor-health">
              <span>
                业务采样成功率{' '}
                <strong>{health.successRate === null ? EMPTY_PLACEHOLDER : `${health.successRate}%`}</strong>
              </span>
              <span>
                空闲连接 <strong>{formatNumber(health.idleCount)}</strong>
                {health.idleRatio === null ? '' : `（${health.idleRatio}%）`}
              </span>
              <span>
                人均连接 <strong>{health.avgConnsPerUser ?? EMPTY_PLACEHOLDER}</strong>
              </span>
              <span>
                平均在线时长{' '}
                <strong>
                  {health.avgDurationSec === null ? EMPTY_PLACEHOLDER : formatSecondsHuman(health.avgDurationSec)}
                </strong>
              </span>
            </div>
          )}

          {/* 跨进程扇出：本进程与其它 api 节点之间的推送可达性。
              推送是 at-most-once，降级期间发出的信封不会补发，因此订阅状态与丢弃数是丢消息的唯一证据 */}
          <div className="ws-monitor-health">
            <span>
              跨进程扇出 <strong>{metrics.fanout.degradedNodes > 0 ? '降级' : '正常'}</strong>
              {`（${metrics.fanout.subscribedNodes}/${nodes.length} 个节点已订阅${metrics.fanout.degradedNodes > 0 ? `，${metrics.fanout.degradedNodes} 个降级` : ''}）`}
            </span>
            <span>
              发布信封 <strong>{formatNumber(metrics.fanout.published)}</strong> 封
              {metrics.fanout.publishFailed > 0 ? `（失败 ${formatNumber(metrics.fanout.publishFailed)}）` : ''}
            </span>
            <span>
              跨进程投递 <strong>{formatNumber(metrics.fanout.delivered)}</strong> 封
            </span>
            <span>
              丢弃 <strong>{formatNumber(metrics.fanout.dropped)}</strong> 封
            </span>
          </div>

          <WsMonitorTabs
            activeView={activeView}
            connections={metrics.connections.length}
            messages={messages.length}
            onChange={setActiveView}
          />
          {activeView === 'overview' && (
            <WsOverviewPane
              metrics={metrics}
              nodeRates={nodeRates}
              live={live}
              clientStats={clientStats}
              onOpenConnection={openConnection}
              onInspectTopic={(topic) => {
                setSearch(
                  {
                    tab: 'messages',
                    'messages.keyword': topic,
                    'messages.scope': 'business',
                    'messages.type': undefined,
                    'messages.node': undefined,
                    'messages.direction': undefined,
                    'messages.failedOnly': undefined,
                  },
                  { resetListPages: ['wsMessageFlow', 'wsMessageFlowHeartbeat'] },
                );
              }}
              onSelectNode={(nodeId) => {
                setSearch(
                  {
                    tab: 'connections',
                    'connections.keyword': '',
                    'connections.status': 'all',
                    'connections.node': nodeId,
                  },
                  { resetListPages: 'connections' },
                );
              }}
            />
          )}
          {activeView === 'connections' && (
            <div className="ws-monitor-view-pane">
              <section className="ws-monitor-section">
                <div className="ws-monitor-section__header">
                  <div>
                    <Title heading={6}>
                      <Activity size={15} />
                      在线连接{' '}
                      <Text type="tertiary">
                        {filteredConnections.length} / {metrics.connections.length}
                      </Text>
                    </Title>
                  </div>
                  <div className="ws-monitor-filters">
                    <Input
                      prefix={<Search size={14} />}
                      value={keyword}
                      onChange={setKeyword}
                      placeholder="连接 ID / 用户 / Token / 节点"
                      showClear
                    />
                    <Select
                      value={nodeFilter}
                      onChange={(value) => setNodeFilter(value as string)}
                      optionList={[{ value: 'all', label: '全部节点' }, ...nodeOptions]}
                      className="ws-monitor-filter-select"
                    />
                    <Button theme={status === 'all' ? 'solid' : 'light'} size="small" onClick={() => setStatus('all')}>
                      全部
                    </Button>
                    <Button
                      theme={status === 'active' ? 'solid' : 'light'}
                      size="small"
                      onClick={() => setStatus('active')}
                    >
                      活跃
                    </Button>
                    <Button
                      theme={status === 'idle' ? 'solid' : 'light'}
                      size="small"
                      onClick={() => setStatus('idle')}
                    >
                      空闲
                    </Button>
                    {hasConnectionFilter && (
                      <Button
                        icon={<X size={14} />}
                        theme="borderless"
                        size="small"
                        onClick={() => {
                          setSearch(
                            {
                              'connections.keyword': '',
                              'connections.status': 'all',
                              'connections.node': 'all',
                              'connections.tenant': 'all',
                            },
                            { resetListPages: 'connections' },
                          );
                        }}
                      >
                        清除
                      </Button>
                    )}
                  </div>
                </div>
                {/* 租户分布：直接点击切换筛选，与「最近断开」的原因标签同一交互（纯文本计数，不画进度条） */}
                {tenantStats.length > 0 && (
                  <div className="ws-monitor-reasons" aria-label="租户分布">
                    <button
                      type="button"
                      className={tenantFilter === 'all' ? 'is-active' : ''}
                      onClick={() => setTenantFilter('all')}
                    >
                      <span>全部租户</span>
                      <em>
                        {formatNumber(metrics.connections.length)} 条 · {formatNumber(metrics.currentUsers)} 人
                      </em>
                    </button>
                    {tenantStats.map((tenant) => {
                      const key = tenantKey(tenant.tenantId);
                      const label = tenant.tenantId === null ? '平台' : (tenant.tenantName ?? `#${tenant.tenantId}`);
                      return (
                        <button
                          key={key}
                          type="button"
                          className={tenantFilter === key ? 'is-active' : ''}
                          onClick={() => setTenantFilter((prev) => (prev === key ? 'all' : key))}
                        >
                          <span>{label}</span>
                          <em>
                            {formatNumber(tenant.connections)} 条 · {formatNumber(tenant.users)} 人
                            {tenant.idle > 0 ? ` · 空闲 ${formatNumber(tenant.idle)}` : ''}
                          </em>
                        </button>
                      );
                    })}
                  </div>
                )}
                <ConfigurableTable<MonitorWsConnection>
                  columnSettingsKey="ws-monitor-connections"
                  clientSortKey="connections"
                  columns={connectionColumns}
                  dataSource={filteredConnections}
                  rowKey={(record) => (record ? connectionKey(record) : '')}
                  size="small"
                  loading={query.isFetching && !metrics}
                  // 只有这张表支持点行开详情，手型光标只随它走，不用页面级 .semi-table-row 规则
                  onRow={(record) => ({
                    onClick: () => {
                      if (record) openConnection(record);
                    },
                    style: { cursor: 'pointer' },
                  })}
                  // 每页条数与选项由 ConfigurableTable 按偏好补齐
                  pagination={
                    filteredConnections.length > 20
                      ? connectionsPagination.buildPagination(filteredConnections.length)
                      : false
                  }
                  empty="暂无符合条件的在线连接"
                  onRefresh={() => void refresh()}
                  refreshLoading={query.isFetching}
                />
              </section>
            </div>
          )}
          {activeView === 'disconnects' && (
            <div className="ws-monitor-view-pane">
              <section className="ws-monitor-section">
                <div className="ws-monitor-section__header">
                  <div>
                    <Title heading={6}>
                      最近断开 <Text type="tertiary">最多保留 50 条 · 已筛 {filteredDisconnects.length} 条</Text>
                    </Title>
                  </div>
                  <div className="ws-monitor-filters">
                    <Select
                      value={reasonFilter}
                      onChange={(value) => setReasonFilter(value as string)}
                      optionList={[
                        { value: 'all', label: '全部原因' },
                        ...reasonStats.map((r) => ({ value: r.reason, label: `${r.reason}（${r.count}）` })),
                      ]}
                      className="ws-monitor-filter-select"
                    />
                    <Select
                      value={disconnectNode}
                      onChange={(value) => setDisconnectNode(value as string)}
                      optionList={[{ value: 'all', label: '全部节点' }, ...nodeOptions]}
                      className="ws-monitor-filter-select"
                    />
                    {hasDisconnectFilter && (
                      <Button
                        icon={<X size={14} />}
                        theme="borderless"
                        size="small"
                        onClick={() => {
                          setSearch(
                            { 'disconnects.reason': 'all', 'disconnects.node': 'all' },
                            { resetListPages: 'disconnects' },
                          );
                        }}
                      >
                        清除
                      </Button>
                    )}
                  </div>
                </div>
                {reasonStats.length > 0 && (
                  <div className="ws-monitor-reasons" aria-label="断开原因分布">
                    {reasonStats.slice(0, 5).map((r) => (
                      <button
                        key={r.reason}
                        type="button"
                        className={reasonFilter === r.reason ? 'is-active' : ''}
                        onClick={() => setReasonFilter((prev) => (prev === r.reason ? 'all' : r.reason))}
                        title={`${r.reason}：${r.count} 次`}
                      >
                        <span>{r.reason}</span>
                        <em>{formatNumber(r.count)} 次</em>
                      </button>
                    ))}
                  </div>
                )}
                <ConfigurableTable<MonitorWsDisconnect>
                  columnSettingsKey="ws-monitor-disconnects"
                  columns={disconnectColumns}
                  dataSource={filteredDisconnects}
                  rowKey={(record) => (record ? `${record.nodeId}:${record.connId}:${record.at}` : '')}
                  size="small"
                  pagination={
                    filteredDisconnects.length > 20
                      ? disconnectsPagination.buildPagination(filteredDisconnects.length)
                      : false
                  }
                  empty="暂无断开记录"
                  onRefresh={() => void refresh()}
                  refreshLoading={query.isFetching}
                />
              </section>

              <WsReconnectSection reconnects={reconnects} />
            </div>
          )}
          {activeView === 'messages' && (
            <div className="ws-monitor-view-pane">
              <WsMessageFlow metrics={metrics} refreshing={query.isFetching} onRefresh={() => void refresh()} />
            </div>
          )}
          {activeView === 'topology' && (
            <div className="ws-monitor-view-pane">
              <section className="ws-monitor-section">
                <div className="ws-monitor-section__header">
                  <div>
                    <Title heading={6}>
                      服务节点 <Text type="tertiary">{nodes.length} 个</Text>
                    </Title>
                    <Text type="tertiary" size="small">
                      集群合并视图：各 api 节点快照按 30 秒节拍汇总，失联节点超过 90 秒自动移出
                    </Text>
                  </div>
                </div>
                <ConfigurableTable<MonitorWsNode>
                  columnSettingsKey="ws-monitor-nodes"
                  columns={nodeColumns}
                  dataSource={nodes}
                  rowKey="nodeId"
                  size="small"
                  pagination={false}
                  empty="暂无节点数据"
                  onRefresh={() => void refresh()}
                  refreshLoading={query.isFetching}
                />
              </section>
              <section className="ws-monitor-section">
                <div className="ws-monitor-section__header">
                  <div>
                    <Title heading={6}>消息 Topic / 类型聚合</Title>
                    <Text type="tertiary" size="small">
                      由最近 200 条业务消息采样现算，已排除 ping / pong 心跳，含入站 / 出站拆分与失败计数
                    </Text>
                  </div>
                </div>
                <ConfigurableTable<WsTopicDirectionStat>
                  columnSettingsKey="ws-monitor-topics"
                  columns={topicColumns}
                  dataSource={topicStats}
                  rowKey="topic"
                  size="small"
                  pagination={false}
                  empty="暂无 Topic 数据"
                  onRefresh={() => void refresh()}
                  refreshLoading={query.isFetching}
                />
              </section>
            </div>
          )}
        </>
      ) : (
        <MonitorFallback query={query} />
      )}

      <SideSheet
        title="连接详情"
        visible={selectedConnKey !== null}
        onCancel={() => setSelectedConnKey(null)}
        placement="right"
        width={440}
      >
        {selectedConnection && (
          <div className="ws-monitor-detail">
            <div className="ws-monitor-detail__status">
              {liveSelected ? (
                <WsConnectionStatusTag status={toStatus(selectedConnection, now)} />
              ) : (
                <Tag color="red" size="small">
                  已断开
                </Tag>
              )}
              <Text type="tertiary">{describeDetailSource(liveSelected, live)}</Text>
            </div>
            {!liveSelected && (
              <Banner
                type="warning"
                className="ws-monitor-detail__closed"
                description={
                  <>
                    该连接已于{' '}
                    <DateTimeText value={selectedDisconnect?.at ?? selectedConnection.lastActivityAt} mode="absolute" />{' '}
                    断开{selectedDisconnect?.reason ? `（${selectedDisconnect.reason}）` : ''}
                  </>
                }
              />
            )}
            <dl>
              <dt>连接 ID</dt>
              <dd className="ws-monitor-detail__copy">
                <span>{selectedConnection.connId}</span>
                <Button
                  icon={<Copy size={12} />}
                  theme="borderless"
                  size="small"
                  aria-label="复制连接 ID"
                  onClick={() => {
                    void copyTextWithToast(selectedConnection.connId);
                  }}
                />
              </dd>
              <dt>用户</dt>
              <dd>
                {selectedConnection.nickname || selectedConnection.username || EMPTY_PLACEHOLDER}（#
                {selectedConnection.userId}）
              </dd>
              <dt>Token</dt>
              <dd className="ws-monitor-detail__copy">
                <span className="ws-monitor-detail__mono">{selectedConnection.tokenId}</span>
                <Button
                  icon={<Copy size={12} />}
                  theme="borderless"
                  size="small"
                  aria-label="复制 Token"
                  onClick={() => {
                    void copyTextWithToast(selectedConnection.tokenId);
                  }}
                />
              </dd>
              <dt>节点</dt>
              <dd>{selectedConnection.nodeId ?? EMPTY_PLACEHOLDER}</dd>
              <dt>IP</dt>
              <dd className="ws-monitor-detail__copy">
                <span className="ws-monitor-detail__mono">{selectedConnection.ip ?? EMPTY_PLACEHOLDER}</span>
                {selectedConnection.ip && (
                  <Button
                    icon={<Copy size={12} />}
                    theme="borderless"
                    size="small"
                    aria-label="复制 IP"
                    onClick={() => {
                      void copyTextWithToast(selectedConnection.ip ?? '');
                    }}
                  />
                )}
              </dd>
              <dt>客户端</dt>
              <dd>
                {(() => {
                  const client = describeWsClient(selectedConnection.userAgent);
                  return client.browser === 'Unknown' && client.os === 'Unknown'
                    ? EMPTY_PLACEHOLDER
                    : `${client.browser} · ${client.os}`;
                })()}
              </dd>
              <dt>最近业务消息</dt>
              <dd>
                {selectedConnection.lastMessageType ? (
                  <span>
                    <Tag color={selectedConnection.lastDirection === 'inbound' ? 'blue' : 'green'} size="small">
                      {selectedConnection.lastDirection === 'inbound' ? '入站' : '出站'}
                    </Tag>{' '}
                    <span className="ws-monitor-detail__mono">{selectedConnection.lastMessageType}</span>{' '}
                    {selectedConnection.lastMessageAt !== null && (
                      <Text type="tertiary" size="small">
                        <DateTimeText value={selectedConnection.lastMessageAt} />
                      </Text>
                    )}
                  </span>
                ) : (
                  <Text type="tertiary" size="small">
                    暂无收发
                  </Text>
                )}
              </dd>
              <dt>建立时间</dt>
              <dd>
                <DateTimeText value={selectedConnection.connectedAt} />
              </dd>
              <dt>最近活动</dt>
              <dd>
                <DateTimeText value={selectedConnection.lastActivityAt} />
              </dd>
              <dt>持续时间</dt>
              <dd>{formatSecondsHuman((now - selectedConnection.connectedAt) / 1000)}</dd>
              <dt>发送消息</dt>
              <dd>{formatNumber(selectedConnection.sent)}</dd>
              <dt>接收消息</dt>
              <dd>{formatNumber(selectedConnection.recv)}</dd>
            </dl>
            {(selectedSiblings.sameToken.length > 0 || selectedSiblings.sameUser.length > 0) && (
              <div className="ws-monitor-detail__siblings">
                <Text strong size="small">
                  关联连接
                </Text>
                {selectedSiblings.sameToken.length > 0 && (
                  <div>
                    <Text type="tertiary" size="small">
                      同登录会话（{selectedSiblings.sameToken.length} 个标签页）
                    </Text>
                    <div className="ws-monitor-detail__sibling-list">
                      {selectedSiblings.sameToken.map((c) => (
                        <Button key={connectionKey(c)} size="small" theme="light" onClick={() => openConnection(c)}>
                          {c.connId}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
                {selectedSiblings.sameUser.length > 0 && (
                  <div>
                    <Text type="tertiary" size="small">
                      同用户其他会话（{selectedSiblings.sameUser.length} 条）
                    </Text>
                    <div className="ws-monitor-detail__sibling-list">
                      {selectedSiblings.sameUser.map((c) => (
                        <Button key={connectionKey(c)} size="small" theme="light" onClick={() => openConnection(c)}>
                          {c.connId}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="ws-monitor-detail__messages">
              <Text strong size="small">
                该连接最近业务消息（{selectedMessages.length}）
              </Text>
              {selectedMessages.length > 0 ? (
                <ul>
                  {selectedMessages.map((m) => (
                    <li key={`${m.nodeId}:${m.id}`}>
                      <Tag color={m.direction === 'inbound' ? 'blue' : 'green'} size="small">
                        {m.direction === 'inbound' ? '入站' : '出站'}
                      </Tag>
                      <span className="ws-monitor-detail__mono">{m.type}</span>
                      <Text type="tertiary" size="small">
                        <DateTimeText value={m.at} />
                      </Text>
                      {!m.success && (
                        <Tag color="red" size="small">
                          失败
                        </Tag>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <Text type="tertiary" size="small">
                  采样中暂无该连接的消息
                </Text>
              )}
            </div>
            <Text type="tertiary" size="small">
              消息内容默认不采集，仅展示脱敏后的元数据；消息流和 Topic 聚合可在对应页签查看。
            </Text>
          </div>
        )}
      </SideSheet>
    </div>
  );
}
