import {
  JOB_DISPATCH_RECENT_WINDOW_MINUTES,
  JOB_DISPATCH_SOURCE_LABELS,
  type JobDispatchRun,
  type JobDispatchSchedule,
} from '@zenith/shared/platform';
import { dispatchFrequencyLabel, dispatchScheduleId, groupDispatchSchedules, resultFor } from './job-dispatch-model';

export const DISPATCH_LOOKBACK_MINUTES = JOB_DISPATCH_RECENT_WINDOW_MINUTES;

export interface DispatchTimelineLane {
  id: string;
  title: string;
}

type RunEvent = { id: string; lane: string; start: number; end: number; run: JobDispatchRun };
type PlanEvent = { id: string; lane: string; start: number; end: number; plan: JobDispatchSchedule };
export type DispatchTimelineEvent = RunEvent | PlanEvent;

export function buildDispatchTimeline({
  schedules,
  runs,
  asOfMs,
  futureMinutes,
  grouped,
}: Readonly<{
  schedules: readonly JobDispatchSchedule[];
  runs: readonly JobDispatchRun[];
  asOfMs: number;
  futureMinutes: number;
  grouped: boolean;
}>) {
  const from = asOfMs - DISPATCH_LOOKBACK_MINUTES * 60_000;
  const to = asOfMs + futureMinutes * 60_000;
  const scheduleLanes = new Map<string, DispatchTimelineLane>();
  const lanes = new Map<string, DispatchTimelineLane>();
  for (const group of groupDispatchSchedules(schedules, new Map())) {
    for (const schedule of group.schedules) {
      const id = dispatchScheduleId(schedule.source, schedule.key);
      const lane = grouped
        ? { id: group.key, title: dispatchFrequencyLabel(group.frequency) }
        : { id, title: schedule.title };
      scheduleLanes.set(id, lane);
      lanes.set(lane.id, lane);
    }
  }
  const events: DispatchTimelineEvent[] = [];
  for (const run of runs) {
    const running = run.status === 'running';
    const completed = resultFor(run.status) !== null;
    const end = running ? asOfMs : run.observedAtMs;
    const start = (running || completed) && run.startedAtMs !== null ? Math.min(run.startedAtMs, end) : end;
    if (end < from || start > to) continue;
    const scheduleLane =
      run.scheduleKey === null ? undefined : scheduleLanes.get(dispatchScheduleId(run.source, run.scheduleKey));
    const lane = scheduleLane ?? { id: `source:${run.source}`, title: JOB_DISPATCH_SOURCE_LABELS[run.source] };
    lanes.set(lane.id, lane);
    events.push({ id: `run:${run.key}`, lane: lane.id, start: Math.max(start, from), end: Math.min(end, to), run });
  }
  let outsidePlans = 0;
  if (futureMinutes > 0) {
    for (const plan of schedules) {
      if (!plan.enabled || plan.nextAtMs === null) continue;
      const id = dispatchScheduleId(plan.source, plan.key);
      const lane = scheduleLanes.get(id);
      if (!lane) continue;
      if (plan.nextAtMs < from || plan.nextAtMs > to) {
        outsidePlans++;
        continue;
      }
      events.push({ id: `plan:${id}`, lane: lane.id, start: plan.nextAtMs, end: plan.nextAtMs, plan });
    }
  }
  const activeLanes = new Set(events.map((event) => event.lane));
  return {
    from,
    to,
    outsidePlans,
    lanes: [...lanes.values()].filter((lane) => activeLanes.has(lane.id)),
    events: events.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)),
  };
}
