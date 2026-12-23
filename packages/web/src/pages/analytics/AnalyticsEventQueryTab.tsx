/**
 * 行为中心阶段 1：通用事件分析工作台 —— 自定义事件 + 维度 + 指标查询，展示图表 + 明细表格。
 */
import { useMemo } from 'react';
import * as z from 'zod';
import { Button, Card, Empty, Input, Select, Toast, Typography } from '@douyinfe/semi-ui';
import { Plus, Trash2 } from 'lucide-react';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { BarChart, chartOptions, makeBarSpec, useChartPalette } from '@/components/charts';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import PageLoading from '@/components/PageLoading';
import { listTableProps } from '@/components/list-page';
import { formatDateRangeValuesForApi } from '@/utils/date';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import {
  analyticsKeys,
  useAnalyticsEventMeta,
  useAnalyticsEventQuery,
  useAnalyticsSegments,
} from '@/hooks/queries/analytics';
import { useListSearch } from '@/hooks/useListSearch';
import { compactParams } from '@/lib/query';
import { listFilterDate } from '@/lib/list-url-state';
import type {
  AnalyticsDeviceType,
  AnalyticsEnvironment,
  AnalyticsEventQueryGroupByField,
  AnalyticsEventQueryInput,
  AnalyticsEventQueryMetric,
  AnalyticsEventQueryRow,
  AnalyticsEventSource,
  AnalyticsSegmentPropertyFilter,
} from '@zenith/shared/analytics';
import {
  ANALYTICS_DEVICE_TYPE_OPTIONS,
  ANALYTICS_ENVIRONMENT_OPTIONS,
  ANALYTICS_EVENT_QUERY_GROUP_BY_LABELS,
  ANALYTICS_EVENT_QUERY_GROUP_BY_OPTIONS,
  ANALYTICS_EVENT_QUERY_METRIC_OPTIONS,
  ANALYTICS_EVENT_SOURCE_OPTIONS,
  ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS,
  analyticsMetricRequiresProperty,
} from '@zenith/shared/analytics';
import { ResetButton, SearchButton } from '@/components/toolbar-controls';
import { DateRangeFilter, FilterSelect } from '@/components/search-filters';
import { AnalyticsSavedReportControls } from './analytics-saved-reports';
import { useBehaviorScope } from './behavior-scope-context';

const DAY_OPTIONS = [7, 14, 30, 90].map((value) => ({ value, label: `近 ${value} 天` }));

/** 与后端 analyticsEventQuerySchema 的 propertyFilters.max(10) 对齐 */
const MAX_PROPERTY_FILTERS = 10;

const eventQueryUrlFields = {
  days: z.number().int().positive().max(90),
  dateRange: z.tuple([listFilterDate, listFilterDate]),
  eventNames: z.array(z.string()),
  source: z.enum(ANALYTICS_EVENT_SOURCE_OPTIONS.map(({ value }) => value)),
  appId: z.string(),
  environment: z.enum(ANALYTICS_ENVIRONMENT_OPTIONS.map(({ value }) => value)),
  deviceType: z.enum(ANALYTICS_DEVICE_TYPE_OPTIONS.map(({ value }) => value)),
  segmentId: z.number().int().positive(),
  propertyFilters: z
    .array(
      z.object({
        id: z.string(),
        key: z.string(),
        value: z.string(),
        op: z.enum(ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS.map(({ value }) => value)),
      }),
    )
    .max(MAX_PROPERTY_FILTERS),
  groupBy: z.array(z.enum(ANALYTICS_EVENT_QUERY_GROUP_BY_OPTIONS.map(({ value }) => value))),
  metric: z.enum(ANALYTICS_EVENT_QUERY_METRIC_OPTIONS.map(({ value }) => value)),
  metricProperty: z.string(),
};

interface PropertyFilterDraft {
  id: string;
  key: string;
  op: AnalyticsSegmentPropertyFilter['op'];
  value: string;
}

interface EventQueryDraft {
  days: number;
  dateRange?: [Date, Date];
  eventNames: string[];
  source?: AnalyticsEventSource;
  appId?: string;
  environment?: AnalyticsEnvironment;
  deviceType?: AnalyticsDeviceType;
  segmentId?: number;
  propertyFilters: PropertyFilterDraft[];
  groupBy: AnalyticsEventQueryGroupByField[];
  metric: AnalyticsEventQueryMetric;
  metricProperty?: string;
}

type EventQueryReportConfig = Omit<EventQueryDraft, 'dateRange' | 'propertyFilters'> & {
  dateRange?: [string, string] | null;
  propertyFilters?: Array<{ key?: string; op?: AnalyticsSegmentPropertyFilter['op']; value?: unknown }>;
};

// 默认条件本身即可执行（全部事件 / 按日期分组 / 近 30 天），进入页签自动首查，避免先见空态
const defaultDraft: EventQueryDraft = {
  dateRange: undefined,
  source: undefined,
  appId: undefined,
  environment: undefined,
  deviceType: undefined,
  segmentId: undefined,
  metricProperty: undefined,
  days: 30,
  eventNames: [],
  propertyFilters: [],
  groupBy: ['date'],
  metric: 'events',
};

/**
 * `in` 接收逗号分隔的多值；其余运算符按单值提交。
 * 数值型运算符（gt/gte/lt/lte）交由后端 `::numeric` 转换，此处不做前端类型推断，
 * 避免与后端比较口径产生两套语义。
 */
function toPropertyFilter(draft: PropertyFilterDraft): AnalyticsSegmentPropertyFilter | null {
  const key = draft.key.trim();
  if (!key) return null;
  if (draft.op === 'in') {
    const values = draft.value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    return values.length ? { key, op: 'in', value: values } : null;
  }
  const value = draft.value.trim();
  return value ? { key, op: draft.op, value } : null;
}

/** 已提交条件 → 查询 body（分页参数不在其中：翻页只改 page/pageSize，不算一次新的查询提交） */
function toQueryInput(
  submitted: EventQueryDraft,
  scope?: { siteId?: number; appId?: string; environment?: AnalyticsEnvironment },
): AnalyticsEventQueryInput {
  const propertyFilters = submitted.propertyFilters
    .map(toPropertyFilter)
    .filter((f): f is AnalyticsSegmentPropertyFilter => f != null);
  // 自定义区间优先于「最近 N 天」
  const [startDate, endDate] = formatDateRangeValuesForApi(submitted.dateRange);
  return {
    ...compactParams({
      eventNames: submitted.eventNames.length ? submitted.eventNames.slice(0, 20) : undefined,
      source: submitted.source,
      siteId: scope?.siteId,
      appId: submitted.appId?.trim() || scope?.appId,
      environment: submitted.environment ?? scope?.environment,
      deviceType: submitted.deviceType,
      segmentId: submitted.segmentId,
      propertyFilters: propertyFilters.length ? propertyFilters : undefined,
      metricProperty: submitted.metricProperty?.trim(),
      startDate,
      endDate,
      days: submitted.dateRange ? undefined : submitted.days,
    }),
    groupBy: submitted.groupBy.length ? submitted.groupBy : ['date'],
    metric: submitted.metric,
  };
}

function rowKey(row?: AnalyticsEventQueryRow, index?: number): string {
  if (!row) return String(index ?? 0);
  return `${Object.values(row.dimensions).join('|')}-${index ?? 0}`;
}

/**
 * 事件次数 / UV 是计数指标，其余指标可能是人均、均值或百分位，不能统一取整。
 * 统一 formatter 供表格与图表 tooltip 共用，避免同一查询在两处显示不同口径。
 */
function formatMetricValue(value: number, metric: AnalyticsEventQueryMetric): string {
  if (!Number.isFinite(value)) return EMPTY_PLACEHOLDER;
  if (metric === 'events' || metric === 'uv') return Math.round(value).toLocaleString();
  return Number(value.toFixed(2)).toLocaleString();
}

export default function AnalyticsEventQueryTab() {
  const {
    page,
    pageSize,
    buildPagination,
    draftParams: draft,
    setDraftParams,
    setField,
    bind,
    submittedParams,
    handleSearch,
    handleReset,
    applySearch,
  } = useListSearch<EventQueryDraft>({
    urlKey: 'analyticsEventQuery',
    defaults: defaultDraft,
    urlFields: eventQueryUrlFields,
    listKey: analyticsKeys.eventQueries,
  });
  const palette = useChartPalette();
  const { siteId, appId: scopeAppId, environment: scopeEnvironment } = useBehaviorScope();
  const submittedBody = useMemo(
    () => toQueryInput(submittedParams, { siteId, appId: scopeAppId, environment: scopeEnvironment }),
    [submittedParams, siteId, scopeAppId, scopeEnvironment],
  );
  const savedConfig = useMemo<Record<string, unknown>>(
    () => ({
      days: submittedParams.days,
      dateRange: submittedParams.dateRange ? submittedParams.dateRange.map((date) => date.toISOString()) : null,
      eventNames: submittedParams.eventNames,
      source: submittedParams.source ?? null,
      appId: submittedParams.appId ?? null,
      environment: submittedParams.environment ?? null,
      deviceType: submittedParams.deviceType ?? null,
      segmentId: submittedParams.segmentId ?? null,
      propertyFilters: submittedParams.propertyFilters.map(({ key, op, value }) => ({ key, op, value })),
      groupBy: submittedParams.groupBy,
      metric: submittedParams.metric,
      metricProperty: submittedParams.metricProperty ?? null,
    }),
    [submittedParams],
  );

  const loadReport = (config: Record<string, unknown>) => {
    const raw = config as EventQueryReportConfig;
    const dateRange =
      Array.isArray(raw.dateRange) && raw.dateRange.length === 2
        ? ([new Date(raw.dateRange[0]), new Date(raw.dateRange[1])] as [Date, Date])
        : undefined;
    applySearch({
      ...defaultDraft,
      days: typeof raw.days === 'number' ? raw.days : 30,
      dateRange,
      eventNames: Array.isArray(raw.eventNames) ? raw.eventNames : [],
      source: raw.source ?? undefined,
      appId: raw.appId ?? undefined,
      environment: raw.environment ?? undefined,
      deviceType: raw.deviceType ?? undefined,
      segmentId: raw.segmentId ?? undefined,
      propertyFilters: Array.isArray(raw.propertyFilters)
        ? raw.propertyFilters.map((filter, index) => ({
            id: `pf-${Date.now()}-${index}`,
            key: String(filter.key ?? ''),
            op: filter.op ?? 'eq',
            value: String(filter.value ?? ''),
          }))
        : [],
      groupBy: Array.isArray(raw.groupBy) && raw.groupBy.length > 0 ? raw.groupBy : ['date'],
      metric: raw.metric ?? 'events',
      metricProperty: raw.metricProperty ?? undefined,
    });
    Toast.info('已加载报表配置');
  };
  const queryInput = useMemo<AnalyticsEventQueryInput>(
    () => ({ ...submittedBody, page, pageSize }),
    [submittedBody, page, pageSize],
  );
  const eventQuery = useAnalyticsEventQuery(queryInput);
  const result = eventQuery.data ?? null;
  const loading = eventQuery.isFetching;

  // 事件名 lookup：从事件字典拉取，供多选下拉使用（最多展示 200 条，业务量级下足够覆盖）
  const eventMetaQuery = useAnalyticsEventMeta({ page: 1, pageSize: 200 });
  const eventNameOptions = useMemo(
    () =>
      (eventMetaQuery.data?.list ?? []).map((m) => ({
        value: m.eventName,
        label: m.displayName ? `${m.displayName}（${m.eventName}）` : m.eventName,
      })),
    [eventMetaQuery.data?.list],
  );

  const segmentsQuery = useAnalyticsSegments({ page: 1, pageSize: 100, status: 'enabled' });
  const segmentOptions = useMemo(
    () => (segmentsQuery.data?.list ?? []).map((s) => ({ value: s.id, label: s.name })),
    [segmentsQuery.data?.list],
  );

  const setPropertyFilters = setField('propertyFilters');

  const addPropertyFilter = () => {
    if (draft.propertyFilters.length >= MAX_PROPERTY_FILTERS) return;
    setPropertyFilters([
      ...draft.propertyFilters,
      { id: `pf-${Date.now()}-${draft.propertyFilters.length}`, key: '', op: 'eq', value: '' },
    ]);
  };

  const updatePropertyFilter = (id: string, patch: Partial<Omit<PropertyFilterDraft, 'id'>>) => {
    setPropertyFilters(draft.propertyFilters.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  const removePropertyFilter = (id: string) => {
    setPropertyFilters(draft.propertyFilters.filter((f) => f.id !== id));
  };

  const handleQuery = () => {
    // 服务端 schema 会拒绝缺 key 的数值指标；前端先拦一道，给出比 400 更明确的提示
    if (analyticsMetricRequiresProperty(draft.metric) && !draft.metricProperty?.trim()) {
      Toast.warning('该指标需要填写数值属性 key');
      return;
    }
    handleSearch();
  };

  const primaryDim = result?.queryMeta.groupBy[0];
  const resultMetric = result?.queryMeta.metric ?? draft.metric;
  const metricLabel = ANALYTICS_EVENT_QUERY_METRIC_OPTIONS.find((o) => o.value === resultMetric)?.label ?? '指标值';

  const chartData = useMemo(
    () =>
      (result?.list ?? []).map((row) => ({
        __label: primaryDim ? (row.dimensions[primaryDim] ?? EMPTY_PLACEHOLDER) : EMPTY_PLACEHOLDER,
        value: row.value,
      })),
    [result?.list, primaryDim],
  );

  const barSpec = useMemo(
    () =>
      makeBarSpec({
        data: chartData,
        xField: '__label',
        series: [{ field: 'value', name: metricLabel, color: palette.primary }],
        palette,
        tooltip: { value: (v) => formatMetricValue(Number(v), resultMetric) },
      }),
    [chartData, metricLabel, palette, resultMetric],
  );

  const columns: ColumnProps<AnalyticsEventQueryRow>[] = useMemo(() => {
    const groupBy = result?.queryMeta.groupBy ?? draft.groupBy;
    const dimCols: ColumnProps<AnalyticsEventQueryRow>[] = groupBy.map((dim) => ({
      title: ANALYTICS_EVENT_QUERY_GROUP_BY_LABELS[dim] ?? dim,
      dataIndex: dim,
      render: (_: unknown, record: AnalyticsEventQueryRow) => record.dimensions[dim] ?? EMPTY_PLACEHOLDER,
    }));
    return [
      ...dimCols,
      {
        title: metricLabel,
        dataIndex: 'value',
        width: 140,
        render: (value: number) => formatMetricValue(value, resultMetric),
      },
    ];
  }, [result?.queryMeta.groupBy, draft.groupBy, metricLabel, resultMetric]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Typography.Title heading={6}>事件分析</Typography.Title>
      <Typography.Text type="tertiary" size="small">
        自由组合事件、维度、属性与指标进行探索性分析；支持最多 2 个分组维度、{MAX_PROPERTY_FILTERS} 个属性过滤条件。
      </Typography.Text>
      <Card bodyStyle={{ padding: 16 }}>
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 12 }}
        >
          <div>
            <Typography.Text type="tertiary" size="small">
              事件（最多 20 个，留空表示全部）
            </Typography.Text>
            <Select
              multiple
              filter
              placeholder="全部事件"
              optionList={eventNameOptions}
              {...bind('eventNames', (v) => (v as string[]) ?? [])}
              loading={eventMetaQuery.isFetching}
              showClear
              style={{ width: '100%' }}
              maxTagCount={2}
              showRestTagsPopover
            />
          </div>
          <div>
            <Typography.Text type="tertiary" size="small">
              分组维度（1~2 个）
            </Typography.Text>
            <Select
              multiple
              placeholder="按日期"
              optionList={ANALYTICS_EVENT_QUERY_GROUP_BY_OPTIONS}
              maxTagCount={2}
              {...bind('groupBy', (v) => ((v as AnalyticsEventQueryGroupByField[]) ?? []).slice(0, 2))}
              style={{ width: '100%' }}
            />
          </div>
          <div>
            <Typography.Text type="tertiary" size="small">
              指标
            </Typography.Text>
            <Select
              optionList={ANALYTICS_EVENT_QUERY_METRIC_OPTIONS}
              {...bind('metric', (v) => v as AnalyticsEventQueryMetric)}
              style={{ width: '100%' }}
            />
          </div>
          {analyticsMetricRequiresProperty(draft.metric) && (
            <div>
              <Typography.Text type="tertiary" size="small">
                数值属性 key（必填）
              </Typography.Text>
              <Input
                placeholder="如 amount"
                {...bind('metricProperty')}
                value={draft.metricProperty ?? ''}
                style={{ width: '100%' }}
              />
            </div>
          )}
          <div>
            <Typography.Text type="tertiary" size="small">
              来源
            </Typography.Text>
            <FilterSelect
              placeholder="全部来源"
              items={ANALYTICS_EVENT_SOURCE_OPTIONS}
              {...bind('source')}
              width="100%"
            />
          </div>
          <div>
            <Typography.Text type="tertiary" size="small">
              环境
            </Typography.Text>
            <FilterSelect
              placeholder="全部环境"
              items={ANALYTICS_ENVIRONMENT_OPTIONS}
              {...bind('environment')}
              width="100%"
            />
          </div>
          <div>
            <Typography.Text type="tertiary" size="small">
              设备
            </Typography.Text>
            <FilterSelect
              placeholder="全部设备"
              items={ANALYTICS_DEVICE_TYPE_OPTIONS}
              {...bind('deviceType')}
              width="100%"
            />
          </div>
          <div>
            <Typography.Text type="tertiary" size="small">
              仅统计分群
            </Typography.Text>
            <FilterSelect
              placeholder="全部用户"
              items={segmentOptions}
              {...bind('segmentId')}
              width="100%"
              loading={segmentsQuery.isFetching}
            />
          </div>
          <div>
            <Typography.Text type="tertiary" size="small">
              日期
            </Typography.Text>
            <div style={{ display: 'flex', gap: 8 }}>
              {/* 「最近 N 天」与自定义区间互斥：选天数即清空区间 */}
              <Select
                value={draft.dateRange ? undefined : draft.days}
                placeholder="最近 N 天"
                optionList={DAY_OPTIONS}
                onChange={(v) => setDraftParams((prev) => ({ ...prev, days: Number(v), dateRange: undefined }))}
                style={{ width: 130 }}
              />
              <DateRangeFilter
                type="dateRange"
                {...bind('dateRange', (range: [Date, Date] | null) => range ?? undefined)}
                style={{ flex: 1 }}
              />
            </div>
          </div>
        </div>
        <div style={{ marginTop: 16 }}>
          <Typography.Text type="tertiary" size="small">
            属性过滤（可选，最多 {MAX_PROPERTY_FILTERS} 条，条件之间为「且」关系）
          </Typography.Text>
          <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
            {draft.propertyFilters.map((filter) => (
              <div
                key={filter.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(120px, 1fr) 110px minmax(120px, 1.4fr) 36px',
                  gap: 8,
                  alignItems: 'center',
                }}
              >
                <Input
                  placeholder="属性 key（如 plan）"
                  value={filter.key}
                  onChange={(value) => updatePropertyFilter(filter.id, { key: value })}
                />
                <Select
                  value={filter.op}
                  optionList={ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS}
                  onChange={(v) => updatePropertyFilter(filter.id, { op: v as AnalyticsSegmentPropertyFilter['op'] })}
                />
                <Input
                  placeholder={filter.op === 'in' ? '多个值用英文逗号分隔' : '属性值'}
                  value={filter.value}
                  onChange={(value) => updatePropertyFilter(filter.id, { value })}
                />
                <Button
                  icon={<Trash2 size={14} />}
                  type="danger"
                  theme="borderless"
                  aria-label="删除该属性过滤条件"
                  onClick={() => removePropertyFilter(filter.id)}
                />
              </div>
            ))}
          </div>
          <Button
            icon={<Plus size={14} />}
            theme="borderless"
            style={{ marginTop: draft.propertyFilters.length ? 8 : 4 }}
            disabled={draft.propertyFilters.length >= MAX_PROPERTY_FILTERS}
            onClick={addPropertyFilter}
          >
            添加属性条件
          </Button>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <SearchButton onClick={handleQuery} loading={loading} />
          <ResetButton onClick={handleReset} />
          <AnalyticsSavedReportControls
            reportType="event_query"
            config={savedConfig}
            onLoad={loadReport}
            saveDisabled={!result}
          />
        </div>
      </Card>

      <Card title="分析结果" bodyStyle={{ padding: 16 }}>
        {eventQuery.isLoading ? (
          <PageLoading inline />
        ) : !result ? (
          <Empty description={eventQuery.isError ? '查询失败，请检查筛选条件后重试' : '暂无数据'} />
        ) : result.list.length === 0 ? (
          <Empty description="暂无匹配数据" />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Typography.Text type="tertiary" size="small">
              区间 {result.queryMeta.startDate} ~ {result.queryMeta.endDate} · 共 {result.total} 行
            </Typography.Text>
            {result.queryMeta.groupBy.length === 1 && <BarChart {...barSpec} options={chartOptions} height={280} />}
            <ConfigurableTable
              columns={columns}
              empty="暂无数据"
              {...listTableProps(eventQuery, { rowKey, pagination: buildPagination })}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
