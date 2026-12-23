import { analyticsEventMeta, analyticsSites } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_ANALYTICS_EVENT_META, SEED_ANALYTICS_SITES } from '@zenith/shared/seed';
import { SEED_ANALYTICS_SEGMENTS } from '@zenith/shared/seed';
import { analyticsUserSegments } from '../schema';
import type { SeedContext } from './context';

export async function seedAnalytics(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 行为中心：服务端权威事件 Tracking Plan 初始种子（数据来源：@zenith/shared SEED_ANALYTICS_EVENT_META）──
  // 冲突目标为 eventName（业务唯一键），不写 id（由数据库自增），避免覆盖治理侧已运行时调整的字段
  await db
    .insert(analyticsEventMeta)
    .values(
      SEED_ANALYTICS_EVENT_META.map(
        ({ eventName, displayName, category, description, propertySchema, strictMode }) => ({
          eventName,
          displayName,
          category,
          description,
          propertySchema,
          strictMode,
        }),
      ),
    )
    .onConflictDoNothing();
  logger.info('  ✔ Analytics event meta (tracking plan) seeded (onConflictDoNothing)');

  // ─── 行为中心：站点模型初始种子（数据来源：@zenith/shared SEED_ANALYTICS_SITES）──
  await db
    .insert(analyticsSites)
    .overridingSystemValue()
    .values(
      SEED_ANALYTICS_SITES.map(
        ({ id, tenantId, siteKey, name, appId, allowedOrigins, dailyEventQuota, status, remark }) => ({
          id,
          tenantId,
          siteKey,
          name,
          appId,
          allowedOrigins,
          dailyEventQuota,
          status,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('analytics_sites_id_seq', GREATEST((SELECT MAX(id) FROM analytics_sites), 1))`);
  logger.info('  ✔ Analytics sites seeded (onConflictDoNothing)');

  // ─── 行为中心：内置用户分群（数据来源：@zenith/shared SEED_ANALYTICS_SEGMENTS）──
  // 名称冲突（用户已手建同名分群）时跳过：全局分群 name 唯一约束 + onConflictDoNothing
  await db
    .insert(analyticsUserSegments)
    .overridingSystemValue()
    .values(
      SEED_ANALYTICS_SEGMENTS.map(({ id, tenantId, name, description, rules, status }) => ({
        id,
        tenantId,
        name,
        description,
        rules,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('analytics_user_segments_id_seq', GREATEST((SELECT MAX(id) FROM analytics_user_segments), 1))`,
  );
  logger.info('  ✔ Analytics segments seeded (onConflictDoNothing)');
}
