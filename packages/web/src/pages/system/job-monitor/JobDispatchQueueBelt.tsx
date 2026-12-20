import { useMemo, useState } from 'react';
import { Empty, Typography } from '@douyinfe/semi-ui';
import type { JobDispatchRun, JobDispatchSnapshot } from '@zenith/shared/platform';
import { FilterSelect } from '@/components/search-filters';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { JobDispatchFlow, type DispatchColumn, type DispatchStation } from './JobDispatchCanvas';
import { JobDispatchQueueList } from './JobDispatchLists';
import {
  collectQueueBeltMotion, type DispatchNodeId, type DispatchRoute, type DispatchTone, type QueueBeltStage,
} from './job-dispatch-model';

const BELT_LABELS: Record<QueueBeltStage, string> = {
  deferred: '延后执行', retry: '等待重试', queued: '待领取', active: '执行中', failed: '失败',
};
const BELT_TONES: Record<QueueBeltStage, DispatchTone> = {
  deferred: 'violet', retry: 'violet', queued: 'cyan', active: 'blue', failed: 'red',
};
const BELT_ROUTES: readonly DispatchRoute[] = [
  { from: 'belt:deferred', to: 'belt:queued', tone: 'violet' },
  { from: 'belt:retry', to: 'belt:queued', tone: 'violet' },
  { from: 'belt:queued', to: 'belt:active', tone: 'cyan' },
  { from: 'belt:active', to: 'belt:failed', tone: 'red' },
];

export default function JobDispatchQueueBelt({ queues, runs, asOfMs, paused }: Readonly<{
  queues: JobDispatchSnapshot['queues'];
  runs: readonly JobDispatchRun[];
  asOfMs: number;
  paused: boolean;
}>) {
  const [queueName, setQueueName] = useState<string>();
  const [stage, setStage] = useState<QueueBeltStage>('queued');
  const vertical = useIsMobile();
  const rows = queues.data ?? [];
  const selectedQueue = rows.some(queue => queue.name === queueName) ? queueName : undefined;
  const visibleQueues = selectedQueue ? rows.filter(queue => queue.name === selectedQueue) : rows;
  const motions = useMemo(() => collectQueueBeltMotion(runs, asOfMs, selectedQueue), [runs, asOfMs, selectedQueue]);

  if (!queues.available || rows.length === 0) {
    return <Empty description={queues.available ? '暂无系统调度队列' : queues.reason ?? '队列探测不可用'} />;
  }

  const station = (key: QueueBeltStage): DispatchStation => {
    const count = visibleQueues.reduce((sum, queue) => sum + queue[key], 0);
    return {
      id: `belt:${key}`, title: BELT_LABELS[key], summary: `${count} 条`, tone: BELT_TONES[key],
      secondary: key === stage ? '正在查看' : undefined, state: count && key === 'active' ? 'running' : undefined,
    };
  };
  const columns: DispatchColumn[] = [
    { stations: [station('deferred'), station('retry')] },
    { stations: [station('queued')] },
    { stations: [station('active')] },
    { stations: [station('failed')] },
  ];
  const open = (id: DispatchNodeId) => {
    if (id.startsWith('belt:')) setStage(id.slice(5) as QueueBeltStage);
  };
  const details = visibleQueues.filter(queue => queue[stage] > 0).sort((a, b) => b[stage] - a[stage]);

  return (
    <section className="job-dispatch-visual" aria-label="队列传送带">
      <div className="job-dispatch-list__toolbar">
        <FilterSelect aria-label="选择队列" placeholder="全部队列"
          items={rows.map(queue => ({ value: queue.name, label: queue.title || queue.name }))} value={selectedQueue} onChange={setQueueName} />
        <Typography.Text size="small" type="tertiary">等待重试是排队或延后作业的子集</Typography.Text>
      </div>
      <div className="job-dispatch-belt" data-vertical={vertical}>
        <JobDispatchFlow columns={columns} routes={BELT_ROUTES} motions={motions} paused={paused} vertical={vertical} onOpen={open} />
      </div>
      <Typography.Text strong>{BELT_LABELS[stage]}队列</Typography.Text>
      {details.length > 0 ? <JobDispatchQueueList queues={{ ...queues, data: details }} />
        : <Typography.Text size="small" type="tertiary">当前没有处于此阶段的作业</Typography.Text>}
    </section>
  );
}
