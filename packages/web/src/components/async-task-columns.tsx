/**
 * 任务列表共用的状态列、任务项明细列和失败原因展开行。
 */
import { Button, Space, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { AsyncTask, AsyncTaskItem, AsyncTaskItemStatus, AsyncTaskStatus } from '@zenith/shared/tasks';
import { ASYNC_TASK_ITEM_STATUS_TAG_MAP, ASYNC_TASK_STATUS_TAG_MAP } from '@/utils/async-task';
import { copyTextWithToast } from '@/utils/clipboard';
import { renderCodeEllipsis, renderEllipsis } from '@/utils/table-columns';

export const taskErrorRowExpansion = {
  hideExpandedColumn: true,
  rowExpandable: (record?: Pick<AsyncTask, 'errorMessage'>) => Boolean(record?.errorMessage?.trim()),
  expandedRowRender(record?: Pick<AsyncTask, 'errorMessage'>) {
    const message = record?.errorMessage;
    if (!message) return null;

    return (
      <div>
        <Space spacing={8}>
          <Typography.Text strong>失败原因</Typography.Text>
          <Button
            size="small"
            theme="borderless"
            onClick={() => void copyTextWithToast(message, { success: '已复制失败原因' })}
          >
            复制失败原因
          </Button>
        </Space>
        <Typography.Paragraph type="danger" style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {message}
        </Typography.Paragraph>
      </div>
    );
  },
};

/** 任务状态 Tag：执行中且已请求取消 → 「取消中」，排队中且有下次执行时间 → 「等待重试」，其余按状态映射 */
export function renderAsyncTaskStatus(
  value: AsyncTaskStatus,
  record: Pick<AsyncTask, 'cancelRequested' | 'nextRunAt'>,
) {
  if (value === 'running' && record.cancelRequested) return <Tag color="orange">取消中</Tag>;
  if (value === 'pending' && record.nextRunAt) return <Tag color="orange">等待重试</Tag>;
  const meta = ASYNC_TASK_STATUS_TAG_MAP[value];
  return <Tag color={meta.color}>{meta.label}</Tag>;
}

/** 状态列：固定在操作列左侧 */
export function asyncTaskStatusColumn<T extends AsyncTask = AsyncTask>(width = 110): ColumnProps<T> {
  return {
    title: '状态',
    dataIndex: 'status',
    width,
    fixed: 'right',
    render: (value: AsyncTaskStatus, record: T) => renderAsyncTaskStatus(value, record),
  };
}

export function renderAsyncTaskItemStatus(value: AsyncTaskItemStatus) {
  const meta = ASYNC_TASK_ITEM_STATUS_TAG_MAP[value];
  return <Tag color={meta.color}>{meta.label}</Tag>;
}

/** 任务项明细表（标识 / 名称 / 状态 / 信息 / 执行轮次）：名称为弹性主列 */
export function asyncTaskItemColumns(widths: { itemKey?: number; label?: number } = {}): ColumnProps<AsyncTaskItem>[] {
  return [
    {
      title: '标识',
      dataIndex: 'itemKey',
      width: widths.itemKey ?? 180,
      render: (value: string) => {
        const match = /^row-(\d+)$/.exec(value);
        return match ? (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>第 {match[1]} 行</span>
        ) : (
          renderCodeEllipsis(value)
        );
      },
    },
    { title: '名称', dataIndex: 'label', minWidth: widths.label ?? 220, render: renderEllipsis },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (value: AsyncTaskItemStatus) => renderAsyncTaskItemStatus(value),
    },
    { title: '信息', dataIndex: 'message', width: 220, render: renderEllipsis },
    { title: '执行轮次', dataIndex: 'attempt', width: 90 },
  ];
}
