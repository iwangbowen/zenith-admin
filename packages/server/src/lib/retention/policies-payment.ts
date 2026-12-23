import type { RetentionPolicyDefinition } from './types';

export const PAYMENT_POLICIES_HEAD: readonly RetentionPolicyDefinition[] = [
  {
    key: 'payment_recon_runs',
    title: '支付对账运行历史',
    module: '支付中心',
    tableName: 'payment_recon_runs',
    timeColumn: 'created_at',
    defaultDays: 3650,
    description: '对账运行输入快照、规则版本和结果，用于财务追溯。',
  },
  {
    key: 'payment_recon_case_events',
    title: '支付差异案件事件',
    module: '支付中心',
    tableName: 'payment_recon_case_events',
    timeColumn: 'created_at',
    defaultDays: 3650,
    description: '差异案件追加式调查、审批与处置历史。',
  },
];

export const PAYMENT_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 支付中心 ───────────────────────────────────────────────────────────────
  {
    key: 'payment_notify_logs',
    title: '支付回调日志',
    module: '支付中心',
    tableName: 'payment_notify_logs',
    timeColumn: 'created_at',
    defaultDays: 365,
    description: '渠道异步回调原始报文，用于对账与纠纷举证。',
  },
  {
    key: 'payment_risk_hits',
    title: '支付风控命中',
    module: '支付中心',
    tableName: 'payment_risk_hits',
    timeColumn: 'created_at',
    defaultDays: 365,
    description: '支付风控规则命中流水。',
  },
];
