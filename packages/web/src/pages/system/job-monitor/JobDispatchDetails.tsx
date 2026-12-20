import { useMemo, useState } from 'react';
import { Button, Empty, RadioGroup, Space, Typography } from '@douyinfe/semi-ui';
import { ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { createLabelOptionsFromMap } from '@zenith/shared/core';
import type { JobDispatchRun, JobDispatchSchedule, JobMonitorOverview, JobWorkerNode } from '@zenith/shared/platform';
import DateTimeText from '@/components/DateTimeText';
import JobDispatchCanvas, { type DispatchStation } from './JobDispatchCanvas';
import {
  JobDispatchAppointmentList, JobDispatchPlanList, JobDispatchQueueList, JobDispatchRunList, JobDispatchWorkerList,
} from './JobDispatchLists';
import { dispatchFrequencyLabel, groupDispatchSchedules, indexDispatchScheduleRuns } from './job-dispatch-model';

const GROUP_LABELS = {
  plans: '定时计划', appointments: '业务预约', workers: 'Worker 节点', queues: '系统调度队列', runs: '近期运行记录',
} as const;
const GROUP_OPTIONS = createLabelOptionsFromMap(GROUP_LABELS);
type Group = keyof typeof GROUP_LABELS;

const managementPaths: Partial<Record<DispatchStation['id'], string>> = {
  system: '/system/scheduler?tab=tasks', cron: '/system/cron-jobs',
  business: '/system/scheduler?tab=tasks', queue: '/system/scheduler?tab=tasks',
  async: '/system/task-center?tab=tasks', scheduled: '/system/scheduler?tab=runs', pending: '/system/scheduler?tab=tasks',
};

export default function JobDispatchDetails({ root, schedules, runs, workers, queues, business, onBack }: Readonly<{
  root: DispatchStation;
  schedules: readonly JobDispatchSchedule[];
  runs: readonly JobDispatchRun[];
  workers: readonly JobWorkerNode[];
  queues: JobMonitorOverview['queues'];
  business: JobMonitorOverview['sources'][number] | undefined;
  onBack: () => void;
}>) {
  const navigate = useNavigate();
  const [group, setGroup] = useState<Group>();
  const [frequency, setFrequency] = useState<{ key: string; title: string } | null>(null);
  const { id } = root;
  const isWorker = id.startsWith('worker:');
  const showPlans = id === 'system' || id === 'cron' || id === 'business' || id === 'scheduled';
  const showQueues = id === 'queue' || id === 'pending';
  const options = GROUP_OPTIONS.filter(option => option.value === 'runs'
    || option.value === 'plans' && showPlans
    || option.value === 'appointments' && id === 'business'
    || option.value === 'workers' && isWorker
    || option.value === 'queues' && showQueues);
  const selectedGroup = group ?? options[0].value;
  const path = isWorker ? '/system/scheduler?tab=nodes' : managementPaths[id];

  const queueRows = queues.available ? queues.data ?? [] : [];
  const appointments = business?.breakdown ?? [];
  const totals = { plans: schedules.length, runs: runs.length, workers: workers.length, queues: queueRows.length, appointments: appointments.length };
  const count = totals[selectedGroup];
  const runsBySchedule = useMemo(() => indexDispatchScheduleRuns(runs), [runs]);
  const frequencyGroups = useMemo(() => groupDispatchSchedules(schedules, runsBySchedule), [schedules, runsBySchedule]);
  const toolbar = <div className="job-dispatch-graph__toolbar">
    <Space wrap spacing={8}>
      <Button icon={<ArrowLeft size={14} />} size="small" theme="borderless" onClick={onBack}>返回总览</Button>
      <Typography.Text strong className="job-dispatch-graph__detail-title">{root.title}</Typography.Text>
    </Space>
    <Space wrap spacing={8}>
      {options.length > 1 ? <RadioGroup aria-label="明细类型" type="button" options={options} value={selectedGroup}
        onChange={event => { setGroup(event.target.value as Group); setFrequency(null); }} />
        : <Typography.Text size="small" type="tertiary">{GROUP_LABELS[selectedGroup]}</Typography.Text>}
      <Typography.Text size="small" type="tertiary">{count} 条</Typography.Text>
      {path && <Button theme="borderless" size="small" onClick={() => navigate(path)}>打开管理页</Button>}
    </Space>
  </div>;

  const content = (() => {
    switch (selectedGroup) {
      case 'plans': {
        if (frequency) {
          const schedulesInGroup = frequencyGroups.find(item => item.key === frequency.key)?.schedules ?? [];
          return <JobDispatchPlanList title={frequency.title} schedules={schedulesInGroup}
            runsBySchedule={runsBySchedule} onBack={() => setFrequency(null)} />;
        }
        if (!frequencyGroups.length) return <Empty description="暂无定时计划" />;
        return <ul className="job-dispatch-frequency-grid" aria-label="定时计划频率分组">
          {frequencyGroups.map(item => {
            const title = dispatchFrequencyLabel(item.frequency);
            return <li key={item.key}>
              <button type="button" className="job-dispatch-frequency-card" data-tone={item.failures > 0 ? 'red' : root.tone}
                onClick={() => setFrequency({ key: item.key, title })}>
                <strong>{title}</strong>
                <span>{item.schedules.length} 项任务 · 近期异常 {item.failures} 次</span>
                <span>下次触发 · <DateTimeText value={item.next?.nextAt} mode="absolute" /></span>
              </button>
            </li>;
          })}
        </ul>;
      }
      case 'appointments':
        return <JobDispatchAppointmentList appointments={appointments}
          unavailable={business?.health === 'unavailable' ? business.reason ?? '业务预约探测不可用' : undefined} />;
      case 'workers':
        return <JobDispatchWorkerList workers={workers} />;
      case 'queues':
        return <JobDispatchQueueList queues={queues} />;
      case 'runs': {
        const initialView = id === 'success' ? 'success' : id === 'cancelled' ? 'all' : 'attention';
        return <JobDispatchRunList runs={runs} initialView={initialView} />;
      }
    }
  })();

  return <JobDispatchCanvas list={{ toolbar, content, viewKey: frequency?.key ?? selectedGroup }} />;
}
