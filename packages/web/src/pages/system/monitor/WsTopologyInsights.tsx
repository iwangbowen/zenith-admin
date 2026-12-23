import { Table, Tag, Typography } from '@douyinfe/semi-ui';
import { EMPTY_PLACEHOLDER, dateTimeColumn } from '@/utils/table-columns';
import { formatSecondsHuman } from '@/utils/format';
import {
  WS_CLIENT_KIND_LABELS,
  type WsClientKind,
  type WsClientStats,
  type WsReconnectLink,
} from '@zenith/shared/platform';

const { Title, Text } = Typography;

const numberFormatter = new Intl.NumberFormat('zh-CN');
const formatNumber = (value: number) => numberFormatter.format(value);

/** 客户端类型分布：连接总览底部摘要。 */
export function WsClientTypeSection({ clientStats }: Readonly<{ clientStats: WsClientStats }>) {
  return (
    <section className="ws-monitor-section">
      <div className="ws-monitor-section__header">
        <Title heading={6}>客户端类型分布</Title>
      </div>
      <div className="ws-monitor-metrics ws-monitor-metrics--4">
        {(Object.keys(WS_CLIENT_KIND_LABELS) as WsClientKind[]).map((kind) => {
          const stat = clientStats.byKind.find((s) => s.kind === kind);
          return (
            <div key={kind}>
              <Text type="tertiary" size="small">
                {WS_CLIENT_KIND_LABELS[kind]}
              </Text>
              <strong>{formatNumber(stat?.connections ?? 0)}</strong>
              <Text type="tertiary" size="small">
                连接 · {formatNumber(stat?.users ?? 0)} 用户
              </Text>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 疑似重连表：与最近断开同属「断开与重连」页签。 */
export function WsReconnectSection({ reconnects }: Readonly<{ reconnects: WsReconnectLink[] }>) {
  return (
    <section className="ws-monitor-section">
      <div className="ws-monitor-section__header">
        <div>
          <Title heading={6}>
            疑似重连 <Text type="tertiary">{reconnects.length} 条</Text>
          </Title>
          <Text type="tertiary" size="small">
            同一 Token 在断开前后 60 秒出现新连接即计入；跨节点即连接迁移。服务端不存连接血缘，此为推断。
          </Text>
        </div>
      </div>
      <Table
        size="small"
        bordered
        dataSource={reconnects}
        rowKey={(r) => (r ? `${r.newConnId}` : '')}
        pagination={false}
        empty={<Text type="tertiary">暂无命中的重连（单连接常驻时为空）</Text>}
        columns={[
          {
            title: '用户',
            dataIndex: 'userId',
            width: 150,
            render: (_: unknown, r: WsReconnectLink) => (
              <span>
                {r.nickname || r.username || EMPTY_PLACEHOLDER}{' '}
                <Text type="tertiary" size="small">
                  #{r.userId}
                </Text>
              </span>
            ),
          },
          {
            title: 'Token',
            dataIndex: 'tokenId',
            width: 130,
            render: (v: string) => (
              <Text type="tertiary" size="small">
                {v.slice(0, 10)}…
              </Text>
            ),
          },
          { title: '旧连接', dataIndex: 'prevConnId', width: 100 },
          {
            title: '断开原因',
            dataIndex: 'prevReason',
            width: 130,
            render: (v: string) => <Tag size="small">{v || EMPTY_PLACEHOLDER}</Tag>,
          },
          dateTimeColumn('断开时间', 'prevAt'),
          { title: '新连接', dataIndex: 'newConnId', width: 100 },
          { title: '落在节点', dataIndex: 'newNodeId', width: 180, render: (v: string) => v ?? EMPTY_PLACEHOLDER },
          {
            title: '迁移',
            dataIndex: 'crossNode',
            width: 90,
            render: (v: boolean) =>
              v ? (
                <Tag color="orange" size="small">
                  跨节点
                </Tag>
              ) : (
                <Tag color="grey" size="small">
                  同节点
                </Tag>
              ),
          },
          {
            title: '间隔',
            dataIndex: 'gapMs',
            width: 110,
            align: 'right' as const,
            render: (v: number) => (v >= 0 ? formatSecondsHuman(v / 1000) : `并存 ${formatSecondsHuman(-v / 1000)}`),
          },
        ]}
      />
    </section>
  );
}
