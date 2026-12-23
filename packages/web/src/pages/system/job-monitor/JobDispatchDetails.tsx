import { useMemo, useState } from 'react';
import { Button, Empty, RadioGroup, Space, Typography } from '@douyinfe/semi-ui';
import { ArrowLeft } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { createLabelOptionsFromMap } from '@zenith/shared/core';
import type {
  JobDispatchRun,
  JobDispatchSchedule,
  JobDispatchSnapshot,
  JobMonitorOverview,
  JobWorkerNode,
} from '@zenith/shared/platform';
import DateTimeText from '@/components/DateTimeText';
import { FilterSelect } from '@/components/search-filters';
import { type DispatchStation } from './job-dispatch-types';
import {
  JobDispatchAppointmentList,
  JobDispatchPlanList,
  JobDispatchQueueList,
  JobDispatchRunList,
  JobDispatchWorkerList,
} from './JobDispatchLists';
import {
  dispatchFrequencyLabel,
  dispatchScheduleId,
  groupDispatchSchedules,
  indexDispatchScheduleRuns,
} from './job-dispatch-model';
import JobDispatchTimeline from './JobDispatchTimeline';
import JobDispatchQueueBelt from './JobDispatchQueueBelt';
import JobDispatchWorkerMatrix from './JobDispatchWorkerMatrix';

const GROUP_LABELS = {
  plans: '定时计划',
  appointments: '业务预约',
  workers: 'Worker 节点',
  queues: '系统调度队列',
  runs: '近期运行记录',
} as const;
const GROUP_OPTIONS = createLabelOptionsFromMap(GROUP_LABELS);
type Group = keyof typeof GROUP_LABELS;
const VISUAL_LABELS = {
  plans: '时间轴',
  runs: '时间轴',
  workers: '状态矩阵',
  queues: '传送带',
  appointments: null,
} as const;

const managementPaths: Partial<Record<DispatchStation['id'], string>> = {
  system: '/system/scheduler?tab=tasks',
  cron: '/system/cron-jobs',
  business: '/system/scheduler?tab=tasks',
  queue: '/system/scheduler?tab=tasks',
  async: '/system/task-center?tab=tasks',
  scheduled: '/system/scheduler?tab=runs',
  pending: '/system/scheduler?tab=tasks',
};

export default function JobDispatchDetails({
  root,
  schedules,
  runs,
  workers,
  queues,
  business,
  asOfMs,
  timeZone,
  paused,
  onBack,
}: Readonly<{
  root: DispatchStation;
  schedules: readonly JobDispatchSchedule[];
  runs: readonly JobDispatchRun[];
  workers: readonly JobWorkerNode[];
  queues: JobDispatchSnapshot['queues'];
  business: JobMonitorOverview['sources'][number] | undefined;
  asOfMs: number;
  timeZone: string;
  paused: boolean;
  onBack: () => void;
}>) {
  const navigate = useNavigate();
  const [group, setGroup] = useState<Group>();
  const [frequency, setFrequency] = useState<{ key: string; title: string } | null>(null);
  const [display, setDisplay] = useState<'list' | 'visual'>();
  const { id } = root;
  const isWorker = id.startsWith('worker:');
  const showPlans = id === 'system' || id === 'cron' || id === 'business' || id === 'scheduled';
  const showQueues = id === 'queue' || id === 'pending';
  const options = GROUP_OPTIONS.filter(
    (option) =>
      option.value === 'runs' ||
      (option.value === 'plans' && showPlans) ||
      (option.value === 'appointments' && id === 'business') ||
      (option.value === 'workers' && isWorker) ||
      (option.value === 'queues' && showQueues),
  );
  const selectedGroup = group ?? options[0].value;
  const visualLabel = VISUAL_LABELS[selectedGroup];
  const showVisual = visualLabel !== null && display !== 'list';
  const path = isWorker ? '/system/scheduler?tab=nodes' : managementPaths[id];

  const queueRows = queues.available ? (queues.data ?? []) : [];
  const appointments = business?.breakdown ?? [];
  const totals = {
    plans: schedules.length,
    runs: runs.length,
    workers: workers.length,
    queues: queueRows.length,
    appointments: appointments.length,
  };
  const count = totals[selectedGroup];
  const runsBySchedule = useMemo(() => indexDispatchScheduleRuns(runs), [runs]);
  const frequencyGroups = useMemo(() => groupDispatchSchedules(schedules, runsBySchedule), [schedules, runsBySchedule]);

  const scopedSchedules = frequency
    ? (frequencyGroups.find((item) => item.key === frequency.key)?.schedules ?? [])
    : schedules;
  const content = (() => {
    if (showVisual && (selectedGroup === 'plans' || selectedGroup === 'runs')) {
      const scopedRuns = frequency
        ? scopedSchedules.flatMap((plan) => runsBySchedule.get(dispatchScheduleId(plan.source, plan.key)) ?? [])
        : runs;
      return (
        <JobDispatchTimeline
          schedules={scopedSchedules}
          runs={scopedRuns}
          asOfMs={asOfMs}
          timeZone={timeZone}
          showPlans={selectedGroup === 'plans'}
          grouped={frequency === null}
        />
      );
    }
    switch (selectedGroup) {
      case 'plans': {
        if (frequency) {
          return (
            <JobDispatchPlanList
              title={frequency.title}
              schedules={scopedSchedules}
              runsBySchedule={runsBySchedule}
              onBack={() => setFrequency(null)}
            />
          );
        }
        if (!frequencyGroups.length) return <Empty description="暂无定时计划" />;
        return (
          <ul className="job-dispatch-frequency-list" aria-label="定时计划频率分组">
            {frequencyGroups.map((item) => {
              const title = dispatchFrequencyLabel(item.frequency);
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    className="job-dispatch-frequency-row"
                    data-tone={item.failures > 0 ? 'red' : root.tone}
                    onClick={() => setFrequency({ key: item.key, title })}
                  >
                    <strong>{title}</strong>
                    <span>
                      {item.schedules.length} 项任务 · 近期异常 {item.failures} 次
                    </span>
                    <span>
                      下次触发 · <DateTimeText value={item.next?.nextAt} mode="absolute" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        );
      }
      case 'appointments':
        return (
          <JobDispatchAppointmentList
            appointments={appointments}
            unavailable={business?.health === 'unavailable' ? (business.reason ?? '业务预约探测不可用') : undefined}
          />
        );
      case 'workers':
        return showVisual ? (
          <JobDispatchWorkerMatrix workers={workers} runs={runs} />
        ) : (
          <JobDispatchWorkerList workers={workers} />
        );
      case 'queues':
        return showVisual ? (
          <JobDispatchQueueBelt queues={queues} runs={runs} asOfMs={asOfMs} paused={paused} />
        ) : (
          <JobDispatchQueueList queues={queues} />
        );
      case 'runs': {
        const initialView = id === 'success' ? 'success' : id === 'cancelled' ? 'all' : 'attention';
        return <JobDispatchRunList runs={runs} initialView={initialView} />;
      }
    }
  })();

  const viewKey = showVisual ? `${selectedGroup}:visual` : `${selectedGroup}:list:${frequency?.key ?? ''}`;
  return (
    <aside className="job-dispatch-detail" aria-label={`${root.title}明细`}>
      <header className="job-dispatch-detail__header">
        <div className="job-dispatch-detail__identity">
          <Button icon={<ArrowLeft size={14} />} size="small" theme="borderless" onClick={onBack}>
            返回
          </Button>
          <span className="job-dispatch-detail__tone" data-tone={root.tone} aria-hidden="true" />
          <div className="job-dispatch-detail__titles">
            <Typography.Text strong className="job-dispatch-graph__detail-title">
              {root.title}
            </Typography.Text>
            <Typography.Text size="small" type="tertiary" className="job-dispatch-detail__summary">
              <span className="job-dispatch-detail__separator" aria-hidden="true">
                ·
              </span>
              {root.summary}
            </Typography.Text>
          </div>
        </div>
        {path && (
          <Button theme="borderless" size="small" onClick={() => void navigate({ href: path })}>
            打开管理页
          </Button>
        )}
      </header>
      <div className="job-dispatch-detail__toolbar">
        <Space wrap spacing={8}>
          {options.length > 1 ? (
            <RadioGroup
              aria-label="明细类型"
              type="button"
              buttonSize="small"
              options={options}
              value={selectedGroup}
              onChange={(event) => {
                setGroup(event.target.value as Group);
                setFrequency(null);
                setDisplay(undefined);
              }}
            />
          ) : (
            <Typography.Text size="small" type="tertiary">
              {GROUP_LABELS[selectedGroup]}
            </Typography.Text>
          )}
          {visualLabel && (
            <RadioGroup
              aria-label="展示方式"
              type="button"
              buttonSize="small"
              options={createLabelOptionsFromMap({ visual: visualLabel, list: '清单' })}
              value={showVisual ? 'visual' : 'list'}
              onChange={(event) => setDisplay(event.target.value === 'visual' ? 'visual' : 'list')}
            />
          )}
          {showVisual && (selectedGroup === 'plans' || selectedGroup === 'runs') && frequencyGroups.length > 0 && (
            <FilterSelect
              aria-label="时间轴执行频率"
              placeholder="全部执行频率"
              size="small"
              value={frequency?.key}
              width={140}
              items={frequencyGroups.map((item) => ({
                value: item.key,
                label: dispatchFrequencyLabel(item.frequency),
              }))}
              onChange={(value) => {
                const item = frequencyGroups.find((candidate) => candidate.key === value);
                setFrequency(item ? { key: item.key, title: dispatchFrequencyLabel(item.frequency) } : null);
              }}
            />
          )}
        </Space>
        <Typography.Text size="small" type="tertiary">
          {count} 条
        </Typography.Text>
      </div>
      <div key={viewKey} className="job-dispatch-detail__body" data-scroll-container>
        {content}
      </div>
    </aside>
  );
}
