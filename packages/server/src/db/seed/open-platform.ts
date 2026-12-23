import { apiScopes, ratePlans } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_API_SCOPES, SEED_RATE_PLANS } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedOpenPlatform(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 开放平台：API Scope 注册表（来源：@zenith/shared SEED_API_SCOPES）──────
  await db
    .insert(apiScopes)
    .overridingSystemValue()
    .values(
      SEED_API_SCOPES.map(({ id, code, name, description, scopeGroup, status }) => ({
        id,
        code,
        name,
        description,
        scopeGroup,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('api_scopes_id_seq', GREATEST((SELECT MAX(id) FROM api_scopes), 1))`);
  logger.info('  ✔ API scopes seeded (onConflictDoNothing)');

  // ─── 开放平台：限流套餐（来源：@zenith/shared SEED_RATE_PLANS）──────────────
  await db
    .insert(ratePlans)
    .overridingSystemValue()
    .values(
      SEED_RATE_PLANS.map(({ id, code, name, description, qpsLimit, dailyQuota, monthlyQuota, isDefault, status }) => ({
        id,
        code,
        name,
        description,
        qpsLimit,
        dailyQuota,
        monthlyQuota,
        isDefault,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('rate_plans_id_seq', GREATEST((SELECT MAX(id) FROM rate_plans), 1))`);
  logger.info('  ✔ Rate plans seeded (onConflictDoNothing)');
}
