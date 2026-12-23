import type { RetentionPolicyDefinition } from './types';
import { db } from '../../db';
import { sql } from 'drizzle-orm';

export const OPENPLATFORM_POLICIES: readonly RetentionPolicyDefinition[] = [
  // ── 开放平台 ───────────────────────────────────────────────────────────────
  {
    key: 'open_api_call_logs',
    title: '开放 API 调用日志',
    module: '开放平台',
    tableName: 'open_api_call_logs',
    timeColumn: 'created_at',
    defaultDays: 90,
    description: '开放网关调用明细；按日聚合统计由独立任务生成，不受本策略影响。',
  },
  {
    key: 'app_webhook_deliveries',
    title: '开放应用 Webhook 投递',
    module: '开放平台',
    tableName: 'app_webhook_deliveries',
    timeColumn: 'created_at',
    defaultDays: 180,
    description: '开放应用 Webhook 的投递与重试记录。',
  },
  {
    key: 'oauth2_tokens',
    title: 'OAuth2 令牌',
    module: '开放平台',
    tableName: 'oauth2_tokens',
    timeColumn: 'expires_at',
    defaultDays: 30,
    mode: 'expiresAt',
    onDeleted: async () => {
      // 令牌随族级联，孤儿令牌族一并回收
      await db.execute(sql`
        DELETE FROM oauth2_token_families f
        WHERE NOT EXISTS (SELECT 1 FROM oauth2_tokens t WHERE t.family_id = f.id)
      `);
    },
    description:
      '开放平台 OAuth2 access / refresh 令牌；到期后保留一段时间供审计与重放检测，随后连同无引用的令牌族一并删除。',
  },
];
