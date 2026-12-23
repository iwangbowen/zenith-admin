import { roles, roleMenus, identityPermissionPolicies } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_ROLES } from '@zenith/shared/seed';
import { ALL_PERMISSIONS } from '@zenith/shared/permissions';
import { accessPolicyBaseline } from '@zenith/shared/identity';
import type { SeedContext } from './context';

export async function seedRoles(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 3. 角色数据（数据来源：@zenith/shared SEED_ROLES）────────────────────
  const roleRows = SEED_ROLES.map(({ id, name, code, description, status, dataScope }) => ({
    id,
    name,
    code,
    description,
    status,
    dataScope,
  }));
  await db.transaction(async (tx) => {
    const created = await tx
      .insert(roles)
      .overridingSystemValue()
      .values(roleRows)
      .onConflictDoNothing()
      .returning({ id: roles.id });
    if (created.length > 0) {
      const { publishRoleVersion } = await import('../../services/identity/authority-write.service');
      for (const { id } of created) {
        const role = SEED_ROLES.find((item) => item.id === id)!;
        const pageIds = role.menuIds ?? [];
        if (pageIds.length > 0) {
          await tx.insert(roleMenus).values(pageIds.map((menuId) => ({ roleId: id, menuId })));
        }
        await publishRoleVersion(tx, id, role.tenantId ?? null, role.permissionCodes ?? [], pageIds);
      }
    }
  });
  await db.execute(sql`SELECT setval('roles_id_seq', GREATEST((SELECT MAX(id) FROM roles), 1))`);
  logger.info('  ✔ Roles seeded (onConflictDoNothing)');

  // 权限治理默认策略：从共享权限注册表派生，平台级策略只补不覆盖管理员调整过的配置。
  const permissionPolicyRows = Object.entries(ALL_PERMISSIONS).map(([permissionCode, meta]) => {
    const { policyId: _policyId, version: _version, ...baseline } = accessPolicyBaseline(permissionCode, meta);
    return { ...baseline, tenantId: null };
  });
  if (permissionPolicyRows.length > 0) {
    await db.insert(identityPermissionPolicies).values(permissionPolicyRows).onConflictDoNothing();
  }
  logger.info(`  ✔ Permission governance policies seeded — ${permissionPolicyRows.length} definitions`);
}
