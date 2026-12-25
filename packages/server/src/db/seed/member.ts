import { coupons, tenants } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { config } from '../../config';
import { SEED_COUPONS } from '@zenith/shared/seed';
import { seedMemberConfigDefaults } from '../tenant-defaults';
import type { SeedContext } from './context';

export async function seedMemberConfigs(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ── 优惠券模板（平台默认，租户继承读取）──────────────────────────────────────
  await db
    .insert(coupons)
    .overridingSystemValue()
    .values(
      SEED_COUPONS.map(
        ({
          id,
          name,
          type,
          faceValue,
          threshold,
          maxDiscount,
          totalQuantity,
          perLimit,
          validType,
          validDays,
          exchangePoints,
          status,
          description,
        }) => ({
          id,
          name,
          type,
          faceValue,
          threshold,
          maxDiscount,
          totalQuantity,
          perLimit,
          validType,
          validDays,
          exchangePoints: exchangePoints ?? 0,
          status,
          description,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('coupons_id_seq', GREATEST((SELECT MAX(id) FROM coupons), 1))`);
  logger.info('  ✓ Coupons seeded (onConflictDoNothing)');

  // ── 会员配置：平台默认 + 每个租户独立副本 ───────────────────────────────────
  await seedMemberConfigDefaults(db, null);
  if (config.multiTenantMode) {
    const tenantRows = await db.select({ id: tenants.id }).from(tenants);
    for (const tenant of tenantRows) {
      await seedMemberConfigDefaults(db, tenant.id);
    }
  }
  logger.info('  ✓ Member levels / tags / checkin configs seeded (onConflictDoNothing)');
}
