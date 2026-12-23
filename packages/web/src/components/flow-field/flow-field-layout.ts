export type FlowTone = 'blue' | 'violet' | 'cyan' | 'amber' | 'green' | 'red' | 'neutral';
export type FlowBandKind = 'live' | 'sample';
/** flow = 粒子持续流动；none = 不绘制底流粒子，仅用流带宽度与标签表达流量 / 样本体量 */
export type FlowBandMotion = 'flow' | 'none';
export type FlowBandState = 'running' | 'queued';
export type FlowStationState = FlowBandState | 'stale';
export type FlowOrientation = 'horizontal' | 'vertical';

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

export interface FlowStationInput {
  id: string;
  tone: FlowTone;
  state?: FlowStationState;
}

export interface FlowColumnInput {
  title?: string;
  /** 纵向窄布局的阶段短标签 */
  shortTitle?: string;
  stations: readonly FlowStationInput[];
}

export interface FlowRouteInput {
  from: string;
  to: string;
  tone: FlowTone;
  kind?: FlowBandKind;
}

export interface FlowBandWeight {
  count: number;
  tone?: FlowTone;
  kind?: FlowBandKind;
  motion?: FlowBandMotion;
  state?: FlowBandState;
}

export interface FlowStationGeometry {
  id: string;
  columnIndex: number;
  tone: FlowTone;
  state?: FlowStationState;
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
  from: string;
  to: string;
  fromColumn: number;
  toColumn: number;
  tone: FlowTone;
  kind: FlowBandKind;
  motion: FlowBandMotion;
  state?: FlowBandState;
  weight: number;
  p0: FlowPoint;
  p1: FlowPoint;
  p2: FlowPoint;
  p3: FlowPoint;
  thickness0: number;
  thickness3: number;
  length: number;
}

export interface FlowFieldLayout {
  orientation: FlowOrientation;
  width: number;
  height: number;
  compact: boolean;
  bands: FlowBandGeometry[];
  stations: FlowStationGeometry[];
  labels: FlowStageLabelGeometry[];
}

export interface FlowFieldLayoutInput {
  columns: readonly FlowColumnInput[];
  routes: readonly FlowRouteInput[];
  weights: ReadonlyMap<string, FlowBandWeight>;
  width: number;
  height: number;
  orientation: FlowOrientation;
  /** 横向完整胶囊宽度，默认 118 */
  fullPillWidth?: number;
  /** 横向紧凑胶囊最大宽度，默认 68 */
  compactPillMax?: number;
}

const PILL_HEIGHT = 28;
const DEFAULT_FULL_PILL_WIDTH = 118;
const DEFAULT_COMPACT_PILL_MAX = 68;
const COMPACT_PILL_MIN = 34;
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

export function flowEdgeId(from: string, to: string) {
  return `${from} → ${to}`;
}

/** 流带视觉厚度（像素）：按 sqrt 压缩，避免大流量吞掉同列其他链路，同时保证小流量可见。 */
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

/** 命中测试：返回坐标处最近的流带（用于点击连线下钻 / 指针手型反馈）。 */
export function findFlowBandAt(layout: FlowFieldLayout, x: number, y: number): FlowBandGeometry | null {
  let best: FlowBandGeometry | null = null;
  let bestDistance = Infinity;
  const steps = 24;
  for (const band of layout.bands) {
    let prev = pointOnFlowBand(band, 0, 0);
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const point = pointOnFlowBand(band, t, 0);
      const dx = point.x - prev.x;
      const dy = point.y - prev.y;
      const lengthSquared = dx * dx + dy * dy;
      const u = lengthSquared > 0 ? clamp(((x - prev.x) * dx + (y - prev.y) * dy) / lengthSquared, 0, 1) : 0;
      const px = prev.x + dx * u;
      const py = prev.y + dy * u;
      const distance = Math.hypot(x - px, y - py);
      const thickness = band.thickness0 + (band.thickness3 - band.thickness0) * t;
      const threshold = Math.max(6, thickness * 0.5 + 4);
      if (distance <= threshold && distance < bestDistance) {
        bestDistance = distance;
        best = band;
      }
      prev = point;
    }
  }
  return best;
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
  from: string;
  to: string;
  fromColumn: number;
  toColumn: number;
  tone: FlowTone;
  kind: FlowBandKind;
  motion: FlowBandMotion;
  state?: FlowBandState;
  weight: number;
}

interface Slot {
  center: number;
  thickness: number;
}

interface FlowStationPlacement {
  geometry: FlowStationGeometry;
  blockSpan: number;
}

function collectBands(
  columns: readonly FlowColumnInput[],
  routes: readonly FlowRouteInput[],
  weights: ReadonlyMap<string, FlowBandWeight>,
) {
  const columnOf = new Map<string, number>();
  columns.forEach((column, columnIndex) => {
    column.stations.forEach((station) => {
      if (!columnOf.has(station.id)) columnOf.set(station.id, columnIndex);
    });
  });
  const bands: RawBand[] = [];
  routes.forEach((route, routeIndex) => {
    const fromColumn = columnOf.get(route.from);
    const toColumn = columnOf.get(route.to);
    if (fromColumn === undefined || toColumn === undefined || fromColumn === toColumn) return;
    const id = flowEdgeId(route.from, route.to);
    const weighted = weights.get(id);
    const weight = weighted && weighted.count > 0 ? weighted.count : 0;
    bands.push({
      id,
      routeIndex,
      from: route.from,
      to: route.to,
      fromColumn,
      toColumn,
      tone: weighted?.tone ?? route.tone,
      kind: weighted?.kind ?? route.kind ?? 'live',
      motion: weighted?.motion ?? 'flow',
      state: weighted?.state,
      weight,
    });
  });
  bands.sort((a, b) => a.routeIndex - b.routeIndex);
  return bands;
}

/** 把某站点的出 / 入链路在横截面（y 或 x）上按厚度依次排开并居中于站点锚点。 */
function allocateSlots(edges: readonly RawBand[], anchor: number, maxSpan: number, output: Map<string, Slot>) {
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
  band: RawBand,
  p0: FlowPoint,
  p3: FlowPoint,
  thickness0: number,
  thickness3: number,
  orientation: FlowOrientation,
): FlowBandGeometry {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const p1 =
    orientation === 'horizontal'
      ? { x: p0.x + dx * CONTROL_FACTOR, y: p0.y }
      : { x: p0.x, y: p0.y + dy * CONTROL_FACTOR };
  const p2 =
    orientation === 'horizontal'
      ? { x: p3.x - dx * CONTROL_FACTOR, y: p3.y }
      : { x: p3.x, y: p3.y - dy * CONTROL_FACTOR };
  return {
    id: band.id,
    from: band.from,
    to: band.to,
    fromColumn: band.fromColumn,
    toColumn: band.toColumn,
    tone: band.tone,
    kind: band.kind,
    motion: band.motion,
    state: band.state,
    weight: band.weight,
    p0,
    p1,
    p2,
    p3,
    thickness0,
    thickness3,
    length: Math.max(1, cubicLength(p0, p1, p2, p3)),
  };
}

function emptyLayout(orientation: FlowOrientation, width: number, height: number): FlowFieldLayout {
  return {
    orientation,
    width: Math.max(0, width),
    height: Math.max(0, height),
    compact: false,
    bands: [],
    stations: [],
    labels: [],
  };
}

function buildHorizontalLayout(input: FlowFieldLayoutInput): FlowFieldLayout {
  const { columns, routes, weights, width, height } = input;
  const stageCount = columns.length;
  const fullPillWidth = Math.max(COMPACT_PILL_MIN, input.fullPillWidth ?? DEFAULT_FULL_PILL_WIDTH);
  const compactPillMax = Math.max(COMPACT_PILL_MIN, input.compactPillMax ?? DEFAULT_COMPACT_PILL_MAX);
  const compactPillMin = Math.min(COMPACT_PILL_MIN, compactPillMax);
  const fullMinWidth =
    2 * (fullPillWidth + HORIZONTAL_SIDE_PAD_FULL + HORIZONTAL_OUTER_PAD) +
    (stageCount - 1) * (fullPillWidth + HORIZONTAL_MIN_BAND_FULL);
  const compact = width < fullMinWidth;
  let pillWidth = fullPillWidth;
  let sidePad = HORIZONTAL_SIDE_PAD_FULL;
  if (compact) {
    sidePad = HORIZONTAL_SIDE_PAD_COMPACT;
    const raw = Math.floor(
      (width - 2 * HORIZONTAL_OUTER_PAD - 2 * sidePad - (stageCount - 1) * HORIZONTAL_MIN_BAND_COMPACT) /
        (stageCount + 1),
    );
    pillWidth = clamp(raw, compactPillMin, compactPillMax);
  }
  const leftInset = HORIZONTAL_OUTER_PAD + pillWidth + sidePad;
  const rightInset = leftInset;
  const railStart = leftInset;
  const railEnd = Math.max(railStart, width - rightInset);
  const railX = (columnIndex: number) =>
    stageCount <= 1 ? width / 2 : railStart + ((railEnd - railStart) * columnIndex) / (stageCount - 1);
  const usableHeight = Math.max(PILL_HEIGHT, height - HORIZONTAL_TOP - HORIZONTAL_BOTTOM);
  const stations: FlowStationPlacement[] = [];
  const stationMap = new Map<string, FlowStationPlacement>();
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
        id: station.id,
        columnIndex,
        tone: station.tone,
        state: station.state,
        box: { x: boxX, y: centerY - PILL_HEIGHT / 2, width: pillWidth, height: PILL_HEIGHT },
        anchor: { x, y: centerY },
        rail: { x1: x, y1: blockTop + 3, x2: x, y2: blockTop + blockHeight - 3 },
        compact: pillWidth < fullPillWidth,
        showTitle,
        useShortTitle: compact,
      };
      const placement = { geometry, blockSpan: blockHeight };
      stations.push(placement);
      stationMap.set(station.id, placement);
    });
    if (column.title) {
      const box: FlowRect =
        columnIndex === 0
          ? { x: HORIZONTAL_OUTER_PAD, y: 8, width: pillWidth, height: 16 }
          : columnIndex === stageCount - 1
            ? { x: x + sidePad, y: 8, width: pillWidth, height: 16 }
            : { x: x - 60, y: 8, width: 120, height: 16 };
      labels.push({
        columnIndex,
        title: column.title,
        box,
        align: columnIndex === 0 || columnIndex === stageCount - 1 ? 'left' : 'center',
      });
    }
  });

  const rawBands = collectBands(columns, routes, weights);
  const outgoing = new Map<string, RawBand[]>();
  const incoming = new Map<string, RawBand[]>();
  rawBands.forEach((band) => {
    outgoing.set(band.from, [...(outgoing.get(band.from) ?? []), band]);
    incoming.set(band.to, [...(incoming.get(band.to) ?? []), band]);
  });
  const fromSlots = new Map<string, Slot>();
  const toSlots = new Map<string, Slot>();
  stations.forEach(({ geometry, blockSpan }) => {
    const maxSpan = blockSpan * 0.82;
    allocateSlots(outgoing.get(geometry.id) ?? [], geometry.anchor.y, maxSpan, fromSlots);
    allocateSlots(incoming.get(geometry.id) ?? [], geometry.anchor.y, maxSpan, toSlots);
  });
  const bands = rawBands.map((band) => {
    const fromStation = stationMap.get(band.from)!.geometry;
    const toStation = stationMap.get(band.to)!.geometry;
    const fromSlot = fromSlots.get(band.id);
    const toSlot = toSlots.get(band.id);
    const p0 = { x: fromStation.anchor.x, y: fromSlot?.center ?? fromStation.anchor.y };
    const p3 = { x: toStation.anchor.x, y: toSlot?.center ?? toStation.anchor.y };
    return makeBandGeometry(band, p0, p3, fromSlot?.thickness ?? 0, toSlot?.thickness ?? 0, 'horizontal');
  });
  return {
    orientation: 'horizontal',
    width,
    height,
    compact,
    bands,
    stations: stations.map(({ geometry }) => geometry),
    labels,
  };
}

function buildVerticalLayout(input: FlowFieldLayoutInput): FlowFieldLayout {
  const { columns, routes, weights, width, height } = input;
  const stageCount = columns.length;
  const usableWidth = Math.max(40, width - VERTICAL_LABEL_WIDTH - VERTICAL_PAD_RIGHT);
  const usableHeight = Math.max(PILL_HEIGHT, height - VERTICAL_PAD_TOP - VERTICAL_PAD_BOTTOM);
  const stations: FlowStationPlacement[] = [];
  const stationMap = new Map<string, FlowStationPlacement>();
  const labels: FlowStageLabelGeometry[] = [];
  let compact = false;

  columns.forEach((column, columnIndex) => {
    const rowY =
      stageCount <= 1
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
        id: station.id,
        columnIndex,
        tone: station.tone,
        state: station.state,
        box: { x: centerX - pillWidth / 2, y: rowY - PILL_HEIGHT / 2, width: pillWidth, height: PILL_HEIGHT },
        anchor: { x: centerX, y: rowY },
        rail: {
          x1: VERTICAL_LABEL_WIDTH + slotWidth * index + 3,
          y1: rowY,
          x2: VERTICAL_LABEL_WIDTH + slotWidth * (index + 1) - 3,
          y2: rowY,
        },
        compact: pillWidth < 88,
        showTitle,
        useShortTitle,
      };
      const placement = { geometry, blockSpan: slotWidth };
      stations.push(placement);
      stationMap.set(station.id, placement);
    });
    if (column.title) {
      labels.push({
        columnIndex,
        title: column.shortTitle ?? column.title,
        box: { x: 0, y: rowY - 8, width: VERTICAL_LABEL_WIDTH - 2, height: 16 },
        align: 'left',
      });
    }
  });

  const rawBands = collectBands(columns, routes, weights);
  const outgoing = new Map<string, RawBand[]>();
  const incoming = new Map<string, RawBand[]>();
  rawBands.forEach((band) => {
    outgoing.set(band.from, [...(outgoing.get(band.from) ?? []), band]);
    incoming.set(band.to, [...(incoming.get(band.to) ?? []), band]);
  });
  const fromSlots = new Map<string, Slot>();
  const toSlots = new Map<string, Slot>();
  stations.forEach(({ geometry, blockSpan }) => {
    const maxSpan = Math.min(blockSpan * 0.82, geometry.box.width - 8);
    allocateSlots(outgoing.get(geometry.id) ?? [], geometry.anchor.x, maxSpan, fromSlots);
    allocateSlots(incoming.get(geometry.id) ?? [], geometry.anchor.x, maxSpan, toSlots);
  });
  const bands = rawBands.map((band) => {
    const fromStation = stationMap.get(band.from)!.geometry;
    const toStation = stationMap.get(band.to)!.geometry;
    const fromSlot = fromSlots.get(band.id);
    const toSlot = toSlots.get(band.id);
    const p0 = { x: fromSlot?.center ?? fromStation.anchor.x, y: fromStation.box.y + fromStation.box.height + 2 };
    const p3 = { x: toSlot?.center ?? toStation.anchor.x, y: toStation.box.y - 2 };
    return makeBandGeometry(band, p0, p3, fromSlot?.thickness ?? 0, toSlot?.thickness ?? 0, 'vertical');
  });
  return {
    orientation: 'vertical',
    width,
    height,
    compact,
    bands,
    stations: stations.map(({ geometry }) => geometry),
    labels,
  };
}

/** 纯函数：根据列节点、路由和权重计算胶囊、阶段标签、流带与阶段色条几何。 */
export function buildFlowFieldLayout(input: FlowFieldLayoutInput): FlowFieldLayout {
  const { width, height, orientation, columns } = input;
  if (width <= 0 || height <= 0 || columns.length === 0) return emptyLayout(orientation, width, height);
  return orientation === 'vertical' ? buildVerticalLayout(input) : buildHorizontalLayout(input);
}
