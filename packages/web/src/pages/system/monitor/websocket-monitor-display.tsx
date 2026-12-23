import { type MonitorWsConnection, type MonitorWsFanoutNode } from '@zenith/shared/platform';
import { wsMessageSearch } from './WsMessageFlow';
import { enumField, stringField } from '@/lib/page-search';
import { useMonitorWsMetrics } from '@/hooks/queries/monitor';
import { Button, Empty } from '@douyinfe/semi-ui';
import { RefreshCw } from 'lucide-react';
import PageLoading from '@/components/PageLoading';

/** 扇出订阅状态展示：只有 `subscribed` 才代表跨进程推送可达 */
type WsFanoutState = MonitorWsFanoutNode['state'];

export const WS_FANOUT_STATE_LABELS: Record<WsFanoutState, string> = {
  subscribed: '正常',
  degraded: '降级',
  idle: '未订阅',
};

export const WS_FANOUT_STATE_COLORS: Record<WsFanoutState, 'green' | 'red' | 'grey'> = {
  subscribed: 'green',
  degraded: 'red',
  idle: 'grey',
};

export const wsMonitorSearch = {
  ...wsMessageSearch,
  tab: enumField(['overview', 'connections', 'disconnects', 'messages', 'topology'] as const, 'overview'),
  'connections.keyword': stringField(),
  'connections.status': enumField(['all', 'active', 'idle'] as const, 'all'),
  'connections.node': stringField('all'),
  'connections.tenant': stringField('all'),
  'disconnects.reason': stringField('all'),
  'disconnects.node': stringField('all'),
};

/** 详情面板的数据来源说明：仍在线的连接是实时数据，已断开的是断开前最后一次采集 */
export function describeDetailSource(liveSelected: MonitorWsConnection | null, live: boolean): string {
  if (!liveSelected) return '以下为断开前最后一次采集到的数据';
  return `实时数据 · ${live ? '每 5 秒刷新' : '已暂停'}`;
}

/**
 * 指标缺失时的兜底：加载失败 / 首次加载 / 空数据三态互斥。
 * 用早返回表达，避免在 JSX 里串成嵌套三元（Sonar S3358）。
 */
export function MonitorFallback({ query }: Readonly<{ query: ReturnType<typeof useMonitorWsMetrics> }>) {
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
