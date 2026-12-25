import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 迁移基线的 RLS 完整性门禁：
 * 1. 所有带 tenant_id 的表必须在 0003 中启用 ENABLE + FORCE RLS 且有 tenant_isolation 策略；
 * 2. 严格独占 / 平台继承只读分类必须与 rls-table-classification.json 完全一致；
 * 3. 没有 tenant_id 的表必须显式登记在分类清单中，新增表未分类会直接失败；
 * 4. 仅允许已登记的父表作用域子表通过 EXISTS 策略启用 RLS。
 */

interface RlsClassification {
  strictTenantTables: string[];
  inheritedTenantTables: string[];
  noTenantColumnTables: string[];
}

function readBaseline(sqlFile: string): Map<string, string> {
  const sql = readFileSync(fileURLToPath(new URL(`../../drizzle/${sqlFile}`, import.meta.url)), 'utf8');
  const tables = new Map<string, string>();
  for (const match of sql.matchAll(/CREATE TABLE "([^"]+)" \(([\s\S]*?)\n\)(?: PARTITION BY [^;]+)?;/g)) {
    tables.set(match[1], match[2]);
  }
  return tables;
}

function readRlsSql(): string {
  return readFileSync(fileURLToPath(new URL('../../drizzle/0003_rls-policies.sql', import.meta.url)), 'utf8');
}

function matchTables(sql: string, pattern: RegExp): Set<string> {
  return new Set([...sql.matchAll(pattern)].map((match) => match[1]));
}

const baselineTables = readBaseline('0000_baseline.sql');
const rlsSql = readRlsSql();
const classification = JSON.parse(
  readFileSync(fileURLToPath(new URL('./rls-table-classification.json', import.meta.url)), 'utf8'),
) as RlsClassification;

const tenantTables = [...baselineTables.entries()]
  .filter(([, body]) => /"tenant_id"/.test(body))
  .map(([name]) => name)
  .sort();
const enabledTables = matchTables(rlsSql, /ALTER TABLE "public"\."([^"]+)" ENABLE ROW LEVEL SECURITY/g);
const forcedTables = matchTables(rlsSql, /ALTER TABLE "public"\."([^"]+)" FORCE ROW LEVEL SECURITY/g);
const isolationPolicies = matchTables(rlsSql, /CREATE POLICY tenant_isolation ON "public"\."([^"]+)"/g);
const readPolicies = matchTables(rlsSql, /CREATE POLICY tenant_isolation_read ON "public"\."([^"]+)"/g);

describe('RLS 迁移基线门禁', () => {
  it('分类清单覆盖基线全部表，且分区无误', () => {
    const allClassified = [
      ...classification.strictTenantTables,
      ...classification.inheritedTenantTables,
      ...classification.noTenantColumnTables,
    ];
    expect(new Set(allClassified).size).toBe(allClassified.length);
    expect(new Set(allClassified)).toEqual(new Set(baselineTables.keys()));
    expect(classification.noTenantColumnTables.filter((name) => tenantTables.includes(name))).toEqual([]);
  });

  it('所有带 tenant_id 的表均启用 ENABLE + FORCE RLS 且具备 tenant_isolation 策略', () => {
    expect(tenantTables.length).toBe(384);
    expect(tenantTables.filter((name) => !enabledTables.has(name))).toEqual([]);
    expect(tenantTables.filter((name) => !forcedTables.has(name))).toEqual([]);
    expect(tenantTables.filter((name) => !isolationPolicies.has(name))).toEqual([]);
    expect(enabledTables.size).toBe(forcedTables.size);
  });

  it('严格独占 / 平台继承只读分类与策略完全一致', () => {
    const inherited = [...readPolicies].filter((name) => tenantTables.includes(name)).sort();
    const strict = tenantTables.filter((name) => !readPolicies.has(name)).sort();
    expect(classification.inheritedTenantTables).toEqual(inherited);
    expect(classification.strictTenantTables).toEqual(strict);
    expect(inherited).toEqual(
      expect.arrayContaining([
        'dict_items',
        'role_menus',
        'user_roles',
        'identity_role_versions',
        'numbering_versions',
        'rule_list_items',
        'system_settings_revisions',
      ]),
    );
    expect(readPolicies.size).toBe(33);
  });

  it('不存在依赖父表 EXISTS 兜底的无 tenant_id 子表', () => {
    const rlsTargets = [...enabledTables].filter((name) => !tenantTables.includes(name));
    expect(rlsTargets).toEqual([]);
    expect([...readPolicies].filter((name) => !tenantTables.includes(name))).toEqual([]);
  });
});
