/** 行为分析 → 前端性能：Web Vitals 总览、按路由 / 设备 / 版本拆分与趋势 */
import { useMemo, useState } from 'react';
import { Empty, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { useDebouncedValue } from '@tanstack/react-pacer';
import { LineChart, chartOptions, makeLineSpec, useChartPalette, StatCard, StatGrid } from '@/components/charts';
import { FilterSelect, KeywordInput } from '@/components/search-filters';
import { SearchToolbar } from '@/components/SearchToolbar';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import PageLoading from '@/components/PageLoading';
import { formatDurationMs } from '@/utils/format';
import { useServerTableSort } from '@/utils/table-columns';
import {
  ANALYTICS_DEVICE_TYPE_OPTIONS,
  ANALYTICS_ENVIRONMENT_OPTIONS,
  ANALYTICS_PERF_GROUP_DIMENSION_OPTIONS,
  ANALYTICS_PERF_GROUP_DIMENSIONS,
  ANALYTICS_PERF_METRIC_LABELS,
  ANALYTICS_PERF_METRIC_OPTIONS,
  ANALYTICS_PERF_METRICS,
  analyticsPerfSortFields,
} from '@zenith/shared/analytics';
import type {
  AnalyticsDeviceType,
  AnalyticsEnvironment,
  AnalyticsPerfGroupDimension,
  AnalyticsPerfMetric,
  PerfGroupItem,
  PerfStatItem,
} from '@zenith/shared/analytics';
import { useAnalyticsPerfStats } from '@/hooks/queries/analytics';
import { useBehaviorDays, BEHAVIOR_DAYS_OPTIONS } from './behavior-days-context';
import { useBehaviorScope } from './behavior-scope-context';

const MIN_RELIABLE_SAMPLES = 100;

function formatMetricValue(metric: PerfStatItem['metricName'], value: number | null) {
  if (value == null) return '—';
  if (metric === 'CLS') return value.toFixed(3);
  return formatDurationMs(value);
}

const RATING_LABELS = { good: '良好', 'needs-improvement': '需改进', poor: '较差' } as const;
const RATING_COLORS = { good: 'green', 'needs-improvement': 'orange', poor: 'red' } as const;

export default function AnalyticsPerfTab() {
  const palette = useChartPalette();
  const [days, setDays] = useBehaviorDays();
  const { siteId, appId: scopeAppId, environment: scopeEnvironment } = useBehaviorScope();
  const [appId, setAppId] = useState('');
  const [route, setRoute] = useState('');
  const [environment, setEnvironment] = useState<AnalyticsEnvironment | undefined>();
  const [deviceType, setDeviceType] = useState<AnalyticsDeviceType | undefined>();
  const [metric, setMetric] = useState<AnalyticsPerfMetric>('LCP');
  const [groupBy, setGroupBy] = useState<AnalyticsPerfGroupDimension>('route');

  const [debouncedAppId] = useDebouncedValue(appId.trim(), { wait: 400 });
  const [debouncedRoute] = useDebouncedValue(route.trim(), { wait: 400 });
  const { sort, sortColumn, changeSort } = useServerTableSort(analyticsPerfSortFields, {
    urlKey: 'analyticsPerf',
    defaultSort: { sortBy: 'count', sortOrder: 'desc' },
  });

  const query = useAnalyticsPerfStats({
    days,
    siteId,
    appId: debouncedAppId || scopeAppId,
    pagePath: debouncedRoute || undefined,
    environment: environment ?? scopeEnvironment,
    deviceType,
    metric,
    groupBy,
    ...sort,
  });
  const data = query.data;
  const items = data?.items ?? [];
  const groups = data?.groups ?? [];
  const series = useMemo(() => data?.series ?? [], [data]);
  const itemByMetric = new Map(items.map((item) => [item.metricName, item]));
  const selectedItem = itemByMetric.get(metric);
  const lowSample = (selectedItem?.count ?? 0) < MIN_RELIABLE_SAMPLES;

  const chartData = useMemo(
    () =>
      series.map((point) => ({
        date: point.date,
        [metric]: point.p75 ?? 0,
        count: point.count,
      })),
    [series, metric],
  );

  const chartSpec = useMemo(
    () =>
      makeLineSpec({
        data: chartData,
        xField: 'date',
        series: [{ field: metric, name: ANALYTICS_PERF_METRIC_LABELS[metric], color: palette.primary }],
        palette,
      }),
    [chartData, metric, palette],
  );

  const columns: ColumnProps<PerfGroupItem>[] = [
    { title: groupByLabel(groupBy), dataIndex: 'label', minWidth: 220, render: (value: string) => value || '—' },
    { title: '样本量', dataIndex: 'count', ...sortColumn('count'), width: 110 },
    {
      title: 'P75',
      dataIndex: 'p75',
      ...sortColumn('p75'),
      width: 120,
      render: (value: number | null) => formatMetricValue(metric, value),
    },
    {
      title: 'P90',
      dataIndex: 'p90',
      ...sortColumn('p90'),
      width: 120,
      render: (value: number | null) => formatMetricValue(metric, value),
    },
    {
      title: 'P99',
      dataIndex: 'p99',
      ...sortColumn('p99'),
      width: 120,
      render: (value: number | null) => formatMetricValue(metric, value),
    },
    {
      title: '评级',
      dataIndex: 'rating',
      width: 100,
      render: (value: PerfGroupItem['rating']) => (
        <Tag color={RATING_COLORS[value]} size="small">
          {RATING_LABELS[value]}
        </Tag>
      ),
    },
    {
      title: '样本',
      key: 'sampleQuality',
      width: 100,
      render: (_value: unknown, row) =>
        row.count < MIN_RELIABLE_SAMPLES ? (
          <Tag color="orange" size="small">
            样本不足
          </Tag>
        ) : (
          <Tag color="green" size="small">
            足够
          </Tag>
        ),
    },
  ];

  return (
    <div>
      <SearchToolbar
        primary={
          <>
            <FilterSelect
              items={BEHAVIOR_DAYS_OPTIONS}
              value={days}
              onChange={(value) => setDays(Number(value) || 7)}
              placeholder="统计区间"
            />
            <KeywordInput placeholder="应用 ID" value={appId} onChange={setAppId} />
            <KeywordInput placeholder="路由，如 /dashboard" value={route} onChange={setRoute} />
          </>
        }
        filters={
          <>
            <FilterSelect
              items={ANALYTICS_ENVIRONMENT_OPTIONS}
              value={environment}
              onChange={(value) => setEnvironment(value as AnalyticsEnvironment | undefined)}
              placeholder="全部环境"
            />
            <FilterSelect
              items={ANALYTICS_DEVICE_TYPE_OPTIONS}
              value={deviceType}
              onChange={(value) => setDeviceType(value as AnalyticsDeviceType | undefined)}
              placeholder="全部设备"
            />
          </>
        }
      />

      {query.isLoading ? (
        <PageLoading inline />
      ) : !data && query.isError ? (
        <Empty description="性能统计加载失败" />
      ) : (
        <>
          <StatGrid minItemWidth={200}>
            {ANALYTICS_PERF_METRICS.map((name) => {
              const item = itemByMetric.get(name);
              return (
                <StatCard
                  key={name}
                  title={ANALYTICS_PERF_METRIC_LABELS[name]}
                  value={formatMetricValue(name, item?.p75 ?? null)}
                  sub={item ? `P75 · ${item.count} 个样本 · ${RATING_LABELS[item.rating]}` : '暂无样本'}
                  active={metric === name}
                  onClick={() => setMetric(name)}
                />
              );
            })}
          </StatGrid>

          {lowSample && (
            <Typography.Text type="warning" style={{ display: 'block', marginTop: 12 }}>
              当前指标样本量不足 {MIN_RELIABLE_SAMPLES}，P75 仅作参考。
            </Typography.Text>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '16px 0 8px' }}>
            <Typography.Title heading={6} style={{ margin: 0 }}>
              {ANALYTICS_PERF_METRIC_LABELS[metric]} 趋势
            </Typography.Title>
            <span style={{ flex: 1 }} />
            <FilterSelect
              items={ANALYTICS_PERF_METRIC_OPTIONS}
              value={metric}
              onChange={(value) => setMetric(value as AnalyticsPerfMetric)}
              placeholder="指标"
            />
            <FilterSelect
              items={ANALYTICS_PERF_GROUP_DIMENSION_OPTIONS}
              value={groupBy}
              onChange={(value) => {
                if (ANALYTICS_PERF_GROUP_DIMENSIONS.includes(value as AnalyticsPerfGroupDimension)) {
                  setGroupBy(value as AnalyticsPerfGroupDimension);
                }
              }}
              placeholder="拆分维度"
            />
          </div>

          {series.length === 0 ? (
            <Empty description="所选区间暂无性能数据" />
          ) : (
            <LineChart {...chartSpec} options={chartOptions} height={280} />
          )}
        </>
      )}

      <Typography.Title heading={6} style={{ margin: '20px 0 8px' }}>
        {groupByLabel(groupBy)}（前 30）
      </Typography.Title>
      <ConfigurableTable
        bordered
        rowKey="key"
        loading={query.isFetching}
        columns={columns}
        onChange={changeSort}
        dataSource={groups}
        onRefresh={() => void query.refetch()}
        refreshLoading={query.isFetching}
        pagination={false}
        empty="所选区间暂无性能数据"
      />
    </div>
  );
}

function groupByLabel(groupBy: AnalyticsPerfGroupDimension) {
  return ANALYTICS_PERF_GROUP_DIMENSION_OPTIONS.find((item) => item.value === groupBy)?.label ?? '分组';
}
