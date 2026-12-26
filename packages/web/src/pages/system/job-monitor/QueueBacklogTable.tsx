import { useMemo } from 'react';
import { Button, Modal, Space, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import { useNavigate } from '@tanstack/react-router';
import type { JobMonitorOverview, JobQueueRow } from '@zenith/shared/platform';
import ConfigurableTable from '@/components/ConfigurableTable';
import { usePermission } from '@/hooks/usePermission';
import { usePauseSystemQueue, useRedriveSystemQueue, useResumeSystemQueue } from '@/hooks/queries/system-scheduler';
import { formatSecondsHuman } from '@/utils/format';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { numberSorter } from '@/utils/table-sorters';

const queuedSorter = numberSorter<JobQueueRow>((row) => row.queued);
const activeSorter = numberSorter<JobQueueRow>((row) => row.active);
const deferredSorter = numberSorter<JobQueueRow>((row) => row.deferred);
const failedSorter = numberSorter<JobQueueRow>((row) => row.failed);

function latencyText(row: JobQueueRow): string {
  const parts: string[] = [];
  if (row.readyOldestSeconds != null) parts.push(`最久 ${formatSecondsHuman(row.readyOldestSeconds)}`);
  if (row.waitP95Seconds != null) parts.push(`等待 P95 ${formatSecondsHuman(row.waitP95Seconds)}`);
  if (row.runP95Seconds != null) parts.push(`执行 P95 ${formatSecondsHuman(row.runP95Seconds)}`);
  return parts.length > 0 ? parts.join(' · ') : EMPTY_PLACEHOLDER;
}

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
  const { hasPermission } = usePermission();
  const canManage = hasPermission('system:scheduler:run');
  const pauseQueue = usePauseSystemQueue();
  const resumeQueue = useResumeSystemQueue();
  const redriveQueue = useRedriveSystemQueue();
  const rows = useMemo(
    () => [...(queues.data ?? [])].sort((a, b) => b.queued - a.queued || b.active - a.active || b.failed - a.failed),
    [queues.data],
  );

  const handleTogglePause = (row: JobQueueRow) => {
    if (!row.paused) {
      Modal.confirm({
        title: '暂停队列消费',
        content: `确认暂停 ${row.title || row.name}？进行中的作业会继续完成，新作业仍可入队但暂不领取。`,
        okText: '暂停',
        onOk: async () => {
          const result = await pauseQueue.mutateAsync({ params: { name: row.name } });
          Toast.success(result.message);
          onRefresh();
        },
      });
      return;
    }
    Modal.confirm({
      title: '恢复队列消费',
      content: `确认恢复 ${row.title || row.name} 的作业领取？`,
      okText: '恢复',
      onOk: async () => {
        const result = await resumeQueue.mutateAsync({ params: { name: row.name } });
        Toast.success(result.message);
        onRefresh();
      },
    });
  };

  const handleRedrive = (row: JobQueueRow) => {
    const deadLetter = row.deadLetter;
    if (!deadLetter) return;
    Modal.confirm({
      title: '重放死信作业',
      content: `确认将死信队列 ${deadLetter} 中最多 1000 条作业重放到来源队列？`,
      okText: '重放',
      onOk: async () => {
        const result = await redriveQueue.mutateAsync({
          params: { name: deadLetter },
          body: { limit: 1000 },
        });
        Toast.success(result.message);
        onRefresh();
      },
    });
  };

  return (
    <section className="job-monitor-section job-monitor-queues" aria-label="队列与积压">
      <div className="job-monitor-section__header">
        <Typography.Text strong>队列与积压</Typography.Text>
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
                <Space spacing={4}>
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
                  {row.paused && (
                    <Tag color="orange" size="small">
                      已暂停
                    </Tag>
                  )}
                  {row.partition && (
                    <Tag color="blue" size="small" type="light">
                      独立分区
                    </Tag>
                  )}
                  {row.notify && (
                    <Tag color="green" size="small" type="light">
                      NOTIFY
                    </Tag>
                  )}
                </Space>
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
            {
              title: '延迟分位',
              dataIndex: 'waitP95Seconds',
              minWidth: 240,
              render: (_: unknown, row: JobQueueRow) => (
                <Typography.Text
                  type={row.readyOldestSeconds && row.readyOldestSeconds > 60 ? 'warning' : 'tertiary'}
                  size="small"
                >
                  {latencyText(row)}
                </Typography.Text>
              ),
            },
            {
              title: '死信',
              dataIndex: 'deadLetter',
              width: 150,
              render: (_: unknown, row: JobQueueRow) =>
                row.deadLetter ? (
                  <Space spacing={4}>
                    <Tooltip content={`死信队列 ${row.deadLetter}`}>
                      <Tag color={row.deadLetterQueued > 0 ? 'red' : 'grey'} size="small">
                        {row.deadLetterQueued} 条
                      </Tag>
                    </Tooltip>
                    {canManage && (
                      <Button
                        size="small"
                        theme="borderless"
                        loading={redriveQueue.isPending}
                        disabled={row.deadLetterQueued === 0}
                        onClick={() => handleRedrive(row)}
                      >
                        重放
                      </Button>
                    )}
                  </Space>
                ) : (
                  EMPTY_PLACEHOLDER
                ),
            },
            ...(canManage
              ? [
                  {
                    title: '操作',
                    dataIndex: 'paused',
                    width: 100,
                    render: (_: unknown, row: JobQueueRow) => (
                      <Button
                        size="small"
                        theme="borderless"
                        type={row.paused ? 'primary' : 'warning'}
                        loading={pauseQueue.isPending || resumeQueue.isPending}
                        onClick={() => handleTogglePause(row)}
                      >
                        {row.paused ? '恢复' : '暂停'}
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
    </section>
  );
}
