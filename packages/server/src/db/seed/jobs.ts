import { cronJobs, rateLimitRules } from '../schema';
import logger from '../../lib/logger';
import { SEED_CRON_JOBS, SEED_RATE_LIMIT_RULES } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedJobs(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 9. 定时任务种子数据（数据来源：@zenith/shared SEED_CRON_JOBS）─────────
  const cronJobRows = SEED_CRON_JOBS.map(({ name, cronExpression, handler, status, description }) => ({
    name,
    cronExpression,
    handler,
    status,
    description,
  }));
  await db.insert(cronJobs).values(cronJobRows).onConflictDoNothing();
  logger.info('  ✔ Cron jobs seeded (onConflictDoNothing)');

  // ─── 10. 限流规则种子数据（数据来源：@zenith/shared SEED_RATE_LIMIT_RULES）──
  await db
    .insert(rateLimitRules)
    .values(
      SEED_RATE_LIMIT_RULES.map(
        ({ name, description, windowMs, limit, keyType, enabled, blockedMessage, pathPatterns }) => ({
          name,
          description,
          windowMs,
          limit,
          keyType,
          enabled,
          blockedMessage,
          pathPatterns,
        }),
      ),
    )
    .onConflictDoNothing();
  logger.info('  ✔ Rate limit rules seeded (onConflictDoNothing)');
}
