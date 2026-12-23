import { pointOnFlowBand, type FlowBandGeometry, type FlowFieldLayout, type FlowTone } from './flow-field-layout';

export interface FlowPalette {
  tones: Record<FlowTone, string>;
  guide: string;
}

const TONE_FALLBACKS: Record<FlowTone, string> = {
  blue: '#2563eb',
  violet: '#8b5cf6',
  cyan: '#06b6d4',
  amber: '#d97706',
  green: '#10b981',
  red: '#ef4444',
  neutral: '#64748b',
};

/** 从画布容器的 CSS 自定义属性解析主题色，深浅主题切换后由调用方重新读取。 */
export function readFlowPalette(element: Element): FlowPalette {
  const styles = getComputedStyle(element);
  const read = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    tones: {
      blue: read('--flow-field-tone-blue', TONE_FALLBACKS.blue),
      violet: read('--flow-field-tone-violet', TONE_FALLBACKS.violet),
      cyan: read('--flow-field-tone-cyan', TONE_FALLBACKS.cyan),
      amber: read('--flow-field-tone-amber', TONE_FALLBACKS.amber),
      green: read('--flow-field-tone-green', TONE_FALLBACKS.green),
      red: read('--flow-field-tone-red', TONE_FALLBACKS.red),
      neutral: read('--flow-field-tone-neutral', TONE_FALLBACKS.neutral),
    },
    guide: read('--flow-field-guide', TONE_FALLBACKS.neutral),
  };
}

export interface FlowFocusState {
  selectedId: string | null;
  hoveredId: string | null;
  sourceId: string | null;
}

export interface FlowPulseMotion {
  id: string;
  tone: FlowTone;
  delay: number;
}

interface FlowParticle {
  /** 流带法向位置（-0.5..0.5），与流带底衬宽度一致 */
  lane: number;
  /** 确定性初始相位，静态模式下作为固定落点 */
  phase: number;
  /** 当前沿曲线进度（0..1） */
  t: number;
  speed: number;
  size: number;
  alpha: number;
}

interface ActivePulse {
  key: string;
  bandId: string;
  tone: FlowTone;
  startAt: number;
  duration: number;
}

const MAX_PARTICLES = 640;
const MAX_PULSES = 24;
const PULSE_DURATION_MS = 860;
const RIBBON_STEPS = 16;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function hashString(input: string) {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function seededRandom(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function baseBandAlpha(band: FlowBandGeometry) {
  if (band.weight <= 0) return 1;
  if (band.kind === 'sample') return 0.66;
  if (band.state === 'queued') return 0.74;
  return 1;
}

function particleTarget(band: FlowBandGeometry) {
  const base = Math.min(56, Math.max(8, Math.round(8 + Math.sqrt(band.weight) * 5.2)));
  return band.kind === 'sample' ? Math.max(4, Math.round(base * 0.74)) : base;
}

function createParticle(band: FlowBandGeometry, index: number): FlowParticle {
  const random = seededRandom(hashString(`${band.id}:${index}`));
  // 流带底衬按 ±0.5 的 lane 绘制；粒子必须收在带内并留出边距，否则会偏离颜色带
  const lane = (random() * 2 - 1) * 0.42;
  const phase = random();
  const baseSpeed = band.state === 'queued' ? 27 : band.kind === 'sample' ? 40 : 54;
  return {
    lane,
    phase,
    t: phase,
    speed: baseSpeed * (0.78 + random() * 0.5),
    size: 1.2 + random() * 1.3,
    alpha: 0.32 + random() * 0.64,
  };
}

function buildRibbonPath(band: FlowBandGeometry) {
  const path = new Path2D();
  for (let step = 0; step <= RIBBON_STEPS; step += 1) {
    const point = pointOnFlowBand(band, step / RIBBON_STEPS, 0.5);
    if (step === 0) path.moveTo(point.x, point.y);
    else path.lineTo(point.x, point.y);
  }
  for (let step = RIBBON_STEPS; step >= 0; step -= 1) {
    const point = pointOnFlowBand(band, step / RIBBON_STEPS, -0.5);
    path.lineTo(point.x, point.y);
  }
  path.closePath();
  return path;
}

function easeInOutCubic(value: number) {
  return value < 0.5 ? 4 * value * value * value : 1 - (-2 * value + 2) ** 3 / 2;
}

/**
 * 流场 Canvas 场景：持有粒子相位、事件脉冲与淡化过渡，DOM 留给上层做胶囊与浮层。
 * 只负责绘制，不读写 React 状态；暂停 / 离屏 / 减少动效由调用方通过 setRunning / setStatic 控制。
 */
export class FlowFieldScene {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private layout: FlowFieldLayout | null = null;
  private palette: FlowPalette | null = null;
  private focus: FlowFocusState = { selectedId: null, hoveredId: null, sourceId: null };
  private bandMap = new Map<string, FlowBandGeometry>();
  private focusStations = new Map<string, number>();
  private focusBands = new Map<string, number>();
  private particles = new Map<string, FlowParticle[]>();
  private ribbons = new Map<string, Path2D>();
  private bandAlphas = new Map<string, number>();
  private pulses: ActivePulse[] = [];
  private seenPulses = new Set<string>();
  private clock = 0;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private rafId = 0;
  private lastTs = 0;
  private running = false;
  private staticMode = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D context unavailable');
    this.ctx = context;
  }

  resize(width: number, height: number) {
    if (width <= 0 || height <= 0) return;
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    if (width === this.cssWidth && height === this.cssHeight && dpr === this.dpr) return;
    this.cssWidth = width;
    this.cssHeight = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.redrawInstant();
  }

  setLayout(layout: FlowFieldLayout) {
    this.layout = layout;
    this.reconcileBands(layout);
    this.recomputeFocus();
    this.redrawInstant();
  }

  setPalette(palette: FlowPalette) {
    this.palette = palette;
    this.redrawInstant();
  }

  setFocus(focus: FlowFocusState) {
    const previous = this.focus;
    if (
      previous.selectedId === focus.selectedId &&
      previous.hoveredId === focus.hoveredId &&
      previous.sourceId === focus.sourceId
    )
      return;
    this.focus = focus;
    this.recomputeFocus();
    this.redrawInstant();
  }

  /** 把新出现的真实调度事件加入脉冲队列（同一事件不重复播放）。 */
  enqueueMotions(motions: ReadonlyMap<string, readonly FlowPulseMotion[]>) {
    this.pulses = this.pulses.filter((pulse) => pulse.startAt + pulse.duration > this.clock);
    const liveKeys = new Set<string>();
    for (const [bandId, list] of motions) {
      if (!this.bandMap.has(bandId)) continue;
      for (const motion of list) {
        const key = `${bandId}::${motion.id}`;
        liveKeys.add(key);
        if (this.seenPulses.has(key)) continue;
        this.seenPulses.add(key);
        if (this.pulses.length >= MAX_PULSES) continue;
        this.pulses.push({
          key,
          bandId,
          tone: motion.tone,
          startAt: this.clock + motion.delay,
          duration: PULSE_DURATION_MS,
        });
      }
    }
    // 只为当前仍在 6 秒事件窗口内的键保留去重状态；窗口外的键及时清理，避免无限增长
    for (const key of this.seenPulses) {
      if (!liveKeys.has(key) && !this.pulses.some((pulse) => pulse.key === key)) this.seenPulses.delete(key);
    }
  }

  setStatic(staticMode: boolean) {
    if (staticMode === this.staticMode) return;
    this.staticMode = staticMode;
    if (staticMode) this.stopLoop();
    this.redrawInstant();
  }

  setRunning(running: boolean) {
    const shouldRun = running && !this.staticMode;
    if (shouldRun === this.running) return;
    if (shouldRun) {
      this.running = true;
      this.lastTs = performance.now();
      this.rafId = requestAnimationFrame(this.frame);
    } else {
      this.stopLoop();
      this.redrawInstant();
    }
  }

  dispose() {
    this.stopLoop();
  }

  private stopLoop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  private reconcileBands(layout: FlowFieldLayout) {
    const bandMap = new Map<string, FlowBandGeometry>();
    const ribbons = new Map<string, Path2D>();
    const active = layout.bands.filter((band) => band.weight > 0 && (band.thickness0 > 0 || band.thickness3 > 0));
    const targets = active.map(particleTarget);
    const total = targets.reduce((sum, value) => sum + value, 0);
    const scale = total > MAX_PARTICLES ? MAX_PARTICLES / total : 1;
    const nextParticles = new Map<string, FlowParticle[]>();
    for (const band of layout.bands) {
      bandMap.set(band.id, band);
      if (band.weight <= 0 || (band.thickness0 <= 0 && band.thickness3 <= 0)) continue;
      ribbons.set(band.id, buildRibbonPath(band));
      if (band.motion === 'none') continue;
      const target = Math.max(2, Math.floor(particleTarget(band) * scale));
      const existing = this.particles.get(band.id) ?? [];
      const list = existing.slice(0, target);
      for (let index = list.length; index < target; index += 1) list.push(createParticle(band, index));
      nextParticles.set(band.id, list);
    }
    this.bandMap = bandMap;
    this.ribbons = ribbons;
    this.particles = nextParticles;
    for (const id of [...this.bandAlphas.keys()]) {
      if (!bandMap.has(id)) this.bandAlphas.delete(id);
    }
  }

  private recomputeFocus() {
    const stations = this.focusStations;
    const bands = this.focusBands;
    stations.clear();
    bands.clear();
    const layout = this.layout;
    if (!layout) return;
    const columnOf = new Map<string, number>(layout.stations.map((station) => [station.id, station.columnIndex]));
    const firstColumn = new Set<string>(
      layout.stations.filter((station) => station.columnIndex === 0).map((station) => station.id),
    );
    const { selectedId, hoveredId, sourceId } = this.focus;

    if (selectedId && columnOf.has(selectedId)) {
      const relatedStations = new Set<string>([selectedId]);
      for (const band of layout.bands) {
        if (band.from === selectedId || band.to === selectedId) {
          bands.set(band.id, 1);
          relatedStations.add(band.from);
          relatedStations.add(band.to);
        } else {
          bands.set(band.id, 0);
        }
      }
      for (const station of layout.stations) stations.set(station.id, relatedStations.has(station.id) ? 1 : 0.22);
      return;
    }
    if (hoveredId && columnOf.has(hoveredId)) {
      for (const band of layout.bands) {
        bands.set(band.id, band.from === hoveredId || band.to === hoveredId ? 1 : 0.3);
      }
      for (const station of layout.stations) stations.set(station.id, 1);
      return;
    }
    if (sourceId && firstColumn.has(sourceId)) {
      for (const band of layout.bands) {
        if (firstColumn.has(band.from)) bands.set(band.id, band.from === sourceId ? 1 : 0.08);
        else bands.set(band.id, 0.4);
      }
      for (const station of layout.stations) {
        if (firstColumn.has(station.id)) stations.set(station.id, station.id === sourceId ? 1 : 0.26);
        else stations.set(station.id, 1);
      }
      return;
    }
    for (const station of layout.stations) stations.set(station.id, 1);
    for (const band of layout.bands) bands.set(band.id, 1);
  }

  private redrawInstant() {
    if (this.running) return;
    this.drawFrame(0, true);
  }

  private frame = (timestamp: number) => {
    if (!this.running) return;
    const dt = Math.min(0.05, Math.max(0, (timestamp - this.lastTs) / 1000));
    this.lastTs = timestamp;
    this.clock += dt * 1000;
    this.advance(dt);
    this.drawFrame(dt, false);
    this.rafId = requestAnimationFrame(this.frame);
  };

  private advance(dt: number) {
    const layout = this.layout;
    if (!layout || this.staticMode) return;
    const safeDt = Math.max(0, dt);
    for (const band of layout.bands) {
      if (band.weight <= 0 || band.motion === 'none') continue;
      const particles = this.particles.get(band.id);
      if (!particles) continue;
      for (const particle of particles) {
        particle.t += (safeDt * particle.speed) / band.length;
        if (particle.t >= 1) particle.t -= Math.floor(particle.t);
      }
    }
    this.pulses = this.pulses.filter((pulse) => pulse.startAt + pulse.duration > this.clock);
  }

  private drawFrame(dt: number, instant: boolean) {
    const layout = this.layout;
    const palette = this.palette;
    if (!layout || !palette || this.cssWidth <= 0 || this.cssHeight <= 0) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    const smooth = !instant && !this.staticMode;

    const targets = new Map<string, number>();
    for (const band of layout.bands) {
      const target = baseBandAlpha(band) * (this.focusBands.get(band.id) ?? 1);
      targets.set(band.id, target);
      let current = this.bandAlphas.get(band.id);
      if (current === undefined) {
        current = this.staticMode || instant ? target : 0;
      }
      if (smooth && dt > 0) current += (target - current) * (1 - Math.exp(-dt / 0.14));
      else current = target;
      this.bandAlphas.set(band.id, current);
    }

    // 零流量链路：极淡的点状底纹，保留阶段路径但不发射粒子
    ctx.lineWidth = 1;
    ctx.setLineDash([1.5, 4.5]);
    for (const band of layout.bands) {
      if (band.weight > 0) continue;
      const alpha = this.bandAlphas.get(band.id) ?? 1;
      if (alpha <= 0.012) continue;
      ctx.strokeStyle = band.tone === 'neutral' ? palette.guide : palette.tones[band.tone];
      ctx.globalAlpha = Math.min(1, alpha * 0.3);
      ctx.beginPath();
      ctx.moveTo(band.p0.x, band.p0.y);
      ctx.bezierCurveTo(band.p1.x, band.p1.y, band.p2.x, band.p2.y, band.p3.x, band.p3.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 流带底衬
    for (const band of layout.bands) {
      if (band.weight <= 0) continue;
      const alpha = this.bandAlphas.get(band.id) ?? 1;
      if (alpha <= 0.012) continue;
      const path = this.ribbons.get(band.id);
      if (!path) continue;
      ctx.fillStyle = palette.tones[band.tone];
      const fillAlpha = band.kind === 'sample' ? 0.04 : band.state === 'queued' ? 0.05 : 0.07;
      ctx.globalAlpha = alpha * fillAlpha;
      ctx.fill(path);
    }

    // 粒子：flow 带随流量运动；motion=none 的流带只保留流带宽度与标签，不画底流粒子
    for (const band of layout.bands) {
      if (band.weight <= 0 || band.motion === 'none') continue;
      const alpha = this.bandAlphas.get(band.id) ?? 1;
      if (alpha <= 0.012) continue;
      const particles = this.particles.get(band.id);
      if (!particles?.length) continue;
      ctx.fillStyle = palette.tones[band.tone];
      const kindFactor = band.kind === 'sample' ? 0.9 : 1;
      const stateFactor = band.state === 'queued' ? 0.84 : 1;
      for (const particle of particles) {
        const t = this.staticMode ? particle.phase : particle.t;
        const point = pointOnFlowBand(band, t, particle.lane);
        const size = band.kind === 'sample' ? particle.size * 0.86 : particle.size;
        ctx.globalAlpha = clamp(particle.alpha * alpha * kindFactor * stateFactor, 0, 1);
        ctx.fillRect(point.x - size / 2, point.y - size / 2, size, size);
      }
    }

    // 阶段色条（位于流带之上、胶囊之下）
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.6;
    for (const station of layout.stations) {
      const alpha = this.focusStations.get(station.id) ?? 1;
      if (alpha <= 0.012) continue;
      ctx.strokeStyle = palette.tones[station.tone];
      ctx.globalAlpha = alpha * (station.state === 'stale' ? 0.42 : 0.74);
      ctx.beginPath();
      ctx.moveTo(station.rail.x1, station.rail.y1);
      ctx.lineTo(station.rail.x2, station.rail.y2);
      ctx.stroke();
    }

    // 真实事件脉冲：更亮、带拖尾，只由近期记录触发
    if (!this.staticMode) {
      for (const pulse of this.pulses) {
        if (this.clock < pulse.startAt) continue;
        const raw = (this.clock - pulse.startAt) / pulse.duration;
        if (raw < 0 || raw > 1) continue;
        const band = this.bandMap.get(pulse.bandId);
        if (!band) continue;
        const eased = easeInOutCubic(raw);
        const opacity = Math.max(0, Math.min(1, raw / 0.12) * Math.min(1, (1 - raw) / 0.16));
        if (opacity <= 0) continue;
        const color = palette.tones[pulse.tone];
        ctx.fillStyle = color;
        for (let trail = 3; trail >= 1; trail -= 1) {
          const point = pointOnFlowBand(band, clamp(eased - trail * 0.045, 0, 1), 0);
          ctx.globalAlpha = opacity * (0.16 - trail * 0.04);
          ctx.beginPath();
          ctx.arc(point.x, point.y, 2.5 - trail * 0.3, 0, Math.PI * 2);
          ctx.fill();
        }
        const point = pointOnFlowBand(band, eased, 0);
        ctx.globalAlpha = opacity * 0.17;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = opacity * 0.32;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = opacity;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 2.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = opacity * 0.55;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }
}
