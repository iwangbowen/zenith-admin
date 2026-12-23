import { users, userRoles, departments, positions, userPositions } from '../schema';
import { hashPassword } from '../../lib/password';
import { and, eq, isNull, inArray, sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_DEPARTMENTS, SEED_POSITIONS } from '@zenith/shared/seed';
import { SEED_CMS_EDITOR_USER } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedOrganization(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 4. 部门数据（数据来源：@zenith/shared SEED_DEPARTMENTS）──────────────
  // 只插入不存在的部门，不覆盖用户修改的数据
  const existingDeptIds = new Set((await db.select({ id: departments.id }).from(departments)).map((r) => r.id));
  const newDeptRows = SEED_DEPARTMENTS.filter((row) => !existingDeptIds.has(row.id)).map((row) => ({
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    code: row.code,
    category: row.category ?? 'department',
    leaderId: row.leaderId ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    sort: row.sort,
    status: row.status,
  }));
  if (newDeptRows.length > 0) {
    await db.insert(departments).overridingSystemValue().values(newDeptRows).onConflictDoNothing();
    await db.execute(sql`SELECT setval('departments_id_seq', GREATEST((SELECT MAX(id) FROM departments), 1))`);
    logger.info(`  ✔ Departments seeded — ${newDeptRows.length} new entries`);
  } else {
    logger.info('  ✔ Departments up-to-date');
  }

  // ─── 5. 岗位数据（数据来源：@zenith/shared SEED_POSITIONS）────────────────
  // 只插入不存在的岗位，不覆盖用户修改的数据
  const existingPositionIds = new Set((await db.select({ id: positions.id }).from(positions)).map((r) => r.id));
  const newPositionRows = SEED_POSITIONS.filter((row) => !existingPositionIds.has(row.id)).map((row) => ({
    id: row.id,
    name: row.name,
    code: row.code,
    sort: row.sort,
    status: row.status,
    remark: row.remark ?? null,
  }));
  if (newPositionRows.length > 0) {
    await db.insert(positions).overridingSystemValue().values(newPositionRows).onConflictDoNothing();
    await db.execute(sql`SELECT setval('positions_id_seq', GREATEST((SELECT MAX(id) FROM positions), 1))`);
    logger.info(`  ✔ Positions seeded — ${newPositionRows.length} new entries`);
  } else {
    logger.info('  ✔ Positions up-to-date');
  }

  const [existingCmsEditor] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.username, SEED_CMS_EDITOR_USER.username), isNull(users.tenantId)))
    .limit(1);
  let cmsEditorId = existingCmsEditor?.id;
  if (!cmsEditorId) {
    const [created] = await db
      .insert(users)
      .values({
        username: SEED_CMS_EDITOR_USER.username,
        nickname: SEED_CMS_EDITOR_USER.nickname,
        email: SEED_CMS_EDITOR_USER.email,
        password: await hashPassword(SEED_CMS_EDITOR_USER.password),
        departmentId: SEED_CMS_EDITOR_USER.departmentId,
        status: 'enabled',
      })
      .returning({ id: users.id });
    cmsEditorId = created.id;
  }
  await db.insert(userRoles).values({ userId: cmsEditorId, roleId: SEED_CMS_EDITOR_USER.roleId }).onConflictDoNothing();

  // 管理员账号绑定超级管理员角色
  const [adminUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.username, 'admin'), isNull(users.tenantId)))
    .limit(1);
  if (adminUser) {
    // 只在管理员尚未设置部门时才设置默认部门（1）
    const [adminDetail] = await db
      .select({ departmentId: users.departmentId })
      .from(users)
      .where(eq(users.id, adminUser.id))
      .limit(1);
    if (adminDetail && adminDetail.departmentId === null) {
      await db.update(users).set({ departmentId: 1, updatedAt: new Date() }).where(eq(users.id, adminUser.id));
    }
    await db.insert(userRoles).values({ userId: adminUser.id, roleId: 1 }).onConflictDoNothing();
    await db.insert(userPositions).values({ userId: adminUser.id, positionId: 1 }).onConflictDoNothing();
    // 只在种子部门尚未设置负责人时才设置为超管
    const seedDeptIds = SEED_DEPARTMENTS.map((d) => d.id);
    const deptsNeedLeader = await db
      .select({ id: departments.id })
      .from(departments)
      .where(and(inArray(departments.id, seedDeptIds), isNull(departments.leaderId)));
    if (deptsNeedLeader.length > 0) {
      await db
        .update(departments)
        .set({ leaderId: adminUser.id, updatedAt: new Date() })
        .where(
          inArray(
            departments.id,
            deptsNeedLeader.map((d) => d.id),
          ),
        );
    }
    logger.info('  ✔ Admin user-role binding seeded');
  }
  ctx.cmsEditorId = cmsEditorId;
  ctx.adminUser = adminUser;
}
