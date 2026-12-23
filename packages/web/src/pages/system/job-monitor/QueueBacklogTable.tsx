import { useMemo } from 'react';
import { Button, Typography } from '@douyinfe/semi-ui';
import { useNavigate } from '@tanstack/react-router';
import type { JobMonitorOverview, JobQueueRow } from '@zenith/shared/platform';
import ConfigurableTable from '@/components/ConfigurableTable';
import { numberSorter } from '@/utils/table-sorters';

const queuedSorter = numberSorter<JobQueueRow>((row) => row.queued);
const activeSorter = numberSorter<JobQueueRow>((row) => row.active);
const deferredSorter = numberSorter<JobQueueRow>((row) => row.deferred);
const failedSorter = numberSorter<JobQueueRow>((row) => row.failed);

export default function QueueBacklogTable({
  queues,
  refreshing,
  onRefresh,
}: Readonly<{
  queues: JobMonitorOverview['queues'];
  refreshing: boolean;
  onRefresh: () => void;
}>) {
  const navigate = useNavigate();
  const rows = useMemo(
    () => [...(queues.data ?? [])].sort((a, b) => b.queued - a.queued || b.active - a.active || b.failed - a.failed),
    [queues.data],
  );
  return (
    <section className="job-monitor-section job-monitor-queues" aria-label="队列积压">
      <div className="job-monitor-section__header">
        <Typography.Text strong>队列积压</Typography.Text>
      </div>
      {!queues.available ? (
        <div className="job-monitor-inline-notice job-monitor-inline-notice--warning">
          队列探测不可用：{queues.reason ?? '未知原因'}
        </div>
      ) : (
        <ConfigurableTable<JobQueueRow>
          clientSortKey="queueBacklog"
          rowKey="name"
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          dataSource={rows}
          onRefresh={onRefresh}
          refreshLoading={refreshing}
          empty="暂无调度队列"
          columns={[
            {
              title: '队列',
              dataIndex: 'title',
              minWidth: 240,
              ellipsis: { showTitle: true },
              render: (_: unknown, row: JobQueueRow) => (
                <Button
                  className="job-monitor-queue-link"
                  theme="borderless"
                  size="small"
                  onClick={() =>
                    void navigate({ href: `/system/scheduler?tab=tasks&keyword=${encodeURIComponent(row.name)}` })
                  }
                >
                  {row.title || row.name}
                </Button>
              ),
            },
            { title: '模块', dataIndex: 'module', width: 120 },
            {
              title: '排队',
              dataIndex: 'queued',
              sorter: queuedSorter,
              width: 90,
              align: 'right',
              render: (value: number) => (
                <Typography.Text
                  className="job-monitor-queue-number"
                  strong={value > 0}
                  type={value > 0 ? undefined : 'tertiary'}
                >
                  {value}
                </Typography.Text>
              ),
            },
            {
              title: '执行中',
              dataIndex: 'active',
              sorter: activeSorter,
              width: 110,
              align: 'right',
              render: (value: number) => (
                <Typography.Text className="job-monitor-queue-number" type={value > 0 ? undefined : 'tertiary'}>
                  {value}
                </Typography.Text>
              ),
            },
            {
              title: '延后',
              dataIndex: 'deferred',
              sorter: deferredSorter,
              width: 90,
              align: 'right',
              render: (value: number) => (
                <Typography.Text className="job-monitor-queue-number" type={value > 0 ? undefined : 'tertiary'}>
                  {value}
                </Typography.Text>
              ),
            },
            {
              title: '失败',
              dataIndex: 'failed',
              sorter: failedSorter,
              width: 90,
              align: 'right',
              render: (value: number) => (
                <Typography.Text
                  className="job-monitor-queue-number"
                  strong={value > 0}
                  type={value > 0 ? 'danger' : 'tertiary'}
                >
                  {value}
                </Typography.Text>
              ),
            },
          ]}
        />
      )}
    </section>
  );
}
