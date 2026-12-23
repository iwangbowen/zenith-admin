import { memo, useCallback, useMemo, useEffect, useState } from 'react';
import { Progress, Table } from '@douyinfe/semi-ui';
import type { ISpec } from '@visactor/vchart';
import { HeatmapChart, LiquidChart, SankeyChart, WordCloudChart } from '@visactor/react-vchart';
import {
  BarChart,
  LineChart,
  AreaChart,
  PieChart,
  ScatterChart,
  TreemapChart,
  CommonChart,
  CircularProgressChart,
  FunnelChart,
  RadarChart,
  makeBarSpec,
  makeLineSpec,
  makeAreaSpec,
  makePieSpec,
  makeScatterSpec,
  makeTreemapSpec,
  makeMixedBarLineSpec,
  makeGaugeSpec,
  makeFunnelSpec,
  makeRadarSpec,
  useChartPalette,
  chartOptions,
} from '@/components/charts';
import { aggregateReportRows, formatReportFieldValue } from '@zenith/shared/report';
import type {
  ReportWidget,
  ReportField,
  ReportDataResult,
  ReportDatasetQueryOptions,
  ReportResultField,
} from '@zenith/shared/report';
import { useReportWidgetDictMaps } from '@/hooks/queries/report-designer';
import { useElementSize } from '@/hooks/useElementSize';
import { TABLE_PAGE_SIZE_OPTIONS } from '@/hooks/usePagination';
import { iframeSandboxFor, safeHttpUrl, safeLinkUrl } from '@/utils/safe-url';
import { reportTableColumnSortOrder, reportTableSortQuery } from './table-query';
import { withTableSortTips } from '@/utils/table-sorters';
import PageLoading from '@/components/PageLoading';
import {
  applyChartTooltipFormatter,
  cellStyle,
  EmptyHint,
  fmtNumber,
  resolveTemplate,
  sortAndLimit,
  toNumber,
} from './widget-helpers';
import { DrillBreadcrumb, Flipper, MapChart, PivotView, ScrollList, Sparkline } from './WidgetSubViews';

interface WidgetRendererProps {
  widget: ReportWidget;
  data: ReportDataResult | null;
  loading?: boolean;
  error?: string | null;
  widgetQuery?: ReportDatasetQueryOptions;
  onWidgetQueryChange?: (widgetId: string, next: ReportDatasetQueryOptions) => void;
  /** 全局筛选器当前值（文本组件占位替换用）*/
  filterValues?: Record<string, unknown>;
  /** 点击维度回调（联动/钻取用）*/
  onCategoryClick?: (value: string) => void;
}

/**
 * 组件渲染器。memo：父级（设计器 / 大屏）因选中、拖拽、轮询等重渲染时，props 未变的组件整棵跳过；
 * 内部 `content` 再按数据 / 尺寸 / 配置记忆化，图表 spec 只在真正影响它的输入变化时重建。
 */
export const WidgetRenderer = memo(function WidgetRenderer({
  widget,
  data,
  loading,
  error,
  widgetQuery,
  onWidgetQueryChange,
  filterValues,
  onCategoryClick,
}: Readonly<WidgetRendererProps>) {
  const palette = useChartPalette();
  const { ref, width, height } = useElementSize<HTMLDivElement>();
  // 只有尚无数据时 loading 才影响输出（显示「加载中」）；已有数据的轮询刷新不得触发 spec 重建
  const showLoading = !!loading && !data;
  // 多级原地钻取：按 drilldown.fields 逐层下钻的当前路径（{字段,值}）
  const [drillPath, setDrillPath] = useState<{ field: string; value: string }[]>([]);
  const configuredTablePageSize = widget.type === 'table' ? widget.options?.pageSize || 10 : 10;
  const [localTablePage, setLocalTablePage] = useState(1);
  const [localTablePageSize, setLocalTablePageSize] = useState(configuredTablePageSize);

  const dd = widget.drilldown;
  const drillFields = useMemo(() => (dd?.enabled && dd.type === 'fields' ? (dd.fields ?? []) : []), [dd]);
  const fieldDrill = drillFields.length > 0;
  const showCrumb = fieldDrill && drillPath.length > 0;
  const crumbH = showCrumb ? 28 : 0;
  const chartHeight = Math.max(80, height - 4 - crumbH);

  // 数据集变化时重置钻取路径，避免残留无效层级
  useEffect(() => {
    setDrillPath([]);
  }, [widget.datasetId]);
  useEffect(() => {
    setLocalTablePage(1);
    setLocalTablePageSize(configuredTablePageSize);
  }, [configuredTablePageSize, widget.i]);

  const dataFieldMap = useMemo(() => new Map((data?.fields ?? []).map((field) => [field.name, field])), [data?.fields]);
  const tableDictCodes = useMemo(() => {
    const cols =
      widget.type === 'table' && widget.options?.columns?.length ? widget.options.columns : (data?.fields ?? []);
    return Array.from(
      new Set(
        cols
          .map((col) => (col.format?.kind === 'dict' ? col.format.dictCode?.trim() : ''))
          .filter((code): code is string => !!code),
      ),
    );
  }, [data?.fields, widget]);
  const dictMaps = useReportWidgetDictMaps(tableDictCodes);

  const formatValueByField = useCallback(
    (field: Pick<ReportResultField, 'format'> | null | undefined, value: unknown) => {
      const dictCode = field?.format?.kind === 'dict' ? field.format.dictCode?.trim() : '';
      const dictMap = dictCode ? dictMaps[dictCode] : undefined;
      return formatReportFieldValue(field, value, dictMap);
    },
    [dictMaps],
  );

  const content = useMemo(() => {
    const baseOptions = widget.options ?? {};
    // 钻取生效时：分类字段替换为当前层级字段，原始行按已下钻路径过滤
    const drillLevel = fieldDrill ? Math.min(drillPath.length, drillFields.length - 1) : 0;
    const o = fieldDrill ? { ...baseOptions, categoryField: drillFields[drillLevel] } : baseOptions;
    let rawRows = data?.rows ?? [];
    if (fieldDrill && drillPath.length) {
      rawRows = rawRows.filter((r) => drillPath.every((p) => String(r[p.field] ?? '') === p.value));
    }
    // 维度点击：可继续下钻则下钻，否则回退到外部联动/钻取
    const canDrillDeeper = fieldDrill && drillPath.length < drillFields.length - 1;
    const handleCat = (value: string) => {
      if (canDrillDeeper) setDrillPath((prev) => [...prev, { field: drillFields[drillLevel], value }]);
      else onCategoryClick?.(value);
    };
    const interactive = fieldDrill || !!onCategoryClick;

    if (error) return <EmptyHint text={`加载失败：${error}`} />;
    if (showLoading) return <PageLoading inline />;

    // 文本组件：不依赖数据集
    if (widget.type === 'text') {
      const text = resolveTemplate(o.text, filterValues);
      return (
        <div style={{ whiteSpace: 'pre-wrap', fontSize: 14, color: 'var(--semi-color-text-0)', padding: 4 }}>
          {text || '（空文本）'}
        </div>
      );
    }

    if (widget.type === 'image') {
      const src = safeLinkUrl(resolveTemplate(o.src, filterValues));
      if (!src) return <EmptyHint text={o.src ? '图片地址仅支持 http(s) URL 或站内路径' : '请配置图片地址'} />;
      return (
        <img
          src={src}
          alt={widget.title}
          style={{ width: '100%', height: '100%', objectFit: o.fit ?? 'contain', display: 'block' }}
        />
      );
    }

    if (widget.type === 'iframe') {
      const src = safeHttpUrl(resolveTemplate(o.src, filterValues));
      if (!src) return <EmptyHint text={o.src ? '网页地址仅支持 http(s) URL' : '请配置网页地址'} />;
      return (
        <iframe
          src={src}
          title={widget.title}
          sandbox={iframeSandboxFor(src)}
          referrerPolicy="no-referrer"
          style={{ width: '100%', height: '100%', border: 0, display: 'block' }}
        />
      );
    }

    if (!widget.datasetId && !widget.metricId) return <EmptyHint text="请在右侧选择数据集或指标" />;

    // 指标卡
    if (widget.type === 'kpi') {
      const value = aggregateReportRows(rawRows, o.valueField, o.aggregate ?? 'sum');
      const compare = o.compareField ? aggregateReportRows(rawRows, o.compareField, o.aggregate ?? 'sum') : undefined;
      const delta = compare != null && compare !== 0 ? ((value - compare) / Math.abs(compare)) * 100 : undefined;
      const target = o.targetValue;
      const progress = target ? Math.min(100, (value / target) * 100) : undefined;
      const trend = o.trendField ? rawRows.map((r) => toNumber(r[o.trendField as string])) : [];
      return (
        <div className="report-kpi">
          <div>
            <span className="report-kpi__value">{fmtNumber(value, o.decimals, o.prefix)}</span>
            {o.unit ? <span className="report-kpi__unit">{o.unit}</span> : null}
          </div>
          {delta != null && (
            <div style={{ fontSize: 13, color: delta >= 0 ? 'var(--semi-color-success)' : 'var(--semi-color-danger)' }}>
              {delta >= 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(1)}%{' '}
              <span style={{ color: 'var(--semi-color-text-2)' }}>对比</span>
            </div>
          )}
          {progress != null && (
            <div style={{ marginTop: 2 }}>
              <Progress percent={progress} showInfo={false} size="small" strokeWidth={6} aria-label="目标完成进度" />
              <div style={{ fontSize: 11, color: 'var(--semi-color-text-2)', marginTop: 2 }}>
                目标 {fmtNumber(target ?? 0, o.decimals)}（{progress.toFixed(0)}%）
              </div>
            </div>
          )}
          {trend.length > 1 && <Sparkline values={trend} />}
        </div>
      );
    }

    if (widget.type === 'flipper') {
      const value = aggregateReportRows(rawRows, o.valueField, o.aggregate ?? 'sum');
      return <Flipper value={value} digits={o.flipDigits} decimals={o.decimals} prefix={o.prefix} unit={o.unit} />;
    }

    if (!rawRows.length && widget.type !== 'liquid') return <EmptyHint text="暂无数据" />;
    const rows = sortAndLimit(rawRows, o);

    if (widget.type === 'scrollList') {
      if (!o.categoryField || !o.valueFields?.[0]) return <EmptyHint text="请配置名称字段与数值字段" />;
      return (
        <ScrollList
          rows={rows}
          cat={o.categoryField}
          val={o.valueFields[0]}
          speed={o.scrollSpeed}
          showRank={o.showRank}
          onClick={interactive ? handleCat : undefined}
        />
      );
    }

    // 表格
    if (widget.type === 'table') {
      const cols: ReportField[] = o.columns?.length
        ? o.columns
        : data?.fields?.length
          ? data.fields.map((field) => ({ ...field }))
          : (data?.columns ?? []).map((c) => ({ name: c, label: c, type: 'string' as const }));
      const tableColumns = cols.map((c) => ({
        title: c.label || c.name,
        dataIndex: c.name,
        sorter: !!onWidgetQueryChange,
        sortOrder: onWidgetQueryChange ? reportTableColumnSortOrder(widgetQuery, c.name) : undefined,
        render: (val: unknown, record: Record<string, unknown>) => {
          if (record.__rk === '__summary' && c.name === cols[0]?.name) {
            return <span style={cellStyle(c.name, val, o.conditionalFormats)}>{val == null ? '' : String(val)}</span>;
          }
          const fieldMeta = c.format ? c : dataFieldMap.get(c.name);
          const text = fieldMeta ? formatValueByField(fieldMeta, val) : val == null ? '' : String(val);
          return <span style={cellStyle(c.name, val, o.conditionalFormats)}>{text}</span>;
        },
      }));
      const dataSource: Record<string, unknown>[] = rows.map((r, i) => ({ ...r, __rk: i }));
      if (o.showSummary && cols.length) {
        const totalRow: Record<string, unknown> = { __rk: '__summary', [cols[0].name]: '合计' };
        for (let i = 1; i < cols.length; i++) {
          const c = cols[i];
          const isNum = c.type === 'number' || rows.some((r) => typeof r[c.name] === 'number');
          if (isNum) totalRow[c.name] = aggregateReportRows(rows, c.name, 'sum');
        }
        dataSource.push(totalRow);
      }
      // 大数据量（未分页 >100 行）启用虚拟滚动，防整表渲染卡顿；虚拟化要求固定列宽 + scroll.y
      const paginated = !!o.pageSize && o.pageSize > 0;
      const useVirtual = !paginated && dataSource.length > 100;
      const activePage = widgetQuery?.page ?? localTablePage;
      const activePageSize = widgetQuery?.pageSize ?? localTablePageSize;
      const total = onWidgetQueryChange ? (data?.total ?? dataSource.length) : dataSource.length;
      return (
        <div style={{ height: '100%', overflow: useVirtual ? 'hidden' : 'auto' }}>
          <Table
            size="small"
            bordered={false}
            columns={withTableSortTips(useVirtual ? tableColumns.map((c) => ({ width: 140, ...c })) : tableColumns)}
            dataSource={dataSource}
            rowKey="__rk"
            pagination={
              paginated
                ? {
                    pageSize: activePageSize,
                    currentPage: activePage,
                    total,
                    showSizeChanger: true,
                    pageSizeOpts: TABLE_PAGE_SIZE_OPTIONS,
                    onPageChange: (page) => {
                      if (onWidgetQueryChange) {
                        onWidgetQueryChange(widget.i, { ...widgetQuery, page, pageSize: activePageSize });
                      } else {
                        setLocalTablePage(page);
                      }
                    },
                    onPageSizeChange: (pageSize) => {
                      if (onWidgetQueryChange) {
                        onWidgetQueryChange(widget.i, { ...widgetQuery, page: 1, pageSize });
                      } else {
                        setLocalTablePage(1);
                        setLocalTablePageSize(pageSize);
                      }
                    },
                  }
                : false
            }
            onChange={
              onWidgetQueryChange
                ? (change) => {
                    const next = reportTableSortQuery(change, widgetQuery, paginated ? activePageSize : undefined);
                    if (next) onWidgetQueryChange(widget.i, next);
                  }
                : undefined
            }
            {...(useVirtual
              ? { virtualized: { itemSize: 36 }, scroll: { y: Math.max(80, chartHeight - 36), x: cols.length * 140 } }
              : {})}
            onRow={
              interactive
                ? (record) => ({
                    onClick: () => handleCat(String((record as Record<string, unknown>)[cols[0]?.name] ?? '')),
                    style: { cursor: 'pointer' },
                  })
                : undefined
            }
          />
        </div>
      );
    }

    // 透视表
    if (widget.type === 'pivot') {
      return <PivotView rows={rows} o={o} />;
    }

    if (width === 0 || height === 0) return <div style={{ height: '100%' }} />;

    if (widget.type === 'liquid') {
      if (!o.valueField) return <EmptyHint text="请配置取值字段" />;
      const value = aggregateReportRows(rawRows, o.valueField, o.aggregate ?? 'sum');
      const max = o.max && o.max > 0 ? o.max : 100;
      const percent = Math.max(0, Math.min(1, value / max));
      const spec = {
        type: 'liquid',
        data: [{ id: 'd', values: [{ value: percent }] }],
        valueField: 'value',
        maskShape: 'circle',
        indicatorSmartInvert: true,
        outlinePadding: 4,
        liquidOutline: { style: { stroke: palette.primary, lineWidth: 2 } },
        liquidBackground: { style: { fill: palette.fill1 } },
        liquid: { style: { fill: palette.primary, fillOpacity: 0.78 } },
        tooltip: { visible: false },
      };
      return (
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>
          <LiquidChart spec={spec as ISpec} options={chartOptions} height={chartHeight} />
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            <span style={{ color: 'var(--semi-color-text-0)', fontSize: 22, fontWeight: 700 }}>
              {fmtNumber(value, o.decimals)}
              {o.unit ?? ''}
            </span>
            <span style={{ color: 'var(--semi-color-text-2)', fontSize: 12 }}>{Math.round(percent * 100)}%</span>
          </div>
        </div>
      );
    }

    // 仪表盘：半环进度 + 中心指标，随容器尺寸自适应
    if (widget.type === 'gauge') {
      const value = aggregateReportRows(rawRows, o.valueField, o.aggregate ?? 'sum');
      const spec = makeGaugeSpec({
        value,
        palette,
        min: o.min,
        max: o.max,
        indicator: {
          title: `${fmtNumber(value, o.decimals)}${o.unit ?? ''}`,
          subtitle: `${fmtNumber(o.min ?? 0, 0)} ~ ${fmtNumber(o.max ?? 100, 0)}`,
        },
        valueFormatter: (v) => `${fmtNumber(v, o.decimals)}${o.unit ?? ''}`,
      });
      return <CircularProgressChart spec={spec as ISpec} options={chartOptions} height={chartHeight} />;
    }

    const onChartClick = interactive
      ? (p: unknown) => {
          const datum = (p as { datum?: Record<string, unknown> })?.datum;
          const v = datum?.[o.categoryField as string];
          if (v != null) handleCat(String(v));
        }
      : undefined;

    // 漏斗图
    if (widget.type === 'funnel') {
      if (!o.categoryField || !o.valueFields?.[0]) return <EmptyHint text="请配置分类字段与指标字段" />;
      const valueField = o.valueFields[0];
      const funnelData = rows.map((r) => ({
        [o.categoryField as string]: String(r[o.categoryField as string] ?? ''),
        [valueField]: toNumber(r[valueField]),
      }));
      const spec = applyChartTooltipFormatter(
        makeFunnelSpec({
          data: funnelData,
          categoryField: o.categoryField,
          valueField,
          palette,
          valueFormatter: (v) => fmtNumber(v, o.decimals, o.prefix, o.unit),
        }) as Record<string, unknown>,
        dataFieldMap,
        formatValueByField,
        o.categoryField,
        [valueField],
      );
      return <FunnelChart {...spec} options={chartOptions} height={chartHeight} onClick={onChartClick} />;
    }

    // 雷达图
    if (widget.type === 'radar') {
      if (!o.categoryField || !o.valueFields?.[0]) return <EmptyHint text="请配置分类字段与指标字段" />;
      if (rows.length < 3) return <EmptyHint text="雷达图需要至少 3 个维度" />;
      const valueField = o.valueFields[0];
      const radarData = rows.map((r) => ({
        [o.categoryField as string]: String(r[o.categoryField as string] ?? ''),
        [valueField]: toNumber(r[valueField]),
      }));
      const spec = applyChartTooltipFormatter(
        makeRadarSpec({
          data: radarData,
          categoryField: o.categoryField,
          valueField,
          palette,
          valueFormatter: (v) => fmtNumber(v, o.decimals, o.prefix, o.unit),
        }) as Record<string, unknown>,
        dataFieldMap,
        formatValueByField,
        o.categoryField,
        [valueField],
      );
      return <RadarChart {...spec} options={chartOptions} height={chartHeight} onClick={onChartClick} />;
    }

    // 饼图
    if (widget.type === 'pie') {
      const valueField = o.valueFields?.[0];
      if (!o.categoryField || !valueField) return <EmptyHint text="请配置分类字段与指标字段" />;
      const pieData = rows.map((r) => ({
        [o.categoryField as string]: String(r[o.categoryField as string] ?? ''),
        [valueField]: toNumber(r[valueField]),
      }));
      const spec = applyChartTooltipFormatter(
        makePieSpec({ data: pieData, categoryField: o.categoryField, valueField, palette }) as Record<string, unknown>,
        dataFieldMap,
        formatValueByField,
        o.categoryField,
        [valueField],
      );
      return <PieChart {...spec} options={chartOptions} height={chartHeight} onClick={onChartClick} />;
    }

    // 散点
    if (widget.type === 'scatter') {
      const xf = o.categoryField;
      const yf = o.valueFields?.[0];
      if (!xf || !yf) return <EmptyHint text="请配置 X / Y 字段" />;
      const sData = rows.map((r) => ({ [xf]: toNumber(r[xf]), [yf]: toNumber(r[yf]) }));
      const spec = applyChartTooltipFormatter(
        makeScatterSpec({ data: sData, xField: xf, yField: yf, palette }) as Record<string, unknown>,
        dataFieldMap,
        formatValueByField,
        xf,
        [yf],
      );
      return <ScatterChart {...spec} options={chartOptions} height={chartHeight} />;
    }

    // treemap
    if (widget.type === 'treemap') {
      const valueField = o.valueFields?.[0];
      if (!o.categoryField || !valueField) return <EmptyHint text="请配置分类字段与指标字段" />;
      const nodes = rows.map((r) => ({
        name: String(r[o.categoryField as string] ?? ''),
        value: toNumber(r[valueField]),
      }));
      const spec = makeTreemapSpec({ data: nodes, palette, categoryField: 'name', valueField: 'value' });
      return <TreemapChart {...spec} options={chartOptions} height={chartHeight} />;
    }

    // 桑基图
    if (widget.type === 'sankey') {
      const valueField = o.valueFields?.[0];
      if (!o.sourceField || !o.targetField || !valueField) return <EmptyHint text="请配置源字段、目标字段与值字段" />;
      const links = rows
        .map((r) => ({
          source: String(r[o.sourceField as string] ?? ''),
          target: String(r[o.targetField as string] ?? ''),
          value: toNumber(r[valueField]),
        }))
        .filter((link) => link.source && link.target);
      if (!links.length) return <EmptyHint text="暂无可用桑基数据" />;
      const spec = {
        data: [{ id: 'd', values: links }],
        categoryField: 'name',
        valueField: 'value',
        sourceField: 'source',
        targetField: 'target',
        nodeAlign: 'left' as const,
        color: palette.dataColors,
        label: { visible: true, style: { fill: palette.text1 } },
        tooltip: { visible: true },
      };
      return <SankeyChart {...spec} options={chartOptions} height={chartHeight} />;
    }

    // 词云
    if (widget.type === 'wordCloud') {
      const wordField = o.wordField || o.categoryField;
      const valueField = o.valueFields?.[0];
      if (!wordField || !valueField) return <EmptyHint text="请配置词语字段与权重字段" />;
      const values = rows
        .map((r) => ({ name: String(r[wordField] ?? ''), value: toNumber(r[valueField]) }))
        .filter((item) => item.name);
      if (!values.length) return <EmptyHint text="暂无可用词云数据" />;
      const spec = {
        data: [{ id: 'd', values }],
        nameField: 'name',
        valueField: 'value',
        colorList: palette.dataColors,
        fontSizeRange: [12, 42] as [number, number],
        random: false,
        wordCloudConfig: { zoomToFit: { enlarge: true } },
        tooltip: { visible: true },
      };
      return <WordCloudChart {...spec} options={chartOptions} height={chartHeight} />;
    }

    // 热力图
    if (widget.type === 'heatmap') {
      const valueField = o.valueFields?.[0];
      if (!o.categoryField || !o.yField || !valueField) return <EmptyHint text="请配置 X 字段、Y 字段与值字段" />;
      const heatmapData = rows.map((r) => ({
        [o.categoryField as string]: String(r[o.categoryField as string] ?? ''),
        [o.yField as string]: String(r[o.yField as string] ?? ''),
        [valueField]: toNumber(r[valueField]),
      }));
      const max = Math.max(...heatmapData.map((r) => toNumber(r[valueField])), 0) || 1;
      const spec = {
        data: [{ id: 'd', values: heatmapData }],
        xField: o.categoryField,
        yField: o.yField,
        valueField,
        color: {
          type: 'linear' as const,
          field: valueField,
          domain: [0, max],
          range: [palette.fill1, palette.dataColors[0] ?? palette.primary],
          clamp: true,
        },
        cell: { style: { stroke: palette.border, lineWidth: 1 } },
        axes: [
          { orient: 'bottom' as const, type: 'band' as const },
          { orient: 'left' as const, type: 'band' as const },
        ],
        tooltip: { visible: true },
      };
      return <HeatmapChart {...spec} options={chartOptions} height={chartHeight} />;
    }

    // 地图
    if (widget.type === 'map') {
      const valueField = o.valueFields?.[0];
      if (!o.mapGeojsonUrl) return <EmptyHint text="请配置地图 geojson URL" />;
      if (!o.areaField || !valueField) return <EmptyHint text="请配置区域字段与数值字段" />;
      return (
        <MapChart
          geojsonUrl={o.mapGeojsonUrl}
          mapName={o.mapName}
          areaField={o.areaField}
          valueField={valueField}
          rows={rows}
          height={chartHeight}
          palette={palette}
        />
      );
    }

    // 双轴组合
    if (widget.type === 'dualAxis') {
      const barF = o.valueFields?.[0];
      const lineF = o.secondaryFields?.[0];
      if (!o.categoryField || !barF || !lineF) return <EmptyHint text="请配置分类、左轴(柱)、右轴(线)字段" />;
      const cData = rows.map((r) => ({
        [o.categoryField as string]: String(r[o.categoryField as string] ?? ''),
        [barF]: toNumber(r[barF]),
        [lineF]: toNumber(r[lineF]),
      }));
      const spec = applyChartTooltipFormatter(
        makeMixedBarLineSpec({
          data: cData,
          xField: o.categoryField,
          palette,
          bar: { field: barF, name: barF },
          line: { field: lineF, name: lineF },
        }) as Record<string, unknown>,
        dataFieldMap,
        formatValueByField,
        o.categoryField,
        [barF, lineF],
      );
      return <CommonChart {...spec} options={chartOptions} height={chartHeight} />;
    }

    // 柱 / 线 / 面积（含堆叠、百分比、水平）
    const valueFields = o.valueFields?.length ? o.valueFields : [];
    if (!o.categoryField || valueFields.length === 0) return <EmptyHint text="请配置分类字段与指标字段" />;
    let chartData = rows.map((r) => {
      const row: Record<string, unknown> = { [o.categoryField as string]: String(r[o.categoryField as string] ?? '') };
      for (const f of valueFields) row[f] = toNumber(r[f]);
      return row;
    });
    if (o.percent && valueFields.length > 0) {
      chartData = chartData.map((r) => {
        const total = valueFields.reduce((s, f) => s + toNumber(r[f]), 0) || 1;
        const nr: Record<string, unknown> = { ...r };
        for (const f of valueFields) nr[f] = Number(((toNumber(r[f]) / total) * 100).toFixed(2));
        return nr;
      });
    }
    const series = valueFields.map((f) => ({ field: f, name: f }));
    if (widget.type === 'bar') {
      const spec = applyChartTooltipFormatter(
        makeBarSpec({
          data: chartData,
          xField: o.categoryField,
          series,
          palette,
          stack: o.stack || o.percent,
          horizontal: o.horizontal,
          showLabel: o.showLabel,
        }) as Record<string, unknown>,
        dataFieldMap,
        formatValueByField,
        o.categoryField,
        valueFields,
      );
      return <BarChart {...spec} options={chartOptions} height={chartHeight} onClick={onChartClick} />;
    }
    if (widget.type === 'area') {
      const spec = applyChartTooltipFormatter(
        makeAreaSpec({
          data: chartData,
          xField: o.categoryField,
          series,
          palette,
          stack: o.stack || o.percent,
          smooth: o.smooth,
        }) as Record<string, unknown>,
        dataFieldMap,
        formatValueByField,
        o.categoryField,
        valueFields,
      );
      return <AreaChart {...spec} options={chartOptions} height={chartHeight} onClick={onChartClick} />;
    }
    const spec = applyChartTooltipFormatter(
      makeLineSpec({
        data: chartData,
        xField: o.categoryField,
        series,
        palette,
        smooth: o.smooth,
        point: true,
      }) as Record<string, unknown>,
      dataFieldMap,
      formatValueByField,
      o.categoryField,
      valueFields,
    );
    return <LineChart {...spec} options={chartOptions} height={chartHeight} onClick={onChartClick} />;
  }, [
    widget,
    data,
    showLoading,
    error,
    palette,
    width,
    height,
    chartHeight,
    filterValues,
    onCategoryClick,
    drillPath,
    fieldDrill,
    drillFields,
    dataFieldMap,
    formatValueByField,
    onWidgetQueryChange,
    widgetQuery,
    localTablePage,
    localTablePageSize,
  ]);

  return (
    <div ref={ref} style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {showCrumb && (
        <DrillBreadcrumb path={drillPath} onJump={(level) => setDrillPath((prev) => prev.slice(0, level))} />
      )}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>{content}</div>
    </div>
  );
});

export default WidgetRenderer;
