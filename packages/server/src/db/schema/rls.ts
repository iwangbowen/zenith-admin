import { sql } from 'drizzle-orm';
import {
  pgPolicy,
  pgRole,
  pgTable as basePgTable,
  type PgPolicy,
  type PgTable,
  type PgTableFn,
} from 'drizzle-orm/pg-core';
import classification from '../rls-table-classification.json' with { type: 'json' };
import { dbColumnName } from '../types';

/**
 * Drizzle 原生 RLS 声明层：静态策略与 ENABLE RLS 的唯一来源。
 *
 * - 只有带 tenant_id 列的表会启用 RLS 并自动挂载策略；
 * - 严格独占 / 平台继承分类来自 rls-table-classification.json；
 * - 哨兵表、全局事件字典、可信 CMS 读取、用户自身更新与全局编号计数器在此显式声明；
 * - 每次 getTableConfig 调用都会创建新的 PgPolicy 实例，避免跨表共享可变策略对象。
 */

interface ColumnMetadata {
  name: string;
  keyAsName: boolean;
}

type PgTableBuildMetadata = PgTable & { enableRLS?: () => PgTable };

const ZENITH_APP = pgRole('zenith_app').existing();
const ZENITH_READONLY = pgRole('zenith_readonly').existing();
const TENANT_POLICY_ROLES = [ZENITH_APP, ZENITH_READONLY];

const TENANTLESS_SENTINEL_TABLES = new Set([
  'analytics_daily_rollup',
  'analytics_event_quality_daily',
  'analytics_ingest_receipts',
  'analytics_ingest_daily',
  'analytics_ingest_rejection_daily',
]);
const SHARED_EVENT_META_TABLES = new Set(['analytics_event_meta']);
const TRUSTED_CMS_READ_TABLES = new Set(['user_events']);
const SELF_UPDATE_TABLES = new Set(['users']);
const PLATFORM_GLOBAL_COUNTER_TABLES = new Set(['numbering_counters']);

const strictTenantTables = new Set(classification.strictTenantTables);
const inheritedTenantTables = new Set(classification.inheritedTenantTables);

function findColumn(columns: Record<string, ColumnMetadata>, databaseName: string): ColumnMetadata | undefined {
  return Object.values(columns).find((column) => dbColumnName(column) === databaseName);
}

function tenantIsolationCondition(tenantId: ColumnMetadata, tableName: string) {
  if (SHARED_EVENT_META_TABLES.has(tableName)) {
    return sql`app_security.scope() IN ('tenant', 'tenantless', 'platform', 'system')`;
  }
  if (TENANTLESS_SENTINEL_TABLES.has(tableName)) {
    return sql`app_security.is_exempt() OR ${tenantId} = app_security.tenant_id() OR (app_security.is_tenantless() AND ${tenantId} = 0)`;
  }
  return sql`app_security.is_exempt() OR ${tenantId} = app_security.tenant_id() OR (app_security.is_tenantless() AND ${tenantId} IS NULL)`;
}

function tenantIsolationReadCondition(tenantId: ColumnMetadata, tableName: string) {
  if (TRUSTED_CMS_READ_TABLES.has(tableName)) {
    return sql`app_security.is_exempt() OR (app_security.scope() = 'tenant' AND (${tenantId} = app_security.tenant_id() OR (${tenantId} IS NULL AND properties->>'trustedCms' = 'true'))) OR (app_security.is_tenantless() AND ${tenantId} IS NULL)`;
  }
  return sql`app_security.is_exempt() OR (app_security.scope() = 'tenant' AND (${tenantId} IS NULL OR ${tenantId} = app_security.tenant_id())) OR (app_security.is_tenantless() AND ${tenantId} IS NULL)`;
}

function platformGlobalCounterCondition(tenantId: ColumnMetadata) {
  return sql`app_security.is_exempt() OR (${tenantId} IS NULL AND EXISTS (SELECT 1 FROM "public"."numbering_rules" r JOIN "public"."numbering_versions" v ON v.rule_id = r.id AND v.version = r.current_version WHERE r.id = "numbering_counters"."rule_id" AND r.tenant_id IS NULL AND v.config ->> 'scope' = 'global'))`;
}

function tenantPolicies(
  tableName: string,
  tenantId: ColumnMetadata,
  extraColumns: Record<string, ColumnMetadata>,
): PgPolicy[] {
  if (!strictTenantTables.has(tableName) && !inheritedTenantTables.has(tableName)) {
    throw new Error(`RLS 分类清单缺少租户表 ${tableName}，请更新 rls-table-classification.json`);
  }

  const policies: PgPolicy[] = [];
  const isolationCondition = tenantIsolationCondition(tenantId, tableName);
  policies.push(
    pgPolicy('tenant_isolation', {
      as: 'permissive',
      for: 'all',
      to: TENANT_POLICY_ROLES,
      using: isolationCondition,
      withCheck: isolationCondition,
    }),
  );

  if (inheritedTenantTables.has(tableName)) {
    policies.push(
      pgPolicy('tenant_isolation_read', {
        as: 'permissive',
        for: 'select',
        to: TENANT_POLICY_ROLES,
        using: tenantIsolationReadCondition(tenantId, tableName),
      }),
    );
  }

  if (SELF_UPDATE_TABLES.has(tableName)) {
    const id = findColumn(extraColumns, 'id');
    if (!id) throw new Error('users 表缺少 id 列，无法生成 tenant_self_update 策略');
    const condition = sql`app_security.scope() = 'tenant' AND ${tenantId} IS NULL AND ${id} = app_security.actor_user_id()`;
    policies.push(
      pgPolicy('tenant_self_update', {
        as: 'permissive',
        for: 'update',
        to: [ZENITH_APP],
        using: condition,
        withCheck: condition,
      }),
    );
  }

  if (PLATFORM_GLOBAL_COUNTER_TABLES.has(tableName)) {
    const condition = platformGlobalCounterCondition(tenantId);
    policies.push(
      pgPolicy('tenant_platform_global_counter', {
        as: 'permissive',
        for: 'all',
        to: TENANT_POLICY_ROLES,
        using: condition,
        withCheck: condition,
      }),
    );
  }

  return policies;
}

function normalizeExtraConfig(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flat(1);
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>);
  return [];
}

type WrappedExtraConfig = (self: Record<string, unknown>) => unknown[];

const DRIZZLE_COLUMNS = Symbol.for('drizzle:Columns');

function builtColumnsOf(table: PgTable): Record<string, ColumnMetadata> {
  return (table as unknown as Record<symbol, Record<string, ColumnMetadata>>)[DRIZZLE_COLUMNS] ?? {};
}

const createRawTable = basePgTable as unknown as (
  name: string,
  columns: unknown,
  extraConfig?: WrappedExtraConfig,
) => PgTableBuildMetadata;

export const pgTable = ((name: string, columns: unknown, extraConfig?: unknown) => {
  const wrappedExtraConfig: WrappedExtraConfig = (self) => {
    const extras = normalizeExtraConfig(
      typeof extraConfig === 'function' ? (extraConfig as (columns: unknown) => unknown)(self) : undefined,
    );
    const extraColumns = self as Record<string, ColumnMetadata>;
    const tenantId = findColumn(extraColumns, 'tenant_id');
    if (!tenantId) return extras;
    return [...extras, ...tenantPolicies(name, tenantId, extraColumns)];
  };

  const table = createRawTable(name, columns, wrappedExtraConfig);
  const hasTenantId = Object.values(builtColumnsOf(table)).some((column) => dbColumnName(column) === 'tenant_id');
  if (hasTenantId) table.enableRLS?.();
  return table;
}) as unknown as PgTableFn;
