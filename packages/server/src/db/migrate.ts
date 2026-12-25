/**
 * 数据库迁移入口。
 *
 * 数据库 schema 的唯一迁移入口；不同部署方式负责在启动服务前调用：
 *   - 开发    `pnpm run dev`  → scripts/dev.mjs: migrate.ts → seed.ts → 服务
 *   - 生产    显式执行 `pnpm --filter @zenith/server run start:migrate`，初始化时再执行 seed；`pnpm --filter @zenith/server start` 只启动服务
 *   - 容器    Compose migrate 服务（或 K8s Job）执行迁移，成功后 api / worker 才启动；seed 另行执行
 *
 * 迁移失败必须以非零码退出，让开发脚本和部署依赖阻断服务启动，
 * 避免带着半迁移状态对外提供服务。
 */
import '@hono/zod-openapi';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { drizzle } from 'drizzle-orm/postgres-js';
import { config } from '../config';
import logger from '../lib/logger';
import { createPgClient } from './client';

const MIGRATIONS_FOLDER = './drizzle';

const client = createPgClient(config.migrationDatabaseUrl, { max: 1 });
// 迁移直接执行 SQL 文件，无需加载应用的 Drizzle 表与关系。
const db = drizzle(client);

try {
  if (config.bootstrapDatabaseUrl) {
    const { bootstrapDatabaseRoles } = await import('./bootstrap-roles');
    await bootstrapDatabaseRoles(config.bootstrapDatabaseUrl);
  }
  logger.info('Running migrations...');
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const rlsViolations = await client<{ relname: string; missing: string }[]>`
    select c.relname,
           concat_ws(
             '、',
             case when not c.relrowsecurity then 'ENABLE RLS' end,
             case when not c.relforcerowsecurity then 'FORCE RLS' end,
             case when not exists (
               select 1 from pg_policies p
               where p.schemaname = 'public'
                 and p.tablename = c.relname
                 and p.policyname = 'tenant_isolation'
             ) then 'tenant_isolation 策略' end
           ) as missing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p')
      and not c.relispartition
      and exists (
        select 1 from pg_attribute a
        where a.attrelid = c.oid
          and a.attname = 'tenant_id'
          and not a.attisdropped
      )
      and (
        not c.relrowsecurity
        or not c.relforcerowsecurity
        or not exists (
          select 1 from pg_policies p
          where p.schemaname = 'public'
            and p.tablename = c.relname
            and p.policyname = 'tenant_isolation'
        )
      )
    order by c.relname
  `;
  if (rlsViolations.length > 0) {
    throw new Error(
      `租户表 RLS 约束不完整：${rlsViolations.map((row) => `${row.relname}(${row.missing})`).join('；')}`,
    );
  }
  const [schemaState] = await client<{ current: boolean }[]>`
    select exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'identity_access_grant_items' and column_name = 'menu_id'
    ) and to_regclass('public.identity_access_grant_menus') is null as current
  `;
  if (!schemaState.current) {
    throw new Error('当前数据库使用旧权限基线，请在空库执行迁移和 seed。');
  }
  const { provisionScheduler } = await import('../bootstrap/provision-scheduler');
  const { withSystemDbScope } = await import('./scope');
  await withSystemDbScope('migrate:provision-scheduler', () => provisionScheduler());
  const { closeDb } = await import('./index');
  await closeDb();
  logger.info('Migrations complete.');
} catch (err) {
  logger.error('Migration failed — 服务不会启动，请修复后重跑。', err);
  await client.end({ timeout: 5 }).catch(() => undefined);
  process.exit(1);
}

await client.end();
process.exit(0);
