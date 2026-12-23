import type { MonitorWsConnection, MonitorWsMetrics, WsClientStats } from '@zenith/shared/platform';
import WsTopologyView, { type WsNodeRate } from './WsTopologyView';
import { WsClientTypeSection } from './WsTopologyInsights';
import WsTrendCharts from './WsTrendCharts';

interface WsOverviewPaneProps {
  metrics: MonitorWsMetrics;
  nodeRates: Record<string, WsNodeRate>;
  live: boolean;
  clientStats: WsClientStats;
  onOpenConnection: (connection: MonitorWsConnection) => void;
  onInspectTopic: (topic: string) => void;
  onSelectNode: (nodeId: string) => void;
}

/** 连接总览页签：关系拓扑、连接趋势与客户端类型分布同屏。 */
export default function WsOverviewPane({
  metrics,
  nodeRates,
  live,
  clientStats,
  onOpenConnection,
  onInspectTopic,
  onSelectNode,
}: WsOverviewPaneProps) {
  return (
    <div className="ws-monitor-view-pane">
      <WsTopologyView
        metrics={metrics}
        nodeRates={nodeRates}
        paused={!live}
        onSelectUser={(userId) => {
          const target = metrics.connections.find((c) => c.userId === userId);
          if (target) onOpenConnection(target);
        }}
        onInspectTopic={onInspectTopic}
        onSelectNode={onSelectNode}
      />
      {/* 连接趋势：与关系拓扑同屏，暂停刷新时趋势也停下 */}
      <WsTrendCharts refetchInterval={live ? 10_000 : false} />
      <WsClientTypeSection clientStats={clientStats} />
    </div>
  );
}
