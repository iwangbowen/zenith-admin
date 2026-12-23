import type { AsyncTaskItemStatus, AsyncTaskStatus } from '@zenith/shared/tasks';

export const statusOptions: Array<{ value: AsyncTaskStatus; label: string }> = [
  { value: 'pending', label: '排队中' },
  { value: 'running', label: '执行中' },
  { value: 'success', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'cancelled', label: '已取消' },
];

export const itemStatusOptions: Array<{ value: AsyncTaskItemStatus; label: string }> = [
  { value: 'success', label: '成功' },
  { value: 'failed', label: '失败' },
  { value: 'skipped', label: '跳过' },
  { value: 'pending', label: '待处理' },
];

export const refreshIntervalOptions = [
  { value: 0, label: '关闭' },
  { value: 5000, label: '5 秒' },
  { value: 10000, label: '10 秒' },
  { value: 30000, label: '30 秒' },
  { value: 60000, label: '60 秒' },
];
