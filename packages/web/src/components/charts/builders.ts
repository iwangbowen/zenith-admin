/**
 * 图表 spec 构建器桶文件（保持拆分前公开导出面不变）：
 * 实现按图表类型拆在 ./builders/ 子目录（shared 轴/图例/tooltip、cartesian、circular、hierarchy、matrix）。
 */
export { makeLineSpec, makeAreaSpec, makeBarSpec, makeMixedBarLineSpec, makeScatterSpec } from './builders/cartesian';
export type { LineAreaOptions, BarOptions, MixedBarLineOptions, ScatterOptions } from './builders/cartesian';
export { makePieSpec, makeGaugeSpec, makeFunnelSpec, makeRadarSpec } from './builders/circular';
export type { PieOptions, GaugeOptions, FunnelOptions, RadarOptions } from './builders/circular';
export { makeTreemapSpec, makeSankeySpec } from './builders/hierarchy';
export type {
  TreemapNode,
  TreemapOptions,
  SankeyNodeInput,
  SankeyLinkInput,
  SankeyOptions,
} from './builders/hierarchy';
export { makeHeatmapSpec } from './builders/matrix';
export type { HeatmapOptions } from './builders/matrix';
