import type { DispatchNodeId, DispatchTone } from './job-dispatch-model';

export type DispatchTrigger = { title: string; atMs: number };

export type DispatchStation = {
  id: DispatchNodeId;
  title: string;
  /** 窄胶囊下的短标签；缺省回退 title */
  shortTitle?: string;
  summary: string;
  secondary?: string;
  nextTrigger?: DispatchTrigger;
  tone: DispatchTone;
  state?: 'running' | 'stale' | 'queued';
  /** 胶囊上的计数徽标 */
  badge?: number;
  /** 当前在途 / 待领取计数（仅触发源列填写），供顶部与底部指标汇总 */
  runningCount?: number;
  waitingCount?: number;
};

export type DispatchColumn = {
  title?: string;
  /** 纵向窄布局的阶段短标签 */ shortTitle?: string;
  stations: readonly DispatchStation[];
};
