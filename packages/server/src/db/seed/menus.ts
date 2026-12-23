import { menus } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_MENUS } from '@zenith/shared/seed';
import type { SeedContext } from './context';

/** 手工创建菜单的 id 起点：与 SEED_MENUS 的 id 段（当前最大 15021）留出足够间隔，避免后续新增 seed 菜单撞 id */
const MENU_CUSTOM_ID_START = 100000;

export async function seedMenus(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 2. 菜单数据（数据来源：@zenith/shared SEED_MENUS）─────────────────────
  // 只新增不更新：SEED_MENUS 决定新菜单的初始定义，已存在的行（含页面上的改名 / 换图标 /
  // 排序 / 禁用 / 隐藏 / 换父级）不被回写；手工创建的菜单及 role_menus / user_menus 授权、收藏原样保留。
  // 修改既有内置菜单的定义（如迁移 path / component / 权限码）需要单独的数据迁移，seed 不负责同步。
  const menuRows = SEED_MENUS.map((row) => ({
    id: row.id,
    parentId: row.parentId,
    title: row.title,
    name: row.name ?? null,
    path: row.path ?? null,
    component: row.component ?? null,
    icon: row.icon ?? null,
    type: row.type,
    permission: row.permission ?? null,
    sort: row.sort,
    status: row.status,
    visible: row.visible,
    featureKey: row.featureKey ?? null,
  }));
  const insertedMenus = await db
    .insert(menus)
    .overridingSystemValue()
    .values(menuRows)
    .onConflictDoNothing({ target: menus.id })
    .returning({ id: menus.id });
  // 手工创建的菜单从 100000 起分配 id，避免与后续新增的 seed 菜单（当前最大 15021）撞 id
  await db.execute(sql`SELECT setval('menus_id_seq', GREATEST((SELECT MAX(id) FROM menus), ${MENU_CUSTOM_ID_START}))`);
  logger.info(`  ✔ Menus seeded (onConflictDoNothing) — ${menuRows.length} defined, ${insertedMenus.length} inserted`);
}
