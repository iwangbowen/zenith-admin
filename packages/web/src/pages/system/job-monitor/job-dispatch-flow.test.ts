import { describe, expect, it } from 'vitest';
import { buildDispatchFlowLayout, pointOnFlowBand } from './job-dispatch-flow';
import { dispatchEdgeId, type DispatchFlow, type DispatchRoute, type DispatchSampleFlow } from './job-dispatch-model';
import type { DispatchColumn } from './job-dispatch-types';

const station = (id: DispatchColumn['stations'][number]['id'], tone: DispatchColumn['stations'][number]['tone']) => ({
  id,
  title: id,
  summary: '',
  tone,
});

const columns: DispatchColumn[] = [
  { title: '触发源', stations: [station('cron', 'violet'), station('queue', 'cyan')] },
  { title: '调度闸门', stations: [station('scheduled', 'violet'), station('pending', 'cyan')] },
  { title: '执行节点', stations: [station('worker:node:a', 'blue'), station('worker:other', 'neutral')] },
  { title: '结果', stations: [station('success', 'green'), station('failure', 'red')] },
];

const routes: DispatchRoute[] = [
  { from: 'cron', to: 'scheduled', tone: 'violet' },
  { from: 'queue', to: 'pending', tone: 'cyan' },
  { from: 'scheduled', to: 'worker:node:a', tone: 'violet' },
  { from: 'worker:node:a', to: 'success', tone: 'green' },
  { from: 'worker:node:a', to: 'failure', tone: 'red' },
  { from: 'worker:other', to: 'failure', tone: 'red' },
];

const flows = new Map<string, DispatchFlow>([
  [dispatchEdgeId('cron', 'scheduled'), { state: 'running', tone: 'violet', count: 3 }],
  [dispatchEdgeId('queue', 'pending'), { state: 'queued', tone: 'cyan', count: 1 }],
  [dispatchEdgeId('scheduled', 'worker:node:a'), { state: 'running', tone: 'violet', count: 2 }],
]);

const samples = new Map<string, DispatchSampleFlow>([
  [dispatchEdgeId('worker:node:a', 'success'), { tone: 'green', count: 4 }],
  [dispatchEdgeId('worker:node:a', 'failure'), { tone: 'red', count: 1 }],
]);

describe('dispatch flow layout', () => {
  it('derives live band weights from flows, result band weights from samples, and keeps empty routes as guides', () => {
    const layout = buildDispatchFlowLayout({
      columns,
      routes,
      flows,
      samples,
      width: 900,
      height: 420,
      orientation: 'horizontal',
    });
    expect(layout.stations).toHaveLength(8);
    expect(layout.labels.map((label) => label.title)).toEqual(['触发源', '调度闸门', '执行节点', '结果']);
    expect(layout.bands).toHaveLength(routes.length);

    const byId = new Map(layout.bands.map((band) => [band.id, band]));
    const running = byId.get(dispatchEdgeId('cron', 'scheduled'))!;
    expect(running).toMatchObject({ kind: 'live', motion: 'flow', state: 'running', weight: 3, tone: 'violet' });
    expect(running.thickness0).toBeGreaterThan(0);
    expect(running.thickness3).toBeGreaterThan(0);

    const queued = byId.get(dispatchEdgeId('queue', 'pending'))!;
    expect(queued).toMatchObject({ kind: 'live', motion: 'flow', state: 'queued', weight: 1 });
    expect(queued.thickness0).toBeGreaterThan(0);

    const success = byId.get(dispatchEdgeId('worker:node:a', 'success'))!;
    expect(success).toMatchObject({ kind: 'sample', motion: 'static', weight: 4, tone: 'green' });
    const failure = byId.get(dispatchEdgeId('worker:node:a', 'failure'))!;
    expect(failure).toMatchObject({ kind: 'sample', motion: 'static', weight: 1, tone: 'red' });

    const guide = byId.get(dispatchEdgeId('worker:other', 'failure'))!;
    expect(guide).toMatchObject({ weight: 0, kind: 'sample', motion: 'flow' });
    expect(guide.thickness0).toBe(0);
    expect(guide.thickness3).toBe(0);
  });

  it('keeps weighted lanes inside each station block and returns finite curve points', () => {
    const layout = buildDispatchFlowLayout({
      columns,
      routes,
      flows,
      samples,
      width: 900,
      height: 420,
      orientation: 'horizontal',
    });
    for (const band of layout.bands) {
      expect(Number.isFinite(band.length)).toBe(true);
      for (const t of [0, 0.5, 1]) {
        for (const lane of [-0.5, 0, 0.5]) {
          const point = pointOnFlowBand(band, t, lane);
          expect(Number.isFinite(point.x)).toBe(true);
          expect(Number.isFinite(point.y)).toBe(true);
          expect(point.y).toBeGreaterThanOrEqual(0);
          expect(point.y).toBeLessThanOrEqual(420);
        }
      }
    }
    const stations = layout.stations;
    expect(stations.every((item) => item.box.x >= 12 - 1e-6 && item.box.x + item.box.width <= 900 - 12 + 1e-6)).toBe(
      true,
    );
  });

  it('compacts pills on narrow horizontal widths and hides titles when the pill gets too small', () => {
    const wide = buildDispatchFlowLayout({
      columns,
      routes,
      flows,
      samples,
      width: 900,
      height: 420,
      orientation: 'horizontal',
    });
    const narrow = buildDispatchFlowLayout({
      columns,
      routes,
      flows,
      samples,
      width: 460,
      height: 420,
      orientation: 'horizontal',
    });
    const tiny = buildDispatchFlowLayout({
      columns,
      routes,
      flows,
      samples,
      width: 300,
      height: 420,
      orientation: 'horizontal',
    });
    expect(wide.compact).toBe(false);
    expect(wide.stations[0].box.width).toBeGreaterThan(narrow.stations[0].box.width);
    expect(narrow.compact).toBe(true);
    expect(narrow.stations[0]).toMatchObject({ showTitle: true, useShortTitle: true });
    expect(tiny.stations[0].showTitle).toBe(false);
    expect(narrow.bands.map((band) => band.id)).toEqual(wide.bands.map((band) => band.id));
  });

  it('flows top to bottom with horizontal rails when vertical', () => {
    const layout = buildDispatchFlowLayout({
      columns,
      routes,
      flows,
      samples,
      width: 360,
      height: 460,
      orientation: 'vertical',
    });
    expect(layout.stations).toHaveLength(8);
    expect(layout.labels).toHaveLength(4);
    const running = layout.bands.find((band) => band.id === dispatchEdgeId('cron', 'scheduled'))!;
    expect(running.p0.y).toBeLessThan(running.p3.y);
    expect(running.toColumn - running.fromColumn).toBe(1);
    expect(layout.stations.every((item) => item.rail.y1 === item.rail.y2)).toBe(true);
    for (const item of layout.stations) {
      expect(item.box.x).toBeGreaterThanOrEqual(0);
      expect(item.box.x + item.box.width).toBeLessThanOrEqual(360);
    }
  });

  it('routes result samples straight from the gates when the worker column is hidden', () => {
    const hiddenColumns = [columns[0], columns[1], columns[3]];
    const hiddenRoutes: DispatchRoute[] = [
      { from: 'cron', to: 'scheduled', tone: 'violet' },
      { from: 'queue', to: 'pending', tone: 'cyan' },
      { from: 'scheduled', to: 'success', tone: 'green' },
      { from: 'pending', to: 'failure', tone: 'red' },
    ];
    const hiddenSamples = new Map<string, DispatchSampleFlow>([
      [dispatchEdgeId('scheduled', 'success'), { tone: 'green', count: 2 }],
    ]);
    const layout = buildDispatchFlowLayout({
      columns: hiddenColumns,
      routes: hiddenRoutes,
      flows,
      samples: hiddenSamples,
      width: 900,
      height: 420,
      orientation: 'horizontal',
    });
    expect(layout.stations).toHaveLength(6);
    expect(layout.bands).toHaveLength(4);
    const success = layout.bands.find((band) => band.id === dispatchEdgeId('scheduled', 'success'))!;
    expect(success).toMatchObject({ kind: 'sample', motion: 'static', weight: 2, fromColumn: 1, toColumn: 2 });
    expect(layout.bands.some((band) => band.id.includes('worker:'))).toBe(false);
  });
});
