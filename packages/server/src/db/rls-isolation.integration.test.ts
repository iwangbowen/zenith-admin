import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgClient } from './client';

/**
 * 真实 PostgreSQL RLS 回归：需要一个已执行当前迁移、且配置了 zenith_app 角色的库。
 * 本地可用 zenith_app 连接串运行：
 *   RLS_TEST_DATABASE_URL=postgresql://zenith_app:...@localhost:5432/... pnpm ...
 */
const connection = process.env.RLS_TEST_DATABASE_URL;

describe.skipIf(!connection)('PostgreSQL RLS isolation (zenith_app)', () => {
  const sql = connection ? createPgClient(connection, { max: 2, onnotice: () => undefined }) : null;
  const label = `rls-${randomUUID().slice(0, 8)}`;
  let tenantA: number;
  let tenantB: number;
  let roleA: number;
  let roleB: number;
  let roleP: number;

  const setScope = async (tx: { unsafe: (q: string, p?: unknown[]) => Promise<unknown> }, scope: string, tenant?: number) => {
    await tx.unsafe("select set_config('app.tenant_scope', $1, true), set_config('app.tenant_id', $2, true)", [
      scope,
      tenant == null ? '' : String(tenant),
    ]);
  };

  beforeAll(async () => {
    if (!sql) return;
    await sql.begin(async (tx) => {
      await setScope(tx, 'system');
      const tenants = await tx.unsafe(
        `insert into tenants (name, code) values ($1, $2), ($3, $4) returning id`,
        [`RLS A ${label}`, `${label}-a`, `RLS B ${label}`, `${label}-b`],
      );
      const rows = tenants as Array<{ id: number }>;
      tenantA = rows[0].id;
      tenantB = rows[1].id;
      const roles = await tx.unsafe(
        `insert into roles (code, name, tenant_id) values ($1, $2, $3), ($4, $5, $6) returning id`,
        [`${label}-a`, 'A', tenantA, `${label}-b`, 'B', tenantB],
      );
      const roleRows = roles as Array<{ id: number }>;
      roleA = roleRows[0].id;
      roleB = roleRows[1].id;
      const [platformRole] = (await tx.unsafe(
        `insert into roles (code, name, tenant_id) values ($1, $2, null) returning id`,
        [`${label}-p`, 'P'],
      )) as Array<{ id: number }>;
      roleP = platformRole.id;
    });
  }, 60_000);

  afterAll(async () => {
    if (!sql) return;
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from roles where code like $1 or code like $2 or code like $3`, [
          `${label}-%`,
          `${label}-a`,
          `${label}-b`,
        ]);
        await tx.unsafe(`delete from tenants where code in ($1, $2)`, [`${label}-a`, `${label}-b`]);
      });
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
    }
  });

  it('tenant scope 只能看到并修改本租户行', async () => {
    if (!sql) return;
    await sql.begin(async (tx) => {
      await setScope(tx, 'tenant', tenantA);
      const visible = (await tx.unsafe(`select id, tenant_id from roles where code like $1`, [`${label}-%`])) as Array<{
        id: number;
        tenant_id: number | null;
      }>;
      expect(visible.map((row) => row.id)).toEqual([roleA]);
      const updated = (await tx.unsafe(`update roles set name = 'hacked' where id = $1 returning id`, [roleB])) as Array<{
        id: number;
      }>;
      expect(updated).toHaveLength(0);
      const removed = (await tx.unsafe(`delete from roles where id = $1 returning id`, [roleB])) as Array<{
        id: number;
      }>;
      expect(removed).toHaveLength(0);
    });
    await expect(
      sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        await tx.unsafe(`insert into roles (code, name, tenant_id) values ($1, 'cross', $2)`, [
          `${label}-x`,
          tenantB,
        ]);
      }),
    ).rejects.toThrow(/row-level security/i);
  });

  it('未设置 scope 时 fail-closed，platform/system 可跨租户访问', async () => {
    if (!sql) return;
    const noScope = (await sql.unsafe(`select id from roles where code like $1`, [`${label}-%`])) as unknown[];
    expect(noScope).toHaveLength(0);
    await sql.begin(async (tx) => {
      await setScope(tx, 'platform');
      const all = (await tx.unsafe(`select id from roles where code like $1 order by id`, [`${label}-%`])) as Array<{
        id: number;
      }>;
      expect(all.map((row) => row.id)).toEqual([roleA, roleB, roleP]);
    });
  });

  it('tenantless 只看到平台行，zenith_readonly 受相同策略约束', async () => {
    if (!sql) return;
    await sql.begin(async (tx) => {
      await setScope(tx, 'tenantless');
      const visible = (await tx.unsafe(`select id, tenant_id from roles where code like $1`, [`${label}-%`])) as Array<{
        id: number;
        tenant_id: number | null;
      }>;
      expect(visible.every((row) => row.tenant_id == null)).toBe(true);
      await setScope(tx, 'tenant', tenantA);
      await tx.unsafe('set local role zenith_readonly');
      const readonlyVisible = (await tx.unsafe(`select id from roles where code like $1`, [`${label}-%`])) as Array<{
        id: number;
      }>;
      expect(readonlyVisible.map((row) => row.id)).toEqual([roleA]);
    });
  });
});
