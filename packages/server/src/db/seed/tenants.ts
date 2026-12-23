import { tenants, tenantPackages, tenantPackageFeatures } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_TENANTS, SEED_TENANT_PACKAGES } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedTenants(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 租户套餐示例数据（数据来源：@zenith/shared SEED_TENANT_PACKAGES）─────────────────────────
  await db
    .insert(tenantPackages)
    .overridingSystemValue()
    .values(
      SEED_TENANT_PACKAGES.map(({ id, name, status, quotas, remark }) => ({
        id,
        name,
        status,
        quotas: quotas ?? null,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('tenant_packages_id_seq', GREATEST((SELECT MAX(id) FROM tenant_packages), 1))`);
  const pkgFeatureRows = SEED_TENANT_PACKAGES.flatMap((p) =>
    (p.features ?? []).map((featureKey) => ({ packageId: p.id, featureKey })),
  );
  if (pkgFeatureRows.length > 0) {
    await db.insert(tenantPackageFeatures).values(pkgFeatureRows).onConflictDoNothing();
  }
  logger.info('  ✔ Tenant packages seeded (onConflictDoNothing)');

  // ─── 租户示例数据（数据来源：@zenith/shared SEED_TENANTS）───────────────────────────────────
  await db
    .insert(tenants)
    .values(
      SEED_TENANTS.map(({ name, code, contactName, contactPhone, status, maxUsers, packageId, remark }) => ({
        name,
        code,
        contactName,
        contactPhone,
        status,
        maxUsers,
        packageId,
        remark,
      })),
    )
    .onConflictDoNothing();
  logger.info('  ✔ Tenants seeded (onConflictDoNothing)');
}
