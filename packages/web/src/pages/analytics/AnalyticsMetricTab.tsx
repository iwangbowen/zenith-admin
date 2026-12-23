/**
 * 行为分析 → 自定义指标：定义分子 / 分母 / 去重对象 / 可信来源，预览指标值与趋势，
 * 并保存为团队或私有报表供后续复用。
 */
import { useMemo, useState, type CSSProperties } from 'react';
import { Button, Empty, Form, Input, Tag, Typography } from '@douyinfe/semi-ui';
import { LineChart, chartOptions, makeLineSpec, useChartPalette, StatCard, StatGrid } from '@/components/charts';
import { FilterSelect } from '@/components/search-filters';
import { AppModal } from '@/components/AppModal';
import {
  ANALYTICS_ENVIRONMENT_OPTIONS,
  ANALYTICS_EVENT_SOURCE_OPTIONS,
  ANALYTICS_METRIC_DEDUP_KEY_OPTIONS,
  ANALYTICS_METRIC_TYPE_OPTIONS,
  ANALYTICS_SAVED_REPORT_VISIBILITY_OPTIONS,
  ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS,
} from '@zenith/shared/analytics';
import type {
  AnalyticsEnvironment,
  AnalyticsEventSource,
  AnalyticsMetricDefinition,
  AnalyticsMetricDedupKey,
  AnalyticsMetricType,
  AnalyticsSavedReport,
  AnalyticsSavedReportVisibility,
  AnalyticsSegmentCompareOp,
} from '@zenith/shared/analytics';
import { useQueryMetric, useSavedReports, useSaveReport, useDeleteReport } from '@/hooks/queries/analytics';
import { useBehaviorDays, BEHAVIOR_DAYS_OPTIONS } from './behavior-days-context';
import { useBehaviorScope } from './behavior-scope-context';
import { numberText } from './analytics-format';

const metricFieldLayout = { labelPosition: 'left', style: { paddingBlock: 0 } } as const;
import { confirmAndDelete } from '@/components/list-page';

const EMPTY_DEFINITION: AnalyticsMetricDefinition = {
  key: '',
  name: '',
  description: null,
  metricType: 'count',
  eventName: '',
  propertyKey: null,
  numeratorEventName: null,
  denominatorEventName: null,
  dedupKey: 'event',
  source: null,
  filters: [],
};

type MetricDraft = {
  definition: AnalyticsMetricDefinition;
  filterKey: string;
  filterOp: AnalyticsSegmentCompareOp;
  filterValue: string;
  appId: string;
  environment?: AnalyticsEnvironment;
};

const initialDraft: MetricDraft = {
  definition: EMPTY_DEFINITION,
  filterKey: '',
  filterOp: 'eq',
  filterValue: '',
  appId: '',
  environment: undefined,
};

export default function AnalyticsMetricTab() {
  const palette = useChartPalette();
  const [days, setDays] = useBehaviorDays();
  const { siteId, appId: scopeAppId, environment: scopeEnvironment } = useBehaviorScope();
  const [draft, setDraft] = useState<MetricDraft>(initialDraft);
  const [saveVisible, setSaveVisible] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [visibility, setVisibility] = useState<AnalyticsSavedReportVisibility>('team');
  const queryMetric = useQueryMetric();
  const savedReportsQuery = useSavedReports('metric');
  const saveMutation = useSaveReport();
  const deleteMutation = useDeleteReport();
  const savedReports = savedReportsQuery.data?.list ?? [];
  const result = queryMetric.data ?? null;

  const patchDefinition = (patch: Partial<AnalyticsMetricDefinition>) => {
    setDraft((prev) => ({ ...prev, definition: { ...prev.definition, ...patch } }));
  };

  const definitionForQuery = useMemo<AnalyticsMetricDefinition>(
    () => ({
      ...draft.definition,
      // 未填的事件/属性字段必须省略而非发送空串：契约对 eventName 声明 min(1)，比率指标不填 eventName 时空串会直接 400
      eventName: draft.definition.eventName?.trim() || undefined,
      propertyKey: draft.definition.propertyKey?.trim() || undefined,
      numeratorEventName: draft.definition.numeratorEventName?.trim() || undefined,
      denominatorEventName: draft.definition.denominatorEventName?.trim() || undefined,
      filters: draft.filterKey.trim()
        ? [
            {
              key: draft.filterKey.trim(),
              op: draft.filterOp,
              value:
                draft.filterOp === 'in'
                  ? draft.filterValue
                      .split(',')
                      .map((item) => item.trim())
                      .filter(Boolean)
                  : draft.filterValue,
            },
          ]
        : [],
    }),
    [draft.definition, draft.filterKey, draft.filterOp, draft.filterValue],
  );

  const canQuery = useMemo(() => {
    const d = definitionForQuery;
    if (!d.key || !d.name) return false;
    if (d.metricType === 'ratio') return Boolean(d.numeratorEventName && d.denominatorEventName);
    if (d.metricType === 'sum' || d.metricType === 'avg') return Boolean(d.eventName && d.propertyKey);
    return Boolean(d.eventName);
  }, [definitionForQuery]);

  const runQuery = () => {
    if (!canQuery) return;
    queryMetric.mutate({
      body: {
        definition: definitionForQuery,
        days,
        siteId,
        appId: draft.appId.trim() || scopeAppId,
        environment: draft.environment ?? scopeEnvironment,
      },
    });
  };

  const saveReport = async () => {
    if (!saveName.trim() || !result) return;
    await saveMutation.mutateAsync({
      body: {
        name: saveName.trim(),
        reportType: 'metric',
        visibility,
        config: {
          definition: definitionForQuery,
          days,
          siteId,
          appId: draft.appId.trim() || scopeAppId,
          environment: draft.environment ?? scopeEnvironment,
        },
      },
    });
    setSaveVisible(false);
    setSaveName('');
  };

  const loadReport = (report: AnalyticsSavedReport) => {
    const config = report.config as {
      definition?: AnalyticsMetricDefinition;
      days?: number;
      appId?: string;
      environment?: AnalyticsEnvironment;
    };
    if (!config.definition) return;
    const filters = config.definition.filters ?? [];
    setDraft({
      definition: { ...EMPTY_DEFINITION, ...config.definition },
      filterKey: filters[0]?.key ?? '',
      filterOp: filters[0]?.op ?? 'eq',
      filterValue: Array.isArray(filters[0]?.value)
        ? (filters[0].value as unknown[]).join(',')
        : String(filters[0]?.value ?? ''),
      appId: config.appId ?? '',
      environment: config.environment,
    });
    if (config.days) setDays(config.days);
    setSaveName(report.name);
    queryMetric.reset();
  };

  // 空值日保留 null 由图表断点呈现（画成 0 会把「无数据」误读为「指标为 0」）；坐标轴/tooltip 与数值卡共用格式化（ratio 显示 %）
  const chartData = useMemo(
    () =>
      (result?.series ?? []).map((point) => ({
        date: point.date,
        value: point.value,
      })),
    [result],
  );
  const chartSpec = useMemo(
    () =>
      makeLineSpec({
        data: chartData,
        xField: 'date',
        series: [{ field: 'value', name: definitionForQuery.name || '指标值', color: palette.primary }],
        axis: { yLabel: (v) => formatMetricValue(v, definitionForQuery.metricType) },
        tooltip: { value: (v) => formatMetricValue(Number(v), definitionForQuery.metricType) },
        palette,
      }),
    [chartData, definitionForQuery.name, definitionForQuery.metricType, palette],
  );

  const metricType = draft.definition.metricType;

  return (
    <div>
      <div className="auto-grid" style={{ '--auto-grid-cols': 3, '--auto-grid-min': '260px' } as CSSProperties}>
        <Form.Slot {...metricFieldLayout} label={{ text: '指标名称', width: 104 }}>
          <Input
            aria-label="指标名称"
            value={draft.definition.name}
            onChange={(value) => patchDefinition({ name: value })}
            placeholder="如「支付转化率」"
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '指标标识', width: 104 }}>
          <Input
            aria-label="指标标识"
            value={draft.definition.key}
            onChange={(value) => patchDefinition({ key: value })}
            placeholder="如 payment_conversion"
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '指标类型', width: 104 }}>
          <FilterSelect
            aria-label="指标类型"
            width="100%"
            items={ANALYTICS_METRIC_TYPE_OPTIONS}
            value={metricType}
            placeholder="指标类型"
            onChange={(value) => patchDefinition({ metricType: value as AnalyticsMetricType })}
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '去重对象', width: 104 }}>
          <FilterSelect
            aria-label="去重对象"
            width="100%"
            items={ANALYTICS_METRIC_DEDUP_KEY_OPTIONS}
            value={draft.definition.dedupKey}
            placeholder="去重对象"
            onChange={(value) => patchDefinition({ dedupKey: value as AnalyticsMetricDedupKey })}
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '统计天数', width: 104 }}>
          <FilterSelect
            aria-label="统计天数"
            width="100%"
            items={BEHAVIOR_DAYS_OPTIONS}
            value={days}
            placeholder="统计天数"
            onChange={(value) => setDays(Number(value) || 7)}
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '应用 ID', width: 104 }}>
          <Input
            aria-label="应用 ID"
            value={draft.appId}
            onChange={(value) => setDraft((prev) => ({ ...prev, appId: value }))}
            placeholder="全部应用"
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '环境', width: 104 }}>
          <FilterSelect
            aria-label="环境"
            width="100%"
            items={ANALYTICS_ENVIRONMENT_OPTIONS}
            value={draft.environment}
            onChange={(value) =>
              setDraft((prev) => ({ ...prev, environment: value as AnalyticsEnvironment | undefined }))
            }
            placeholder="全部环境"
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '可信来源', width: 104 }}>
          <FilterSelect
            aria-label="可信来源"
            width="100%"
            items={ANALYTICS_EVENT_SOURCE_OPTIONS}
            value={draft.definition.source ?? undefined}
            onChange={(value) => patchDefinition({ source: (value as AnalyticsEventSource | undefined) ?? null })}
            placeholder="全部来源"
          />
        </Form.Slot>
      </div>

      <div
        className="auto-grid"
        style={{ '--auto-grid-cols': 3, '--auto-grid-min': '260px', marginTop: 12 } as CSSProperties}
      >
        {metricType === 'ratio' ? (
          <>
            <Form.Slot {...metricFieldLayout} label={{ text: '分子事件', width: 104 }}>
              <Input
                aria-label="分子事件"
                value={draft.definition.numeratorEventName ?? ''}
                onChange={(value) => patchDefinition({ numeratorEventName: value })}
                placeholder="如 payment_success"
              />
            </Form.Slot>
            <Form.Slot {...metricFieldLayout} label={{ text: '分母事件', width: 104 }}>
              <Input
                aria-label="分母事件"
                value={draft.definition.denominatorEventName ?? ''}
                onChange={(value) => patchDefinition({ denominatorEventName: value })}
                placeholder="如 checkout_start"
              />
            </Form.Slot>
          </>
        ) : (
          <>
            <Form.Slot {...metricFieldLayout} label={{ text: '事件名', width: 104 }}>
              <Input
                aria-label="事件名"
                value={draft.definition.eventName ?? ''}
                onChange={(value) => patchDefinition({ eventName: value })}
                placeholder="如 order_submit"
              />
            </Form.Slot>
            {(metricType === 'sum' || metricType === 'avg') && (
              <Form.Slot {...metricFieldLayout} label={{ text: '数值属性 key', width: 104 }}>
                <Input
                  aria-label="数值属性 key"
                  value={draft.definition.propertyKey ?? ''}
                  onChange={(value) => patchDefinition({ propertyKey: value })}
                  placeholder="如 amount"
                />
              </Form.Slot>
            )}
          </>
        )}
        <Form.Slot {...metricFieldLayout} label={{ text: '属性过滤 key', width: 104 }}>
          <Input
            aria-label="属性过滤 key"
            value={draft.filterKey}
            onChange={(value) => setDraft((prev) => ({ ...prev, filterKey: value }))}
            placeholder="可选，如 plan"
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '过滤操作', width: 104 }}>
          <FilterSelect
            aria-label="过滤操作"
            width="100%"
            items={ANALYTICS_SEGMENT_COMPARE_OP_OPTIONS}
            value={draft.filterOp}
            placeholder="过滤操作"
            onChange={(value) => setDraft((prev) => ({ ...prev, filterOp: value as AnalyticsSegmentCompareOp }))}
          />
        </Form.Slot>
        <Form.Slot {...metricFieldLayout} label={{ text: '过滤值', width: 104 }}>
          <Input
            aria-label="过滤值"
            value={draft.filterValue}
            onChange={(value) => setDraft((prev) => ({ ...prev, filterValue: value }))}
            placeholder="in 用英文逗号分隔"
          />
        </Form.Slot>
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
        <Button type="primary" loading={queryMetric.isPending} disabled={!canQuery} onClick={runQuery}>
          计算指标
        </Button>
        <Button disabled={!result} onClick={() => setSaveVisible(true)}>
          保存为报表
        </Button>
        <FilterSelect
          items={savedReports.map((report) => ({ value: report.id, label: report.name }))}
          value={undefined}
          onChange={(value) => {
            const report = savedReports.find((item) => item.id === Number(value));
            if (report) loadReport(report);
          }}
          placeholder={`加载已保存 (${savedReports.length})`}
        />
        {savedReports.length > 0 && (
          <Tag color="blue" size="small">
            团队/私有报表 {savedReports.length}
          </Tag>
        )}
      </div>

      {result ? (
        <>
          <StatGrid minItemWidth={220}>
            <StatCard
              title={result.definition.name}
              value={formatMetricValue(result.value, result.definition.metricType)}
              sub={`${numberText(result.sampleCount)} 个样本 · ${result.startDate} ~ ${result.endDate}`}
            />
          </StatGrid>
          <Typography.Title heading={6} style={{ margin: '16px 0 8px' }}>
            指标趋势
          </Typography.Title>
          {chartData.length === 0 ? (
            <Empty description="所选区间暂无数据" />
          ) : (
            <LineChart {...chartSpec} options={chartOptions} height={300} />
          )}
          <div style={{ marginTop: 8 }}>
            {result.series.slice(-10).map((point) => (
              <Tag key={point.date} color="grey" size="small" style={{ marginRight: 6, marginBottom: 6 }}>
                {point.date}：{formatMetricValue(point.value, result.definition.metricType)}（
                {numberText(point.sampleCount)}）
              </Tag>
            ))}
          </div>
        </>
      ) : (
        <Empty description="填写指标定义后点击「计算指标」" />
      )}

      <Typography.Title heading={6} style={{ margin: '20px 0 8px' }}>
        已保存指标
      </Typography.Title>
      {savedReports.length === 0 ? (
        <Empty description="暂无保存的指标报表" />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {savedReports.map((report) => (
            <div
              key={report.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 0',
                borderBottom: '1px solid var(--semi-color-border)',
              }}
            >
              <Typography.Text strong>{report.name}</Typography.Text>
              <Tag size="small" color={report.visibility === 'team' ? 'blue' : 'grey'}>
                {report.visibility === 'team' ? '团队' : '仅自己'}
              </Tag>
              <Typography.Text type="tertiary" size="small">
                {report.createdByName ?? '—'} · {report.updatedAt}
              </Typography.Text>
              <span style={{ flex: 1 }} />
              <Button theme="borderless" size="small" onClick={() => loadReport(report)}>
                加载
              </Button>
              <Button
                theme="borderless"
                type="danger"
                size="small"
                onClick={() =>
                  confirmAndDelete({
                    title: `删除指标报表「${report.name}」？`,
                    run: () => deleteMutation.mutateAsync({ params: { id: report.id } }),
                    successMessage: '已删除',
                  })
                }
              >
                删除
              </Button>
            </div>
          ))}
        </div>
      )}

      <AppModal
        title="保存指标报表"
        visible={saveVisible}
        onCancel={() => setSaveVisible(false)}
        onOk={() => void saveReport()}
        confirmLoading={saveMutation.isPending}
        closeOnEsc
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Input placeholder="报表名称" value={saveName} onChange={setSaveName} />
          <FilterSelect
            items={ANALYTICS_SAVED_REPORT_VISIBILITY_OPTIONS}
            value={visibility}
            placeholder="可见范围"
            onChange={(value) => setVisibility(value as AnalyticsSavedReportVisibility)}
          />
          <Typography.Text type="tertiary" size="small">
            团队报表同租户成员可见；私有报表仅创建者可加载和删除。
          </Typography.Text>
        </div>
      </AppModal>
    </div>
  );
}

function formatMetricValue(value: number | null, metricType: AnalyticsMetricType) {
  if (value == null || Number.isNaN(value)) return '—';
  if (metricType === 'ratio') return `${(value * 100).toFixed(2)}%`;
  if (metricType === 'avg' || metricType === 'sum') return value.toFixed(2);
  return numberText(value);
}
