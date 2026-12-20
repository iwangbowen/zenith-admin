import { useEffect, useMemo, useRef, useState } from 'react';
import { useElementSize } from '@/hooks/useElementSize';
import { useIsMobile, useMediaQuery } from '@/hooks/useMediaQuery';
import { useDispatchNow } from './job-dispatch-clock-context';
import { buildDispatchFlowLayout } from './job-dispatch-flow';
import { DispatchFlowScene, readFlowPalette, type FlowFocusState } from './job-dispatch-renderer';
import type {
  DispatchFlow, DispatchMotion, DispatchNodeId, DispatchRoute, DispatchSampleFlow,
} from './job-dispatch-model';
import type { DispatchColumn, DispatchStation, DispatchTrigger } from './job-dispatch-types';
import { formatAge } from './job-monitor-shared';

export type JobDispatchCanvasProps = Readonly<{
  columns: readonly DispatchColumn[];
  routes: readonly DispatchRoute[];
  motions: ReadonlyMap<string, readonly DispatchMotion[]>;
  flows?: ReadonlyMap<string, DispatchFlow>;
  samples?: ReadonlyMap<string, DispatchSampleFlow>;
  paused: boolean;
  selectedId?: DispatchNodeId | null;
  onSelect?: (id: DispatchNodeId | null) => void;
  asOfMs: number;
}>;

const EMPTY_FLOWS: ReadonlyMap<string, DispatchFlow> = new Map();
const EMPTY_SAMPLES: ReadonlyMap<string, DispatchSampleFlow> = new Map();
const EMPTY_STATIONS: readonly DispatchStation[] = [];
const HISTORY_LIMIT = 30;
const POPOVER_WIDTH = 224;

type HistoryTuple = readonly [running: number, waiting: number, events: number];

function triggerLabel(trigger: DispatchTrigger, now: number) {
  const seconds = Math.ceil((trigger.atMs - now) / 1000);
  return seconds > 0 ? `${trigger.title} · ${formatAge(seconds)}` : `${trigger.title} · 等待触发`;
}

/** 每收到一次新快照追加一个采样，供底部 60 秒趋势条使用。 */
function useRollingHistory(asOfMs: number, running: number, waiting: number, events: number) {
  const [history, setHistory] = useState<{ key: number; samples: HistoryTuple[] }>({ key: 0, samples: [] });
  useEffect(() => {
    if (!asOfMs) return;
    setHistory((previous) => {
      if (previous.key === asOfMs) return previous;
      return {
        key: asOfMs,
        samples: [...previous.samples.slice(-(HISTORY_LIMIT - 1)), [running, waiting, events] as const],
      };
    });
  }, [asOfMs, running, waiting, events]);
  const current = useMemo<HistoryTuple>(() => [running, waiting, events], [running, waiting, events]);
  return useMemo(() => (history.key === asOfMs
    ? history.samples
    : [...history.samples.slice(-(HISTORY_LIMIT - 1)), current]), [history, asOfMs, current]);
}

function MiniSparkline({ values }: Readonly<{ values: readonly number[] }>) {
  const max = Math.max(1, ...values);
  return (
    <span className="job-dispatch-stat__spark" aria-hidden="true">
      {values.map((value, index) => (
        <i key={index} style={{ height: `${Math.max(6, Math.round((value / max) * 100))}%` }} />
      ))}
    </span>
  );
}

export default function JobDispatchCanvas({
  columns, routes, motions, flows = EMPTY_FLOWS, samples = EMPTY_SAMPLES, paused,
  selectedId = null, onSelect, asOfMs,
}: JobDispatchCanvasProps) {
  const vertical = useIsMobile();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const field = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<DispatchFlowScene | null>(null);
  const paletteKeyRef = useRef('');
  const [hoveredId, setHoveredId] = useState<DispatchNodeId | null>(null);
  const [chipHoverId, setChipHoverId] = useState<DispatchNodeId | null>(null);
  const [sourceFilterId, setSourceFilterId] = useState<DispatchNodeId | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const [visible, setVisible] = useState(true);
  const [pageVisible, setPageVisible] = useState(() => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'));
  const now = useDispatchNow();

  const layout = useMemo(() => buildDispatchFlowLayout({
    columns, routes, flows, samples, width: field.width, height: field.height,
    orientation: vertical ? 'vertical' : 'horizontal',
  }), [columns, routes, flows, samples, field.width, field.height, vertical]);

  const stationsById = useMemo(() => {
    const map = new Map<DispatchNodeId, DispatchStation>();
    for (const column of columns) for (const station of column.stations) map.set(station.id, station);
    return map;
  }, [columns]);
  const geometryById = useMemo(() => new Map(layout.stations.map((station) => [station.id, station])), [layout]);

  const sourceStations = columns[0]?.stations ?? EMPTY_STATIONS;
  const runningTotal = sourceStations.reduce((sum, station) => sum + (station.runningCount ?? 0), 0);
  const waitingTotal = sourceStations.reduce((sum, station) => sum + (station.waitingCount ?? 0), 0);
  const eventStats = useMemo(() => {
    let total = 0;
    let failures = 0;
    for (const list of motions.values()) {
      for (const motion of list) {
        total += 1;
        if (motion.tone === 'red') failures += 1;
      }
    }
    return { total, failures };
  }, [motions]);
  const history = useRollingHistory(asOfMs, runningTotal, waitingTotal, eventStats.total);
  const sparks = useMemo(() => ({
    running: history.map((sample) => sample[0]),
    waiting: history.map((sample) => sample[1]),
    events: history.map((sample) => sample[2]),
  }), [history]);

  const sourceFocus = chipHoverId ?? sourceFilterId;
  const activeSource = sourceFocus && sourceStations.some((station) => station.id === sourceFocus) ? sourceFocus : null;

  const dimmedStations = useMemo(() => {
    const dimmed = new Set<DispatchNodeId>();
    if (selectedId && stationsById.has(selectedId)) {
      const related = new Set<DispatchNodeId>([selectedId]);
      for (const route of routes) {
        if (route.from === selectedId || route.to === selectedId) {
          related.add(route.from);
          related.add(route.to);
        }
      }
      for (const id of stationsById.keys()) if (!related.has(id)) dimmed.add(id);
      return dimmed;
    }
    if (!hoveredId && activeSource) {
      for (const station of sourceStations) if (station.id !== activeSource) dimmed.add(station.id);
    }
    return dimmed;
  }, [selectedId, hoveredId, activeSource, stationsById, routes, sourceStations]);

  const hoveredStation = hoveredId ? stationsById.get(hoveredId) : undefined;
  const hoveredGeometry = hoveredId ? geometryById.get(hoveredId) : undefined;

  // 场景生命周期：创建 / 销毁
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = new DispatchFlowScene(canvas);
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
      paletteKeyRef.current = '';
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.resize(field.width, field.height);
  }, [field.width, field.height]);

  useEffect(() => {
    sceneRef.current?.setLayout(layout);
  }, [layout]);

  // 主题色变量会随主题切换 / 主题色变化更新到 CSS 自定义属性，重新读取后交给 Canvas
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => setThemeTick((tick) => tick + 1));
    observer.observe(document.body, { attributes: true, attributeFilter: ['theme-mode', 'style', 'class'] });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = field.ref.current;
    const scene = sceneRef.current;
    if (!element || !scene) return;
    const palette = readFlowPalette(element);
    const key = `${palette.guide}|${Object.values(palette.tones).join('|')}`;
    if (paletteKeyRef.current === key) return;
    paletteKeyRef.current = key;
    scene.setPalette(palette);
  }, [themeTick, field.width, field.height, field.ref]);

  useEffect(() => {
    const focus: FlowFocusState = { selectedId, hoveredId, sourceId: activeSource };
    sceneRef.current?.setFocus(focus);
  }, [selectedId, hoveredId, activeSource]);

  useEffect(() => {
    if (paused || reducedMotion) return;
    sceneRef.current?.enqueueMotions(motions);
  }, [motions, paused, reducedMotion]);

  useEffect(() => {
    const element = field.ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setVisible(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [field.ref]);

  useEffect(() => {
    const onChange = () => setPageVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.setStatic(reducedMotion);
    scene.setRunning(!paused && !reducedMotion && visible && pageVisible);
  }, [paused, reducedMotion, visible, pageVisible]);

  const popoverStyle = useMemo(() => {
    if (!hoveredGeometry) return undefined;
    const box = hoveredGeometry.box;
    const maxLeft = Math.max(8, field.width - POPOVER_WIDTH - 8);
    const left = Math.min(maxLeft, Math.max(8, box.x + box.width / 2 - POPOVER_WIDTH / 2));
    const below = box.y + box.height / 2 < field.height * 0.52;
    const top = below ? box.y + box.height + 7 : box.y - 7;
    return { left, top, transform: below ? 'none' : 'translateY(-100%)' };
  }, [hoveredGeometry, field.width, field.height]);

  const narrow = field.width > 0 && field.width < 680;

  return (
    <div className="job-dispatch-graph" data-vertical={vertical} data-paused={paused}
      data-reduced-motion={reducedMotion || undefined} data-narrow={narrow ? 'true' : undefined}>
      <div className="job-dispatch-hero">
        <div className="job-dispatch-hero__main">
          <span className="job-dispatch-hero__number">{runningTotal + waitingTotal}</span>
          <span className="job-dispatch-hero__unit">在途</span>
          {eventStats.total > 0 && <span className="job-dispatch-hero__delta">近 6 秒 +{eventStats.total} 事件</span>}
        </div>
        <span className="job-dispatch-hero__caption">
          当前在途 = 执行中 {runningTotal} + 待领取 {waitingTotal} · 每 2 秒刷新 · 点击节点查看明细
        </span>
        <div className="job-dispatch-hero__aside" aria-hidden="true">
          <span>亮粒子 = 真实调度事件</span>
          <span>结果侧带宽 = 近期运行样本</span>
        </div>
      </div>
      <div ref={field.ref} className="job-dispatch-field"
        onClick={() => { if (selectedId !== null) onSelect?.(null); }}>
        <canvas ref={canvasRef} className="job-dispatch-field__canvas" aria-hidden="true" />
        {layout.labels.map((label) => (
          <span key={label.columnIndex} className="job-dispatch-stage-label" aria-hidden="true"
            style={{ left: label.box.x, top: label.box.y, width: label.box.width, textAlign: label.align }}>
            {label.title}
          </span>
        ))}
        {layout.stations.map((geometry) => {
          const station = stationsById.get(geometry.id);
          if (!station) return null;
          const titleText = geometry.showTitle
            ? (geometry.useShortTitle ? station.shortTitle ?? station.title : station.title)
            : undefined;
          const selected = selectedId === geometry.id;
          const accessibleTitle = `${station.title}：${station.summary}${station.secondary ? `，${station.secondary}` : ''}`;
          return (
            <button key={geometry.id} type="button" className="job-dispatch-pill"
              data-tone={station.tone} data-status={station.state}
              data-selected={selected || undefined} data-dimmed={dimmedStations.has(geometry.id) || undefined}
              data-compact={geometry.compact || undefined}
              aria-label={accessibleTitle} aria-current={selected ? 'true' : undefined}
              style={{ left: geometry.box.x, top: geometry.box.y, width: geometry.box.width, height: geometry.box.height }}
              onClick={(event) => {
                event.stopPropagation();
                onSelect?.(geometry.id);
              }}
              onMouseEnter={() => setHoveredId(geometry.id)}
              onMouseLeave={() => setHoveredId((current) => (current === geometry.id ? null : current))}
              onFocus={() => setHoveredId(geometry.id)}
              onBlur={() => setHoveredId((current) => (current === geometry.id ? null : current))}>
              <i className="job-dispatch-pill__dot" aria-hidden="true" />
              {titleText && <span className="job-dispatch-pill__title">{titleText}</span>}
              {station.badge !== undefined && <span className="job-dispatch-pill__badge">{station.badge}</span>}
            </button>
          );
        })}
        <p className="job-dispatch-sr">
          当前在途 {runningTotal + waitingTotal} 个作业（执行中 {runningTotal}，待领取 {waitingTotal}），近 6 秒 {eventStats.total} 个调度事件。
          {sourceStations.map((station) => `${station.title}：${station.summary}`).join('；')}
        </p>
        {hoveredStation && hoveredId !== selectedId && popoverStyle && (
          <div className="job-dispatch-popover" role="tooltip" style={popoverStyle}>
            <strong>{hoveredStation.title}</strong>
            <span className="job-dispatch-popover__line">{hoveredStation.summary}</span>
            {hoveredStation.secondary && <span className="job-dispatch-popover__line" data-muted="true">{hoveredStation.secondary}</span>}
            {hoveredStation.nextTrigger && (
              <span className="job-dispatch-popover__line" data-muted="true">{triggerLabel(hoveredStation.nextTrigger, now)}</span>
            )}
            <span className="job-dispatch-popover__hint">点击查看明细</span>
          </div>
        )}
      </div>
      {sourceStations.length > 0 && (
        <div className="job-dispatch-legend">
          {sourceStations.map((source) => (
            <button key={source.id} type="button" className="job-dispatch-chip"
              data-tone={source.tone}
              data-active={sourceFilterId === source.id || undefined}
              data-hovered={chipHoverId === source.id || undefined}
              aria-pressed={sourceFilterId === source.id}
              onClick={() => setSourceFilterId((current) => (current === source.id ? null : source.id))}
              onMouseEnter={() => setChipHoverId(source.id)}
              onMouseLeave={() => setChipHoverId((current) => (current === source.id ? null : current))}
              onFocus={() => setChipHoverId(source.id)}
              onBlur={() => setChipHoverId((current) => (current === source.id ? null : current))}>
              <i className="job-dispatch-chip__dot" aria-hidden="true" />
              <span>{source.title}</span>
            </button>
          ))}
          <span className="job-dispatch-legend__hint">悬停预览来源 · 点击筛选</span>
        </div>
      )}
      <div className="job-dispatch-stats" title="趋势为前端近 60 秒滚动采样（每 2 秒刷新）">
        <div className="job-dispatch-stat">
          <span className="job-dispatch-stat__label">执行中</span>
          <span className="job-dispatch-stat__value">{runningTotal}<small>个</small></span>
          <MiniSparkline values={sparks.running} />
        </div>
        <div className="job-dispatch-stat">
          <span className="job-dispatch-stat__label">待领取 / 排队</span>
          <span className="job-dispatch-stat__value">{waitingTotal}<small>个</small></span>
          <MiniSparkline values={sparks.waiting} />
        </div>
        <div className="job-dispatch-stat">
          <span className="job-dispatch-stat__label">近 6 秒事件</span>
          <span className="job-dispatch-stat__value">
            {eventStats.total}<small>次</small>
            {eventStats.failures > 0 && <span className="job-dispatch-stat__alert">含异常 {eventStats.failures}</span>}
          </span>
          <MiniSparkline values={sparks.events} />
        </div>
      </div>
    </div>
  );
}
