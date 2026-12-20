import {
  JOB_DISPATCH_FREQUENCY_UNITS, type JobDispatchFrequency, type JobDispatchRun, type JobDispatchSchedule,
  type JobDispatchSource, type JobWorkerNode,
} from '@zenith/shared/platform';

export const DISPATCH_ENTRIES = ['system', 'cron', 'business', 'queue', 'async'] as const;
export const DISPATCH_GATES = ['scheduled', 'pending'] as const;
export const DISPATCH_RESULTS = ['success', 'failure', 'cancelled'] as const;
export const QUEUE_BELT_STAGES = ['deferred', 'retry', 'queued', 'active', 'failed'] as const;
export const OTHER_WORKER = 'worker:other';
export const MOTION_WINDOW_MS = 6000;

export type QueueBeltStage = typeof QUEUE_BELT_STAGES[number];
export type DispatchNodeId = JobDispatchSource | typeof DISPATCH_GATES[number] | typeof DISPATCH_RESULTS[number] | `worker:${string}` | `belt:${QueueBeltStage}`;
export type DispatchTone = 'blue' | 'violet' | 'cyan' | 'green' | 'red' | 'neutral';
export type DispatchRoute = { from: DispatchNodeId; to: DispatchNodeId; tone: DispatchTone };

export const DISPATCH_LABELS = {
  scheduled: '定时调度', pending: '队列领取', success: '成功', failure: '失败 / 超时', cancelled: '取消',
} as const;

/** 窄胶囊 / 窄屏下使用的短标签 */
export const DISPATCH_SHORT_LABELS = {
  system: '系统', cron: 'Cron', business: '业务', queue: '队列', async: '异步',
  scheduled: '定时', pending: '领取', success: '成功', failure: '失败', cancelled: '取消',
} as const;

export const SOURCE_TONES: Record<JobDispatchSource, DispatchTone> = {
  system: 'blue', cron: 'violet', business: 'violet', queue: 'cyan', async: 'cyan',
};
export const RESULT_TONES = { success: 'green', failure: 'red', cancelled: 'neutral' } as const;

export function gateFor(source: JobDispatchSource): typeof DISPATCH_GATES[number] {
  return source === 'queue' || source === 'async' ? 'pending' : 'scheduled';
}

export function resultFor(status: JobDispatchRun['status']) {
  if (status === 'success' || status === 'cancelled') return status;
  if (status === 'failed' || status === 'timeout') return 'failure';
  return null;
}

const calendarFrequencyLabels = {
  day: '每天执行', weekday: '工作日执行', week: '按周执行', month: '按月执行', year: '按年执行', custom: '按自定义规则执行',
} as const;

export function dispatchFrequencyLabel({ unit, interval }: JobDispatchFrequency): string {
  if (unit === 'minute' || unit === 'hour') {
    const label = unit === 'minute' ? '分钟' : '小时';
    return `每${interval === 1 ? '' : ` ${interval} `}${label}执行`;
  }
  return calendarFrequencyLabels[unit];
}

export function dispatchScheduleId(source: JobDispatchSource, key: string): string {
  return `${source}:${key}`;
}

export function indexDispatchScheduleRuns(runs: readonly JobDispatchRun[]): ReadonlyMap<string, readonly JobDispatchRun[]> {
  const index = new Map<string, JobDispatchRun[]>();
  for (const run of runs) {
    if (run.scheduleKey === null) continue;
    const id = dispatchScheduleId(run.source, run.scheduleKey);
    const records = index.get(id);
    if (records) records.push(run);
    else index.set(id, [run]);
  }
  return index;
}

export function countDispatchFailures(runs: readonly JobDispatchRun[] | undefined): number {
  return runs?.filter(run => resultFor(run.status) === 'failure').length ?? 0;
}

export function groupDispatchSchedules(
  schedules: readonly JobDispatchSchedule[], runsBySchedule: ReadonlyMap<string, readonly JobDispatchRun[]>,
) {
  const groups = new Map<string, { key: string; frequency: JobDispatchFrequency; schedules: JobDispatchSchedule[]; next: JobDispatchSchedule | null; failures: number }>();
  for (const schedule of schedules) {
    const { unit, interval } = schedule.frequency;
    const key = `${unit}:${interval}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, frequency: schedule.frequency, schedules: [], next: null, failures: 0 };
      groups.set(key, group);
    }
    group.schedules.push(schedule);
    if (schedule.enabled && schedule.nextAtMs !== null && (!group.next || schedule.nextAtMs < (group.next.nextAtMs ?? Infinity))) group.next = schedule;
    group.failures += countDispatchFailures(runsBySchedule.get(dispatchScheduleId(schedule.source, schedule.key)));
  }
  return [...groups.values()].sort((a, b) => JOB_DISPATCH_FREQUENCY_UNITS.indexOf(a.frequency.unit)
    - JOB_DISPATCH_FREQUENCY_UNITS.indexOf(b.frequency.unit) || a.frequency.interval - b.frequency.interval);
}

export function workerNodeId(nodeId: string): `worker:${string}` {
  return `worker:node:${nodeId}`;
}

export function workerFor(run: JobDispatchRun, visibleWorkers: ReadonlySet<string>): `worker:${string}` {
  return run.nodeId && visibleWorkers.has(run.nodeId) ? workerNodeId(run.nodeId) : OTHER_WORKER;
}

export function dispatchWorkers(nodes: readonly JobWorkerNode[], runs: readonly JobDispatchRun[]) {
  const seen = new Set(runs.flatMap(run => run.nodeId ? [run.nodeId] : []));
  return nodes.filter(node => node.roles.includes('worker') || seen.has(node.nodeId))
    .sort((a, b) => Number(a.stale) - Number(b.stale)
      || b.runningJobCount - a.runningJobCount
      || a.nodeId.localeCompare(b.nodeId));
}

export interface DispatchMotion {
  id: string;
  tone: DispatchTone;
  delay: number;
}

export type DispatchFlowState = 'running' | 'queued';

export interface DispatchFlow {
  state: DispatchFlowState;
  tone: DispatchTone;
  count: number;
}

/**
 * 当前活跃链路：执行中的样本贯通来源 → 闸门 → 执行节点，待领取样本在来源 → 闸门间排队。
 * 未展示执行节点时，执行中样本只点亮来源 → 闸门，完成时再由事件光点投递到结果。
 */
export function collectDispatchFlows(runs: readonly JobDispatchRun[], workers: ReadonlySet<string> | null) {
  const flows = new Map<string, DispatchFlow>();
  const add = (from: DispatchNodeId, to: DispatchNodeId, tone: DispatchTone, state: DispatchFlowState) => {
    const edge = dispatchEdgeId(from, to);
    const existing = flows.get(edge);
    if (existing) {
      existing.count += 1;
      if (state === 'running') existing.state = 'running';
    } else {
      flows.set(edge, { state, tone, count: 1 });
    }
  };
  for (const run of runs) {
    const gate = gateFor(run.source);
    if (run.status === 'pending') {
      add(run.source, gate, SOURCE_TONES[run.source], 'queued');
      continue;
    }
    if (run.status !== 'running') continue;
    add(run.source, gate, SOURCE_TONES[run.source], 'running');
    if (workers !== null) add(gate, workerFor(run, workers), gate === 'scheduled' ? 'violet' : 'cyan', 'running');
  }
  return flows;
}

const MOTION_STEP_DELAY_MS = 620;

export function dispatchRoutes(workers: ReadonlySet<string> | null): DispatchRoute[] {
  const entries = DISPATCH_ENTRIES.map(source => ({ from: source, to: gateFor(source), tone: SOURCE_TONES[source] }));
  const resultsFrom = (from: DispatchNodeId) => DISPATCH_RESULTS.map(result => ({ from, to: result, tone: RESULT_TONES[result] }));
  if (workers === null) return [...entries, ...DISPATCH_GATES.flatMap(resultsFrom)];
  const workerIds: DispatchNodeId[] = [...Array.from(workers, workerNodeId), OTHER_WORKER];
  return [
    ...entries,
    ...workerIds.flatMap(worker => [
      ...DISPATCH_GATES.map((gate): DispatchRoute => ({ from: gate, to: worker, tone: gate === 'scheduled' ? 'violet' : 'cyan' })),
      ...resultsFrom(worker),
    ]),
  ];
}

export function dispatchEdgeId(from: DispatchNodeId, to: DispatchNodeId) {
  return `${from} → ${to}`;
}

export interface DispatchSampleFlow {
  tone: DispatchTone;
  count: number;
}

/**
 * 结果侧流带样本量：按终态记录聚合到「执行节点（或闸门）→ 结果」链路。
 * 快照只含近期运行样本，界面需标注为「近期样本」，不与左侧实时在途计数混淆。
 */
export function collectDispatchResultSamples(
  runs: readonly JobDispatchRun[], workers: ReadonlySet<string> | null,
): Map<string, DispatchSampleFlow> {
  const samples = new Map<string, DispatchSampleFlow>();
  for (const run of runs) {
    const result = resultFor(run.status);
    if (!result) continue;
    const from = workers === null ? gateFor(run.source) : workerFor(run, workers);
    const edge = dispatchEdgeId(from, result);
    const tone = RESULT_TONES[result];
    const existing = samples.get(edge);
    if (existing) existing.count += 1;
    else samples.set(edge, { tone, count: 1 });
  }
  return samples;
}

export function collectQueueBeltMotion(runs: readonly JobDispatchRun[], asOfMs: number, queueName: string | undefined) {
  const claims = runs.filter(run => run.queueName !== null && (queueName === undefined || run.queueName === queueName)
    && run.startedAtMs !== null && run.startedAtMs <= asOfMs && asOfMs - run.startedAtMs <= MOTION_WINDOW_MS);
  const motions = claims.slice(0, 3).map((run, index): DispatchMotion => ({
    id: `${run.key}:${run.attempt}:queue-claim`, tone: 'cyan', delay: index * 140,
  }));
  return new Map([[dispatchEdgeId('belt:queued', 'belt:active'), motions]]);
}

export function collectDispatchMotion(runs: readonly JobDispatchRun[], asOfMs: number, workers: ReadonlySet<string> | null) {
  const motions = new Map<string, DispatchMotion[]>();
  const fresh = (at: number) => asOfMs - at >= 0 && asOfMs - at <= MOTION_WINDOW_MS;
  for (const run of runs) {
    const gate = gateFor(run.source);
    const worker = workers === null ? null : workerFor(run, workers);
    const result = resultFor(run.status);
    const claimed = run.startedAtMs !== null && fresh(run.startedAtMs);
    const enqueued = run.status === 'pending' && fresh(run.observedAtMs);
    const tone = SOURCE_TONES[run.source];
    const add = (from: DispatchNodeId, to: DispatchNodeId, phase: string, color: DispatchTone, delay: number) => {
      const edge = dispatchEdgeId(from, to);
      const group = motions.get(edge) ?? [];
      if (group.length >= 3) return;
      group.push({ id: `${run.key}:${run.attempt}:${phase}`, tone: color, delay: delay + group.length * 140 });
      motions.set(edge, group);
    };
    if (enqueued || claimed) add(run.source, gate, 'dispatch', tone, 0);
    if (claimed && worker) add(gate, worker, 'claim', tone, MOTION_STEP_DELAY_MS);
    if (result && fresh(run.observedAtMs)) {
      add(worker ?? gate, result, 'result', RESULT_TONES[result], claimed ? MOTION_STEP_DELAY_MS * (worker ? 2 : 1) : 0);
    }
  }
  return motions;
}
