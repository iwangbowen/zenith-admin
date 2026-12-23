/** 仿真结果/健康/阻塞元信息、图例与时长格式化（原 WorkflowSimulationDrawer.tsx 内嵌）。 */
import { AlertTriangle, CheckCircle2, CircleDashed, Clock, Send, XCircle } from 'lucide-react';
import type {
  WorkflowSimulationCase,
  WorkflowSimulationHealthIssue,
  WorkflowSimulationResult,
} from '@zenith/shared/workflow';

export const RESULT_META: Record<
  WorkflowSimulationResult['result'],
  { label: string; color: 'green' | 'red' | 'orange' | 'grey' | 'blue' }
> = {
  finished: { label: '已完成', color: 'green' },
  rejected: { label: '已拒绝', color: 'red' },
  returned: { label: '已退回发起人', color: 'orange' },
  waiting: { label: '等待中', color: 'blue' },
  blocked: { label: '已阻塞', color: 'orange' },
  invalid: { label: '配置无效', color: 'red' },
  stepLimit: { label: '超过步数', color: 'orange' },
};

export const STATUS_META: Record<
  WorkflowSimulationResult['timeline'][number]['status'],
  { label: string; color: string; icon: typeof CheckCircle2 }
> = {
  entered: { label: '进入', color: 'var(--semi-color-primary)', icon: Send },
  waiting: { label: '等待', color: 'var(--semi-color-warning)', icon: Clock },
  approved: { label: '通过', color: 'var(--semi-color-success)', icon: CheckCircle2 },
  rejected: { label: '拒绝', color: 'var(--semi-color-danger)', icon: XCircle },
  autoApproved: { label: '自动通过', color: 'var(--semi-color-success)', icon: CheckCircle2 },
  skipped: { label: '跳过', color: 'var(--semi-color-tertiary)', icon: CircleDashed },
  blocked: { label: '阻塞', color: 'var(--semi-color-warning)', icon: AlertTriangle },
};

export const HEALTH_META: Record<
  WorkflowSimulationHealthIssue['level'],
  { label: string; color: 'red' | 'orange' | 'blue' }
> = {
  error: { label: '错误', color: 'red' },
  warning: { label: '风险', color: 'orange' },
  info: { label: '提示', color: 'blue' },
};

export const BLOCK_META: Record<
  'humanTask' | 'delay' | 'external' | 'subProcess' | 'blocked',
  { label: string; color: 'blue' | 'cyan' | 'orange' | 'violet' | 'red' }
> = {
  humanTask: { label: '人工', color: 'blue' },
  delay: { label: '延时', color: 'cyan' },
  external: { label: '外部', color: 'orange' },
  subProcess: { label: '子流程', color: 'violet' },
  blocked: { label: '阻塞', color: 'red' },
};
export const EMPTY_SIMULATION_CASES: WorkflowSimulationCase[] = [];

/** 分钟 → 人类可读时长 */
export function formatSimDuration(min: number): string {
  if (!min || min <= 0) return '≈0';
  if (min < 60) return `${min} 分钟`;
  if (min < 1440) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
  }
  const d = Math.floor(min / 1440);
  const h = Math.round((min % 1440) / 60);
  return h ? `${d} 天 ${h} 小时` : `${d} 天`;
}

/** 画布图例：节点运行态 → 颜色，帮助用户解读流程图配色 */
export const SIMULATION_LEGEND: Array<{ label: string; color: string }> = [
  { label: '当前', color: 'var(--semi-color-primary)' },
  { label: '通过', color: 'var(--semi-color-success)' },
  { label: '拒绝', color: 'var(--semi-color-danger)' },
  { label: '等待', color: 'var(--semi-color-warning)' },
  { label: '跳过', color: 'var(--semi-color-tertiary)' },
];
