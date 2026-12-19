/**
 * 统一图表模块：基于 @visactor/react-vchart + Semi 主题。
 *
 * 页面统一从这里导入图表组件与工具：
 *   import { AreaChart, makeAreaSpec, useChartPalette, chartOptions } from '@/components/charts';
 *
 * 主题（亮/暗、主题色）在本模块首次加载时通过 initVChartSemiTheme 接入（见下方副作用），
 * 配色通过 useChartPalette() 读取 Semi CSS 变量，随主题切换自动刷新。
 *
 * ⚠ 只用统计卡而不画图的页面，从 '@/components/charts/StatCard' 直接导入 StatCard / StatGrid：
 * 本桶文件带主题注册副作用，无论页面实际用到哪几个导出，import 它就会把 ~2MB 的 vchart 静态拖进该页面 chunk
 * （charts-barrel-imports.test.ts 守住）。EmptyChart / ChartCard 同理可按文件路径直接导入。
 */
// 主题初始化与图表组件同目录：放在 lib/ 会被「应用公共层」分包捕获，把 ~2MB 的 vchart 静态拖进后台布局
import { setupVChartSemiTheme } from './vchart-theme';

// 主题注册副作用：本模块只存在于懒加载页面 chunk 中，模块求值先于任何图表组件渲染，
// 既保证 VChart 实例创建前主题已就绪，又让 ~2MB 的 vchart 依赖不进入首屏。
setupVChartSemiTheme();

// VChart 图表组件
export {
  AreaChart,
  BarChart,
  CircularProgressChart,
  FunnelChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  TreemapChart,
  CommonChart,
  VChart,
} from '@visactor/react-vchart';

// VChart spec 类型
export type {
  IAreaChartSpec,
  IBarChartSpec,
  ICircularProgressChartSpec,
  IFunnelChartSpec,
  IHeatmapChartSpec,
  ILineChartSpec,
  IPieChartSpec,
  IRadarChartSpec,
  ISankeyChartSpec,
  IScatterChartSpec,
  ITreemapChartSpec,
  ICommonChartSpec,
} from '@visactor/react-vchart';

// 主题调色板
export { cssVar, readChartPalette, useChartPalette, type ChartPalette } from './palette';

// 工具与公共 spec 片段
export {
  chartOptions,
  compactCount,
  sectionStyle,
  sectionTitleStyle,
  axisText,
  axisNumber,
  datumText,
  datumNumber,
  datumBoolean,
  makeCommonTooltip,
  makeCommonCartesianSpec,
  isEmptyValues,
  wideToLong,
  seriesColors,
  type ChartDatum,
  type SeriesField,
  type LongDatum,
} from './helpers';

// 通用 spec 构造器
export {
  makeLineSpec,
  makeAreaSpec,
  makeBarSpec,
  makePieSpec,
  makeMixedBarLineSpec,
  makeSankeySpec,
  makeScatterSpec,
  makeTreemapSpec,
  makeGaugeSpec,
  makeFunnelSpec,
  makeRadarSpec,
  makeHeatmapSpec,
  type LineAreaOptions,
  type BarOptions,
  type PieOptions,
  type MixedBarLineOptions,
  type SankeyOptions,
  type SankeyNodeInput,
  type SankeyLinkInput,
  type ScatterOptions,
  type TreemapNode,
  type TreemapOptions,
  type GaugeOptions,
  type FunnelOptions,
  type RadarOptions,
  type HeatmapOptions,
} from './builders';

// 空状态占位
export { EmptyChart } from './EmptyChart';

// 统计卡片与响应式栅格
export { StatCard, StatGrid, StatGridSkeleton } from './StatCard';

// 看板图表卡片（标题栏 + 加载 / 空态占位）
export { ChartCard } from './ChartCard';
