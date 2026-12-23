import PageLoading from '@/components/PageLoading';
import { useMemo } from 'react';
import { Card, Empty, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import {
  BarChart,
  CommonChart,
  chartOptions,
  makeBarSpec,
  makeMixedBarLineSpec,
  useChartPalette,
  StatCard,
  StatGrid,
} from '@/components/charts';
import { Bot, CircleCheck, Coins, Gauge, MessageCircle, Users, Wallet } from 'lucide-react';
import { useListSearch } from '@/hooks/useListSearch';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import { ListSearchToolbar } from '@/components/list-page';
import { formatDateRangeValuesForApi, shortDate } from '@/utils/date';
import { aiUsageKeys, useAiUsageStats } from '@/hooks/queries/ai-usage';
import type { AiUsageByModel } from '@/hooks/queries/ai-usage';
import { DateRangeFilter } from '@/components/search-filters';
import { formatDurationMs } from '@/utils/format';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { numberSorter } from '@/utils/table-sorters';

const { Text } = Typography;

function getDefaultRange(): [Date, Date] {
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - 29);
  return [start, end];
}

function formatNumber(value: number | null | undefined) {
  const text = String(Math.trunc(value ?? 0));
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 分 → 元显示 */
function formatCostYuan(fen: number | null | undefined) {
  if (fen == null) return EMPTY_PLACEHOLDER;
  return `¥${(fen / 100).toFixed(2)}`;
}

const modelColumns: ColumnProps<AiUsageByModel>[] = [
  { title: '模型', dataIndex: 'model', minWidth: 180 },
  { title: '供应商', dataIndex: 'provider', width: 140, render: (v: string | null) => v ?? EMPTY_PLACEHOLDER },
  {
    title: '回复数',
    dataIndex: 'messages',
    sorter: numberSorter<AiUsageByModel>((row) => row.messages),
    width: 110,
    align: 'right',
    render: formatNumber,
  },
  { title: '输入Token', dataIndex: 'tokensInput', width: 120, align: 'right', render: formatNumber },
  { title: '输出Token', dataIndex: 'tokensOutput', width: 120, align: 'right', render: formatNumber },
  {
    title: '总Token',
    dataIndex: 'totalTokens',
    sorter: numberSorter<AiUsageByModel>((row) => row.totalTokens),
    width: 120,
    align: 'right',
    render: formatNumber,
  },
  {
    title: '首字延迟',
    dataIndex: 'avgTtftMs',
    sorter: numberSorter<AiUsageByModel>((row) => row.avgTtftMs),
    width: 120,
    align: 'right',
    render: formatDurationMs,
  },
  {
    title: '预估成本',
    dataIndex: 'costFen',
    sorter: numberSorter<AiUsageByModel>((row) => row.costFen),
    width: 120,
    render: formatCostYuan,
  },
];

export default function AiUsagePage() {
  // 区间必选：清空时回到默认区间；重置重新取「默认区间」
  const { bind, submittedParams, handleSearch, handleReset } = useListSearch<{ range: [Date, Date] }>({
    urlKey: 'list',
    defaults: () => ({ range: getDefaultRange() }),
    listKey: aiUsageKeys.statsRoot,
  });
  const palette = useChartPalette();
  const [startDate, endDate] = formatDateRangeValuesForApi(submittedParams.range);
  const statsQuery = useAiUsageStats({ startDate, endDate });
  const stats = statsQuery.data ?? null;

  const modelData = useMemo(
    () => [...(stats?.byModel ?? [])].sort((a, b) => b.totalTokens - a.totalTokens),
    [stats?.byModel],
  );

  const userData = useMemo(
    () => [...(stats?.byUser ?? [])].sort((a, b) => b.totalTokens - a.totalTokens).slice(0, 10),
    [stats?.byUser],
  );

  const userChartData = useMemo(
    () => userData.map((u) => ({ name: u.nickname || u.username, totalTokens: u.totalTokens })),
    [userData],
  );

  const userBarSpec = useMemo(
    () =>
      makeBarSpec({
        data: userChartData,
        xField: 'name',
        series: [{ field: 'totalTokens', name: '总 Token' }],
        palette,
        horizontal: true,
        showLabel: true,
        barMinHeight: 2,
        categoryAxisWidth: 140,
        axis: { yLabel: formatNumber },
        tooltip: { value: (v) => `${formatNumber(v)} Token` },
      }),
    [userChartData, palette],
  );

  const trendChartData = (stats?.trend ?? []).map((item) => ({ ...item, shortDate: shortDate(item.date) }));

  const trendSpec = makeMixedBarLineSpec({
    data: trendChartData,
    dataId: 'aiTrend',
    xField: 'shortDate',
    palette,
    bar: { id: 'messages', field: 'messages', name: '消息数', color: '#4A90E2' },
    line: { id: 'tokens', field: 'totalTokens', name: '总Token', color: '#FA8C16' },
    axis: {
      leftLabel: formatNumber,
      rightLabel: formatNumber,
    },
    tooltip: {
      titleField: 'date',
      title: (value) => `日期：${value}`,
      barValue: formatNumber,
      lineValue: formatNumber,
    },
  });

  return (
    <div className="page-container zx-flat-panels">
      <ListSearchToolbar
        filters={
          <DateRangeFilter
            type="dateRange"
            {...bind('range', (value: [Date, Date] | null) => value ?? getDefaultRange())}
          />
        }
        onSearch={handleSearch}
        onReset={handleReset}
        filterTitle="用量筛选"
      />

      {statsQuery.isLoading ? (
        <PageLoading inline />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <StatGrid>
            <StatCard
              title="对话总数"
              value={formatNumber(stats?.overview.totalConversations ?? 0)}
              icon={<MessageCircle size={20} />}
              accent="var(--semi-color-primary)"
            />

            <StatCard
              title="回复消息数"
              value={formatNumber(stats?.overview.totalMessages ?? 0)}
              icon={<Bot size={20} />}
              accent="var(--semi-color-success)"
            />

            <StatCard
              title="Token 总数"
              value={formatNumber(stats?.overview.totalTokens ?? 0)}
              icon={<Coins size={20} />}
              accent="var(--semi-color-warning)"
              sub={`输入 ${formatNumber(stats?.overview.tokensInput)} / 输出 ${formatNumber(stats?.overview.tokensOutput)}`}
            />

            <StatCard
              title="活跃用户数"
              value={formatNumber(stats?.overview.activeUsers ?? 0)}
              icon={<Users size={20} />}
              accent="var(--semi-color-data-2)"
            />

            <StatCard
              title="预估成本"
              value={formatCostYuan(stats?.overview.totalCostFen ?? 0)}
              icon={<Wallet size={20} />}
              accent="var(--semi-color-data-3)"
              sub="未配置单价的模型不计入"
            />

            <StatCard
              title="平均首字延迟"
              value={formatDurationMs(stats?.overview.avgTtftMs)}
              icon={<Gauge size={20} />}
              accent="var(--semi-color-data-4)"
            />

            <StatCard
              title="请求成功率"
              value={stats?.overview.successRate == null ? EMPTY_PLACEHOLDER : `${stats.overview.successRate}%`}
              icon={<CircleCheck size={20} />}
              accent="var(--semi-color-success)"
            />
          </StatGrid>

          <Card title={<Text strong>每日趋势</Text>} bodyStyle={{ padding: '12px 16px 8px' }}>
            <CommonChart {...trendSpec} options={chartOptions} height={280} />
          </Card>

          <Card title={<Text strong>按模型用量</Text>} bodyStyle={{ padding: 12 }}>
            <ConfigurableTable
              bordered
              clientSortKey="models"
              columns={modelColumns}
              dataSource={modelData}
              loading={statsQuery.isFetching}
              rowKey="model"
              size="small"
              pagination={false}
              empty="暂无模型用量"
              onRefresh={() => void statsQuery.refetch()}
              refreshLoading={statsQuery.isFetching}
            />
          </Card>

          <Card
            title={<Text strong>用量 Top 10 用户</Text>}
            bodyStyle={{ padding: 12 }}
            headerExtraContent={
              <Text type="tertiary" size="small">
                按总 Token
              </Text>
            }
          >
            {userChartData.length > 0 ? (
              <BarChart {...userBarSpec} options={chartOptions} height={320} />
            ) : (
              <Empty description="暂无用户用量" style={{ padding: '86px 0' }} />
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
