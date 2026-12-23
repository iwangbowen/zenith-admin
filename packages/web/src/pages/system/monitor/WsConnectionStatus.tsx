import { Tag } from '@douyinfe/semi-ui';
import { isWsConnectionActive, type MonitorWsConnection } from '@zenith/shared/platform';

export type ConnectionStatus = 'active' | 'idle';

export function toStatus(connection: MonitorWsConnection, now: number): ConnectionStatus {
  return isWsConnectionActive(connection.lastActivityAt, now) ? 'active' : 'idle';
}

/**
 * 连接活跃 / 空闲标签。
 *
 * 语义是「由最后活动时间派生的在线态」，与启用 / 禁用无关，因此不适用 `renderEnabledStatusTag`
 * （该类两态标签的文案与配色由 `COMMON_STATUS_LABELS` 定义，这里两个分支的文案都不同）。
 * 列与详情面板共用同一个组件，避免同一状态在两处漂移。
 */
export function WsConnectionStatusTag({ status }: { status: ConnectionStatus }) {
  return status === 'active' ? (
    <Tag color="green" size="small">
      活跃
    </Tag>
  ) : (
    <Tag color="orange" size="small">
      空闲
    </Tag>
  );
}
