import { useMemo } from 'react';
import { Banner, Button, Select, Typography, Tag, Tooltip, Space, Card } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import dayjs from 'dayjs';
import type { OpenApiCallLog } from '@zenith/shared/open-platform';
import { OPEN_APP_ENVIRONMENT_OPTIONS } from '@zenith/shared/open-platform';
import { openAppEnvironmentColumn } from '../open-app-columns';
import { OpenApiStatsBreakdown } from './OpenApiStatsBreakdown';
import { SearchToolbar } from '@/components/SearchToolbar';
import ConfigurableTable from '@/components/ConfigurableTable';
import { ExportButton } from '@/components/ExportButton';
import {
  AreaChart,
  BarChart,
  LineChart,
  chartOptions,
  makeAreaSpec,
  makeBarSpec,
  makeLineSpec,
  useChartPalette,
  ChartCard,
  EmptyChart,
  StatCard,
  StatGrid,
  StatGridSkeleton,
} from '@/components/charts';
import {
  openApiStatsKeys,
  useOpenApiCallLogs,
  useOpenApiStatsByApp,
  useOpenApiStatsByEndpoint,
  useOpenApiStatsOverview,
  useOpenApiStatsTrend,
  useOpenAppOptions,
} from '@/hooks/queries/open-platform';
import { ResetButton, SearchButton } from '@/components/toolbar-controls';
import { DateRangeFilter, FilterSelect, KeywordInput, NumberFilter } from '@/components/search-filters';
import { dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { formatDateRangeForApi } from '@/utils/date';
import { useListPage } from '@/hooks/useListPage';

const { Text, Title } = Typography;
const TREND_HEIGHT = 280;

const formatMilliseconds = (value: number) => `${value} ms`;

export default function OpenApiStatsPage() {
  const palette = useChartPalette();
  interface SearchParams {
    range: [Date, Date];
    granularity: 'hour' | 'day';
    keyword: string;
    clientId?: string;
    method?: string;
    /** 调用结果在草稿里以 'true' / 'false' 字串保存（Select 选项值），提交时收窄为布尔 */
    success?: 'true' | 'false';
    statusCode?: number;
    environment?: OpenApiCallLog['environment'];
  }
  const createDefaultParams = (): SearchParams => ({
    range: [dayjs().subtract(6, 'day').toDate(), new Date()],
    granularity: 'day',
    keyword: '',
    // 映射模式按 defaults 的键集合恢复筛选草稿，可选筛选必须显式声明为空，否则查询提交后被丢弃
    clientId: undefined,
    method: undefined,
    success: undefined,
    statusCode: undefined,
    environment: undefined,
  });
  const {
    bind,
    bindKeyword,
    submittedParams,
    handleSearch: handleApply,
    handleReset,
    tableProps,
    filterQuery,
  } = useListPage({
    urlKey: 'list',
    defaults: createDefaultParams,
    listKey: openApiStatsKeys.all,
    useList: useOpenApiCallLogs,
    // 调用日志与统计卡共用同一份区间 / 应用 / 环境映射（rangeParams 在下方由同一 submittedParams 派生）
    toQuery: (s) => ({
      ...formatDateRangeForApi(s.range),
      clientId: s.clientId,
      environment: s.environment,
      keyword: s.keyword,
      method: s.method,
      success: s.success === undefined ? undefined : s.success === 'true',
      statusCode: s.statusCode,
    }),
  });
  const appOptions = useOpenAppOptions().data ?? [];
  // 统计区间必选：清空时回到默认的近 7 天
  const bindRange = () => bind('range', (range: [Date, Date] | null) => range ?? createDefaultParams().range);

  // 日期级区间 → 契约标准端点（YYYY-MM-DD）：服务端把纯日期起点解析为 00:00:00、终点补到当天末尾，且日对齐区间可直接命中日汇总表
  const rangeParams = useMemo(
    () => ({
      ...formatDateRangeForApi(submittedParams.range),
      clientId: submittedParams.clientId,
      environment: submittedParams.environment,
    }),
    [submittedParams],
  );
  const overviewQuery = useOpenApiStatsOverview(rangeParams);
  const trendQuery = useOpenApiStatsTrend({ ...rangeParams, granularity: submittedParams.granularity });
  const byAppQuery = useOpenApiStatsByApp(rangeParams);
  const byEndpointQuery = useOpenApiStatsByEndpoint(rangeParams);
  // 明细筛选只作用于日志表，KPI/图表走预聚合表，口径差异需向用户显式说明
  const hasDetailFilters = Boolean(
    submittedParams.keyword ||
    submittedParams.method ||
    submittedParams.success !== undefined ||
    submittedParams.statusCode !== undefined,
  );
  // 统计查询失败时 KPI 会以 0 兜底呈现假数据，必须显式报错并可重试（silent 查询不走全局 Toast）
  const statsError = overviewQuery.error ?? trendQuery.error ?? byAppQuery.error ?? byEndpointQuery.error;
  const refetchStats = () => {
    void overviewQuery.refetch();
    void trendQuery.refetch();
    void byAppQuery.refetch();
    void byEndpointQuery.refetch();
  };
  const overview = overviewQuery.data ?? null;
  const trend = useMemo(() => trendQuery.data ?? [], [trendQuery.data]);
  const byApp = useMemo(() => byAppQuery.data ?? [], [byAppQuery.data]);
  const byEndpoint = useMemo(() => byEndpointQuery.data ?? [], [byEndpointQuery.data]);
  const trendSpec = useMemo(
    () =>
      makeAreaSpec({
        data: trend,
        xField: 'time',
        series: [
          { field: 'success', name: '成功', color: palette.success },
          { field: 'failed', name: '失败', color: palette.danger },
        ],
        point: trend.length === 1,
        palette,
      }),
    [trend, palette],
  );

  const latencySpec = useMemo(
    () =>
      makeLineSpec({
        data: trend,
        xField: 'time',
        series: [
          { field: 'avgDurationMs', name: '平均耗时', color: palette.primary },
          { field: 'maxDurationMs', name: '最长耗时', color: palette.warning },
        ],
        point: trend.length === 1,
        smooth: false,
        axis: { yLabel: (value) => formatMilliseconds(Number(value)) },
        tooltip: { value: formatMilliseconds },
        palette,
      }),
    [trend, palette],
  );
  const trendEmpty =
    !trendQuery.data && trendQuery.isError ? '趋势加载失败' : trend.length ? undefined : '暂无调用数据';

  const appSpec = useMemo(
    () =>
      makeBarSpec({
        data: byApp,
        xField: 'label',
        series: [{ field: 'total', name: '调用次数', color: '#3b82f6' }],
        palette,
        horizontal: true,
        showLabel: true,
        categoryAxisWidth: 110,
      }),
    [byApp, palette],
  );

  const endpointSpec = useMemo(
    () =>
      makeBarSpec({
        data: byEndpoint,
        xField: 'label',
        series: [{ field: 'total', name: '调用次数', color: '#8b5cf6' }],
        palette,
        horizontal: true,
        showLabel: true,
        categoryAxisWidth: 160,
      }),
    [byEndpoint, palette],
  );

  const logColumns: ColumnProps<OpenApiCallLog>[] = [
    dateTimeColumn('时间', 'createdAt'),
    {
      title: '应用',
      dataIndex: 'appName',
      width: 180,
      render: (v: string | null, r: OpenApiCallLog) => (
        <Tooltip content={`Client ID: ${r.clientId ?? EMPTY_PLACEHOLDER}`}>
          <Text ellipsis style={{ maxWidth: 165 }}>
            {v || '未知'}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: '请求',
      dataIndex: 'path',
      render: (v: string, r: OpenApiCallLog) => (
        <Space spacing={6}>
          <Tag size="small" color="grey">
            {r.method}
          </Tag>
          <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: 280 }}>
            {v}
          </Text>
        </Space>
      ),
    },
    {
      title: 'Scope',
      dataIndex: 'scope',
      width: 120,
      render: (v: string | null) =>
        v ? (
          <Tag size="small" color="blue">
            {v}
          </Tag>
        ) : (
          <Text type="tertiary">—</Text>
        ),
    },
    {
      title: '鉴权通道',
      dataIndex: 'authChannel',
      width: 110,
      render: (v: OpenApiCallLog['authChannel']) =>
        v === 'bearer' ? (
          <Tag size="small" color="green">
            Bearer
          </Tag>
        ) : v === 'signature' ? (
          <Tag size="small" color="purple">
            HMAC 签名
          </Tag>
        ) : (
          <Text type="tertiary">—</Text>
        ),
    },
    { title: '耗时', dataIndex: 'durationMs', width: 90, align: 'right', render: (v: number) => `${v} ms` },
    { title: 'IP', dataIndex: 'ip', width: 130, render: renderEllipsis },
    openAppEnvironmentColumn(),
    {
      title: '状态',
      dataIndex: 'statusCode',
      width: 90,
      fixed: 'right' as const,
      render: (v: number) => (
        <Tag size="small" color={v >= 200 && v < 300 ? 'green' : v === 429 ? 'orange' : v >= 400 ? 'red' : 'blue'}>
          {v}
        </Tag>
      ),
    },
  ];

  return (
    <div className="page-container zx-flat-panels">
      {/* 统计页：主区是必选区间 + 粒度（视图控制），明细筛选进抽屉——结构与标准列表页不同，保留结构化 SearchToolbar */}
      <SearchToolbar
        primary={
          <>
            <DateRangeFilter type="dateRange" {...bindRange()} density="compact" />
            <Select
              {...bind('granularity', (v) => v as 'hour' | 'day')}
              optionList={[
                { value: 'day', label: '按天' },
                { value: 'hour', label: '按小时' },
              ]}
              style={{ width: 110 }}
            />
            <SearchButton onClick={handleApply} />
            <ResetButton onClick={handleReset} />
          </>
        }
        filters={
          <>
            <KeywordInput placeholder="路径 / 应用名称" {...bindKeyword('keyword')} width={190} />
            <FilterSelect
              placeholder="全部应用"
              items={appOptions.map((app) => ({ value: app.clientId, label: app.name }))}
              {...bind('clientId')}
              width={170}
              filter
            />
            <FilterSelect placeholder="全部环境" items={OPEN_APP_ENVIRONMENT_OPTIONS} {...bind('environment')} />
            <FilterSelect
              placeholder="全部请求方法"
              items={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => ({ value, label: value }))}
              {...bind('method')}
              width={140}
            />
            <FilterSelect<'true' | 'false'>
              placeholder="全部调用结果"
              items={[
                { value: 'true', label: '成功' },
                { value: 'false', label: '失败' },
              ]}
              {...bind('success')}
              width={140}
            />
            <NumberFilter placeholder="状态码" min={100} max={599} width={110} {...bind('statusCode')} />
          </>
        }
        actions={<ExportButton entity="open-platform.call-logs" query={filterQuery} executionMode="auto" />}
        mobilePrimary={
          <>
            <KeywordInput placeholder="搜索调用日志" {...bindKeyword('keyword')} width={190} />
            <SearchButton onClick={handleApply} />
          </>
        }
        mobileFilters={
          <>
            <DateRangeFilter type="dateRange" {...bindRange()} width="100%" />
            <Select
              {...bind('granularity', (v) => v as 'hour' | 'day')}
              optionList={[
                { value: 'day', label: '按天' },
                { value: 'hour', label: '按小时' },
              ]}
              style={{ width: '100%' }}
            />
            <FilterSelect
              placeholder="全部应用"
              items={appOptions.map((app) => ({ value: app.clientId, label: app.name }))}
              {...bind('clientId')}
              width="100%"
              filter
            />
            <FilterSelect
              placeholder="全部环境"
              items={OPEN_APP_ENVIRONMENT_OPTIONS}
              {...bind('environment')}
              width="100%"
            />
            <FilterSelect
              placeholder="全部请求方法"
              items={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => ({ value, label: value }))}
              {...bind('method')}
              width="100%"
            />
            <FilterSelect<'true' | 'false'>
              placeholder="全部调用结果"
              items={[
                { value: 'true', label: '成功' },
                { value: 'false', label: '失败' },
              ]}
              {...bind('success')}
              width="100%"
            />
            <NumberFilter placeholder="状态码" min={100} max={599} width="100%" {...bind('statusCode')} />
          </>
        }
        actionTitle="统计操作"
      />

      {/*
        KPI 与图表基于预聚合的概览维度（时间范围 / 应用 / 环境），日志表额外支持
        关键字、方法、状态码等明细筛选。两者口径不同，这里显式说明，避免出现
        「筛选失败后日志剩 8 条、KPI 仍显示全部」这种自相矛盾的读数。
      */}
      {statsError && (
        <Banner
          type="danger"
          closeIcon={null}
          description={
            <Space>
              <span>
                统计数据加载失败（{statsError instanceof Error ? statsError.message : '未知错误'}
                ），下方数值为兜底显示，请重试。
              </span>
              <Button size="small" theme="solid" type="danger" onClick={refetchStats}>
                重试
              </Button>
            </Space>
          }
          style={{ marginBottom: 16 }}
        />
      )}

      {hasDetailFilters && (
        <Banner
          type="info"
          closeIcon={null}
          description="下方统计与图表按「时间范围 / 应用 / 环境」汇总，不受关键字、请求方法、调用结果、状态码等明细筛选影响；这些条件只作用于「调用日志」表。"
          style={{ marginBottom: 16 }}
        />
      )}

      {overviewQuery.isLoading ? (
        <StatGridSkeleton count={7} minItemWidth={150} style={{ marginBottom: 16 }} />
      ) : (
        <StatGrid minItemWidth={150} style={{ marginBottom: 16 }}>
          {/* 从未成功加载时显示占位而非 0，避免把失败兜底当真实数据（已有缓存时保留上次真实值） */}
          <StatCard
            title="调用总数"
            value={overview ? overview.totalCalls.toLocaleString() : '—'}
            sub={`今日 ${overview?.todayCalls ?? '—'}`}
          />
          <StatCard
            title="成功率"
            value={overview ? `${overview.successRate}%` : '—'}
            accent="#16a34a"
            sub={`成功 ${overview?.successCalls ?? '—'}`}
          />
          <StatCard title="失败数" value={overview ? overview.failedCalls.toLocaleString() : '—'} accent="#dc2626" />
          <StatCard title="平均耗时" value={overview ? `${overview.avgDurationMs} ms` : '—'} />
          <StatCard
            title="P95 耗时"
            value={overview ? `${overview.p95DurationMs} ms` : '—'}
            sub={
              overview?.percentilesPartial
                ? `仅基于近 ${overview.percentileRetentionDays} 天原始日志`
                : '95% 请求低于该值'
            }
          />
          <StatCard
            title="P99 耗时"
            value={overview ? `${overview.p99DurationMs} ms` : '—'}
            sub={
              overview?.percentilesPartial
                ? `仅基于近 ${overview.percentileRetentionDays} 天原始日志`
                : '99% 请求低于该值'
            }
          />
          <StatCard title="活跃应用" value={overview?.activeApps ?? '—'} />
        </StatGrid>
      )}

      <div className="chart-grid" style={{ marginBottom: 16 }}>
        <ChartCard title="调用趋势" loading={trendQuery.isLoading} empty={trendEmpty} height={TREND_HEIGHT}>
          <AreaChart {...trendSpec} options={chartOptions} height={TREND_HEIGHT} />
        </ChartCard>
        <ChartCard title="响应耗时趋势" loading={trendQuery.isLoading} empty={trendEmpty} height={TREND_HEIGHT}>
          <LineChart {...latencySpec} options={chartOptions} height={TREND_HEIGHT} />
        </ChartCard>
      </div>

      <div className="chart-grid" style={{ marginBottom: 16 }}>
        <Card
          title={
            <Title heading={6} style={{ margin: 0 }}>
              应用调用 Top
            </Title>
          }
          loading={byAppQuery.isLoading}
        >
          {byApp.length ? <BarChart {...appSpec} options={chartOptions} height={300} /> : <EmptyChart height={300} />}
        </Card>
        <Card
          title={
            <Title heading={6} style={{ margin: 0 }}>
              端点调用 Top
            </Title>
          }
          loading={byEndpointQuery.isLoading}
        >
          {byEndpoint.length ? (
            <BarChart {...endpointSpec} options={chartOptions} height={300} />
          ) : (
            <EmptyChart height={300} />
          )}
        </Card>
      </div>

      <OpenApiStatsBreakdown
        overview={overviewQuery.data}
        loading={overviewQuery.isLoading}
        error={!overviewQuery.data && overviewQuery.isError}
        palette={palette}
      />

      <Card
        title={
          <Title heading={6} style={{ margin: 0 }}>
            调用日志
          </Title>
        }
      >
        <ConfigurableTable
          columns={logColumns}

          empty="暂无调用记录"
          {...tableProps}
        />
      </Card>
    </div>
  );
}
