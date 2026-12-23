import { useListScope } from '@/lib/page-search';
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Banner, Button, Card, Empty, Select, Skeleton, TabPane, Tabs, Tag, Typography } from '@douyinfe/semi-ui';
import { cmsStatContract, CMS_CONTENT_TYPES, CMS_CONTENT_TYPE_LABELS, type CmsStatMetrics } from '@zenith/shared/cms';
import { ChartCard } from '@/components/charts/ChartCard';
import { StatCard, StatGrid } from '@/components/charts/StatCard';
import { SearchToolbar } from '@/components/SearchToolbar';
import { DateRangeFilter, FilterSelect } from '@/components/search-filters';
import { ResetButton, SearchButton } from '@/components/toolbar-controls';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { useListSearch } from '@/hooks/useListSearch';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { usePermission } from '@/hooks/usePermission';
import { useCmsSiteDetail } from '@/hooks/queries/cms-sites';
import {
  cmsStatKeys,
  useCmsStatsOptions,
  useCmsStatsOverview,
  useCmsStatsQuality,
  type CmsStatsQuery,
} from '@/hooks/queries/cms-stats';
import { contractKey } from '@/lib/contract-query';
import { formatDateRangeForApi } from '@/utils/date';
import { IANA_TIMEZONE_OPTIONS } from '@/utils/timezones';
import { CmsSiteSelect } from './CmsSiteSelect';
import CmsAttributionPanel from './CmsAttributionPanel';
import CmsStatsReport from './stats/CmsStatsReport';
import CmsStatsNameFilter from './stats/CmsStatsNameFilter';
import CmsStatsQuality, { CMS_COLLECTION_STATUS } from './stats/CmsStatsQuality';
import { useCmsTelemetrySettings } from './stats/CmsTelemetrySettings';
import {
  DIMENSION_LABELS,
  METRIC_LABELS,
  cmsStatsDateRange,
  displayCmsMetric,
  type CmsStatsDimension,
} from './stats/cms-stats-presentation';
import './StatsPage.css';

const CmsStatsTrend = lazy(() => import('./CmsDashboardCharts').then((charts) => ({ default: charts.CmsStatsTrend })));

/** 页签内容区首屏骨架：按总览布局（指标卡 + 趋势图）占位，避免左上角小 spinner 闪烁。 */
function CmsStatsSkeleton() {
  return (
    <Skeleton
      loading
      active
      placeholder={
        <>
          <StatGrid minItemWidth={180}>
            {Array.from({ length: 4 }, (_, index) => `cms-stats-sk-${index}`).map((key) => (
              <div key={key}>
                <Skeleton.Title style={{ width: 64, height: 26, marginBottom: 10 }} />
                <Skeleton.Paragraph rows={1} style={{ width: '70%', marginBottom: 0 }} />
              </div>
            ))}
          </StatGrid>
          <Card title="流量与有效参与趋势" style={{ marginTop: 12 }}>
            <Skeleton.Image style={{ width: '100%', height: 230 }} />
          </Card>
        </>
      }
    >
      {null}
    </Skeleton>
  );
}
const TABS = ['overview', 'content', 'sources', 'search', 'conversions', 'quality'] as const;
type Filters = Omit<CmsStatsQuery, 'siteId' | 'startTime' | 'endTime'> & { range: [Date, Date] | null };
const CONTENT_DIMENSIONS = ['content', 'channel', 'author', 'contentType', 'release'] as const;
const SOURCE_DIMENSIONS = [
  'source',
  'entry',
  'referrer',
  'utmSource',
  'utmMedium',
  'utmCampaign',
  'utmTerm',
  'utmContent',
] as const;
const AUDIENCE_DIMENSIONS = ['device', 'browser', 'os', 'country'] as const;
const CORE_METRICS: (keyof CmsStatMetrics)[] = ['pv', 'uv', 'sessions', 'reads'];
const QUALITY_METRICS: (keyof CmsStatMetrics)[] = [
  'readRate',
  'avgActiveMs',
  'avgScrollDepth',
  'engagementRate',
  'bounceRate',
  'newVisitors',
  'returningVisitors',
];
const DELTA_METRICS: (keyof CmsStatMetrics)[] = ['pv', 'uv', 'sessions', 'reads', 'newVisitors', 'returningVisitors'];
const EXPLANATIONS: Partial<Record<keyof CmsStatMetrics, string>> = {
  pv: '可见页面浏览，排除预览与爬虫',
  uv: '整个区间独立去重，不累加每日 UV',
  sessions: '同站点 30 分钟无活动开启新会话',
  reads: '活跃 ≥10 秒且正文深度 ≥50%，短正文需读完',
  readRate: '有效阅读页次 ÷ 浏览页次',
  avgActiveMs: '可见活跃总时长 ÷ 页面浏览量',
  engagementRate: '参与会话 ÷ 浏览会话',
  newVisitors: '区间首次访问的访客',
  returningVisitors: '区间前已有访问的访客',
  avgScrollDepth: '每次浏览的最高阅读深度平均值',
  bounceRate: '未参与会话 ÷ 浏览会话',
};

function StatsWorkspace({
  siteId,
  timeZone,
  siteSelector,
}: Readonly<{ siteId: number; timeZone: string; siteSelector: ReactNode }>) {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useUrlTabState(TABS, 'overview');
  const site = useCmsSiteDetail(siteId);
  const settings = useCmsTelemetrySettings();
  const { hasPermission } = usePermission();
  const filters = useListSearch<Filters>({
    urlKey: 'list',
    defaults: () => ({ range: cmsStatsDateRange(timeZone), timeZone, granularity: 'day', compare: 'previous_period' }),
    listKey: contractKey(cmsStatContract.overview),
    extraKeys: [cmsStatKeys.report, cmsStatKeys.quality, cmsStatKeys.options],
  });
  useListDeepLink(['contentId'], (picked) => {
    const contentId = Number(picked.contentId);
    if (Number.isSafeInteger(contentId) && contentId > 0)
      filters.applySearch({ ...filters.submittedParams, contentId });
  });
  const { range, ...submitted } = filters.submittedParams;
  const filterQuery = useFilterQuery({ ...submitted, ...formatDateRangeForApi(range) });
  const query = useMemo(() => ({ ...filterQuery, siteId }), [filterQuery, siteId]);
  const optionsQuery = useFilterQuery({
    siteId,
    timeZone: query.timeZone,
    days: query.days,
    startTime: query.startTime,
    endTime: query.endTime,
  });
  const options = useCmsStatsOptions({ ...optionsQuery, siteId });
  const overview = useCmsStatsOverview(query);
  const snapshotQuery = useMemo(
    () => ({ ...query, watermark: overview.data?.scope.watermark }),
    [query, overview.data?.scope.watermark],
  );
  const quality = useCmsStatsQuality(query);
  const [contentDimension, setContentDimension] = useState<CmsStatsDimension>('content');
  const [sourceDimension, setSourceDimension] = useState<CmsStatsDimension>('source');
  const [audienceDimension, setAudienceDimension] = useState<CmsStatsDimension>('device');
  const [trendMode, setTrendMode] = useState<'traffic' | 'engagement'>('traffic');
  const numberOptions = useMemo(
    () => ({
      content: options.data?.content.map((item) => ({ ...item, value: Number(item.value) })) ?? [],
      channel: options.data?.channel.map((item) => ({ ...item, value: Number(item.value) })) ?? [],
      release: options.data?.release.map((item) => ({ ...item, value: Number(item.value) })) ?? [],
    }),
    [options.data],
  );
  const status = quality.data ? CMS_COLLECTION_STATUS[quality.data.status] : undefined;
  const needsCollectionAction =
    !!quality.data && ['disabled', 'pending_publication', 'attention'].includes(quality.data.status);
  const metrics = overview.data?.metrics;
  const filtered = Boolean(
    query.contentId ||
    query.channelId ||
    query.releaseId ||
    query.author ||
    query.contentType ||
    query.source ||
    query.device,
  );
  function drill(dimension: CmsStatsDimension, key: string) {
    const field = ({ content: 'contentId', channel: 'channelId', release: 'releaseId' } as const)[
      dimension as 'content' | 'channel' | 'release'
    ];
    if (field && /^\d+$/u.test(key)) filters.applySearch({ ...filters.submittedParams, [field]: Number(key) });
    else if (['author', 'contentType', 'source', 'device'].includes(dimension))
      filters.applySearch({ ...filters.submittedParams, [dimension]: key });
    setActiveTab('overview');
  }
  const dimensionSelect = (
    dimensions: readonly CmsStatsDimension[],
    value: CmsStatsDimension,
    onChange: (value: CmsStatsDimension) => void,
    label: string,
  ) => (
    <Select
      className="cms-stats-dimension-select"
      aria-label={label}
      value={value}
      onChange={(next) => onChange(next as CmsStatsDimension)}
      optionList={dimensions.map((dimension) => ({ value: dimension, label: DIMENSION_LABELS[dimension] }))}
    />
  );
  function renderTabContent(tab: (typeof TABS)[number]) {
    if (tab === 'quality') {
      return quality.data ? (
        <CmsStatsQuality
          siteId={query.siteId}
          data={quality.data}
          refreshing={quality.isFetching}
          onRefresh={() => void quality.refetch()}
        />
      ) : quality.isLoading ? (
        <Skeleton active loading placeholder={<Skeleton.Paragraph rows={6} />} />
      ) : null;
    }
    if (!metrics || !overview.data) {
      return overview.isLoading ? <CmsStatsSkeleton /> : <Empty description="尚未取得统计数据，请刷新重试" />;
    }
    return (
      <>
        {metrics.pv === 0 && !overview.isError && !needsCollectionAction ? (
          <Banner
            type="info"
            description={
              filtered
                ? '当前筛选下暂无页面浏览；可以重置内容、栏目或版本条件查看全站数据。行为事件仍单独展示。'
                : (status?.description ?? '当前区间暂无正式访问事件。')
            }
          />
        ) : null}
        {tab === 'overview' ? (
          <>
            <section className="cms-stats-section">
              <div className="cms-stats-section__header">
                <div>
                  <Typography.Text strong className="cms-stats-section__title">
                    核心流量
                  </Typography.Text>
                  <Typography.Text type="tertiary" className="cms-stats-section__description">
                    先看访问规模，再判断内容是否产生有效阅读。
                  </Typography.Text>
                </div>
              </div>
              <StatGrid minItemWidth={200}>
                {CORE_METRICS.map((field) => (
                  <StatCard
                    key={field}
                    title={METRIC_LABELS[field]}
                    value={displayCmsMetric(metrics, field)}
                    sub={EXPLANATIONS[field]}
                    delta={
                      overview.data?.previousMetrics && DELTA_METRICS.includes(field)
                        ? metrics[field] - overview.data.previousMetrics[field]
                        : null
                    }
                    deltaLabel={query.compare === 'previous_year' ? '较去年同期' : '较上一周期'}
                  />
                ))}
              </StatGrid>
            </section>
            <ChartCard
              title="流量与有效参与趋势"
              height={280}
              extra={
                <Select
                  className="cms-stats-trend-mode"
                  size="small"
                  aria-label="趋势指标"
                  value={trendMode}
                  onChange={(value) => setTrendMode(value as 'traffic' | 'engagement')}
                  optionList={[
                    { value: 'traffic', label: '访问规模' },
                    { value: 'engagement', label: '阅读与转化' },
                  ]}
                />
              }
            >
              <Suspense
                fallback={
                  <Skeleton active loading placeholder={<Skeleton.Image style={{ width: '100%', height: 280 }} />} />
                }
              >
                <CmsStatsTrend data={overview.data.trend} mode={trendMode} />
              </Suspense>
              <Typography.Text type="tertiary">
                每日 UV 独立去重，不能相加替代区间 UV。参与会话满足活跃 10 秒、有效阅读、成功转化或至少浏览两页之一。
              </Typography.Text>
            </ChartCard>
            <section className="cms-stats-section">
              <div className="cms-stats-section__header">
                <div>
                  <Typography.Text strong className="cms-stats-section__title">
                    参与质量
                  </Typography.Text>
                  <Typography.Text type="tertiary" className="cms-stats-section__description">
                    阅读深度、参与率和访客构成用于解释流量质量。
                  </Typography.Text>
                </div>
              </div>
              <StatGrid minItemWidth={180}>
                {QUALITY_METRICS.map((field) => (
                  <StatCard
                    key={field}
                    title={METRIC_LABELS[field]}
                    value={displayCmsMetric(metrics, field)}
                    sub={EXPLANATIONS[field]}
                  />
                ))}
              </StatGrid>
            </section>
            <section className="cms-stats-section">
              <div className="cms-stats-section__header">
                <Typography.Text strong className="cms-stats-section__title">
                  受众分布
                </Typography.Text>
                {dimensionSelect(AUDIENCE_DIMENSIONS, audienceDimension, setAudienceDimension, '受众维度')}
              </div>
              <CmsStatsReport
                key={audienceDimension}
                query={snapshotQuery}
                dimension={audienceDimension}
                onDrill={drill}
              />
            </section>
          </>
        ) : null}
        {tab === 'content' ? (
          <section className="cms-stats-section">
            <div className="cms-stats-section__header">
              <Typography.Text strong className="cms-stats-section__title">
                内容效果
              </Typography.Text>
              {dimensionSelect(CONTENT_DIMENSIONS, contentDimension, setContentDimension, '内容分析维度')}
            </div>
            <CmsStatsReport key={contentDimension} query={snapshotQuery} dimension={contentDimension} onDrill={drill} />
          </section>
        ) : null}
        {tab === 'sources' ? (
          <section className="cms-stats-section">
            <div className="cms-stats-section__header">
              <div>
                <Typography.Text strong className="cms-stats-section__title">
                  会话来源与入口
                </Typography.Text>
                <Typography.Text type="tertiary" className="cms-stats-section__description">
                  来源固定为会话首次入口，后续内容跳转不会覆盖。
                </Typography.Text>
              </div>
              {dimensionSelect(SOURCE_DIMENSIONS, sourceDimension, setSourceDimension, '来源分析维度')}
            </div>
            <Typography.Text type="tertiary" className="cms-stats-inline-note">
              转化率分母为对应来源的区间浏览访客。
            </Typography.Text>
            <CmsStatsReport key={sourceDimension} query={snapshotQuery} dimension={sourceDimension} onDrill={drill} />
          </section>
        ) : null}
        {tab === 'search' ? (
          <>
            <section className="cms-stats-section">
              <div className="cms-stats-section__header">
                <Typography.Text strong className="cms-stats-section__title">
                  搜索规模
                </Typography.Text>
              </div>
              <StatGrid minItemWidth={200}>
                <StatCard title="搜索次数" value={metrics.searches} />
                <StatCard title="独立搜索词" value={metrics.uniqueKeywords} />
                <StatCard
                  title="无结果独立词"
                  value={metrics.noResultKeywords}
                  sub="全量去重，不受分页或排行截断影响"
                />
              </StatGrid>
            </section>
            <section className="cms-stats-section">
              <div className="cms-stats-section__header">
                <Typography.Text strong className="cms-stats-section__title">
                  搜索质量与后续行为
                </Typography.Text>
              </div>
              <StatGrid minItemWidth={200}>
                <StatCard
                  title="无结果次数 / 搜索次数"
                  value={`${metrics.noResultSearches} / ${metrics.searches}`}
                  sub={
                    metrics.searches
                      ? `无结果率 ${((metrics.noResultSearches / metrics.searches) * 100).toFixed(1)}%`
                      : '暂无搜索分母'
                  }
                />
                <StatCard title="搜索结果点击" value={metrics.searchClicks} />
                <StatCard
                  title="搜索点击率"
                  value={displayCmsMetric(metrics, 'searchClickRate')}
                  sub="发生点击的搜索次数 ÷ 搜索次数"
                />
              </StatGrid>
            </section>
            <section className="cms-stats-section">
              <div className="cms-stats-section__header">
                <div>
                  <Typography.Text strong className="cms-stats-section__title">
                    搜索需求与后续阅读
                  </Typography.Text>
                  <Typography.Text type="tertiary" className="cms-stats-section__description">
                    按最近一次搜索点击归因到同一访客、同一会话内的目标内容。
                  </Typography.Text>
                </div>
              </div>
              <CmsStatsReport query={snapshotQuery} dimension="search" />
            </section>
          </>
        ) : null}
        {tab === 'conversions' ? <CmsAttributionPanel query={snapshotQuery} overview={overview.data} /> : null}
      </>
    );
  }
  return (
    <>
      <SearchToolbar
        className="cms-stats-toolbar"
        primary={
          <>
            {siteSelector}
            <DateRangeFilter type="dateRange" {...filters.bind('range')} />
            <SearchButton onClick={filters.handleSearch} />
            <ResetButton onClick={filters.handleReset} />
          </>
        }
        mobilePrimary={
          <>
            {siteSelector}
            <DateRangeFilter type="dateRange" {...filters.bind('range')} />
          </>
        }
        filters={
          <div className="cms-stats-advanced-filters">
            <Select
              aria-label="统计时区"
              {...filters.bind('timeZone', (value: unknown) => value as Filters['timeZone'])}
              optionList={IANA_TIMEZONE_OPTIONS}
              filter
              style={{ width: 180 }}
            />
            <Select
              aria-label="时间粒度"
              {...filters.bind('granularity', (value: unknown) => value as Filters['granularity'])}
              optionList={[
                { value: 'day', label: '按天统计' },
                { value: 'hour', label: '按小时统计' },
              ]}
            />
            <Select
              aria-label="对比周期"
              {...filters.bind('compare', (value: unknown) => value as Filters['compare'])}
              optionList={[
                { value: 'previous_period', label: '对比上一周期' },
                { value: 'previous_year', label: '对比去年同期' },
                { value: 'none', label: '不对比' },
              ]}
            />
            <CmsStatsNameFilter
              query={query}
              dimension="content"
              placeholder="全部内容"
              width={220}
              initialOptions={numberOptions.content}
              {...filters.bind('contentId')}
            />
            <CmsStatsNameFilter
              query={query}
              dimension="channel"
              placeholder="全部栏目"
              width={180}
              initialOptions={numberOptions.channel}
              {...filters.bind('channelId')}
            />
            <CmsStatsNameFilter
              query={query}
              dimension="release"
              placeholder="全部发布版本"
              width={190}
              initialOptions={numberOptions.release}
              {...filters.bind('releaseId')}
            />
            <CmsStatsNameFilter
              query={query}
              dimension="author"
              placeholder="全部作者"
              width={160}
              initialOptions={options.data?.author ?? []}
              {...filters.bind('author')}
            />
            <FilterSelect
              placeholder="全部内容形态"
              width={140}
              items={CMS_CONTENT_TYPES.map((value) => ({ value, label: CMS_CONTENT_TYPE_LABELS[value] }))}
              {...filters.bind('contentType')}
            />
          </div>
        }
        onFilterApply={filters.handleSearch}
        onFilterReset={filters.handleReset}
        actions={
          <>
            {hasPermission('cms:site:update') ? (
              <Button disabled={!site.data} onClick={() => site.data && settings.open(site.data)}>
                采集设置
              </Button>
            ) : null}
            <Button onClick={() => void navigate({ href: `/cms/publishing?siteId=${siteId}` })}>发布配置</Button>
          </>
        }
      />
      <div className="cms-stats-scope-bar">
        <Typography.Text type="tertiary" className="cms-stats-scope-label">
          当前范围
        </Typography.Text>
        <Typography.Text type="tertiary">正式用户流量</Typography.Text>
        {status ? <Tag color={status.color}>{status.label}</Tag> : null}
        {query.source ? (
          <Tag closable onClose={() => filters.applySearch({ ...filters.submittedParams, source: undefined })}>
            来源：{query.source}
          </Tag>
        ) : null}
        {query.device ? (
          <Tag closable onClose={() => filters.applySearch({ ...filters.submittedParams, device: undefined })}>
            设备：{query.device}
          </Tag>
        ) : null}
      </div>
      <div className="cms-stats-notices">
        {overview.isError ? (
          <Banner
            type="danger"
            description={`统计查询失败：${overview.error.message}${overview.data ? '。下方保留上次成功数据，请刷新重试。' : '。指标尚未取得，不能视作零访问。'}`}
          />
        ) : null}
        {quality.isError ? <Banner type="warning" description={`采集状态查询失败：${quality.error.message}`} /> : null}
        {options.isError ? <Banner type="warning" description="筛选名称加载失败，请刷新后重试。" /> : null}
        {needsCollectionAction && activeTab !== 'quality' ? (
          <Banner type={quality.data?.status === 'attention' ? 'warning' : 'info'} description={status?.description} />
        ) : null}
      </div>
      <Tabs
        className="cms-stats-tabs"
        collapsible="auto"
        lazyRender
        keepDOM={false}
        type="line"
        activeKey={activeTab}
        onChange={(value) => setActiveTab(value as typeof activeTab)}
      >
        {TABS.map((tab, index) => (
          <TabPane
            key={tab}
            itemKey={tab}
            tab={['总览', '内容', '来源与入口', '搜索', '互动与转化', '采集质量'][index]}
          >
            <div className="cms-stats-tab-content">{activeTab === tab ? renderTabContent(tab) : null}</div>
          </TabPane>
        ))}
      </Tabs>
      {settings.editor}
    </>
  );
}

export default function StatsPage() {
  const [siteId, setSiteId] = useListScope('siteId');
  const site = useCmsSiteDetail(siteId);
  const siteSelector = <CmsSiteSelect value={siteId} onChange={setSiteId} />;
  return (
    <div className="page-container page-tabs-page zx-flat-panels cms-stats-page">
      {siteId && site.data ? (
        <StatsWorkspace
          key={siteId}
          siteId={siteId}
          siteSelector={siteSelector}
          timeZone={(site.data.settings.telemetry as { timeZone?: string } | undefined)?.timeZone ?? 'Asia/Shanghai'}
        />
      ) : (
        <>
          <SearchToolbar primary={siteSelector} />
          {siteId && site.isLoading ? (
            <CmsStatsSkeleton />
          ) : (
            <Empty description={site.isError ? '站点信息加载失败，请刷新重试' : '请选择站点查看统计'} />
          )}
        </>
      )}
    </div>
  );
}
