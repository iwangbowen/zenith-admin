/* oxlint-disable react/only-export-components -- 小组件与纯助手同文件（无缓存副作用），与 table-columns 同例 */
import { useNavigate } from '@tanstack/react-router';
import { Button, Empty, Space, Tag, Timeline, Typography } from '@douyinfe/semi-ui';
import { JsonBlock } from '@/components/JsonBlock';
import { BarChart, chartOptions, makeBarSpec, useChartPalette } from '@/components/charts';
import { usePermission } from '@/hooks/usePermission';
import { formatDateTime } from '@/utils/date';
import type { ErrorBreadcrumb, ErrorEvent } from '@zenith/shared/analytics';

const { Text } = Typography;

/** 前端错误页共享小组件与助手（原 FrontendErrorsPage.tsx 内嵌）。 */
export const CHART_COLORS = ['#f93920', '#ff8800', '#f5b70a', '#6a5af9', '#00b42a', '#14c9c9', '#8a38f5'];

export function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const next = Number(value);
  return Number.isFinite(next) ? next : null;
}

export function SmallDistribution({ data }: { readonly data: { name: string; value: number }[] }) {
  const palette = useChartPalette();
  if (data.length === 0) return <Empty title="暂无分布数据" style={{ padding: 16 }} />;
  const spec = makeBarSpec({
    data,
    xField: 'name',
    series: [{ field: 'value', name: '次数', color: palette.primary }],
    palette,
    horizontal: true,
    categoryAxisWidth: 90,
    showLabel: true,
    tooltip: { value: (v) => `${v} 次` },
  });
  return <BarChart {...spec} options={chartOptions} height={Math.max(140, data.length * 34)} />;
}

export function BreadcrumbTimeline({ breadcrumbs }: { readonly breadcrumbs: ErrorBreadcrumb[] | null }) {
  if (!breadcrumbs || breadcrumbs.length === 0) return <Empty title="暂无用户行为轨迹" style={{ padding: 16 }} />;
  return (
    <Timeline style={{ paddingLeft: 4 }}>
      {breadcrumbs.map((item, index) => (
        <Timeline.Item
          key={`${item.timestamp}-${index}`}
          time={formatDateTime(item.timestamp)}
          type={item.level === 'error' || item.level === 'fatal' ? 'error' : 'default'}
        >
          <Space spacing={6} wrap>
            <Tag color="blue" size="small">
              {item.type}
            </Tag>
            <Text>{item.message}</Text>
          </Space>
          {item.data && <JsonBlock maxHeight={140} value={item.data} />}
        </Timeline.Item>
      ))}
    </Timeline>
  );
}

/** 从事件提取服务端业务关联 ID。 */
function extractCorrelationId(event: Pick<ErrorEvent, 'correlationId'>): string | null {
  return event.correlationId && event.correlationId.length >= 8 ? event.correlationId : null;
}

/** 「查看服务端链路 / 服务端异常」跳转按钮（事件携带业务关联 ID 时展示；两边各按权限门控） */
export function TraceJumpButton({ event }: Readonly<{ event: Pick<ErrorEvent, 'correlationId'> }>) {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const correlationId = extractCorrelationId(event);
  if (!correlationId) return null;
  return (
    <>
      {hasPermission('system:trace:view') && (
        <Button
          size="small"
          theme="borderless"
          type="primary"
          onClick={() => void navigate({ href: `/system/trace?correlationId=${encodeURIComponent(correlationId)}` })}
        >
          查看服务端链路
        </Button>
      )}
      {hasPermission('system:exception-log:list') && (
        <Button
          size="small"
          theme="borderless"
          type="primary"
          onClick={() =>
            void navigate({
              href: `/system/exception-logs?tab=events&correlationId=${encodeURIComponent(correlationId)}`,
            })
          }
        >
          查看服务端异常
        </Button>
      )}
    </>
  );
}

/** 「查看会话回放」跳转按钮（事件携带 replayId 时展示） */
export function ReplayJumpButton({ replayId }: Readonly<{ replayId: string | null }>) {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  if (!replayId || !hasPermission('monitor:replay:list')) return null;
  return (
    <Button
      size="small"
      theme="borderless"
      type="primary"
      onClick={() => void navigate({ href: `/analytics/replays?replay=${encodeURIComponent(replayId)}` })}
    >
      查看会话回放
    </Button>
  );
}
