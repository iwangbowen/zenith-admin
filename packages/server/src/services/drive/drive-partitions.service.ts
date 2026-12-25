import { sql } from 'drizzle-orm';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';

const TABLES = ['drive_activities', 'drive_share_access_logs'] as const;
const ready = new Set<string>();

export function driveLogMonth(date: Date) {
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid drive log date');
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const literal = (value: Date) =>
    `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-01 00:00:00+00`;
  return {
    suffix: `${year}${String(month + 1).padStart(2, '0')}`,
    from: literal(new Date(Date.UTC(year, month, 1))),
    to: literal(new Date(Date.UTC(year, month + 1, 1))),
  };
}

export async function ensureDriveLogPartitions(date = new Date(), executor: DbExecutor = db): Promise<void> {
  const month = driveLogMonth(date);
  if (ready.has(month.suffix)) return;
  const create = async (tx: DbExecutor) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('drive-log-partitions'))`);
    for (const table of TABLES) {
      const partition = `${table}_p${month.suffix}`;
      // 迁移脚本（owner 角色）会预先创建并启用 RLS 的月分区；运行时角色无法 ALTER 非自有表，
      // 已完整加固的分区直接复用，只有真正缺失或未完成加固的分区才由运行时补建。
      const existing = await tx.execute<{ secured: boolean }>(sql`
        SELECT (
          c.relrowsecurity
          AND c.relforcerowsecurity
          AND EXISTS (
            SELECT 1 FROM pg_policies p
            WHERE p.schemaname = 'public' AND p.tablename = ${partition}::text AND p.policyname = 'tenant_isolation'
          )
          AND has_table_privilege('zenith_readonly', format('public.%I', ${partition}::text), 'SELECT')
        ) AS secured
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ${partition}::text
        LIMIT 1
      `);
      if (existing[0]?.secured) continue;
      await tx.execute(
        sql.raw(
          `CREATE TABLE IF NOT EXISTS "${partition}" PARTITION OF "${table}" ` +
            `FOR VALUES FROM ('${month.from}') TO ('${month.to}')`,
        ),
      );
      await tx.execute(sql.raw(`GRANT SELECT ON "${partition}" TO zenith_readonly`));
      // 新分区由运行时角色创建，必须同步启用 RLS 并挂上与父表一致的租户策略。
      await tx.execute(sql.raw(`ALTER TABLE "${partition}" ENABLE ROW LEVEL SECURITY`));
      await tx.execute(sql.raw(`ALTER TABLE "${partition}" FORCE ROW LEVEL SECURITY`));
      await tx.execute(sql.raw(`DROP POLICY IF EXISTS tenant_isolation ON "${partition}"`));
      await tx.execute(
        sql.raw(
          `CREATE POLICY tenant_isolation ON "${partition}" FOR ALL TO zenith_app, zenith_readonly ` +
            `USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL)) ` +
            `WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))`,
        ),
      );
    }
  };
  if (executor === db) {
    await db.transaction(create);
    ready.add(month.suffix);
  } else {
    // An outer transaction may roll back its DDL; only cache our own committed work.
    await create(executor);
  }
}

export async function prepareDriveLogPartitions(): Promise<string> {
  const now = new Date();
  for (let offset = -1; offset <= 2; offset++) {
    await ensureDriveLogPartitions(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)));
  }
  return '网盘日志月分区已就绪';
}

async function expiredPartitionNames(table: (typeof TABLES)[number], days: number): Promise<string[]> {
  if (days <= 0) return [];
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const rows = await db.execute(sql`
    SELECT child.relname AS name FROM pg_inherits i
    JOIN pg_class child ON child.oid = i.inhrelid
    WHERE i.inhparent = ${table}::regclass
  `);
  const names: string[] = [];
  for (const row of rows) {
    if (typeof row.name !== 'string') throw new Error('Invalid partition metadata');
    const suffix = row.name.slice(`${table}_p`.length);
    if (row.name !== `${table}_p${suffix}` || !/^\d{6}$/.test(suffix)) continue;
    const month = Number(suffix.slice(4));
    if (month < 1 || month > 12) continue;
    const upper = new Date(Date.UTC(Number(suffix.slice(0, 4)), month, 1));
    if (upper <= cutoff) names.push(row.name);
  }
  return names.sort();
}

export async function cleanDriveLogPartitions(
  table: (typeof TABLES)[number],
  days: number,
  preview = false,
): Promise<number> {
  let count = 0;
  for (const name of await expiredPartitionNames(table, days)) {
    count += await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('drive-log-partitions'))`);
      const exists = await tx.execute(sql`SELECT to_regclass(${name}) AS relation`);
      if (!exists[0]?.relation) return 0;
      const rows = await tx.execute(sql.raw(`SELECT count(*)::bigint AS count FROM "${name}"`));
      if (!preview) await tx.execute(sql.raw(`DROP TABLE "${name}"`));
      return Number(rows[0].count);
    });
    if (!preview) ready.delete(name.slice(`${table}_p`.length));
  }
  return count;
}
