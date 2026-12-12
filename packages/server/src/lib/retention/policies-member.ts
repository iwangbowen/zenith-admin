import type { RetentionPolicyDefinition } from './types';


export const MEMBER_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 会员中心 ───────────────────────────────────────────────────────────────
  {
    key: 'member_login_logs',
    title: '会员登录日志',
    module: '会员中心',
    tableName: 'member_login_logs',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: 'C 端会员登录记录。',
  },
  {
    key: 'member_notifications',
    title: '会员通知',
    module: '会员中心',
    tableName: 'member_notifications',
    timeColumn: 'created_at',
    defaultDays: 365,
    description: '生日礼 / 券到期 / 积分变动等会员站内通知，与管理端站内信同保留口径。',
  },

];
