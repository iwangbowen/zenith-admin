import type {
  IAreaChartSpec,
  IBarChartSpec,
  ICommonChartSpec,
  ILineChartSpec,
  IScatterChartSpec,
} from '@visactor/react-vchart';
import type { ChartPalette } from '../palette';
import {
  compactCount,
  datumNumber,
  datumText,
  makeCommonCartesianSpec,
  makeCommonTooltip,
  seriesColors,
  wideToLong,
  type ChartDatum,
  type SeriesField,
} from '../helpers';
import {
  type AxisFormatters,
  type TooltipConfig,
  bandAxis,
  linearAxis,
  firstDatum,
  legendSpec,
  cartesianTooltipSpec,
} from './shared';

// ────────────────────────── 折线图 / 面积图 ──────────────────────────

export interface LineAreaOptions {
  /** 宽表数据（每行含 xField 与各系列字段） */
  readonly data: readonly unknown[];
  readonly xField: string;
  readonly series: readonly SeriesField[];
  readonly palette: ChartPalette;
  /** 是否堆叠（多系列） */
  readonly stack?: boolean;
  /** 平滑曲线，默认 true */
  readonly smooth?: boolean;
  /** 是否显示数据点，默认 false */
  readonly point?: boolean;
  readonly pointSize?: number;
  /** 是否显示图例，默认在多系列时显示 */
  readonly legend?: boolean;
  /** 面积填充透明度（仅面积图） */
  readonly fillOpacity?: number | ((datum: ChartDatum) => number);
  readonly axis?: AxisFormatters;
  readonly tooltip?: TooltipConfig;
}

function buildCartesianSeries(o: LineAreaOptions, area: boolean) {
  const { palette, series, xField, data } = o;
  const multi = series.length > 1;
  const smooth = o.smooth ?? true;
  const curveType = smooth ? ('monotone' as const) : ('linear' as const);
  const showLegend = o.legend ?? multi;
  const colors = seriesColors(series, palette);
  const first = series[0];
  const singleField = first?.field ?? '__value';
  const singleName = first?.name ?? '';

  const xField2 = multi ? '__x' : xField;
  const yField = multi ? '__value' : singleField;
  const values = multi
    ? wideToLong(data as readonly Record<string, unknown>[], xField, series)
    : [...(data as readonly Record<string, unknown>[])];

  const valueFmt = o.tooltip?.value ?? ((v: number) => compactCount(v));
  const titleFmt = o.tooltip?.title;

  const spec = {
    ...makeCommonCartesianSpec(palette),
    data: [{ id: 'series', values }],
    xField: xField2,
    yField,
    color: colors,
    ...(multi ? { seriesField: '__type', stack: o.stack ?? false } : {}),
    line: { style: { lineWidth: 2, curveType } },
    point: { visible: o.point ?? false, style: { size: o.pointSize ?? 5 } },
    axes: [bandAxis('bottom', palette, o.axis?.xLabel), linearAxis('left', palette, o.axis?.yLabel)],
    ...(showLegend ? { legends: legendSpec(palette) } : {}),
    tooltip: cartesianTooltipSpec({ palette, multi, xField, singleName, singleField, valueFmt, titleFmt }),
  };

  if (area) {
    return {
      ...spec,
      area: { style: { fillOpacity: o.fillOpacity ?? 0.2, curveType } },
    };
  }
  return spec;
}

export function makeLineSpec(o: LineAreaOptions): Partial<ILineChartSpec> {
  return buildCartesianSeries(o, false) as Partial<ILineChartSpec>;
}

export function makeAreaSpec(o: LineAreaOptions): Partial<IAreaChartSpec> {
  return buildCartesianSeries(o, true) as Partial<IAreaChartSpec>;
}

// ────────────────────────── 柱状图 / 条形图 ──────────────────────────

export interface BarOptions {
  readonly data: readonly unknown[];
  readonly xField: string;
  readonly series: readonly SeriesField[];
  readonly palette: ChartPalette;
  /** 水平条形图（分类在 y 轴） */
  readonly horizontal?: boolean;
  readonly stack?: boolean;
  /** 单系列时按数据项着色（返回颜色） */
  readonly colorByDatum?: (datum: ChartDatum) => string;
  readonly barMaxWidth?: number;
  /** 柱最小高度，适合水平 Top 榜避免极小值不可见 */
  readonly barMinHeight?: number;
  /** 圆角，默认按方向自动 */
  readonly cornerRadius?: number;
  /** 是否在柱末端显示数值标签 */
  readonly showLabel?: boolean;
  /** 数值标签颜色，默认使用次级文本色 */
  readonly labelColor?: string;
  /** 分类轴（band）标签宽度（水平条形图左侧留白） */
  readonly categoryAxisWidth?: number;
  /** 是否显示图例，默认多系列显示 */
  readonly legend?: boolean;
  readonly axis?: AxisFormatters;
  readonly tooltip?: TooltipConfig;
}

export function makeBarSpec(o: BarOptions): Partial<IBarChartSpec> {
  const { palette, series, xField, data, horizontal } = o;
  const multi = series.length > 1;
  const showLegend = o.legend ?? multi;
  const colors = seriesColors(series, palette);

  const catField = multi ? '__x' : xField;
  const valField = multi ? '__value' : (series[0]?.field ?? '__value');
  const singleName = series[0]?.name ?? '';
  const values = multi
    ? wideToLong(data as readonly Record<string, unknown>[], xField, series)
    : [...(data as readonly Record<string, unknown>[])];

  const valueFmt = o.tooltip?.value ?? ((v: number) => compactCount(v));
  const titleFmt = o.tooltip?.title;

  const radius = o.cornerRadius ?? 4;
  const corner: [number, number, number, number] = horizontal ? [0, radius, radius, 0] : [radius, radius, 0, 0];

  const categoryAxis = bandAxis(horizontal ? 'left' : 'bottom', palette, o.axis?.xLabel);
  const valueAxis = linearAxis(horizontal ? 'bottom' : 'left', palette, o.axis?.yLabel);
  if (horizontal && o.categoryAxisWidth) {
    (categoryAxis as { width?: number }).width = o.categoryAxisWidth;
  }

  const barStyle: Record<string, unknown> = { cornerRadius: corner, fillOpacity: 0.92 };
  if (!multi && o.colorByDatum) {
    barStyle.fill = (datum: ChartDatum) => o.colorByDatum!(datum);
  }

  return {
    ...makeCommonCartesianSpec(palette),
    data: [{ id: 'bar', values }],
    ...(horizontal ? { direction: 'horizontal' as const } : {}),
    xField: horizontal ? valField : catField,
    yField: horizontal ? catField : valField,
    color: colors,
    ...(multi ? { seriesField: '__type', stack: o.stack ?? false } : {}),
    barMaxWidth: o.barMaxWidth ?? (horizontal ? 16 : 22),
    ...(o.barMinHeight == null ? {} : { barMinHeight: o.barMinHeight }),
    bar: { style: barStyle },
    ...(o.showLabel
      ? {
          label: {
            visible: true,
            position: horizontal ? ('right' as const) : ('top' as const),
            formatMethod: (_text: unknown, datum: ChartDatum) => compactCount(datumNumber(datum, valField)),
            style: { fill: o.labelColor ?? palette.text2, fontSize: 11 },
          },
        }
      : {}),
    axes: [categoryAxis, valueAxis],
    ...(showLegend ? { legends: legendSpec(palette) } : {}),
    tooltip: cartesianTooltipSpec({ palette, multi, xField, singleName, singleField: valField, valueFmt, titleFmt }),
  };
}

// ────────────────────────── 组合图：柱 + 线 + 双 Y 轴 ──────────────────────────

interface MixedSeriesOptions {
  readonly id?: string;
  readonly field: string;
  readonly name: string;
  readonly color?: string;
  /** 该系列在 tooltip 中的数值格式，缺省回退到 `tooltip.barValue` / `tooltip.lineValue` */
  readonly format?: (value: number, datum: ChartDatum) => string;
}

interface MixedBarOptions extends MixedSeriesOptions {
  readonly fillOpacity?: number;
  readonly cornerRadius?: [number, number, number, number];
}

interface MixedLineOptions extends MixedSeriesOptions {
  readonly smooth?: boolean;
  readonly lineWidth?: number;
  readonly pointSize?: number;
  readonly showPoint?: boolean;
}

interface MixedBarLineTooltip {
  readonly titleField?: string;
  readonly title?: (value: string, datum: ChartDatum) => string;
  readonly barValue?: (value: number, datum: ChartDatum) => string;
  readonly lineValue?: (value: number, datum: ChartDatum) => string;
}

interface MixedBarLineAxis {
  readonly xLabel?: (value: string) => string;
  readonly leftLabel?: (value: number) => string;
  readonly rightLabel?: (value: number) => string;
}

export interface MixedBarLineOptions {
  readonly data: readonly unknown[];
  readonly xField: string;
  readonly palette: ChartPalette;
  readonly dataId?: string;
  readonly bar: MixedBarOptions;
  /** 与 `bar` 堆叠在同一根柱上的额外柱系列（共用左轴） */
  readonly stackedBars?: readonly MixedBarOptions[];
  readonly line: MixedLineOptions;
  /** 额外的折线系列（共用右轴） */
  readonly extraLines?: readonly MixedLineOptions[];
  readonly legend?: boolean;
  readonly axis?: MixedBarLineAxis;
  readonly tooltip?: MixedBarLineTooltip;
}

export function makeMixedBarLineSpec(o: MixedBarLineOptions): Partial<ICommonChartSpec> {
  const { palette } = o;
  const bars = [o.bar, ...(o.stackedBars ?? [])];
  const lines = [o.line, ...(o.extraLines ?? [])];
  const stacked = bars.length > 1;
  const idOf = (s: MixedSeriesOptions) => s.id ?? s.field;
  const barColorOf = (s: MixedBarOptions, i: number) => s.color ?? palette.dataColors[i] ?? palette.primary;
  const lineColorOf = (s: MixedLineOptions, i: number) => s.color ?? palette.dataColors[2 + i] ?? palette.active;
  const titleField = o.tooltip?.titleField ?? o.xField;
  const barValueFmt = o.tooltip?.barValue ?? ((value: number) => compactCount(value));
  const lineValueFmt = o.tooltip?.lineValue ?? ((value: number) => compactCount(value));
  const wideData = [...(o.data as readonly Record<string, unknown>[])];
  const dataId = o.dataId ?? 'mixed';
  const stackedBarId = `${idOf(o.bar)}-stack`;

  const leftAxis = {
    ...linearAxis('left', palette, o.axis?.leftLabel),
    seriesId: stacked ? [stackedBarId] : [idOf(o.bar)],
  };
  const rightAxis = {
    ...linearAxis('right', palette, o.axis?.rightLabel),
    seriesId: lines.map(idOf),
    grid: { visible: false },
  };

  // 堆叠：与 makeBarSpec 同一套做法——长表 + seriesField，由单个柱系列承载全部堆叠段，
  // 而不是多个柱系列各自 stack（common 图表下多系列 stack 不会参与轴域计算，柱高为 0）
  const barSeries = stacked
    ? [
        {
          type: 'bar' as const,
          id: stackedBarId,
          dataId: `${dataId}-bars`,
          xField: '__x',
          yField: '__value',
          seriesField: '__type',
          stack: true,
          bar: {
            style: {
              fill: (datum: ChartDatum) => {
                const index = bars.findIndex((b) => b.name === datumText(datum, '__type'));
                return barColorOf(bars[Math.max(index, 0)], Math.max(index, 0));
              },
              fillOpacity: o.bar.fillOpacity ?? 0.92,
            },
          },
        },
      ]
    : [
        {
          type: 'bar' as const,
          id: idOf(o.bar),
          dataId,
          xField: o.xField,
          yField: o.bar.field,
          name: o.bar.name,
          bar: {
            style: {
              fill: barColorOf(o.bar, 0),
              cornerRadius: o.bar.cornerRadius ?? [4, 4, 0, 0],
              fillOpacity: o.bar.fillOpacity ?? 0.92,
            },
          },
        },
      ];

  return {
    ...makeCommonCartesianSpec(palette),
    data: [
      { id: dataId, values: wideData },
      ...(stacked
        ? [
            {
              id: `${dataId}-bars`,
              values: wideToLong(
                wideData,
                o.xField,
                bars.map((b) => ({ field: b.field, name: b.name })),
              ),
            },
          ]
        : []),
    ],
    series: [
      ...barSeries,
      ...lines.map((line, i) => {
        const color = lineColorOf(line, i);
        return {
          type: 'line' as const,
          id: idOf(line),
          dataId,
          xField: o.xField,
          yField: line.field,
          name: line.name,
          line: {
            style: {
              stroke: color,
              lineWidth: line.lineWidth ?? 2,
              curveType: (line.smooth ?? true) ? ('monotone' as const) : ('linear' as const),
            },
          },
          point: {
            visible: line.showPoint ?? true,
            style: { fill: color, size: line.pointSize ?? 5 },
          },
        };
      }),
    ],
    axes: [bandAxis('bottom', palette, o.axis?.xLabel), leftAxis, rightAxis],
    ...(o.legend === false ? {} : { legends: legendSpec(palette) }),
    tooltip: {
      ...makeCommonTooltip(palette),
      dimension: {
        title: {
          value: (datum?: ChartDatum | ChartDatum[]) => {
            const item = firstDatum(datum);
            const titleValue = datumText(item, titleField);
            return o.tooltip?.title ? o.tooltip.title(titleValue, item) : titleValue;
          },
        },
        content: [
          ...bars.map((bar) => ({
            key: bar.name,
            value: (datum?: ChartDatum | ChartDatum[]) => {
              const item = firstDatum(datum);
              return (bar.format ?? barValueFmt)(datumNumber(item, bar.field), item);
            },
          })),
          ...lines.map((line) => ({
            key: line.name,
            value: (datum?: ChartDatum | ChartDatum[]) => {
              const item = firstDatum(datum);
              return (line.format ?? lineValueFmt)(datumNumber(item, line.field), item);
            },
          })),
        ],
      },
    },
  } as Partial<ICommonChartSpec>;
}

// ────────────────────────── 散点图 / 热区散点 ──────────────────────────

interface ScatterAxisOptions {
  readonly min?: number;
  readonly max?: number;
  readonly inverse?: boolean;
  readonly label?: (value: number) => string;
}

interface ScatterTooltipItem {
  readonly key: string;
  readonly value: (datum: ChartDatum) => string;
}

interface ScatterTooltipOptions {
  readonly title?: (datum: ChartDatum) => string;
  readonly items?: readonly ScatterTooltipItem[];
}

interface ScatterPointOptions {
  readonly size?: number | ((datum: ChartDatum) => number);
  readonly fill?: string | ((datum: ChartDatum) => string);
  readonly fillOpacity?: number;
  readonly stroke?: string | ((datum: ChartDatum) => string);
  readonly lineWidth?: number | ((datum: ChartDatum) => number);
}

export interface ScatterOptions {
  readonly data: readonly unknown[];
  readonly xField: string;
  readonly yField: string;
  readonly palette: ChartPalette;
  readonly dataId?: string;
  readonly padding?: {
    readonly top?: number;
    readonly right?: number;
    readonly bottom?: number;
    readonly left?: number;
  };
  readonly xAxis?: ScatterAxisOptions;
  readonly yAxis?: ScatterAxisOptions;
  readonly point?: ScatterPointOptions;
  readonly tooltip?: ScatterTooltipOptions;
}

function scatterLinearAxis(orient: 'bottom' | 'left', palette: ChartPalette, options?: ScatterAxisOptions) {
  return {
    ...linearAxis(orient, palette, options?.label),
    ...(options?.min == null ? {} : { min: options.min }),
    ...(options?.max == null ? {} : { max: options.max }),
    ...(options?.inverse == null ? {} : { inverse: options.inverse }),
  };
}

export function makeScatterSpec(o: ScatterOptions): Partial<IScatterChartSpec> {
  const point = o.point ?? {};

  return {
    ...makeCommonCartesianSpec(o.palette),
    ...(o.padding ? { padding: o.padding } : {}),
    data: [{ id: o.dataId ?? 'scatter', values: [...(o.data as readonly Record<string, unknown>[])] }],
    xField: o.xField,
    yField: o.yField,
    point: {
      style: {
        ...(point.size == null ? {} : { size: point.size }),
        ...(point.fill == null ? {} : { fill: point.fill }),
        ...(point.fillOpacity == null ? {} : { fillOpacity: point.fillOpacity }),
        ...(point.stroke == null ? {} : { stroke: point.stroke }),
        ...(point.lineWidth == null ? {} : { lineWidth: point.lineWidth }),
      },
    },
    axes: [scatterLinearAxis('bottom', o.palette, o.xAxis), scatterLinearAxis('left', o.palette, o.yAxis)],
    tooltip: {
      ...makeCommonTooltip(o.palette),
      mark: {
        ...(o.tooltip?.title ? { title: { value: (datum?: ChartDatum) => o.tooltip!.title!(datum) } } : {}),
        ...(o.tooltip?.items
          ? {
              content: o.tooltip.items.map((item) => ({
                key: item.key,
                value: (datum?: ChartDatum) => item.value(datum),
              })),
            }
          : {}),
      },
    },
  };
}
