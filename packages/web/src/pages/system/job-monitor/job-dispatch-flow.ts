import {
  buildFlowFieldLayout,
  type FlowBandWeight,
  type FlowFieldLayout,
  type FlowOrientation,
} from '@/components/flow-field/flow-field-layout';
import { dispatchEdgeId, type DispatchFlow, type DispatchRoute, type DispatchSampleFlow } from './job-dispatch-model';
import type { DispatchColumn } from './job-dispatch-types';

export { bandThickness, pointOnFlowBand } from '@/components/flow-field/flow-field-layout';
export type {
  FlowBandGeometry,
  FlowFieldLayout,
  FlowPoint,
  FlowRect,
  FlowStationGeometry,
  FlowStageLabelGeometry,
} from '@/components/flow-field/flow-field-layout';

export interface DispatchFlowLayoutInput {
  columns: readonly DispatchColumn[];
  routes: readonly DispatchRoute[];
  flows: ReadonlyMap<string, DispatchFlow>;
  samples: ReadonlyMap<string, DispatchSampleFlow>;
  width: number;
  height: number;
  orientation: FlowOrientation;
}

/** 调度拓扑适配：把来源 / 闸门活跃流与结果侧样本权重合并成通用流场权重；仅在真实事件脉冲时播放亮粒子。 */
export function buildDispatchFlowLayout(input: DispatchFlowLayoutInput): FlowFieldLayout {
  const { columns, routes, flows, samples } = input;
  const weights = new Map<string, FlowBandWeight>();
  for (const route of routes) {
    const id = dispatchEdgeId(route.from, route.to);
    const flow = flows.get(id);
    if (flow && flow.count > 0) {
      weights.set(id, { count: flow.count, tone: flow.tone, kind: 'live', motion: 'none', state: flow.state });
      continue;
    }
    const sample = samples.get(id);
    if (sample && sample.count > 0) {
      weights.set(id, { count: sample.count, tone: sample.tone, kind: 'sample', motion: 'none' });
    }
  }
  const resultColumn = columns[columns.length - 1];
  const resultIds = new Set(resultColumn?.stations.map((station) => station.id) ?? []);
  const genericRoutes = routes.map((route) => ({
    from: route.from,
    to: route.to,
    tone: route.tone,
    kind: resultIds.has(route.to) && !resultIds.has(route.from) ? ('sample' as const) : ('live' as const),
  }));
  return buildFlowFieldLayout({
    columns,
    routes: genericRoutes,
    weights,
    width: input.width,
    height: input.height,
    orientation: input.orientation,
  });
}
