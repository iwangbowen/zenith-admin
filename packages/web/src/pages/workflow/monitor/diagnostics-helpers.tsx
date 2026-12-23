import { JsonViewer, Tag, Typography } from '@douyinfe/semi-ui';
import { Activity, DatabaseZap, GitBranch, TimerReset } from 'lucide-react';
import {
  WORKFLOW_ENGINE_COMPONENT_STATUS_LABELS,
  WORKFLOW_JOB_TYPE_LABELS,
  WORKFLOW_NODE_TYPE_LABELS,
  type WorkflowEngineComponent,
  type WorkflowEngineComponentStatus,
  type WorkflowEngineRuntimeIssue,
} from '@zenith/shared/workflow';
import type { ChartPalette } from '@/components/charts';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { downloadBlob } from '@/utils/download';
import { WORKFLOW_ISSUE_SEVERITY_META as ISSUE_META } from './constants';

/** 工作流引擎诊断页常量与标签/格式化助手（原 WorkflowEngineDiagnosticsView.tsx 内嵌）。 */
export type TagColor =
  | 'amber'
  | 'blue'
  | 'cyan'
  | 'green'
  | 'grey'
  | 'indigo'
  | 'light-blue'
  | 'light-green'
  | 'lime'
  | 'orange'
  | 'pink'
  | 'purple'
  | 'red'
  | 'teal'
  | 'violet'
  | 'yellow'
  | 'white';

export const STATUS_COLORS: Record<WorkflowEngineComponentStatus, TagColor> = {
  healthy: 'green',
  warning: 'orange',
  critical: 'red',
};

export const REF_TYPE_LABEL: Record<NonNullable<WorkflowEngineRuntimeIssue['refType']>, string> = {
  definition: '定义',
  instance: '实例',
  task: '任务',
  triggerExecution: '触发器执行',
  outbox: '领域事件 Outbox',
  scheduler: '调度器',
};

export const THRESHOLD_OPTIONS = [
  { label: '15 分钟', value: 15 },
  { label: '30 分钟', value: 30 },
  { label: '1 小时', value: 60 },
  { label: '3 小时', value: 180 },
  { label: '12 小时', value: 720 },
];

export const AUTO_REFRESH_OPTIONS = [
  { label: '手动刷新', value: 0 },
  { label: '每 10 秒', value: 10 },
  { label: '每 30 秒', value: 30 },
  { label: '每 60 秒', value: 60 },
];

export const HISTORY_RANGE_OPTIONS = [
  { label: '近 6 小时', value: 6 },
  { label: '近 24 小时', value: 24 },
  { label: '近 3 天', value: 72 },
  { label: '近 7 天', value: 168 },
];

export const QUEUE_SEGMENTS = [
  { key: 'ready' as const, label: 'Ready' },
  { key: 'running' as const, label: 'Running' },
  { key: 'delayed' as const, label: 'Delayed' },
  { key: 'failed' as const, label: 'Failed' },
];

export const STATUS_RANK: Record<WorkflowEngineComponentStatus, number> = { healthy: 0, warning: 1, critical: 2 };

export function statusTag(status: WorkflowEngineComponentStatus) {
  return <Tag color={STATUS_COLORS[status]}>{WORKFLOW_ENGINE_COMPONENT_STATUS_LABELS[status]}</Tag>;
}

export function issueTag(severity: WorkflowEngineRuntimeIssue['severity']) {
  const meta = ISSUE_META[severity];
  return <Tag color={meta.color}>{meta.text}</Tag>;
}

export function rawTag(value: string | null | undefined, color: TagColor = 'grey') {
  return value ? <Tag color={color}>{value}</Tag> : <Typography.Text type="tertiary">—</Typography.Text>;
}

export function workflowNodeTypeLabel(value: string) {
  return WORKFLOW_NODE_TYPE_LABELS[value as keyof typeof WORKFLOW_NODE_TYPE_LABELS] ?? value;
}

export function workflowJobTypeLabel(value: string) {
  return WORKFLOW_JOB_TYPE_LABELS[value as keyof typeof WORKFLOW_JOB_TYPE_LABELS] ?? value;
}

export function formatAge(value: number | null | undefined) {
  if (value == null) return EMPTY_PLACEHOLDER;
  if (value >= 24 * 60) {
    const days = Math.floor(value / (24 * 60));
    const hours = Math.floor((value % (24 * 60)) / 60);
    return `${days} 天 ${hours} 小时`;
  }
  if (value >= 60) {
    const hours = Math.floor(value / 60);
    const minutes = value % 60;
    return `${hours} 小时 ${minutes} 分钟`;
  }
  return `${value} 分钟`;
}

export function statusColor(palette: ChartPalette, status: WorkflowEngineComponentStatus | null | undefined): string {
  if (status === 'critical') return palette.danger;
  if (status === 'warning') return palette.warning;
  return palette.success;
}

/** 'YYYY-MM-DD HH:mm:ss' -> 'HH:mm' */
export function hourLabel(value: string) {
  return value.length >= 16 ? value.slice(11, 16) : value;
}

/** 'YYYY-MM-DD HH:mm:ss' -> 'MM-DD HH:mm' */
export function hourTooltip(value: string) {
  return value.length >= 16 ? value.slice(5, 16) : value;
}

export function renderJsonBlock(value: unknown) {
  return (
    <JsonViewer
      value={JSON.stringify(value, null, 2)}
      width="100%"
      height={520}
      showSearch
      options={{ readOnly: true, autoWrap: true, formatOptions: { tabSize: 2 } }}
    />
  );
}

export function renderComponentIcon(component: WorkflowEngineComponent, color: string) {
  if (component.key === 'scheduler' || component.key === 'delayScheduler' || component.key === 'timeoutProcessor') {
    return <TimerReset size={16} color={color} />;
  }
  if (component.key === 'eventBus' || component.key === 'outbox') {
    return <DatabaseZap size={16} color={color} />;
  }
  if (component.key === 'dagExecutor' || component.key === 'subProcessRecovery') {
    return <GitBranch size={16} color={color} />;
  }
  return <Activity size={16} color={color} />;
}

export function exportDiagnostics(filename: string, content: string, type: string) {
  downloadBlob(new Blob([content], { type }), filename);
}
