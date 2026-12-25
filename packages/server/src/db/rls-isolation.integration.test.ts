import { randomUUID } from 'node:crypto';
import type { TransactionSql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import classification from './rls-table-classification.json' with { type: 'json' };
import { createPgClient } from './client';
import { inspectMigrationRls } from './migration-rls';
import { readMigrationSqlFiles } from '../test-utils/migration-files';

/**
 * 真实 PostgreSQL RLS 回归：需要一个已执行当前迁移、且配置了 zenith_app 角色的库。
 * 本地可用 zenith_app 连接串运行：
 *   RLS_TEST_DATABASE_URL=postgresql://zenith_app:...@localhost:5432/... pnpm ...
 */
const connection = process.env.RLS_TEST_DATABASE_URL;
const migrationInspection = inspectMigrationRls(readMigrationSqlFiles(new URL('../../drizzle', import.meta.url)));
const expectedTenantTables = [...classification.strictTenantTables, ...classification.inheritedTenantTables].sort();

describe.skipIf(!connection)('PostgreSQL RLS isolation (zenith_app)', () => {
  const sql = connection ? createPgClient(connection, { max: 2, onnotice: () => undefined }) : null;
  const label = `rls-${randomUUID().slice(0, 8)}`;
  let tenantA: number;
  let tenantB: number;
  let roleA: number;
  let roleB: number;
  let roleP: number;

  const setScope = async (tx: TransactionSql, scope: string, tenant?: number, actorUserId?: number) => {
    await tx.unsafe(
      "select set_config('app.tenant_scope', $1, true), set_config('app.tenant_id', $2, true), set_config('app.actor_user_id', $3, true)",
      [scope, tenant == null ? '' : String(tenant), actorUserId == null ? '' : String(actorUserId)],
    );
  };

  beforeAll(async () => {
    if (!sql) return;
    await sql.begin(async (tx) => {
      await setScope(tx, 'system');
      const tenants = await tx.unsafe(`insert into tenants (name, code) values ($1, $2), ($3, $4) returning id`, [
        `RLS A ${label}`,
        `${label}-a`,
        `RLS B ${label}`,
        `${label}-b`,
      ]);
      const rows = tenants as unknown as Array<{ id: number }>;
      tenantA = rows[0].id;
      tenantB = rows[1].id;
      const roles = await tx.unsafe(
        `insert into roles (code, name, tenant_id) values ($1, $2, $3), ($4, $5, $6) returning id`,
        [`${label}-a`, 'A', tenantA, `${label}-b`, 'B', tenantB],
      );
      const roleRows = roles as unknown as Array<{ id: number }>;
      roleA = roleRows[0].id;
      roleB = roleRows[1].id;
      const [platformRole] = (await tx.unsafe(
        `insert into roles (code, name, tenant_id) values ($1, $2, null) returning id`,
        [`${label}-p`, 'P'],
      )) as unknown as Array<{ id: number }>;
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

  it('数据库现状：所有 tenant_id 表启用了 FORCE RLS 且策略与基线分类一致', async () => {
    if (!sql) return;
    const rows = (await sql.unsafe(`
      select c.relname,
             c.relispartition as is_partition,
             c.relrowsecurity as rls_enabled,
             c.relforcerowsecurity as rls_forced,
             exists (
               select 1 from pg_attribute a
               where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
             ) as has_tenant_id,
             exists (
               select 1 from pg_policies p
               where p.schemaname = 'public' and p.tablename = c.relname and p.policyname = 'tenant_isolation'
             ) as isolation_policy,
             exists (
               select 1 from pg_policies p
               where p.schemaname = 'public' and p.tablename = c.relname and p.policyname = 'tenant_isolation_read'
             ) as read_policy
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
      order by c.relname
    `)) as Array<{
      relname: string;
      is_partition: boolean;
      rls_enabled: boolean;
      rls_forced: boolean;
      has_tenant_id: boolean;
      isolation_policy: boolean;
      read_policy: boolean;
    }>;
    const tenantTables = rows.filter((row) => row.has_tenant_id && !row.is_partition);
    const partitionTables = rows.filter((row) => row.has_tenant_id && row.is_partition);
    expect(tenantTables.map((row) => row.relname).sort()).toEqual(expectedTenantTables);
    expect(partitionTables.length).toBeGreaterThan(0);
    expect(
      rows
        .filter((row) => row.has_tenant_id && (!row.rls_enabled || !row.rls_forced || !row.isolation_policy))
        .map((row) => row.relname),
    ).toEqual([]);
    const inherited = tenantTables
      .filter((row) => row.read_policy)
      .map((row) => row.relname)
      .sort();
    expect(inherited).toEqual([...classification.inheritedTenantTables].sort());
    const dictItems = rows.find((row) => row.relname === 'dict_items');
    expect(dictItems).toMatchObject({
      rls_enabled: true,
      rls_forced: true,
      isolation_policy: true,
      read_policy: true,
    });

    const policyRows = (await sql.unsafe(`
      select p.policyname, count(*)::int as count
      from pg_policies p
      join pg_class c on c.relname = p.tablename
        and c.relnamespace = (select oid from pg_namespace where nspname = 'public')
      where p.schemaname = 'public' and not c.relispartition
      group by p.policyname
    `)) as Array<{ policyname: string; count: number }>;
    expect(Object.fromEntries(policyRows.map((row) => [row.policyname, row.count]))).toEqual({
      tenant_isolation: expectedTenantTables.length,
      tenant_isolation_read: classification.inheritedTenantTables.length,
      tenant_self_update: 1,
      tenant_platform_global_counter: 1,
    });

    const consistencyTriggers = (await sql.unsafe(`
      select c.relname
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and not t.tgisinternal and not c.relispartition
        and t.tgname = 'tenant_consistency'
      order by c.relname
    `)) as Array<{ relname: string }>;
    expect(consistencyTriggers.map((row) => row.relname)).toEqual(
      [...migrationInspection.tenantConsistencyTriggers].sort(),
    );

    const referenceTriggers = (await sql.unsafe(`
      select c.relname
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and not t.tgisinternal and not c.relispartition
        and t.tgname = 'tenant_reference_consistency'
      order by c.relname
    `)) as Array<{ relname: string }>;
    expect(referenceTriggers.map((row) => row.relname)).toEqual(
      [...migrationInspection.tenantReferenceTriggers].sort(),
    );
  });

  it('tenant scope 只能看到并修改本租户行', async () => {
    if (!sql) return;
    await sql.begin(async (tx) => {
      await setScope(tx, 'tenant', tenantA);
      const visible = (await tx.unsafe(`select id, tenant_id from roles where code like $1`, [`${label}-%`])) as Array<{
        id: number;
        tenant_id: number | null;
      }>;
      // 角色为平台共享只读资产：租户可见自身角色 + 平台角色（tenant_id IS NULL），但不可见其他租户角色
      expect(visible.map((row) => row.id)).toEqual([roleA, roleP]);
      expect(visible.filter((row) => row.tenant_id === tenantB)).toHaveLength(0);
      const updated = (await tx.unsafe(`update roles set name = 'hacked' where id = $1 returning id`, [
        roleB,
      ])) as Array<{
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
        await tx.unsafe(`insert into roles (code, name, tenant_id) values ($1, 'cross', $2)`, [`${label}-x`, tenantB]);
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
      const readonlyVisible = (await tx.unsafe(`select id, tenant_id from roles where code like $1`, [
        `${label}-%`,
      ])) as Array<{
        id: number;
        tenant_id: number | null;
      }>;
      expect(readonlyVisible.map((row) => row.id)).toEqual([roleA, roleP]);
      expect(readonlyVisible.filter((row) => row.tenant_id === tenantB)).toHaveLength(0);
    });
  });

  it('tenant scope only allows the platform actor to update its own platform user row', async () => {
    if (!sql) return;
    let userId = 0;
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        const rows = (await tx.unsafe(
          `insert into users (username, nickname, password, status, tenant_id) values ($1, 'Platform', 'test-only', 'enabled', null) returning id`,
          [`${label}-platform-user`],
        )) as Array<{ id: number }>;
        userId = rows[0].id;
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const visible = (await tx.unsafe(`select id from users where id = $1`, [userId])) as Array<{ id: number }>;
        expect(visible.map((row) => row.id)).toEqual([userId]);
        const denied = (await tx.unsafe(`update users set nickname = 'hacked' where id = $1 returning id`, [
          userId,
        ])) as unknown[];
        expect(denied).toHaveLength(0);
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA, userId);
        const updated = (await tx.unsafe(`update users set nickname = 'self' where id = $1 returning nickname`, [
          userId,
        ])) as Array<{ nickname: string }>;
        expect(updated).toEqual([{ nickname: 'self' }]);
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA, 2_147_483_647);
        const denied = (await tx.unsafe(`update users set nickname = 'other' where id = $1 returning id`, [
          userId,
        ])) as unknown[];
        expect(denied).toHaveLength(0);
      });
    } finally {
      if (userId > 0) {
        await sql.begin(async (tx) => {
          await setScope(tx, 'system');
          await tx.unsafe(`delete from users where id = $1`, [userId]);
        });
      }
    }
  });

  it('继承平台默认值的表：tenant 可读平台行但只能写自身租户行', async () => {
    if (!sql) return;
    const platformCode = `${label}-platform-channel`;
    const ownCode = `${label}-own-channel`;
    const foreignCode = `${label}-foreign-channel`;
    let platformId: number;
    await sql.begin(async (tx) => {
      await setScope(tx, 'system');
      const [row] = (await tx.unsafe(
        `insert into channels (code, name, type, status, tenant_id) values ($1, 'platform', 'system', 'enabled', null) returning id`,
        [platformCode],
      )) as Array<{ id: number }>;
      platformId = row.id;
    });
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const rows = (await tx.unsafe(`select id, tenant_id from channels where code = $1`, [platformCode])) as Array<{
          id: number;
          tenant_id: number | null;
        }>;
        expect(rows).toEqual([{ id: platformId, tenant_id: null }]);

        // 平台行对 tenant 只读：UPDATE / DELETE 不应命中任何行
        const updated = (await tx.unsafe(`update channels set name = 'hacked' where id = $1 returning id`, [
          platformId,
        ])) as unknown[];
        expect(updated).toHaveLength(0);
        const deleted = (await tx.unsafe(`delete from channels where id = $1 returning id`, [platformId])) as unknown[];
        expect(deleted).toHaveLength(0);

        const own = (await tx.unsafe(
          `insert into channels (code, name, type, status, tenant_id) values ($1, 'own', 'system', 'enabled', $2) returning id`,
          [ownCode, tenantA],
        )) as Array<{ id: number }>;
        expect(own).toHaveLength(1);
      });
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'tenant', tenantA);
          await tx.unsafe(
            `insert into channels (code, name, type, status, tenant_id) values ($1, 'foreign', 'system', 'enabled', $2)`,
            [foreignCode, tenantB],
          );
        }),
      ).rejects.toThrow(/row-level security/i);
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from channels where code like $1`, [`${label}-%`]);
      });
    }
  });

  it('字典表：租户可读平台字典与自身覆盖，不可读 / 改他租户或修改平台字典', async () => {
    if (!sql) return;
    const platformCode = `${label}-dict-platform`;
    const ownCode = `${label}-dict-own`;
    const foreignCode = `${label}-dict-foreign`;
    let platformId: number;
    let ownId: number;
    let foreignId: number;
    await sql.begin(async (tx) => {
      await setScope(tx, 'system');
      const [row] = (await tx.unsafe(`insert into dicts (name, code, tenant_id) values ($1, $2, null) returning id`, [
        'Platform Dict',
        platformCode,
      ])) as Array<{ id: number }>;
      platformId = row.id;
      const others = (await tx.unsafe(
        `insert into dicts (name, code, tenant_id) values ($1, $2, $3), ($4, $5, $6) returning id`,
        ['Own Dict', ownCode, tenantA, 'Foreign Dict', foreignCode, tenantB],
      )) as Array<{ id: number }>;
      ownId = others[0].id;
      foreignId = others[1].id;
      await tx.unsafe(
        `insert into dict_items (dict_id, label, value) values ($1, $2, '1'), ($3, $4, '2'), ($5, $6, '3')`,
        [platformId, `${label}-item-platform`, ownId, `${label}-item-own`, foreignId, `${label}-item-foreign`],
      );
    });
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const visible = (await tx.unsafe(`select code, tenant_id from dicts where code like $1 order by code`, [
          `${label}-dict-%`,
        ])) as Array<{ code: string; tenant_id: number | null }>;
        expect(visible).toEqual([
          { code: ownCode, tenant_id: tenantA },
          { code: platformCode, tenant_id: null },
        ]);
        const updated = (await tx.unsafe(`update dicts set name = 'hacked' where id = $1 returning id`, [
          platformId,
        ])) as unknown[];
        expect(updated).toHaveLength(0);
        const removed = (await tx.unsafe(`delete from dicts where id = $1 returning id`, [platformId])) as unknown[];
        expect(removed).toHaveLength(0);

        // 子表 dict_items 通过父表 dicts 的 RLS 策略限制：可见平台 + 本租户项，不可见他租户 / 修改平台项
        const visibleItems = (await tx.unsafe(`select label from dict_items where label like $1 order by label`, [
          `${label}-item-%`,
        ])) as Array<{ label: string }>;
        expect(visibleItems.map((item) => item.label)).toEqual([`${label}-item-own`, `${label}-item-platform`]);
        const platformItemId = (await tx.unsafe(`select id from dict_items where label = $1`, [
          `${label}-item-platform`,
        ])) as Array<{ id: number }>;
        expect(platformItemId).toHaveLength(1);
        const updatedItem = (await tx.unsafe(`update dict_items set label = 'hacked' where id = $1 returning id`, [
          platformItemId[0].id,
        ])) as unknown[];
        expect(updatedItem).toHaveLength(0);
        const deletedItem = (await tx.unsafe(`delete from dict_items where id = $1 returning id`, [
          platformItemId[0].id,
        ])) as unknown[];
        expect(deletedItem).toHaveLength(0);
      });
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'tenant', tenantA);
          await tx.unsafe(`insert into dicts (name, code, tenant_id) values ('Foreign', $1, $2)`, [
            `${label}-dict-forged`,
            tenantB,
          ]);
        }),
      ).rejects.toThrow(/row-level security/i);
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'tenant', tenantA);
          await tx.unsafe(`insert into dict_items (dict_id, label, value) values ($1, 'forged', '9')`, [foreignId]);
        }),
      ).rejects.toThrow(/row-level security/i);
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from dicts where code like $1`, [`${label}-dict-%`]);
      });
    }
  });

  it('系统设置继承表：租户可读平台设置与自身覆盖，不可读写他租户或修改平台行', async () => {
    if (!sql) return;
    const module = `${label}-settings`;
    let platformId: number;
    let foreignId: number;
    await sql.begin(async (tx) => {
      await setScope(tx, 'system');
      const rows = (await tx.unsafe(
        `insert into system_settings (module, tenant_id) values ($1, null), ($1, $2), ($1, $3) returning id, tenant_id`,
        [module, tenantA, tenantB],
      )) as Array<{ id: number; tenant_id: number | null }>;
      platformId = rows.find((row) => row.tenant_id === null)!.id;
      foreignId = rows.find((row) => row.tenant_id === tenantB)!.id;
    });
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const visible = (await tx.unsafe(
          `select id, tenant_id from system_settings where module = $1 order by tenant_id nulls last`,
          [module],
        )) as Array<{ id: number; tenant_id: number | null }>;
        expect(visible.map((row) => row.tenant_id)).toEqual([tenantA, null]);
        const updatedPlatform = (await tx.unsafe(
          `update system_settings set module = 'hacked' where id = $1 returning id`,
          [platformId],
        )) as unknown[];
        expect(updatedPlatform).toHaveLength(0);
        const updatedForeign = (await tx.unsafe(
          `update system_settings set module = 'hacked' where id = $1 returning id`,
          [foreignId],
        )) as unknown[];
        expect(updatedForeign).toHaveLength(0);
        const own = (await tx.unsafe(
          `insert into system_settings (module, tenant_id) values ($1, $2) on conflict (module, tenant_id) do nothing returning id`,
          [`${module}-own`, tenantA],
        )) as Array<{ id: number }>;
        expect(own).toHaveLength(1);
      });
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'tenant', tenantA);
          await tx.unsafe(`insert into system_settings (module, tenant_id) values ($1, $2)`, [
            `${module}-forged`,
            tenantB,
          ]);
        }),
      ).rejects.toThrow(/row-level security/i);
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from system_settings where module like $1`, [`${module}%`]);
      });
    }
  });

  it('tenant_id=0 哨兵表：tenantless 可读写平台行，tenant 不可越权', async () => {
    if (!sql) return;
    const eventName = `${label}-sentinel`;
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(
          `insert into analytics_event_quality_daily (tenant_id, stat_date, event_name, issue_type, count)
           values (0, current_date, $1, 'origin_rejected', 1)
           on conflict (tenant_id, stat_date, event_name, issue_type) do nothing`,
          [eventName],
        );
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenantless');
        const rows = (await tx.unsafe(`select tenant_id from analytics_event_quality_daily where event_name = $1`, [
          eventName,
        ])) as Array<{ tenant_id: number }>;
        expect(rows).toEqual([{ tenant_id: 0 }]);
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const rows = (await tx.unsafe(`select tenant_id from analytics_event_quality_daily where event_name = $1`, [
          eventName,
        ])) as unknown[];
        expect(rows).toHaveLength(0);
      });
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'tenant', tenantA);
          await tx.unsafe(
            `insert into analytics_event_quality_daily (tenant_id, stat_date, event_name, issue_type, count)
             values (0, current_date, $1, 'quota_exceeded', 1)`,
            [eventName],
          );
        }),
      ).rejects.toThrow(/row-level security/i);
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from analytics_event_quality_daily where event_name = $1`, [eventName]);
      });
    }
  });

  it('全局事件字典表：已认证租户可共享读写，未设置 scope 仍 fail-closed', async () => {
    if (!sql) return;
    const eventName = `${label}-global-meta`;
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(
          `insert into analytics_event_meta (tenant_id, event_name, display_name, status) values ($1, $2, 'shown', 'active')`,
          [tenantB, eventName],
        );
      });
      const noScope = (await sql.unsafe(`select id from analytics_event_meta where event_name = $1`, [
        eventName,
      ])) as unknown[];
      expect(noScope).toHaveLength(0);
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const updated = (await tx.unsafe(
          `update analytics_event_meta set display_name = 'updated' where event_name = $1 returning tenant_id`,
          [eventName],
        )) as Array<{ tenant_id: number | null }>;
        expect(updated).toEqual([{ tenant_id: tenantB }]);
      });
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from analytics_event_meta where event_name = $1`, [eventName]);
      });
    }
  });

  it('user_events：tenant 只能额外读取可信 CMS 事实，且不能修改平台行', async () => {
    if (!sql) return;
    const trustedId = randomUUID();
    const untrustedId = randomUUID();
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(
          `insert into user_events (event_id, tenant_id, event_type, event_name, page_path, properties)
           values ($1, null, 'custom', $2, '/cms', '{"trustedCms":true}'::jsonb),
                  ($3, null, 'custom', $2, '/cms', '{"trustedCms":false}'::jsonb)`,
          [trustedId, `${label}-cms-event`, untrustedId],
        );
        const stored = (await tx.unsafe(
          `select event_id, properties from user_events where event_name = $1 order by event_id`,
          [`${label}-cms-event`],
        )) as Array<{ event_id: string; properties: Record<string, unknown> }>;
        expect(stored).toHaveLength(2);
        expect(stored.find((row) => row.event_id === trustedId)?.properties).toEqual({ trustedCms: true });
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const visible = (await tx.unsafe(`select event_id from user_events where event_name = $1`, [
          `${label}-cms-event`,
        ])) as Array<{ event_id: string }>;
        expect(visible.map((row) => row.event_id)).toEqual([trustedId]);
        const updated = (await tx.unsafe(
          `update user_events set page_path = '/hacked' where event_id = $1 returning event_id`,
          [trustedId],
        )) as unknown[];
        expect(updated).toHaveLength(0);
      });
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from user_events where event_id = $1 or event_id = $2`, [trustedId, untrustedId]);
      });
    }
  });

  it('子表 tenant_id 自动继承用户租户并受强制 RLS 隔离', async () => {
    if (!sql) return;
    const userA = `${label}-qr-a`;
    const userB = `${label}-qr-b`;
    let userAId = 0;
    let userBId = 0;
    let replyId = 0;
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        const users = (await tx.unsafe(
          `insert into users (username, nickname, password, status, tenant_id)
           values ($1, 'A', 'test-only', 'enabled', $3), ($2, 'B', 'test-only', 'enabled', $4) returning id`,
          [userA, userB, tenantA, tenantB],
        )) as Array<{ id: number }>;
        expect(users).toHaveLength(2);
        userAId = users[0].id;
        userBId = users[1].id;
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const rows = (await tx.unsafe(
          `insert into chat_quick_replies (user_id, content) values ($1, 'hello') returning id, tenant_id`,
          [userAId],
        )) as Array<{ id: number; tenant_id: number | null }>;
        expect(rows).toEqual([{ id: expect.any(Number), tenant_id: tenantA }]);
        replyId = rows[0].id;
      });
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'tenant', tenantA);
          await tx.unsafe(`insert into chat_quick_replies (user_id, content) values ($1, 'foreign')`, [userBId]);
        }),
      ).rejects.toThrow(/row-level security|tenant consistency violation/i);
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantB);
        const visible = (await tx.unsafe(`select id from chat_quick_replies where id = $1`, [replyId])) as unknown[];
        expect(visible).toHaveLength(0);
        const updated = (await tx.unsafe(
          `update chat_quick_replies set content = 'hacked' where id = $1 returning id`,
          [replyId],
        )) as unknown[];
        expect(updated).toHaveLength(0);
        const removed = (await tx.unsafe(`delete from chat_quick_replies where id = $1 returning id`, [
          replyId,
        ])) as unknown[];
        expect(removed).toHaveLength(0);
      });
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from users where username = $1 or username = $2`, [userA, userB]);
      });
    }
  });

  it('user_roles 按用户租户继承并校验角色租户一致', async () => {
    if (!sql) return;
    const userA = `${label}-ur-a`;
    const userP = `${label}-ur-p`;
    try {
      let userAId = 0;
      let userPId = 0;
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        const rows = (await tx.unsafe(
          `insert into users (username, nickname, password, status, tenant_id)
           values ($1, 'A', 'test-only', 'enabled', $3), ($2, 'P', 'test-only', 'enabled', null) returning id`,
          [userA, userP, tenantA],
        )) as Array<{ id: number }>;
        userAId = rows[0].id;
        userPId = rows[1].id;
        const bindings = (await tx.unsafe(
          `insert into user_roles (user_id, role_id) values ($1, $2), ($3, $4) returning user_id, tenant_id`,
          [userAId, roleA, userPId, roleP],
        )) as Array<{ user_id: number; tenant_id: number | null }>;
        expect(bindings).toEqual(
          expect.arrayContaining([
            { user_id: userAId, tenant_id: tenantA },
            { user_id: userPId, tenant_id: null },
          ]),
        );
      });
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'system');
          await tx.unsafe(`insert into user_roles (user_id, role_id) values ($1, $2)`, [userAId, roleB]);
        }),
      ).rejects.toThrow(/tenant consistency violation/i);
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'system');
          await tx.unsafe(`insert into user_roles (user_id, role_id) values ($1, $2)`, [userPId, roleA]);
        }),
      ).rejects.toThrow(/tenant consistency violation/i);
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const visible = (await tx.unsafe(`select tenant_id from user_roles where user_id = $1`, [userAId])) as Array<{
          tenant_id: number | null;
        }>;
        expect(visible).toEqual([{ tenant_id: tenantA }]);
        // user_roles 为平台共享只读：租户可见平台用户角色绑定但不可写
        const platform = (await tx.unsafe(`select tenant_id from user_roles where user_id = $1`, [userPId])) as Array<{
          tenant_id: number | null;
        }>;
        expect(platform).toEqual([{ tenant_id: null }]);
        const updatedPlatform = (await tx.unsafe(
          `update user_roles set tenant_id = $1 where user_id = $2 returning user_id`,
          [tenantA, userPId],
        )) as unknown[];
        expect(updatedPlatform).toHaveLength(0);
        const removedPlatform = (await tx.unsafe(`delete from user_roles where user_id = $1 returning user_id`, [
          userPId,
        ])) as unknown[];
        expect(removedPlatform).toHaveLength(0);
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantB);
        const visible = (await tx.unsafe(`select user_id from user_roles where user_id = $1`, [userAId])) as unknown[];
        expect(visible).toHaveLength(0);
      });
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from users where username = $1 or username = $2`, [userA, userP]);
      });
    }
  });

  it('member_coupons 按会员租户继承并允许平台券但拒绝跨租户券', async () => {
    if (!sql) return;
    const memberA = `${label}-mc-a`;
    const memberB = `${label}-mc-b`;
    const couponP = `${label}-mc-cp`;
    const couponA = `${label}-mc-ca`;
    const couponB = `${label}-mc-cb`;
    const terms = JSON.stringify({ name: 't', type: 'amount', faceValue: 100, threshold: 0, maxDiscount: null });
    try {
      let memberAId = 0;
      let couponPId = 0;
      let couponAId = 0;
      let couponBId = 0;
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        const members = (await tx.unsafe(
          `insert into members (nickname, tenant_id) values ($1, $2), ($3, $4) returning id`,
          [memberA, tenantA, memberB, tenantB],
        )) as Array<{ id: number }>;
        memberAId = members[0].id;
        const coupons = (await tx.unsafe(
          `insert into coupons (name, type, face_value, tenant_id)
           values ($1, 'amount', 100, null), ($2, 'amount', 100, $4), ($3, 'amount', 100, $5) returning id`,
          [couponP, couponA, couponB, tenantA, tenantB],
        )) as Array<{ id: number }>;
        couponPId = coupons[0].id;
        couponAId = coupons[1].id;
        couponBId = coupons[2].id;
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        const rows = (await tx.unsafe(
          `insert into member_coupons (coupon_id, member_id, code, terms)
           values ($1, $2, $3, $5::text::jsonb), ($4, $2, $6, $5::text::jsonb) returning tenant_id`,
          [couponPId, memberAId, `${label}-code-p`, couponAId, terms, `${label}-code-a`],
        )) as Array<{ tenant_id: number | null }>;
        expect(rows).toEqual([{ tenant_id: tenantA }, { tenant_id: tenantA }]);
      });
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'system');
          await tx.unsafe(
            `insert into member_coupons (coupon_id, member_id, code, terms) values ($1, $2, $3, $4::text::jsonb)`,
            [couponBId, memberAId, `${label}-code-b`, terms],
          );
        }),
      ).rejects.toThrow(/tenant consistency violation/i);
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantB);
        const visible = (await tx.unsafe(`select id from member_coupons where member_id = $1`, [
          memberAId,
        ])) as unknown[];
        expect(visible).toHaveLength(0);
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const visible = (await tx.unsafe(`select member_id from member_coupons where member_id = $1`, [
          memberAId,
        ])) as unknown[];
        expect(visible).toHaveLength(2);
      });
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from members where nickname = $1 or nickname = $2`, [memberA, memberB]);
        await tx.unsafe(`delete from coupons where name = any($1::text[])`, [[couponP, couponA, couponB]]);
      });
    }
  });

  it('numbering_counters 按实际使用租户归属，平台全局计数保持跨租户共享', async () => {
    if (!sql) return;
    const codeTenant = `${label}-num-tenant`;
    const codeGlobal = `${label}-num-global`;
    let tenantRuleId = 0;
    let globalRuleId = 0;
    const tenantConfig = JSON.stringify({
      template: 'T{SEQ:4}',
      start: '1',
      step: '1',
      width: 4,
      resetPeriod: 'never',
      timezone: 'UTC',
      scope: 'tenant',
    });
    const globalConfig = JSON.stringify({
      template: 'P{SEQ:4}',
      start: '1',
      step: '1',
      width: 4,
      resetPeriod: 'never',
      timezone: 'UTC',
      scope: 'global',
    });
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        const rules = (await tx.unsafe(
          `insert into numbering_rules (code, name, scene, draft, current_version)
           values ($1, 'Tenant counter rule', 'workflow.instance', $2::text::jsonb, 1),
                  ($3, 'Global counter rule', 'payment.order', $4::text::jsonb, 1)
           returning id`,
          [codeTenant, tenantConfig, codeGlobal, globalConfig],
        )) as Array<{ id: number }>;
        tenantRuleId = rules[0].id;
        globalRuleId = rules[1].id;
        await tx.unsafe(
          `insert into numbering_versions (rule_id, version, config)
           values ($1, 1, $2::text::jsonb), ($3, 1, $4::text::jsonb)`,
          [tenantRuleId, tenantConfig, globalRuleId, globalConfig],
        );
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const counters = (await tx.unsafe(
          `insert into numbering_counters (rule_id, scope_key, period_key, value)
           values ($1, $2, 'P', 1), ($3, 'global', 'P', 1)
           returning rule_id, tenant_id`,
          [tenantRuleId, `tenant:${tenantA}`, globalRuleId],
        )) as Array<{ rule_id: number; tenant_id: number | null }>;
        expect(counters.find((row) => row.rule_id === tenantRuleId)?.tenant_id).toBe(tenantA);
        expect(counters.find((row) => row.rule_id === globalRuleId)?.tenant_id).toBeNull();
        const updated = (await tx.unsafe(
          `update numbering_counters set value = value + 1 where rule_id = $1 returning rule_id`,
          [globalRuleId],
        )) as Array<{ rule_id: number }>;
        expect(updated).toEqual([{ rule_id: globalRuleId }]);
      });
      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantB);
        const ownVisible = (await tx.unsafe(`select rule_id from numbering_counters where rule_id = $1`, [
          tenantRuleId,
        ])) as unknown[];
        expect(ownVisible).toHaveLength(0);
        const shared = (await tx.unsafe(
          `update numbering_counters set value = value + 1 where rule_id = $1 returning tenant_id`,
          [globalRuleId],
        )) as Array<{ tenant_id: number | null }>;
        expect(shared).toEqual([{ tenant_id: null }]);
      });
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(`delete from numbering_counters where rule_id = $1 or rule_id = $2`, [
          tenantRuleId,
          globalRuleId,
        ]);
        await tx.unsafe(`delete from numbering_versions where rule_id = $1 or rule_id = $2`, [
          tenantRuleId,
          globalRuleId,
        ]);
        await tx.unsafe(`delete from numbering_rules where id = $1 or id = $2`, [tenantRuleId, globalRuleId]);
      });
    }
  });

  it('tenant config tables are RLS-isolated and cross-tenant references are rejected', async () => {
    if (!sql) return;
    const levelName = `${label}-level`;
    const tagName = `${label}-tag`;
    const ruleLabel = `${label}-rule`;
    const milestoneTitle = `${label}-milestone`;
    const sourceName = `${label}-source`;
    const memberNickA = `${label}-mA`;
    const memberNickB = `${label}-mB`;
    const couponP = `${label}-coupon-p`;
    const couponA = `${label}-coupon-a`;
    const couponB = `${label}-coupon-b`;

    let levelA = 0;
    let levelB = 0;
    let tagA = 0;
    let tagB = 0;
    let memberA = 0;
    let milestoneA = 0;
    try {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        const levels = (await tx.unsafe(
          `insert into member_levels (name, level, tenant_id)
           values ($1, 1, $2), ($1, 1, $3) returning id, tenant_id`,
          [levelName, tenantA, tenantB],
        )) as Array<{ id: number; tenant_id: number }>;
        levelA = levels.find((row) => row.tenant_id === tenantA)!.id;
        levelB = levels.find((row) => row.tenant_id === tenantB)!.id;

        const tags = (await tx.unsafe(
          `insert into member_tags (name, tenant_id)
           values ($1, $2), ($1, $3) returning id, tenant_id`,
          [tagName, tenantA, tenantB],
        )) as Array<{ id: number; tenant_id: number }>;
        tagA = tags.find((row) => row.tenant_id === tenantA)!.id;
        tagB = tags.find((row) => row.tenant_id === tenantB)!.id;

        await tx.unsafe(
          `insert into checkin_rules (day_number, remark, tenant_id)
           values (1, $1, $2), (1, $1, $3)`,
          [ruleLabel, tenantA, tenantB],
        );
        await tx.unsafe(
          `insert into checkin_settings (tenant_id, makeup_enabled)
           values ($1, true), ($2, false)`,
          [tenantA, tenantB],
        );
        const coupons = (await tx.unsafe(
          `insert into coupons (name, type, face_value, tenant_id)
           values ($1, 'amount', 100, null), ($2, 'amount', 100, $4), ($3, 'amount', 100, $5)
           returning id`,
          [couponP, couponA, couponB, tenantA, tenantB],
        )) as Array<{ id: number }>;
        const [couponPId, , couponBId] = coupons.map((row) => row.id);
        const milestones = (await tx.unsafe(
          `insert into checkin_milestones (title, cumulative_days, coupon_id, tenant_id)
           values ($1, 7, $2, $3), ($1, 7, $4, $5) returning id, tenant_id`,
          [milestoneTitle, couponPId, tenantA, couponBId, tenantB],
        )) as Array<{ id: number; tenant_id: number }>;
        milestoneA = milestones.find((row) => row.tenant_id === tenantA)!.id;

        await tx.unsafe(
          `insert into workflow_data_sources (name, url, value_field, label_field, tenant_id)
           values ($1, 'mock://a', 'id', 'name', $2), ($1, 'mock://b', 'id', 'name', $3)`,
          [sourceName, tenantA, tenantB],
        );
        const members = (await tx.unsafe(
          `insert into members (nickname, level_id, tenant_id)
           values ($1, $2, $4), ($3, $5, $6) returning id, tenant_id`,
          [memberNickA, levelA, memberNickB, tenantA, levelB, tenantB],
        )) as Array<{ id: number; tenant_id: number }>;
        memberA = members.find((row) => row.tenant_id === tenantA)!.id;

        await tx.unsafe(`insert into member_tag_bindings (member_id, tag_id) values ($1, $2)`, [memberA, tagA]);
      });

      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'system');
          await tx.unsafe(`insert into member_tag_bindings (member_id, tag_id) values ($1, $2)`, [memberA, tagB]);
        }),
      ).rejects.toThrow(/tenant consistency violation/i);
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'system');
          await tx.unsafe(
            `insert into checkin_milestones (title, cumulative_days, coupon_id, tenant_id) values ($1, 30, $2, $3)`,
            [
              `${milestoneTitle}-cross`,
              (await tx.unsafe(`select id from coupons where name = $1`, [couponB]))[0].id,
              tenantA,
            ],
          );
        }),
      ).rejects.toThrow(/tenant consistency violation/i);
      await expect(
        sql.begin(async (tx) => {
          await setScope(tx, 'system');
          await tx.unsafe(`insert into members (nickname, level_id, tenant_id) values ($1, $2, $3)`, [
            `${memberNickA}-cross`,
            levelB,
            tenantA,
          ]);
        }),
      ).rejects.toThrow(/tenant consistency violation/i);

      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantA);
        const checks = await Promise.all([
          tx.unsafe(`select tenant_id from member_levels where name = $1 order by tenant_id`, [levelName]),
          tx.unsafe(`select tenant_id from member_tags where name = $1 order by tenant_id`, [tagName]),
          tx.unsafe(`select tenant_id from checkin_rules where remark = $1 order by tenant_id`, [ruleLabel]),
          tx.unsafe(
            `select tenant_id from checkin_settings where tenant_id = $1 or tenant_id = $2 order by tenant_id`,
            [tenantA, tenantB],
          ),
          tx.unsafe(`select tenant_id from checkin_milestones where title = $1 order by tenant_id`, [milestoneTitle]),
          tx.unsafe(`select tenant_id from workflow_data_sources where name = $1 order by tenant_id`, [sourceName]),
        ]);
        for (const rows of checks) {
          expect((rows as unknown as Array<{ tenant_id: number }>).every((row) => row.tenant_id === tenantA)).toBe(
            true,
          );
        }
        const crossUpdated = (await tx.unsafe(
          `update member_levels set name = name || '-x' where tenant_id = $1 returning id`,
          [tenantB],
        )) as unknown[];
        expect(crossUpdated).toHaveLength(0);
      });

      await sql.begin(async (tx) => {
        await setScope(tx, 'tenant', tenantB);
        const visible = (await tx.unsafe(`select id from checkin_milestones where id = $1`, [milestoneA])) as unknown[];
        expect(visible).toHaveLength(0);
        const ruleVisible = (await tx.unsafe(`select tenant_id from checkin_rules where remark = $1`, [
          ruleLabel,
        ])) as Array<{
          tenant_id: number;
        }>;
        expect(ruleVisible).toEqual([{ tenant_id: tenantB }]);
      });
    } finally {
      await sql.begin(async (tx) => {
        await setScope(tx, 'system');
        await tx.unsafe(
          `delete from member_tag_bindings where member_id in (select id from members where nickname in ($1, $2))`,
          [memberNickA, memberNickB],
        );
        await tx.unsafe(`delete from members where nickname in ($1, $2)`, [memberNickA, memberNickB]);
        await tx.unsafe(`delete from checkin_milestones where title like $1`, [`${milestoneTitle}%`]);
        await tx.unsafe(`delete from checkin_settings where tenant_id = $1 or tenant_id = $2`, [tenantA, tenantB]);
        await tx.unsafe(`delete from checkin_rules where remark = $1`, [ruleLabel]);
        await tx.unsafe(`delete from member_tags where name = $1`, [tagName]);
        await tx.unsafe(`delete from member_levels where name = $1`, [levelName]);
        await tx.unsafe(`delete from workflow_data_sources where name = $1`, [sourceName]);
        await tx.unsafe(`delete from coupons where name = any($1::text[])`, [[couponP, couponA, couponB]]);
      });
    }
  });
});
