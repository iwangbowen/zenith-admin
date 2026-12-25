import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { is } from 'drizzle-orm';
import { getTableConfig, PgDialect, PgTable, type PgPolicy } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from './schema';
import { inspectMigrationRls } from './migration-rls';
import { dbColumnName } from './types';
import { readMigrationSqlFiles } from '../test-utils/migration-files';

/**
 * Drizzle RLS 声明层与整条迁移链的一致性门禁：
 * 1. 所有带 tenant_id 的表在 Drizzle schema 元数据中启用 RLS 且挂载策略；
 * 2. 严格独占 / 平台继承只读分类必须与 rls-table-classification.json 完全一致；
 * 3. 没有 tenant_id 的表不得启用 RLS，且登记在分类清单中；
 * 4. 整条迁移链中的 ENABLE RLS / CREATE POLICY / FORCE RLS 与 schema 元数据逐表一致；
 * 5. 策略实例逐表独立、每次读取元数据都生成新实例，不共享可变 PgPolicy 对象。
 */

interface RlsClassification {
  strictTenantTables: string[];
  inheritedTenantTables: string[];
  noTenantColumnTables: string[];
}

const appRoles = ['zenith_app', 'zenith_readonly'];
const dialect = new PgDialect({ casing: 'snake_case' });

function readText(url: URL): string {
  return readFileSync(fileURLToPath(url), 'utf8');
}

function schemaTableConfigs(): Map<string, ReturnType<typeof getTableConfig>> {
  const configs = new Map<string, ReturnType<typeof getTableConfig>>();
  for (const value of Object.values(schema)) {
    if (!value || typeof value !== 'object' || !is(value, PgTable)) continue;
    const config = getTableConfig(value);
    configs.set(config.name, config);
  }
  return configs;
}

function compiledPolicySql(policy: PgPolicy | undefined): string {
  if (!policy?.using) return '';
  return dialect.sqlToQuery(policy.using).sql;
}

function policyNames(config: ReturnType<typeof getTableConfig>): string[] {
  return config.policies.map((policy) => policy.name).sort();
}

function policyRoleNames(policy: PgPolicy): string[] {
  if (!policy.to) return [];
  const roles = Array.isArray(policy.to) ? policy.to : [policy.to];
  return roles.map((role) => (typeof role === 'string' ? role : (role as { name: string }).name)).sort();
}

const tableConfigs = schemaTableConfigs();
const tenantTables = [...tableConfigs.entries()]
  .filter(([, config]) => config.columns.some((column) => dbColumnName(column) === 'tenant_id'))
  .map(([name]) => name)
  .sort();
const noTenantTables = [...tableConfigs.keys()].filter((name) => !tenantTables.includes(name)).sort();
const baselineSql = readText(new URL('../../drizzle/0001_baseline.sql', import.meta.url));
const enforcementSql = readText(new URL('../../drizzle/0003_rls-enforcement.sql', import.meta.url));
const classification = JSON.parse(
  readText(new URL('./rls-table-classification.json', import.meta.url)),
) as RlsClassification;
const migrationInspection = inspectMigrationRls(readMigrationSqlFiles(new URL('../../drizzle', import.meta.url)));

const enabledTables = new Set(
  [...migrationInspection.tables].filter(([, state]) => state.rlsEnabled).map(([name]) => name),
);
const forcedTables = new Set(
  [...migrationInspection.tables].filter(([, state]) => state.rlsForced).map(([name]) => name),
);
const generatedPolicyTables = new Map(
  [...migrationInspection.tables]
    .filter(([, state]) => state.policies.size > 0)
    .map(([name, state]) => [name, state.policies]),
);

const inheritedTables = tenantTables
  .filter((name) => tableConfigs.get(name)?.policies.some((policy) => policy.name === 'tenant_isolation_read'))
  .sort();
const strictTables = tenantTables.filter((name) => !inheritedTables.includes(name)).sort();
const allPolicies = tenantTables.flatMap((name) => tableConfigs.get(name)?.policies ?? []);

describe('Drizzle RLS schema 与迁移基线门禁', () => {
  it('分类清单覆盖 schema 全部表，且严格 / 继承划分与检查清单一致', () => {
    expect(tableConfigs.size).toBeGreaterThan(0);
    expect(tenantTables).toHaveLength(
      classification.strictTenantTables.length + classification.inheritedTenantTables.length,
    );
    expect(inheritedTables).toEqual([...classification.inheritedTenantTables].sort());
    expect(strictTables).toEqual([...classification.strictTenantTables].sort());
    expect(noTenantTables).toEqual([...classification.noTenantColumnTables].sort());
    const allClassified = [
      ...classification.strictTenantTables,
      ...classification.inheritedTenantTables,
      ...classification.noTenantColumnTables,
    ];
    expect(new Set(allClassified).size).toBe(allClassified.length);
    expect(new Set(allClassified)).toEqual(new Set(tableConfigs.keys()));
  });

  it('全部租户表在 Drizzle 元数据中启用 RLS 并具备独立策略实例', () => {
    for (const name of tenantTables) {
      const config = tableConfigs.get(name)!;
      expect(config.enableRLS, `${name} enableRLS`).toBe(true);
      const names = policyNames(config);
      expect(names, `${name} tenant_isolation`).toContain('tenant_isolation');
      if (inheritedTables.includes(name)) {
        expect(names, `${name} tenant_isolation_read`).toContain('tenant_isolation_read');
      } else {
        expect(names, `${name} strict`).not.toContain('tenant_isolation_read');
      }
    }
    for (const name of noTenantTables) {
      const config = tableConfigs.get(name)!;
      expect(config.enableRLS, `${name} should not enable RLS`).toBe(false);
      expect(config.policies, `${name} should not have policies`).toEqual([]);
    }

    const allocationCounts = new Map<PgPolicy, number>();
    for (const policy of allPolicies) {
      allocationCounts.set(policy, (allocationCounts.get(policy) ?? 0) + 1);
    }
    expect([...allocationCounts.values()].filter((count) => count !== 1)).toEqual([]);

    const users = tableConfigs.get('users')!;
    const first = getTableConfig(schema.users).policies[0];
    const second = getTableConfig(schema.users).policies[0];
    expect(first).not.toBe(second);
    expect(users.policies.every((policy) => policy.using || policy.name === 'tenant_isolation_read')).toBe(true);
  });

  it('策略语义覆盖标准继承、哨兵、全局事件字典、自身更新与全局计数器', () => {
    const sentinelTables = [
      'analytics_daily_rollup',
      'analytics_event_quality_daily',
      'analytics_ingest_receipts',
      'analytics_ingest_daily',
      'analytics_ingest_rejection_daily',
    ];
    for (const name of sentinelTables) {
      const policy = tableConfigs.get(name)!.policies.find((item) => item.name === 'tenant_isolation');
      expect(policyRoleNames(policy!), `${name} roles`).toEqual(appRoles);
      expect(compiledPolicySql(policy), `${name} sentinel`).toContain(`"${name}"."tenant_id" = 0`);
      expect(compiledPolicySql(policy), `${name} exempt`).toContain('app_security.is_exempt()');
    }

    const eventMeta = tableConfigs
      .get('analytics_event_meta')!
      .policies.find((item) => item.name === 'tenant_isolation');
    expect(compiledPolicySql(eventMeta)).toBe("app_security.scope() IN ('tenant', 'tenantless', 'platform', 'system')");

    const standard = tableConfigs.get('departments')!.policies.find((item) => item.name === 'tenant_isolation');
    expect(compiledPolicySql(standard)).toContain('app_security.is_tenantless()');
    expect(compiledPolicySql(standard)).toContain('IS NULL');

    const inheritedValue = tableConfigs.get('dicts')!.policies.find((item) => item.name === 'tenant_isolation_read');
    expect(inheritedValue?.for).toBe('select');
    expect(policyRoleNames(inheritedValue!)).toEqual(appRoles);
    expect(compiledPolicySql(inheritedValue)).toContain("app_security.scope() = 'tenant'");

    const userEventsRead = tableConfigs
      .get('user_events')!
      .policies.find((item) => item.name === 'tenant_isolation_read');
    expect(compiledPolicySql(userEventsRead)).toContain("properties->>'trustedCms' = 'true'");

    for (const name of [
      'member_levels',
      'member_tags',
      'checkin_rules',
      'checkin_settings',
      'checkin_milestones',
      'workflow_data_sources',
    ]) {
      expect(tableConfigs.get(name)?.enableRLS, `${name} enableRLS`).toBe(true);
      expect(policyNames(tableConfigs.get(name)!), `${name} tenant_isolation`).toContain('tenant_isolation');
      expect(tableConfigs.get(name)?.policies.find((item) => item.name === 'tenant_isolation_read')).toBeUndefined();
    }
    expect(tableConfigs.get('notification_preferences')?.enableRLS).toBe(false);
    expect(tableConfigs.get('ai_provider_configs')?.enableRLS).toBe(false);

    const selfUpdate = tableConfigs.get('users')!.policies.find((item) => item.name === 'tenant_self_update');
    expect(selfUpdate?.for).toBe('update');
    expect(policyRoleNames(selfUpdate!)).toEqual(['zenith_app']);
    expect(compiledPolicySql(selfUpdate)).toContain('app_security.actor_user_id()');
    expect(selfUpdate?.withCheck).toBeDefined();

    const globalCounter = tableConfigs
      .get('numbering_counters')!
      .policies.find((item) => item.name === 'tenant_platform_global_counter');
    expect(globalCounter?.for).toBe('all');
    expect(policyRoleNames(globalCounter!)).toEqual(appRoles);
    expect(compiledPolicySql(globalCounter)).toContain('"public"."numbering_rules"');
    expect(compiledPolicySql(globalCounter)).toContain("v.config ->> 'scope' = 'global'");
    expect(globalCounter?.withCheck).toBeDefined();
  });

  it('整条迁移链的 ENABLE RLS / 策略 / FORCE RLS 与 Drizzle 元数据一致', () => {
    expect([...enabledTables].sort()).toEqual(tenantTables);
    expect([...forcedTables].sort()).toEqual(tenantTables);
    expect(generatedPolicyTables.size).toBe(tenantTables.length);
    for (const name of tenantTables) {
      expect(generatedPolicyTables.get(name), `${name} SQL policies`).toEqual(
        new Set(policyNames(tableConfigs.get(name)!)),
      );
    }
    for (const name of noTenantTables) {
      expect(enabledTables.has(name)).toBe(false);
      expect(forcedTables.has(name)).toBe(false);
      expect(generatedPolicyTables.has(name)).toBe(false);
    }

    const migrationPolicyCounts = new Map<string, number>();
    for (const policies of generatedPolicyTables.values()) {
      for (const policy of policies) {
        migrationPolicyCounts.set(policy, (migrationPolicyCounts.get(policy) ?? 0) + 1);
      }
    }
    const schemaPolicyCounts = new Map<string, number>();
    for (const config of tableConfigs.values()) {
      for (const policy of config.policies) {
        schemaPolicyCounts.set(policy.name, (schemaPolicyCounts.get(policy.name) ?? 0) + 1);
      }
    }
    expect(Object.fromEntries(migrationPolicyCounts)).toEqual(Object.fromEntries(schemaPolicyCounts));

    expect(baselineSql).toContain('app_security.is_exempt()');
    expect(baselineSql).toContain('app_security.is_tenantless()');
    expect(baselineSql).not.toContain('CREATE ROLE');
  });

  it('FORCE RLS 与分区子表策略由迁移链补齐并覆盖全部租户表', () => {
    expect([...forcedTables].sort()).toEqual(tenantTables);
    expect(enforcementSql).toContain(
      "i.inhparent IN ('public.drive_activities'::regclass, 'public.drive_share_access_logs'::regclass, 'public.iot_telemetry'::regclass)",
    );
    expect(enforcementSql).toContain('CREATE POLICY tenant_isolation ON public.%I');
    expect(enforcementSql).toContain('app_security.is_tenantless()');
  });
});
