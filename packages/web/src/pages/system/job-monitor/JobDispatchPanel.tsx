import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Banner, Button, Card, Empty, Space, Switch, Typography } from '@douyinfe/semi-ui';
import {
  JOB_DISPATCH_SOURCE_LABELS, JOB_DISPATCH_STATUS_LABELS, type JobDispatchRun, type JobDispatchSchedule,
  type JobMonitorOverview,
} from '@zenith/shared/platform';
import DateTimeText from '@/components/DateTimeText';
import PageLoading from '@/components/PageLoading';
import { RefreshButton } from '@/components/toolbar-controls';
import { useJobDispatchSnapshot } from '@/hooks/queries/job-monitor';
import JobDispatchCanvas, { type DispatchColumn, type DispatchStation } from './JobDispatchCanvas';
import JobDispatchDetails from './JobDispatchDetails';
import {
  DISPATCH_ENTRIES, DISPATCH_GATES, DISPATCH_LABELS, DISPATCH_RESULTS, OTHER_WORKER, RESULT_TONES, SOURCE_TONES,
  collectDispatchMotion, dispatchRoutes, dispatchWorkers, gateFor, resultFor, workerFor, workerNodeId,
  type DispatchNodeId,
} from './job-dispatch-model';
import { formatAge } from './job-monitor-shared';
import './job-dispatch.css';

const EMPTY_RUNS: readonly JobDispatchRun[] = [];
const EMPTY_PLANS: readonly JobDispatchSchedule[] = [];

function nextPlan(plans: readonly JobDispatchSchedule[], now: number) {
  const next = plans.find(plan => plan.nextAtMs !== null);
  if (!next || next.nextAtMs === null) return '暂无下次执行';
  const seconds = Math.ceil((next.nextAtMs - now) / 1000);
  return seconds > 0 ? `${next.title} · ${formatAge(seconds)}` : `${next.title} · 等待触发`;
}

export default function JobDispatchPanel({ overview, autoRefresh }: Readonly<{ overview: JobMonitorOverview; autoRefresh: boolean }>) {
  const query = useJobDispatchSnapshot(autoRefresh);
  const [paused, setPaused] = useState(false);
  const [showWorkers, setShowWorkers] = useState(false);
  const workersToggleId = useId();
  const [selected, setSelected] = useState<DispatchNodeId | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (!autoRefresh) return;
    const handle = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(handle);
  }, [autoRefresh]);

  const { data, dataUpdatedAt } = query;
  const runs = data?.runs ?? EMPTY_RUNS;
  const plans = data?.schedules ?? EMPTY_PLANS;
  const workerSnapshot = data?.workers.data?.nodes;
  const workers = useMemo(() => dispatchWorkers(workerSnapshot ?? [], runs), [workerSnapshot, runs]);
  const visibleWorkers = useMemo(() => workers.slice(0, 3), [workers]);
  const visibleWorkerIds = useMemo(() => new Set(visibleWorkers.map(worker => worker.nodeId)), [visibleWorkers]);
  const graphWorkerIds = showWorkers ? visibleWorkerIds : null;
  const asOfMs = data?.asOfMs ?? 0;
  const now = asOfMs + (autoRefresh ? Math.max(0, clock - dataUpdatedAt) : 0);
  const motions = useMemo(() => collectDispatchMotion(runs, asOfMs, graphWorkerIds), [runs, asOfMs, graphWorkerIds]);
  const routes = useMemo(() => dispatchRoutes(graphWorkerIds), [graphWorkerIds]);
  const business = overview.sources.find(source => source.key === 'scheduled-dispatch');
  const asyncSource = overview.sources.find(source => source.key === 'async-task' && source.health !== 'unavailable');
  const queues = data?.queues.available ? data.queues.data : null;
  const queued = queues?.reduce((sum, row) => sum + row.queued, 0);
  const active = queues?.reduce((sum, row) => sum + row.active, 0);

  const columns = useMemo(() => {
    const entryNodes: DispatchStation[] = DISPATCH_ENTRIES.map(source => {
      const matchingPlans = plans.filter(plan => plan.source === source);
      const enabledCount = matchingPlans.filter(plan => plan.enabled).length;
      return {
        id: source, title: JOB_DISPATCH_SOURCE_LABELS[source], tone: SOURCE_TONES[source],
        summary: source === 'queue' ? (queued === undefined ? '队列探测不可用' : `排队 ${queued}`)
          : source === 'async' ? (asyncSource ? `待领取 ${asyncSource.counts.pending}` : '任务探测不可用')
            : source === 'business' && business && business.health !== 'unavailable'
              ? `已到期 ${business.counts.pending} · 超期 ${business.counts.stuck}` : `${enabledCount} 项已启用`,
        secondary: source === 'queue' ? (active === undefined ? undefined : `执行中 ${active}`)
            : source === 'async' ? (asyncSource ? `执行中 ${asyncSource.counts.running}` : undefined)
              : nextPlan(matchingPlans, now),
      };
    });
    const gateNodes: DispatchStation[] = DISPATCH_GATES.map(gate => {
      const list = runs.filter(run => gateFor(run.source) === gate);
      const executing = list.filter(run => run.status === 'running').length;
      const waiting = list.filter(run => run.status === 'pending').length;
      return { id: gate, title: DISPATCH_LABELS[gate], summary: `正在执行 ${executing}`, secondary: `待领取样本 ${waiting}`,
        tone: gate === 'scheduled' ? 'violet' : 'cyan', state: executing ? 'running' : waiting ? 'queued' : undefined };
    });
    const graphColumns: DispatchColumn[] = [{ stations: entryNodes }, { stations: gateNodes }];
    if (showWorkers) {
      const workerNodes: DispatchStation[] = visibleWorkers.map(worker => ({
        id: workerNodeId(worker.nodeId), title: worker.hostname,
        summary: worker.stale ? '心跳失联' : `运行中 ${worker.runningJobCount}`, secondary: `PID ${worker.pid}`,
        state: worker.stale ? 'stale' : worker.runningJobCount ? 'running' : undefined, tone: worker.stale ? 'neutral' : 'blue',
      }));
      const other = runs.filter(run => workerFor(run, visibleWorkerIds) === OTHER_WORKER && run.status === 'running').length;
      workerNodes.push({ id: OTHER_WORKER, title: '其他执行记录', tone: 'neutral', summary: `运行样本 ${other}`,
        secondary: workers.length > visibleWorkers.length ? `另有 ${workers.length - visibleWorkers.length} 个节点` : '执行节点未记录或未匹配' });
      graphColumns.push({ stations: workerNodes });
    }
    const resultNodes: DispatchStation[] = DISPATCH_RESULTS.map(result => ({
      id: result, title: DISPATCH_LABELS[result], tone: RESULT_TONES[result],
      summary: `近期样本 ${runs.filter(run => resultFor(run.status) === result).length}`,
    }));
    graphColumns.push({ stations: resultNodes });
    return graphColumns;
  }, [active, asyncSource, business, now, plans, queued, runs, showWorkers, visibleWorkerIds, visibleWorkers, workers.length]);
  const selectedRuns = useMemo(() => selected === null ? EMPTY_RUNS : runs.filter(run => selected === run.source || selected === gateFor(run.source)
    || selected === resultFor(run.status) || (run.nodeId !== null && selected === workerNodeId(run.nodeId))
    || (selected === OTHER_WORKER && workerFor(run, visibleWorkerIds) === OTHER_WORKER)), [runs, selected, visibleWorkerIds]);
  const selectedPlans = useMemo(() => selected === null ? EMPTY_PLANS : plans.filter(plan => selected === plan.source || selected === 'scheduled'), [plans, selected]);
  const selectedWorkers = useMemo(() => selected?.startsWith('worker:') ? workers.filter(worker => selected === workerNodeId(worker.nodeId)
    || (selected === OTHER_WORKER && !visibleWorkerIds.has(worker.nodeId))) : [], [selected, visibleWorkerIds, workers]);
  const activeStation = columns.flatMap(column => column.stations).find(node => node.id === selected);
  const selectedWorker = selected === OTHER_WORKER ? undefined : selectedWorkers[0];
  const detailRoot: DispatchStation | null = selected === null ? null : {
    id: selected, title: selectedWorker ? `${selectedWorker.hostname} / ${selectedWorker.pid}` : activeStation?.title ?? '执行节点',
    summary: activeStation?.summary ?? (selectedWorker
      ? selectedWorker.stale ? '心跳失联' : `运行中 ${selectedWorker.runningJobCount}`
      : '节点不在本次快照'),
    tone: activeStation?.tone ?? 'neutral',
  };

  return (
    <Card className="job-dispatch-panel" title="实时调度拓扑" headerExtraContent={
      <Space wrap spacing={8}>
        <Typography.Text type="tertiary" size="small">{autoRefresh ? '运行记录每 2 秒更新' : '自动刷新已关闭'}</Typography.Text>
        <Space spacing={4}>
          <label htmlFor={workersToggleId}><Typography.Text size="small">显示执行节点</Typography.Text></label>
          <Switch id={workersToggleId} size="small" checked={showWorkers} onChange={checked => {
            setShowWorkers(checked);
            if (!checked && selected?.startsWith('worker:')) setSelected(null);
          }} />
        </Space>
        <Button theme="borderless" size="small" onClick={() => setPaused(value => !value)}>{paused ? '继续动效' : '暂停动效'}</Button>
        <RefreshButton size="small" onClick={() => { void query.refetch(); }} loading={query.isFetching} />
      </Space>
    }>
      {query.isError && <Banner type="warning" closeIcon={null} description={query.error?.message ?? '调度拓扑刷新失败'} />}
      {data && (!data.queues.available || !data.workers.available) && <Banner type="warning" closeIcon={null}
        description={!data.queues.available && !data.workers.available ? '队列和 Worker 探测暂不可用' : !data.queues.available ? '队列探测暂不可用' : 'Worker 探测暂不可用'} />}
      {!data ? (query.isPending ? <PageLoading inline /> : <Empty description="暂无调度快照" />) : (
        <>
          <div ref={canvasRef}>
            {detailRoot ? <JobDispatchDetails key={detailRoot.id} root={detailRoot}
              schedules={selectedPlans} runs={selectedRuns} workers={selectedWorkers} queues={data.queues}
              business={business} asOfMs={asOfMs} timeZone={data.timeZone}
              paused={paused || !autoRefresh || query.isError} onBack={() => setSelected(null)} />
              : <JobDispatchCanvas columns={columns} routes={routes} motions={motions} paused={paused || !autoRefresh || query.isError} onOpen={setSelected} />}
          </div>
          <div className="job-dispatch-recent">
            <Typography.Text strong>近期运行记录</Typography.Text>
            <ul>
              {runs.slice(0, 4).map(run => <li key={run.key}>
                <DateTimeText value={run.observedAt} mode="absolute" />
                <button type="button" onClick={() => {
                  setSelected(run.source);
                  canvasRef.current?.scrollIntoView({ block: 'start' });
                }}>{run.title} <span>{run.key}</span></button>
                <span data-status={run.status}>{JOB_DISPATCH_STATUS_LABELS[run.status]}</span>
              </li>)}
            </ul>
            {runs.length === 0 && <Typography.Text type="tertiary" size="small">暂无近期运行记录</Typography.Text>}
          </div>
        </>
      )}
    </Card>
  );
}
