import { Typography } from '@douyinfe/semi-ui';
import type { MonitorWsMetrics } from '@zenith/shared/platform';
import WsTopologyFlow from './WsTopologyFlow';

const { Title, Text } = Typography;

export interface WsNodeRate {
  sentPerSec: number;
  recvPerSec: number;
}

export interface WsTopologyViewProps {
  metrics: MonitorWsMetrics;
  /** 各网关节点的实时速率（页面由轮询差值换算） */
  nodeRates: Record<string, WsNodeRate>;
  /** 暂停刷新时冻结流场动画 */
  paused?: boolean;
  onSelectUser: (userId: number) => void;
  onInspectTopic: (topic: string) => void;
  onSelectNode: (nodeId: string) => void;
}

export default function WsTopologyView({
  metrics,
  nodeRates,
  paused = false,
  onSelectUser,
  onInspectTopic,
  onSelectNode,
}: WsTopologyViewProps) {
  return (
    <section className="ws-monitor-section ws-topo-section">
      <div className="ws-monitor-section__header">
        <div>
          <Title heading={6}>关系拓扑</Title>
          <Text type="tertiary" size="small">
            扇出总线 → 网关节点 → 用户；Topic → 用户表示最近 200 条业务出站采样中的投递（已排除 ping / pong
            心跳），不是订阅关系（/api/ws 无订阅原语）； 重连为同 Token 启发式推断。
          </Text>
        </div>
      </div>
      <WsTopologyFlow
        metrics={metrics}
        nodeRates={nodeRates}
        paused={paused}
        onSelectUser={onSelectUser}
        onInspectTopic={onInspectTopic}
        onSelectNode={onSelectNode}
      />
    </section>
  );
}
