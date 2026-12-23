import type { ChartPalette } from '../palette';
import {
  axisNumber,
  axisText,
  compactCount,
  datumNumber,
  datumText,
  makeCommonTooltip,
  type ChartDatum,
} from '../helpers';

export interface AxisFormatters {
  /** x 轴标签格式化（band 轴） */
  readonly xLabel?: (value: string) => string;
  /** y 轴标签格式化（linear 轴） */
  readonly yLabel?: (value: number) => string;
}

export interface TooltipConfig {
  /** tooltip 头部（维度标题），默认显示 x 值 */
  readonly title?: (x: string) => string;
  /** tooltip 数值格式化，默认 compactCount；第三参为完整数据项，便于读取其它字段 */
  readonly value?: (value: number, seriesName: string, datum: ChartDatum) => string;
}

export function bandAxis(orient: 'bottom' | 'left', palette: ChartPalette, format?: (v: string) => string) {
  return {
    orient,
    type: 'band' as const,
    tick: { visible: false },
    domainLine: { visible: false },
    grid: { visible: false },
    label: {
      style: { fill: palette.text2, fontSize: 11 },
      autoLimit: true,
      ...(format ? { formatMethod: (value: string | string[]) => format(axisText(value)) } : {}),
    },
  };
}

export function linearAxis(orient: 'bottom' | 'left' | 'right', palette: ChartPalette, format?: (v: number) => string) {
  return {
    orient,
    type: 'linear' as const,
    tick: { visible: false },
    domainLine: { visible: false },
    grid: { visible: true, style: { stroke: palette.grid, lineDash: [3, 4], lineWidth: 1 } },
    label: {
      style: { fill: palette.text2, fontSize: 12 },
      formatMethod: (value: string | string[]) =>
        format ? format(axisNumber(value)) : compactCount(axisNumber(value)),
    },
  };
}

export function firstDatum(datum?: ChartDatum | ChartDatum[]): ChartDatum {
  return Array.isArray(datum) ? datum[0] : datum;
}

export function legendSpec(palette: ChartPalette) {
  return {
    visible: true,
    orient: 'bottom' as const,
    position: 'middle' as const,
    item: { label: { style: { fill: palette.text1, fontSize: 12 } } },
  };
}

export interface CartesianTooltipOptions {
  readonly palette: ChartPalette;
  readonly multi: boolean;
  readonly xField: string;
  readonly singleName: string;
  /** 单系列时的取值字段 */
  readonly singleField: string;
  readonly valueFmt: (value: number, seriesName: string, datum: ChartDatum) => string;
  readonly titleFmt?: (x: string) => string;
}

/** 饼图 / 漏斗 / 词云等「类目 → 单值」图共用的 tooltip spec：标题取类目字段，内容一行数值 */
export function categoryTooltipSpec(o: {
  readonly palette: ChartPalette;
  readonly categoryField: string;
  readonly valueField: string;
  readonly valueFmt: (value: number) => string;
  readonly tooltipKey?: string;
}) {
  return {
    ...makeCommonTooltip(o.palette),
    mark: {
      title: { value: (datum?: ChartDatum) => datumText(datum, o.categoryField) },
      content: [
        { key: o.tooltipKey ?? '数值', value: (datum?: ChartDatum) => o.valueFmt(datumNumber(datum, o.valueField)) },
      ],
    },
  };
}
/** 折线/面积/柱状图共用的 tooltip spec（多系列 dimension + 单系列 mark） */
export function cartesianTooltipSpec({
  palette,
  multi,
  xField,
  singleName,
  singleField,
  valueFmt,
  titleFmt,
}: CartesianTooltipOptions) {
  return {
    ...makeCommonTooltip(palette),
    ...(multi
      ? {
          dimension: {
            title: {
              value: (datum?: ChartDatum | ChartDatum[]) => {
                const xValue = datumText(firstDatum(datum), '__x');
                return titleFmt ? titleFmt(xValue) : xValue;
              },
            },
          },
          mark: {
            content: [
              {
                key: (datum?: ChartDatum) => datumText(datum, '__type'),
                value: (datum?: ChartDatum) =>
                  valueFmt(datumNumber(datum, '__value'), datumText(datum, '__type'), datum),
              },
            ],
          },
        }
      : {
          mark: {
            title: {
              value: (datum?: ChartDatum) => (titleFmt ? titleFmt(datumText(datum, xField)) : datumText(datum, xField)),
            },
            content: [
              {
                key: singleName,
                value: (datum?: ChartDatum) => valueFmt(datumNumber(datum, singleField), singleName, datum),
              },
            ],
          },
        }),
  };
}
