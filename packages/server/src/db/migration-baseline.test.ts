import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readMigration = (path: string) => readFileSync(new URL(`../../drizzle/${path}`, import.meta.url), 'utf8');
const security = readMigration('0000_security-bootstrap.sql');
const baseline = readMigration('0001_baseline.sql');
const triggers = readMigration('0002_integrity-triggers.sql');
const rlsEnforcement = readMigration('0003_rls-enforcement.sql');

describe('空库迁移基准', () => {
  it('以安全基座 + 基线（含 RLS 策略）+ 完整性触发器 + RLS 强制执行四条迁移起步', () => {
    const journal = JSON.parse(readMigration('meta/_journal.json')) as {
      entries: { idx: number; tag: string; when: number }[];
    };

    expect(journal.entries.slice(0, 4)).toMatchObject([
      { idx: 0, tag: '0000_security-bootstrap' },
      { idx: 1, tag: '0001_baseline' },
      { idx: 2, tag: '0002_integrity-triggers' },
      { idx: 3, tag: '0003_rls-enforcement' },
    ]);
    for (let i = 1; i < 4; i++) {
      expect(journal.entries[i - 1].when).toBeLessThan(journal.entries[i].when);
    }
  });

  it.each([
    ['iot_telemetry', 'reported_at'],
    ['drive_activities', 'created_at'],
    ['drive_share_access_logs', 'created_at'],
  ])('%s 直接创建 RANGE 父表，触发器迁移只初始化子分区', (table, column) => {
    const statement = baseline.match(new RegExp(`CREATE TABLE "${table}" \\([\\s\\S]*?\\n\\)[^;]*;`, 'g'));
    expect(statement).toHaveLength(1);
    expect(statement?.[0]).toContain(`PARTITION BY RANGE ("${column}")`);
    expect(triggers).not.toMatch(new RegExp(`(?:DROP TABLE(?: IF EXISTS)?|CREATE TABLE) "${table}"`));
    expect(triggers).toContain(`PARTITION OF "${table}"`);
  });

  it('trigram 扩展先于依赖它的索引创建', () => {
    const extensionIndex = baseline.indexOf('CREATE EXTENSION IF NOT EXISTS pg_trgm;');
    expect(extensionIndex).toBeGreaterThanOrEqual(0);
    expect(baseline.indexOf('gin_trgm_ops')).toBeGreaterThan(extensionIndex);
  });

  it('设置修订的不可变保护随完整性触发器安装', () => {
    expect(triggers).toContain('CREATE OR REPLACE FUNCTION protect_settings_revision()');
    expect(triggers).toMatch(
      /CREATE TRIGGER system_settings_revisions_immutable BEFORE UPDATE OR DELETE ON system_settings_revisions\s+FOR EACH ROW EXECUTE FUNCTION protect_settings_revision\(\)/,
    );
  });

  it('唯一索引先于引用其列的外键创建', () => {
    const firstForeignKey = baseline.search(/ALTER TABLE [^;]+ FOREIGN KEY/);
    expect(firstForeignKey).toBeGreaterThan(0);
    for (const index of baseline.matchAll(/CREATE UNIQUE INDEX/g)) {
      expect(index.index).toBeLessThan(firstForeignKey);
    }
  });

  it('安全基座声明 RLS 上下文函数与受控运行时角色授权', () => {
    expect(security).toContain('CREATE SCHEMA IF NOT EXISTS app_security');
    expect(security).toContain('app_security.tenant_id()');
    expect(security).toContain("app_security.scope() IN ('platform', 'system')");
    expect(security).toContain('CREATE ROLE zenith_readonly NOLOGIN');
    expect(security).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO zenith_app');
    expect(security).toContain('NOBYPASSRLS');
  });

  it('所有带 tenant_id 的表都由基线启用 RLS 并创建策略，强制策略由 enforcement 迁移补齐', () => {
    const tenantTables = new Set<string>();
    for (const match of baseline.matchAll(/CREATE TABLE "([^"]+)" \(([\s\S]*?)\n\)(?:\s*PARTITION BY[^;]+)?;/g)) {
      if (/^\s*"tenant_id"\s/m.test(match[2])) tenantTables.add(match[1]);
    }
    const enabled = new Set<string>();
    for (const match of baseline.matchAll(/ALTER TABLE (?:public\.)?"([^"]+)" ENABLE ROW LEVEL SECURITY;/g)) {
      enabled.add(match[1]);
    }
    const forced = new Set<string>();
    for (const match of rlsEnforcement.matchAll(
      /ALTER TABLE (?:(?:"public"|public)\.)?"([^"]+)" FORCE ROW LEVEL SECURITY;/g,
    )) {
      forced.add(match[1]);
    }
    const policies = new Map<string, Set<string>>();
    for (const match of baseline.matchAll(/CREATE POLICY "([^"]+)" ON (?:public\.)?"([^"]+)"/g)) {
      const names = policies.get(match[2]) ?? new Set<string>();
      names.add(match[1]);
      policies.set(match[2], names);
    }

    expect(tenantTables.size).toBe(390);
    expect([...enabled].sort()).toEqual([...tenantTables].sort());
    expect([...forced].sort()).toEqual([...tenantTables].sort());
    expect(enabled.size).toBe(390);
    expect(forced.size).toBe(390);
    expect([...tenantTables].filter((table) => !policies.get(table)?.has('tenant_isolation'))).toEqual([]);

    const policyCounts = new Map<string, number>();
    for (const names of policies.values()) {
      for (const name of names) policyCounts.set(name, (policyCounts.get(name) ?? 0) + 1);
    }
    expect(policyCounts.get('tenant_isolation')).toBe(390);
    expect(policyCounts.get('tenant_isolation_read')).toBe(33);
    expect(policyCounts.get('tenant_self_update')).toBe(1);
    expect(policyCounts.get('tenant_platform_global_counter')).toBe(1);
    expect([...policyCounts.values()].reduce((sum, count) => sum + count, 0)).toBe(425);

    expect(baseline).not.toContain('CREATE ROLE');
    expect(baseline).toContain('app_security.is_tenantless()');
    expect(rlsEnforcement).toContain('app_security.is_tenantless()');
    expect(rlsEnforcement).toContain(
      "i.inhparent IN ('public.drive_activities'::regclass, 'public.drive_share_access_logs'::regclass, 'public.iot_telemetry'::regclass)",
    );
    expect(baseline).toContain('CREATE POLICY "tenant_platform_global_counter"');
  });

  it('为全部原租户子表创建租户一致性触发器与 tenant_id 索引', () => {
    expect(triggers).toContain('CREATE OR REPLACE FUNCTION app_security.enforce_child_tenant()');
    expect(triggers).toContain('CREATE OR REPLACE FUNCTION app_security.resolve_numbering_counter_tenant()');
    expect(triggers).toContain('CREATE OR REPLACE FUNCTION app_security.enforce_oauth2_tenant()');
    expect(triggers).toContain('CREATE OR REPLACE FUNCTION app_security.enforce_tenant_references()');
    expect(triggers).toContain('CREATE OR REPLACE FUNCTION app_security.lookup_tenant_id(');
    expect(triggers).toContain('SECURITY DEFINER');
    expect(triggers).toContain('REVOKE ALL ON FUNCTION app_security.enforce_child_tenant() FROM PUBLIC');
    expect(triggers).toContain('REVOKE ALL ON FUNCTION app_security.enforce_tenant_references() FROM PUBLIC');
    const tenantTriggers = [
      ...triggers.matchAll(/CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"\."([^"]+)"/g),
    ].map((match) => match[1]);
    expect(tenantTriggers).toHaveLength(129);
    expect(new Set(tenantTriggers).size).toBe(129);
    expect(
      triggers.match(/CREATE INDEX "[a-z0-9_]+_tenant_idx" ON "public"\."[a-z0-9_]+" USING btree \("tenant_id"\);/g),
    ).toHaveLength(129);
    expect(tenantTriggers).toEqual(
      expect.arrayContaining(['dict_items', 'user_roles', 'member_coupons', 'numbering_counters']),
    );
    expect(triggers).toContain(
      `CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_tag_bindings" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'member_tags', 'id', 'tag_id', 'exact', 'int');`,
    );
    expect(triggers).toContain(
      `CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_checkin_milestone_awards" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'checkin_milestones', 'id', 'milestone_id', 'exact', 'int');`,
    );
    const referenceTriggers = [
      ...triggers.matchAll(
        /CREATE TRIGGER tenant_reference_consistency BEFORE INSERT OR UPDATE OF [^\n]+ ON "public"\."([^"]+)"/g,
      ),
    ].map((match) => match[1]);
    expect(referenceTriggers.sort()).toEqual(['checkin_milestones', 'members']);
    expect(triggers).toContain(
      `app_security.enforce_tenant_references('member_levels', 'id', 'level_id', 'inherited', 'int')`,
    );
    expect(triggers).toContain(
      `app_security.enforce_tenant_references('coupons', 'id', 'coupon_id', 'inherited', 'int')`,
    );
  });
});
