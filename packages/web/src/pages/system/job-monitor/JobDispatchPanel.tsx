import { useCallback, useId, useMemo, useState } from 'react';
import { Group, Panel, Separator, useGroupRef, type Layout } from 'react-resizable-panels';
import { Banner, Button, Card, Empty, RadioGroup, Switch, Tooltip, Typography } from '@douyinfe/semi-ui';
import { Columns2, PanelLeft, PanelRight, Pause, Play } from 'lucide-react';
import {
  JOB_DISPATCH_RECENT_WINDOW_LABEL,
  JOB_DISPATCH_SOURCE_LABELS,
  JOB_DISPATCH_STATUS_LABELS,
  type JobDispatchRun,
  type JobDispatchSchedule,
  type JobDispatchSource,
  type JobMonitorOverview,
} from '@zenith/shared/platform';
import DateTimeText from '@/components/DateTimeText';
import PageLoading from '@/components/PageLoading';
import { RefreshButton } from '@/components/toolbar-controls';
import { useJobDispatchSnapshot } from '@/hooks/queries/job-monitor';
import { useElementSize } from '@/hooks/useElementSize';
import JobDispatchCanvas from './JobDispatchCanvas';
import { DispatchClockProvider } from './JobDispatchClock';
import JobDispatchDetails from './JobDispatchDetails';
import type { DispatchColumn, DispatchStation, DispatchTrigger } from './job-dispatch-types';
import {
  DISPATCH_ENTRIES,
  DISPATCH_GATES,
  DISPATCH_LABELS,
  DISPATCH_RESULTS,
  DISPATCH_SHORT_LABELS,
  OTHER_WORKER,
  RESULT_TONES,
  SOURCE_TONES,
  collectDispatchMotion,
  collectDispatchResultSamples,
  collectDispatchStageFlows,
  dispatchRoutes,
  dispatchWorkers,
  gateFor,
  resultFor,
  workerFor,
  workerNodeId,
  type DispatchNodeId,
  type DispatchSourceLoad,
} from './job-dispatch-model';
import './job-dispatch.css';

const EMPTY_RUNS: readonly JobDispatchRun[] = [];
const EMPTY_PLANS: readonly JobDispatchSchedule[] = [];
const LAYOUT_PRESETS = [
  { value: 'canvas', label: '画布优先', layout: { canvas: 65, detail: 35 } },
  { value: 'balanced', label: '均衡', layout: { canvas: 50, detail: 50 } },
  { value: 'detail', label: '明细优先', layout: { canvas: 38, detail: 62 } },
] as const;
type LayoutPreset = (typeof LAYOUT_PRESETS)[number]['value'];
const DEFAULT_LAYOUT_PRESET: LayoutPreset = 'detail';
const PRESET_ICONS = { canvas: PanelRight, balanced: Columns2, detail: PanelLeft } as const;
const PRESET_OPTIONS = LAYOUT_PRESETS.map((preset) => {
  const Icon = PRESET_ICONS[preset.value];
  return {
    value: preset.value,
    label: (
      <Tooltip content={`${preset.label} · 画布 ${preset.layout.canvas}% / 明细 ${preset.layout.detail}%`}>
        <span className="job-dispatch-layout-option">
          <Icon size={14} aria-hidden="true" />
          <span className="job-dispatch-sr">{preset.label}</span>
        </span>
      </Tooltip>
    ),
  };
});
const SPLIT_LAYOUT = LAYOUT_PRESETS.find((preset) => preset.value === DEFAULT_LAYOUT_PRESET)!.layout;
const GROUP_STYLE = { height: 'auto' } as const;
const CELL_STYLE = { overflow: 'hidden' } as const;

function nextPlanTrigger(plans: readonly JobDispatchSchedule[]): DispatchTrigger | undefined {
  let next: JobDispatchSchedule | undefined;
  for (const plan of plans) {
    if (!plan.enabled || plan.nextAtMs === null) continue;
    if (!next || plan.nextAtMs < (next.nextAtMs ?? Infinity)) next = plan;
  }
  return next && next.nextAtMs !== null ? { title: next.title, atMs: next.nextAtMs } : undefined;
}

export default function JobDispatchPanel({
  overview,
  autoRefresh,
}: Readonly<{ overview: JobMonitorOverview; autoRefresh: boolean }>) {
  const query = useJobDispatchSnapshot(autoRefresh);
  const [motionPaused, setMotionPaused] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [showWorkers, setShowWorkers] = useState(true);
  const workersToggleId = useId();
  const [selected, setSelected] = useState<DispatchNodeId | null>(null);
  const [layoutPreset, setLayoutPreset] = useState<LayoutPreset | undefined>(DEFAULT_LAYOUT_PRESET);
  const groupRef = useGroupRef();
  const workspace = useElementSize<HTMLDivElement>();
  const wide = workspace.width >= 1040;
  const splitOpen = selected !== null && wide;

  const { data, dataUpdatedAt } = query;
  const runs = data?.runs ?? EMPTY_RUNS;
  const plans = data?.schedules ?? EMPTY_PLANS;
  const workerSnapshot = data?.workers.data?.nodes;
  const workers = useMemo(() => dispatchWorkers(workerSnapshot ?? [], runs), [workerSnapshot, runs]);
  const visibleWorkers = useMemo(() => workers.slice(0, 3), [workers]);
  const visibleWorkerIds = useMemo(() => new Set(visibleWorkers.map((worker) => worker.nodeId)), [visibleWorkers]);
  const graphWorkerIds = showWorkers ? visibleWorkerIds : null;
  const asOfMs = data?.asOfMs ?? 0;
  const samples = useMemo(() => collectDispatchResultSamples(runs, graphWorkerIds), [runs, graphWorkerIds]);
  const motions = useMemo(() => collectDispatchMotion(runs, asOfMs, graphWorkerIds), [runs, asOfMs, graphWorkerIds]);
  const routes = useMemo(() => dispatchRoutes(graphWorkerIds), [graphWorkerIds]);
  const business = overview.sources.find((source) => source.key === 'scheduled-dispatch');
  const asyncSource = overview.sources.find((source) => source.key === 'async-task' && source.health !== 'unavailable');
  const queues = data?.queues.available ? data.queues.data : null;
  const queued = queues?.reduce((sum, row) => sum + row.queued, 0);
  const active = queues?.reduce((sum, row) => sum + row.active, 0);
  const businessAvailable = !!(business && business.health !== 'unavailable');
  const sourceLoads = useMemo<Record<JobDispatchSource, DispatchSourceLoad>>(() => {
    const countRuns = (source: JobDispatchSource, status: 'running' | 'pending') =>
      runs.filter((run) => run.source === source && run.status === status).length;
    return {
      system: { running: countRuns('system', 'running'), waiting: countRuns('system', 'pending') },
      cron: { running: countRuns('cron', 'running'), waiting: countRuns('cron', 'pending') },
      business:
        businessAvailable && business
          ? { running: business.counts.running, waiting: business.counts.pending + business.counts.stuck }
          : { running: countRuns('business', 'running'), waiting: countRuns('business', 'pending') },
      queue: { running: active ?? 0, waiting: queued ?? 0 },
      async: asyncSource
        ? { running: asyncSource.counts.running, waiting: asyncSource.counts.pending }
        : { running: 0, waiting: 0 },
    };
  }, [active, asyncSource, business, businessAvailable, queued, runs]);
  const stageFlows = useMemo(
    () => collectDispatchStageFlows(runs, graphWorkerIds, sourceLoads),
    [runs, graphWorkerIds, sourceLoads],
  );
  const flows = stageFlows.flows;

  const columns = useMemo(() => {
    const entryNodes: DispatchStation[] = DISPATCH_ENTRIES.map((source) => {
      const matchingPlans = plans.filter((plan) => plan.source === source);
      const enabledCount = matchingPlans.filter((plan) => plan.enabled).length;
      const nextTrigger = source === 'queue' || source === 'async' ? undefined : nextPlanTrigger(matchingPlans);
      const load = sourceLoads[source];
      let summary: string;
      let secondary: string | undefined;
      if (source === 'queue') {
        summary = queued === undefined ? '队列探测不可用' : `排队 ${queued}`;
        secondary = active === undefined ? undefined : `执行中 ${active}`;
      } else if (source === 'async') {
        summary = asyncSource ? `待领取 ${asyncSource.counts.pending}` : '任务探测不可用';
        secondary = asyncSource ? `执行中 ${asyncSource.counts.running}` : undefined;
      } else {
        const businessSource = source === 'business' && businessAvailable ? business : undefined;
        summary = businessSource
          ? `已到期 ${businessSource.counts.pending} · 超期 ${businessSource.counts.stuck}`
          : `${enabledCount} 项已启用`;
        secondary = nextTrigger ? undefined : '暂无下次执行';
      }
      const state: DispatchStation['state'] = load.running ? 'running' : load.waiting ? 'queued' : undefined;
      return {
        id: source,
        title: JOB_DISPATCH_SOURCE_LABELS[source],
        shortTitle: DISPATCH_SHORT_LABELS[source],
        tone: SOURCE_TONES[source],
        summary,
        secondary,
        nextTrigger,
        state,
        badge: load.running + load.waiting,
        runningCount: load.running,
        waitingCount: load.waiting,
      };
    });
    const gateNodes: DispatchStation[] = DISPATCH_GATES.map((gate) => {
      const load = stageFlows.gates[gate];
      const running = load.running;
      const waiting = load.waiting;
      return {
        id: gate,
        title: DISPATCH_LABELS[gate],
        shortTitle: DISPATCH_SHORT_LABELS[gate],
        summary: `正在执行 ${running}`,
        secondary: `待领取 ${waiting}`,
        tone: gate === 'scheduled' ? 'violet' : 'cyan',
        state: running ? 'running' : waiting ? 'queued' : undefined,
        badge: running + waiting,
      };
    });
    const graphColumns: DispatchColumn[] = [
      { title: '触发源', shortTitle: '来源', stations: entryNodes },
      { title: '调度闸门', shortTitle: '闸门', stations: gateNodes },
    ];
    if (showWorkers) {
      const workerNodes: DispatchStation[] = visibleWorkers.map((worker) => {
        const inbound = stageFlows.workerInbound.get(workerNodeId(worker.nodeId)) ?? 0;
        const heartbeat = worker.runningJobCount === inbound ? undefined : `心跳运行中 ${worker.runningJobCount}`;
        return {
          id: workerNodeId(worker.nodeId),
          title: worker.hostname,
          shortTitle: String(worker.pid),
          summary: worker.stale ? `调度在途 ${inbound} · 心跳失联` : `调度在途 ${inbound}`,
          secondary: heartbeat ? `PID ${worker.pid} · ${heartbeat}` : `PID ${worker.pid}`,
          state: worker.stale ? 'stale' : inbound ? 'running' : undefined,
          tone: worker.stale ? 'neutral' : 'blue',
          badge: inbound,
        };
      });
      const other = stageFlows.workerInbound.get(OTHER_WORKER) ?? 0;
      workerNodes.push({
        id: OTHER_WORKER,
        title: '其他执行记录',
        shortTitle: '其他',
        tone: 'neutral',
        summary: `调度在途 ${other}`,
        secondary:
          workers.length > visibleWorkers.length
            ? `另有 ${workers.length - visibleWorkers.length} 个节点`
            : '执行节点未记录或未匹配',
        state: other ? 'running' : undefined,
        badge: other,
      });
      graphColumns.push({ title: '执行节点', shortTitle: '执行', stations: workerNodes });
    }
    const resultNodes: DispatchStation[] = DISPATCH_RESULTS.map((result) => {
      const list = runs.filter((run) => resultFor(run.status) === result);
      const timeouts = result === 'failure' ? list.filter((run) => run.status === 'timeout').length : 0;
      return {
        id: result,
        title: DISPATCH_LABELS[result],
        shortTitle: DISPATCH_SHORT_LABELS[result],
        tone: RESULT_TONES[result],
        summary: `${JOB_DISPATCH_RECENT_WINDOW_LABEL}样本 ${list.length}`,
        secondary: timeouts > 0 ? `含超时 ${timeouts}` : undefined,
        badge: list.length,
      };
    });
    graphColumns.push({ title: '结果', shortTitle: '结果', stations: resultNodes });
    return graphColumns;
  }, [
    active,
    asyncSource,
    business,
    businessAvailable,
    plans,
    queued,
    runs,
    showWorkers,
    sourceLoads,
    stageFlows,
    visibleWorkers,
    workers.length,
  ]);

  const selectedRuns = useMemo(
    () =>
      selected === null
        ? EMPTY_RUNS
        : runs.filter(
            (run) =>
              selected === run.source ||
              selected === gateFor(run.source) ||
              selected === resultFor(run.status) ||
              (run.nodeId !== null && selected === workerNodeId(run.nodeId)) ||
              (selected === OTHER_WORKER && workerFor(run, visibleWorkerIds) === OTHER_WORKER),
          ),
    [runs, selected, visibleWorkerIds],
  );
  const selectedPlans = useMemo(
    () =>
      selected === null ? EMPTY_PLANS : plans.filter((plan) => selected === plan.source || selected === 'scheduled'),
    [plans, selected],
  );
  const selectedWorkers = useMemo(
    () =>
      selected?.startsWith('worker:')
        ? workers.filter(
            (worker) =>
              selected === workerNodeId(worker.nodeId) ||
              (selected === OTHER_WORKER && !visibleWorkerIds.has(worker.nodeId)),
          )
        : [],
    [selected, visibleWorkerIds, workers],
  );
  const activeStation = columns.flatMap((column) => column.stations).find((node) => node.id === selected);
  const selectedWorker = selected === OTHER_WORKER ? undefined : selectedWorkers[0];
  const detailRoot: DispatchStation | null =
    selected === null
      ? null
      : {
          id: selected,
          title: selectedWorker
            ? `${selectedWorker.hostname} / ${selectedWorker.pid}`
            : (activeStation?.title ?? '执行节点'),
          summary:
            activeStation?.summary ??
            (selectedWorker
              ? selectedWorker.stale
                ? '心跳失联'
                : `心跳运行中 ${selectedWorker.runningJobCount}`
              : '节点不在本次快照'),
          tone: activeStation?.tone ?? 'neutral',
        };
  const animationsPaused = motionPaused || !autoRefresh || query.isError;
  const selectNode = useCallback((id: DispatchNodeId | null) => setSelected(id), []);
  const handleLayoutChanged = useCallback((layout: Layout, meta: { isUserInteraction: boolean }) => {
    if (!meta.isUserInteraction || layout.detail === undefined) return;
    const matched = LAYOUT_PRESETS.find((preset) => Math.abs(preset.layout.detail - layout.detail) < 0.5);
    setLayoutPreset(matched?.value);
  }, []);
  const applyLayoutPreset = (value: string | number | boolean) => {
    const preset = LAYOUT_PRESETS.find((item) => item.value === value);
    if (!preset || !splitOpen) return;
    setLayoutPreset(preset.value);
    groupRef.current?.setLayout({ ...preset.layout });
  };
  const refresh = () => {
    setManualRefreshing(true);
    void query.refetch().finally(() => setManualRefreshing(false));
  };

  return (
    <Card
      className="job-dispatch-panel"
      title={
        <span className="job-dispatch-title">
          <span>实时调度拓扑</span>
          <span className="job-dispatch-update">
            <span className="job-dispatch-live" data-live={autoRefresh && !query.isError} data-static="true">
              <i aria-hidden="true" />
              {autoRefresh ? '实时' : '已停止刷新'}
            </span>
            <Typography.Text type="tertiary" size="small">
              {autoRefresh ? '每 2 秒更新' : '自动刷新已关闭'}
            </Typography.Text>
          </span>
        </span>
      }
      headerExtraContent={
        <div className="job-dispatch-toolbar">
          <div className="job-dispatch-toolbar__group">
            <label htmlFor={workersToggleId} title="在拓扑中显示执行节点">
              <Typography.Text size="small" type="tertiary">
                执行节点
              </Typography.Text>
            </label>
            <Switch
              id={workersToggleId}
              size="small"
              checked={showWorkers}
              onChange={(checked) => {
                setShowWorkers(checked);
                if (!checked && selected?.startsWith('worker:')) setSelected(null);
              }}
            />
          </div>
          {wide && (
            <div className="job-dispatch-toolbar__group">
              <Typography.Text size="small" type="tertiary">
                布局
              </Typography.Text>
              <RadioGroup
                aria-label="左右宽度布局"
                type="button"
                buttonSize="small"
                options={PRESET_OPTIONS}
                value={layoutPreset}
                disabled={!splitOpen}
                onChange={(event) => applyLayoutPreset(event.target.value)}
              />
            </div>
          )}
          <div className="job-dispatch-toolbar__actions">
            <Tooltip content={!autoRefresh ? '自动刷新关闭时动效暂停' : motionPaused ? '继续动效' : '暂停动效'}>
              <span className="job-dispatch-action-wrap">
                <Button
                  type="tertiary"
                  size="small"
                  aria-pressed={motionPaused}
                  disabled={!autoRefresh}
                  aria-label={motionPaused ? '继续动效' : '暂停动效'}
                  icon={motionPaused ? <Play size={14} /> : <Pause size={14} />}
                  onClick={() => setMotionPaused((value) => !value)}
                />
              </span>
            </Tooltip>
            <Tooltip content="刷新快照">
              <span className="job-dispatch-action-wrap">
                <RefreshButton size="small" onClick={refresh} loading={manualRefreshing}>
                  <span className="job-dispatch-sr">刷新</span>
                </RefreshButton>
              </span>
            </Tooltip>
          </div>
        </div>
      }
    >
      {query.isError && (
        <Banner type="warning" closeIcon={null} description={query.error?.message ?? '调度拓扑刷新失败'} />
      )}
      {data && (!data.queues.available || !data.workers.available) && (
        <Banner
          type="warning"
          closeIcon={null}
          description={
            !data.queues.available && !data.workers.available
              ? '队列和 Worker 探测暂不可用'
              : !data.queues.available
                ? '队列探测暂不可用'
                : 'Worker 探测暂不可用'
          }
        />
      )}
      <div ref={workspace.ref} className="job-dispatch-workspace" data-split={splitOpen}>
        {data && (
          <Group
            id="job-dispatch-workspace"
            orientation="horizontal"
            className="job-dispatch-group"
            groupRef={groupRef}
            defaultLayout={SPLIT_LAYOUT}
            onLayoutChanged={handleLayoutChanged}
            style={GROUP_STYLE}
          >
            {(!selected || wide) && (
              <Panel id="canvas" minSize="25" defaultSize="45" className="job-dispatch-cell" style={CELL_STYLE}>
                <DispatchClockProvider asOfMs={asOfMs} syncedAt={dataUpdatedAt} running={autoRefresh}>
                  <JobDispatchCanvas
                    columns={columns}
                    routes={routes}
                    motions={motions}
                    flows={flows}
                    samples={samples}
                    paused={animationsPaused}
                    selectedId={selected}
                    onSelect={selectNode}
                    asOfMs={asOfMs}
                  />
                </DispatchClockProvider>
              </Panel>
            )}
            {detailRoot && wide && (
              <Separator id="divider" className="job-dispatch-resize-handle" aria-label="拖动调整画布与明细宽度" />
            )}
            {detailRoot && (
              <Panel id="detail" minSize="28" defaultSize="55" className="job-dispatch-cell" style={CELL_STYLE}>
                <JobDispatchDetails
                  key={detailRoot.id}
                  root={detailRoot}
                  schedules={selectedPlans}
                  runs={selectedRuns}
                  workers={selectedWorkers}
                  queues={data.queues}
                  business={business}
                  asOfMs={asOfMs}
                  timeZone={data.timeZone}
                  paused={animationsPaused}
                  onBack={() => setSelected(null)}
                />
              </Panel>
            )}
          </Group>
        )}
      </div>
      {!data ? (
        query.isPending ? (
          <PageLoading inline />
        ) : (
          <Empty description="暂无调度快照" />
        )
      ) : (
        <div className="job-dispatch-recent">
          <div className="job-dispatch-recent__header">
            <Typography.Text strong>近期运行记录</Typography.Text>
            <Typography.Text type="tertiary" size="small">
              点击定位到对应来源节点
            </Typography.Text>
          </div>
          {runs.length > 0 ? (
            <ul>
              {runs.slice(0, 4).map((run) => (
                <li key={run.key} data-selected={selected === run.source || undefined}>
                  <span className="job-dispatch-recent__time">
                    <DateTimeText value={run.observedAt} mode="absolute" />
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(run.source);
                      if (!wide) workspace.ref.current?.scrollIntoView({ block: 'start' });
                    }}
                    title={`${run.title} · ${run.key}`}
                  >
                    <i className="job-dispatch-recent__dot" data-tone={SOURCE_TONES[run.source]} aria-hidden="true" />
                    <span className="job-dispatch-recent__title">{run.title}</span>
                    <span className="job-dispatch-recent__key">{run.key}</span>
                  </button>
                  <span className="job-dispatch-recent__status" data-status={run.status}>
                    {JOB_DISPATCH_STATUS_LABELS[run.status]}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Typography.Text type="tertiary" size="small">
              暂无近期运行记录
            </Typography.Text>
          )}
        </div>
      )}
    </Card>
  );
}
