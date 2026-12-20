import type { DispatchColumn, DispatchStation } from './job-dispatch-types';
import {
  dispatchEdgeId, type DispatchFlow, type DispatchNodeId, type DispatchRoute, type DispatchTone, type DispatchSampleFlow,
} from './job-dispatch-model';

export interface FlowPoint {
  x: number;
  y: number;
}

export interface FlowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FlowOrientation = 'horizontal' | 'vertical';

export interface FlowStationGeometry {
  id: DispatchNodeId;
  columnIndex: number;
  tone: DispatchTone;
  state?: DispatchStation['state'];
  box: FlowRect;
  anchor: FlowPoint;
  /** 节点所在列的阶段色条（横向布局为竖线，纵向布局为横线） */
  rail: { x1: number; y1: number; x2: number; y2: number };
  compact: boolean;
  showTitle: boolean;
  useShortTitle: boolean;
}

export interface FlowStageLabelGeometry {
  columnIndex: number;
  title: string;
  box: FlowRect;
  align: 'left' | 'center';
}

export interface FlowBandGeometry {
  id: string;
  from: DispatchNodeId;
  to: DispatchNodeId;
  fromColumn: number;
  toColumn: number;
  tone: DispatchTone;
  kind: 'live' | 'sample';
  state?: DispatchFlow['state'];
  weight: number;
  p0: FlowPoint;
  p1: FlowPoint;
  p2: FlowPoint;
  p3: FlowPoint;
  thickness0: number;
  thickness3: number;
  length: number;
}

export interface DispatchFlowLayout {
  orientation: FlowOrientation;
  width: number;
  height: number;
  compact: boolean;
  bands: FlowBandGeometry[];
  stations: FlowStationGeometry[];
  labels: FlowStageLabelGeometry[];
}

export interface DispatchFlowLayoutInput {
  columns: readonly DispatchColumn[];
  routes: readonly DispatchRoute[];
  flows: ReadonlyMap<string, DispatchFlow>;
  samples: ReadonlyMap<string, DispatchSampleFlow>;
  width: number;
  height: number;
  orientation: FlowOrientation;
}

const PILL_HEIGHT = 28;
const FULL_PILL_WIDTH = 118;
const COMPACT_PILL_MIN = 34;
const COMPACT_PILL_MAX = 68;
const HORIZONTAL_TOP = 32;
const HORIZONTAL_BOTTOM = 10;
const HORIZONTAL_OUTER_PAD = 12;
const HORIZONTAL_SIDE_PAD_FULL = 12;
const HORIZONTAL_SIDE_PAD_COMPACT = 10;
const HORIZONTAL_MIN_BAND_FULL = 42;
const HORIZONTAL_MIN_BAND_COMPACT = 28;
const VERTICAL_LABEL_WIDTH = 30;
const VERTICAL_PAD_TOP = 24;
const VERTICAL_PAD_BOTTOM = 20;
const VERTICAL_PAD_RIGHT = 8;
const SLOT_GAP = 2;
const CONTROL_FACTOR = 0.45;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** 流带视觉厚度（像素）：按 sqrt 压缩，避免大队列吞掉同列其他链路，同时保证小流量可见。 */
export function bandThickness(weight: number): number {
  if (!(weight > 0)) return 0;
  return Math.min(40, 5 + Math.sqrt(weight) * 7);
}

function cubicPoint(p0: FlowPoint, p1: FlowPoint, p2: FlowPoint, p3: FlowPoint, t: number): FlowPoint {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

function cubicDerivative(p0: FlowPoint, p1: FlowPoint, p2: FlowPoint, p3: FlowPoint, t: number): FlowPoint {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return {
    x: a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x),
    y: a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y),
  };
}

/** 流带中心曲线 / 法向偏移后的坐标；`lane` ∈ [-0.5, 0.5] 对应带宽内的横向位置。 */
export function pointOnFlowBand(band: FlowBandGeometry, t: number, lane = 0): FlowPoint {
  const ct = clamp(t, 0, 1);
  const center = cubicPoint(band.p0, band.p1, band.p2, band.p3, ct);
  if (lane === 0) return center;
  const derivative = cubicDerivative(band.p0, band.p1, band.p2, band.p3, ct);
  const len = Math.hypot(derivative.x, derivative.y) || 1;
  const thickness = band.thickness0 + (band.thickness3 - band.thickness0) * ct;
  const offset = lane * thickness;
  return {
    x: center.x - (derivative.y / len) * offset,
    y: center.y + (derivative.x / len) * offset,
  };
}

function cubicLength(p0: FlowPoint, p1: FlowPoint, p2: FlowPoint, p3: FlowPoint) {
  let length = 0;
  let prev = p0;
  const steps = 12;
  for (let i = 1; i <= steps; i += 1) {
    const point = cubicPoint(p0, p1, p2, p3, i / steps);
    length += Math.hypot(point.x - prev.x, point.y - prev.y);
    prev = point;
  }
  return length;
}

interface RawBand {
  id: string;
  routeIndex: number;
  from: DispatchNodeId;
  to: DispatchNodeId;
  fromColumn: number;
  toColumn: number;
  tone: DispatchTone;
  kind: 'live' | 'sample';
  state?: DispatchFlow['state'];
  weight: number;
}

interface Slot {
  center: number;
  thickness: number;
}

function collectBands(
  columns: readonly DispatchColumn[], routes: readonly DispatchRoute[],
  flows: ReadonlyMap<string, DispatchFlow>, samples: ReadonlyMap<string, DispatchSampleFlow>,
) {
  const columnOf = new Map<DispatchNodeId, number>();
  columns.forEach((column, columnIndex) => {
    column.stations.forEach((station) => {
      if (!columnOf.has(station.id)) columnOf.set(station.id, columnIndex);
    });
  });
  const resultColumn = columns.length - 1;
  const bands: RawBand[] = [];
  routes.forEach((route, routeIndex) => {
    const fromColumn = columnOf.get(route.from);
    const toColumn = columnOf.get(route.to);
    if (fromColumn === undefined || toColumn === undefined || fromColumn === toColumn) return;
    const id = dispatchEdgeId(route.from, route.to);
    const flow = flows.get(id);
    const sample = samples.get(id);
    let kind: RawBand['kind'] = toColumn === resultColumn ? 'sample' : 'live';
    let tone = route.tone;
    let weight = 0;
    let state: RawBand['state'];
    if (flow && flow.count > 0) {
      kind = 'live';
      tone = flow.tone;
      weight = flow.count;
      state = flow.state;
    } else if (sample && sample.count > 0) {
      kind = 'sample';
      tone = sample.tone;
      weight = sample.count;
    }
    bands.push({ id, routeIndex, from: route.from, to: route.to, fromColumn, toColumn, tone, kind, state, weight });
  });
  bands.sort((a, b) => a.routeIndex - b.routeIndex);
  return bands;
}

/** 把某站点的出 / 入链路在横截面（y 或 x）上按厚度依次排开并居中于站点锚点。 */
function allocateSlots(
  edges: readonly RawBand[], anchor: number, maxSpan: number, output: Map<string, Slot>,
) {
  const positive = edges.filter((band) => band.weight > 0);
  if (positive.length === 0) return;
  const gapTotal = SLOT_GAP * (positive.length - 1);
  const raw = positive.map((band) => bandThickness(band.weight));
  const rawSum = raw.reduce((sum, value) => sum + value, 0);
  const available = Math.max(4, maxSpan);
  const target = Math.min(rawSum + gapTotal, available);
  const roomForBands = Math.max(1, target - gapTotal);
  const scale = roomForBands / rawSum;
  let thicknesses = raw.map((value) => Math.max(1.5, value * scale));
  let total = thicknesses.reduce((sum, value) => sum + value, 0) + gapTotal;
  if (total > available && positive.length > 1) {
    const fit = Math.max(0.2, (available - gapTotal) / (total - gapTotal));
    thicknesses = thicknesses.map((value) => Math.max(1, value * fit));
    total = thicknesses.reduce((sum, value) => sum + value, 0) + gapTotal;
  }
  let cursor = anchor - total / 2;
  positive.forEach((band, index) => {
    const thickness = thicknesses[index];
    output.set(band.id, { center: cursor + thickness / 2, thickness });
    cursor += thickness + SLOT_GAP;
  });
}

function makeBandGeometry(
  band: RawBand, p0: FlowPoint, p3: FlowPoint, thickness0: number, thickness3: number, orientation: FlowOrientation,
): FlowBandGeometry {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const p1 = orientation === 'horizontal'
    ? { x: p0.x + dx * CONTROL_FACTOR, y: p0.y }
    : { x: p0.x, y: p0.y + dy * CONTROL_FACTOR };
  const p2 = orientation === 'horizontal'
    ? { x: p3.x - dx * CONTROL_FACTOR, y: p3.y }
    : { x: p3.x, y: p3.y - dy * CONTROL_FACTOR };
  return {
    id: band.id, from: band.from, to: band.to, fromColumn: band.fromColumn, toColumn: band.toColumn,
    tone: band.tone, kind: band.kind, state: band.state, weight: band.weight,
    p0, p1, p2, p3, thickness0, thickness3, length: Math.max(1, cubicLength(p0, p1, p2, p3)),
  };
}

function emptyLayout(orientation: FlowOrientation, width: number, height: number): DispatchFlowLayout {
  return { orientation, width: Math.max(0, width), height: Math.max(0, height), compact: false, bands: [], stations: [], labels: [] };
}

function buildHorizontalLayout(input: DispatchFlowLayoutInput): DispatchFlowLayout {
  const { columns, routes, flows, samples, width, height } = input;
  const stageCount = columns.length;
  const fullMinWidth = 2 * (FULL_PILL_WIDTH + HORIZONTAL_SIDE_PAD_FULL + HORIZONTAL_OUTER_PAD)
    + (stageCount - 1) * (FULL_PILL_WIDTH + HORIZONTAL_MIN_BAND_FULL);
  const compact = width < fullMinWidth;
  let pillWidth = FULL_PILL_WIDTH;
  let sidePad = HORIZONTAL_SIDE_PAD_FULL;
  if (compact) {
    sidePad = HORIZONTAL_SIDE_PAD_COMPACT;
    const raw = Math.floor(
      (width - 2 * HORIZONTAL_OUTER_PAD - 2 * sidePad - (stageCount - 1) * HORIZONTAL_MIN_BAND_COMPACT)
      / (stageCount + 1),
    );
    pillWidth = clamp(raw, COMPACT_PILL_MIN, COMPACT_PILL_MAX);
  }
  const leftInset = HORIZONTAL_OUTER_PAD + pillWidth + sidePad;
  const rightInset = leftInset;
  const railStart = leftInset;
  const railEnd = Math.max(railStart, width - rightInset);
  const railX = (columnIndex: number) => (stageCount <= 1
    ? width / 2
    : railStart + ((railEnd - railStart) * columnIndex) / (stageCount - 1));
  const usableHeight = Math.max(PILL_HEIGHT, height - HORIZONTAL_TOP - HORIZONTAL_BOTTOM);
  const stations: FlowStationGeometry[] = [];
  const stationMap = new Map<DispatchNodeId, FlowStationGeometry>();
  const blockHeightById = new Map<DispatchNodeId, number>();
  const labels: FlowStageLabelGeometry[] = [];
  const showTitle = !compact || pillWidth >= 58;

  columns.forEach((column, columnIndex) => {
    const count = Math.max(1, column.stations.length);
    const blockHeight = usableHeight / count;
    const x = railX(columnIndex);
    column.stations.forEach((station, rowIndex) => {
      const centerY = HORIZONTAL_TOP + blockHeight * (rowIndex + 0.5);
      let boxX: number;
      if (columnIndex === 0) boxX = x - sidePad - pillWidth;
      else if (columnIndex === stageCount - 1) boxX = x + sidePad;
      else boxX = x - pillWidth / 2;
      const blockTop = HORIZONTAL_TOP + blockHeight * rowIndex;
      const geometry: FlowStationGeometry = {
        id: station.id, columnIndex, tone: station.tone, state: station.state,
        box: { x: boxX, y: centerY - PILL_HEIGHT / 2, width: pillWidth, height: PILL_HEIGHT },
        anchor: { x, y: centerY },
        rail: { x1: x, y1: blockTop + 3, x2: x, y2: blockTop + blockHeight - 3 },
        compact: pillWidth < FULL_PILL_WIDTH,
        showTitle,
        useShortTitle: compact,
      };
      stations.push(geometry);
      stationMap.set(station.id, geometry);
      blockHeightById.set(station.id, blockHeight);
    });
    if (column.title) {
      const box: FlowRect = columnIndex === 0
        ? { x: HORIZONTAL_OUTER_PAD, y: 8, width: pillWidth, height: 16 }
        : columnIndex === stageCount - 1
          ? { x: x + sidePad, y: 8, width: pillWidth, height: 16 }
          : { x: x - 60, y: 8, width: 120, height: 16 };
      labels.push({ columnIndex, title: column.title, box, align: columnIndex === 0 || columnIndex === stageCount - 1 ? 'left' : 'center' });
    }
  });

  const rawBands = collectBands(columns, routes, flows, samples);
  const outgoing = new Map<DispatchNodeId, RawBand[]>();
  const incoming = new Map<DispatchNodeId, RawBand[]>();
  rawBands.forEach((band) => {
    outgoing.set(band.from, [...outgoing.get(band.from) ?? [], band]);
    incoming.set(band.to, [...incoming.get(band.to) ?? [], band]);
  });
  const fromSlots = new Map<string, Slot>();
  const toSlots = new Map<string, Slot>();
  stations.forEach((station) => {
    const maxSpan = blockHeightById.get(station.id)! * 0.82;
    allocateSlots(outgoing.get(station.id) ?? [], station.anchor.y, maxSpan, fromSlots);
    allocateSlots(incoming.get(station.id) ?? [], station.anchor.y, maxSpan, toSlots);
  });
  const bands = rawBands.map((band) => {
    const fromStation = stationMap.get(band.from)!;
    const toStation = stationMap.get(band.to)!;
    const fromSlot = fromSlots.get(band.id);
    const toSlot = toSlots.get(band.id);
    const p0 = { x: fromStation.anchor.x, y: fromSlot?.center ?? fromStation.anchor.y };
    const p3 = { x: toStation.anchor.x, y: toSlot?.center ?? toStation.anchor.y };
    return makeBandGeometry(band, p0, p3, fromSlot?.thickness ?? 0, toSlot?.thickness ?? 0, 'horizontal');
  });
  return { orientation: 'horizontal', width, height, compact, bands, stations, labels };
}

function buildVerticalLayout(input: DispatchFlowLayoutInput): DispatchFlowLayout {
  const { columns, routes, flows, samples, width, height } = input;
  const stageCount = columns.length;
  const usableWidth = Math.max(40, width - VERTICAL_LABEL_WIDTH - VERTICAL_PAD_RIGHT);
  const usableHeight = Math.max(PILL_HEIGHT, height - VERTICAL_PAD_TOP - VERTICAL_PAD_BOTTOM);
  const stations: FlowStationGeometry[] = [];
  const stationMap = new Map<DispatchNodeId, FlowStationGeometry>();
  const slotWidthById = new Map<DispatchNodeId, number>();
  const labels: FlowStageLabelGeometry[] = [];
  let compact = false;

  columns.forEach((column, columnIndex) => {
    const rowY = stageCount <= 1
      ? VERTICAL_PAD_TOP + usableHeight / 2
      : VERTICAL_PAD_TOP + (usableHeight * columnIndex) / (stageCount - 1);
    const count = Math.max(1, column.stations.length);
    const slotWidth = usableWidth / count;
    const pillWidth = Math.max(32, Math.min(92, Math.floor(slotWidth - 8)));
    const showTitle = pillWidth >= 46;
    const useShortTitle = true;
    if (useShortTitle) compact = true;
    column.stations.forEach((station, index) => {
      const centerX = VERTICAL_LABEL_WIDTH + slotWidth * (index + 0.5);
      const geometry: FlowStationGeometry = {
        id: station.id, columnIndex, tone: station.tone, state: station.state,
        box: { x: centerX - pillWidth / 2, y: rowY - PILL_HEIGHT / 2, width: pillWidth, height: PILL_HEIGHT },
        anchor: { x: centerX, y: rowY },
        rail: {
          x1: VERTICAL_LABEL_WIDTH + slotWidth * index + 3, y1: rowY,
          x2: VERTICAL_LABEL_WIDTH + slotWidth * (index + 1) - 3, y2: rowY,
        },
        compact: pillWidth < 88,
        showTitle,
        useShortTitle,
      };
      stations.push(geometry);
      stationMap.set(station.id, geometry);
      slotWidthById.set(station.id, slotWidth);
    });
    if (column.title) {
      labels.push({
        columnIndex, title: column.shortTitle ?? column.title,
        box: { x: 0, y: rowY - 8, width: VERTICAL_LABEL_WIDTH - 2, height: 16 },
        align: 'left',
      });
    }
  });

  const rawBands = collectBands(columns, routes, flows, samples);
  const outgoing = new Map<DispatchNodeId, RawBand[]>();
  const incoming = new Map<DispatchNodeId, RawBand[]>();
  rawBands.forEach((band) => {
    outgoing.set(band.from, [...outgoing.get(band.from) ?? [], band]);
    incoming.set(band.to, [...incoming.get(band.to) ?? [], band]);
  });
  const fromSlots = new Map<string, Slot>();
  const toSlots = new Map<string, Slot>();
  stations.forEach((station) => {
    const maxSpan = Math.min(slotWidthById.get(station.id)! * 0.82, station.box.width - 8);
    allocateSlots(outgoing.get(station.id) ?? [], station.anchor.x, maxSpan, fromSlots);
    allocateSlots(incoming.get(station.id) ?? [], station.anchor.x, maxSpan, toSlots);
  });
  const bands = rawBands.map((band) => {
    const fromStation = stationMap.get(band.from)!;
    const toStation = stationMap.get(band.to)!;
    const fromSlot = fromSlots.get(band.id);
    const toSlot = toSlots.get(band.id);
    const p0 = { x: fromSlot?.center ?? fromStation.anchor.x, y: fromStation.box.y + fromStation.box.height + 2 };
    const p3 = { x: toSlot?.center ?? toStation.anchor.x, y: toStation.box.y - 2 };
    return makeBandGeometry(band, p0, p3, fromSlot?.thickness ?? 0, toSlot?.thickness ?? 0, 'vertical');
  });
  return { orientation: 'vertical', width, height, compact, bands, stations, labels };
}

/** 纯函数：根据列节点、路由和权重计算胶囊、阶段标签、流带与阶段色条几何。 */
export function buildDispatchFlowLayout(input: DispatchFlowLayoutInput): DispatchFlowLayout {
  const { width, height, orientation, columns } = input;
  if (width <= 0 || height <= 0 || columns.length === 0) return emptyLayout(orientation, width, height);
  return orientation === 'vertical' ? buildVerticalLayout(input) : buildHorizontalLayout(input);
}
