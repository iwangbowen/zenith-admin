/**
 * RLS 迁移生成与静态检查工具。
 *
 * - `postprocessGeneratedMigration` 为 `drizzle-kit generate` 新生成的租户表补
 *   `FORCE ROW LEVEL SECURITY`（drizzle-kit 不支持该语句），并校验策略是否齐全；
 * - `inspectMigrationRls` 按 journal 顺序累计整条迁移链的 RLS 状态，供测试门禁
 *   动态核对 schema 与迁移是否一致。
 */

export interface MigrationRlsTableState {
  rlsEnabled: boolean;
  rlsForced: boolean;
  policies: Set<string>;
}

export interface MigrationRlsInspection {
  tables: Map<string, MigrationRlsTableState>;
  tenantConsistencyTriggers: Set<string>;
  tenantReferenceTriggers: Set<string>;
}

export interface PostprocessMigrationOptions {
  inheritedTables?: ReadonlySet<string>;
}

export interface PostprocessMigrationResult {
  sql: string;
  appendedTables: string[];
}

const ENABLE_RLS_RE = /\bALTER\s+TABLE\s+(?:(?:"public"|public)\.)?"([^"]+)"\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY\b/gi;
const FORCE_RLS_RE = /\bALTER\s+TABLE\s+(?:(?:"public"|public)\.)?"([^"]+)"\s+FORCE\s+ROW\s+LEVEL\s+SECURITY\b/gi;
const ALTER_RLS_RE =
  /\bALTER\s+TABLE\s+(?:(?:"public"|public)\.)?"([^"]+)"\s+(ENABLE|DISABLE|NO\s+FORCE|FORCE)\s+ROW\s+LEVEL\s+SECURITY\b/gi;
const CREATE_POLICY_RE = /\bCREATE\s+POLICY\s+"([^"]+)"\s+ON\s+(?:(?:"public"|public)\.)?"([^"]+)"/gi;
const DROP_POLICY_RE = /\bDROP\s+POLICY\s+(?:IF\s+EXISTS\s+)?"([^"]+)"\s+ON\s+(?:(?:"public"|public)\.)?"([^"]+)"/gi;
const DROP_TABLE_RE = /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:(?:"public"|public)\.)?"([^"]+)"/gi;
const RENAME_TABLE_RE = /\bALTER\s+TABLE\s+(?:(?:"public"|public)\.)?"([^"]+)"\s+RENAME\s+TO\s+"([^"]+)"/gi;
const TENANT_CONSISTENCY_TRIGGER_RE =
  /\bCREATE\s+TRIGGER\s+tenant_consistency\b[^\n]*?\bON\s+(?:(?:"public"|public)\.)?"([^"]+)"/gi;
const TENANT_REFERENCE_TRIGGER_RE =
  /\bCREATE\s+TRIGGER\s+tenant_reference_consistency\b[^\n]*?\bON\s+(?:(?:"public"|public)\.)?"([^"]+)"/gi;

function tableState(tables: Map<string, MigrationRlsTableState>, table: string): MigrationRlsTableState {
  let state = tables.get(table);
  if (!state) {
    state = { rlsEnabled: false, rlsForced: false, policies: new Set() };
    tables.set(table, state);
  }
  return state;
}

type RlsAction = 'ENABLE' | 'DISABLE' | 'FORCE' | 'NO FORCE';

type MigrationEvent =
  | { index: number; kind: 'rls'; table: string; action: RlsAction }
  | { index: number; kind: 'create-policy'; table: string; policy: string }
  | { index: number; kind: 'drop-policy'; table: string; policy: string }
  | { index: number; kind: 'drop-table'; table: string }
  | { index: number; kind: 'rename-table'; table: string; next: string };

function collectEvents(sql: string): MigrationEvent[] {
  const events: MigrationEvent[] = [];
  for (const match of sql.matchAll(ALTER_RLS_RE)) {
    events.push({
      index: match.index ?? 0,
      kind: 'rls',
      table: match[1],
      action: match[2].replace(/\s+/g, ' ').toUpperCase() as RlsAction,
    });
  }
  for (const match of sql.matchAll(CREATE_POLICY_RE)) {
    events.push({ index: match.index ?? 0, kind: 'create-policy', policy: match[1], table: match[2] });
  }
  for (const match of sql.matchAll(DROP_POLICY_RE)) {
    events.push({ index: match.index ?? 0, kind: 'drop-policy', policy: match[1], table: match[2] });
  }
  for (const match of sql.matchAll(DROP_TABLE_RE)) {
    events.push({ index: match.index ?? 0, kind: 'drop-table', table: match[1] });
  }
  for (const match of sql.matchAll(RENAME_TABLE_RE)) {
    events.push({ index: match.index ?? 0, kind: 'rename-table', table: match[1], next: match[2] });
  }
  return events.sort((left, right) => left.index - right.index);
}

function collectTriggerTables(sql: string, pattern: RegExp): Set<string> {
  return new Set([...sql.matchAll(pattern)].map((match) => match[1]));
}

/**
 * 按迁移顺序累计整条迁移链的最终 RLS 状态（只处理 RLS/策略/表删除与重命名语句）。
 */
export function inspectMigrationRls(migrations: readonly string[]): MigrationRlsInspection {
  const tables = new Map<string, MigrationRlsTableState>();
  const tenantConsistencyTriggers = new Set<string>();
  const tenantReferenceTriggers = new Set<string>();

  for (const sql of migrations) {
    for (const event of collectEvents(sql)) {
      if (event.kind === 'rls') {
        const state = tableState(tables, event.table);
        if (event.action === 'ENABLE') state.rlsEnabled = true;
        else if (event.action === 'DISABLE') state.rlsEnabled = false;
        else if (event.action === 'FORCE') state.rlsForced = true;
        else state.rlsForced = false;
      } else if (event.kind === 'create-policy') {
        tableState(tables, event.table).policies.add(event.policy);
      } else if (event.kind === 'drop-policy') {
        tables.get(event.table)?.policies.delete(event.policy);
      } else if (event.kind === 'drop-table') {
        tables.delete(event.table);
      } else {
        const state = tables.get(event.table);
        if (state) {
          tables.delete(event.table);
          tables.set(event.next, state);
        }
      }
    }
    for (const table of collectTriggerTables(sql, TENANT_CONSISTENCY_TRIGGER_RE)) {
      tenantConsistencyTriggers.add(table);
    }
    for (const table of collectTriggerTables(sql, TENANT_REFERENCE_TRIGGER_RE)) {
      tenantReferenceTriggers.add(table);
    }
  }

  // 表删除后同步清理对应触发器登记，避免迁移链仍把它们算作现存表。
  for (const table of [...tenantConsistencyTriggers]) {
    if (!tables.has(table)) tenantConsistencyTriggers.delete(table);
  }
  for (const table of [...tenantReferenceTriggers]) {
    if (!tables.has(table)) tenantReferenceTriggers.delete(table);
  }

  return { tables, tenantConsistencyTriggers, tenantReferenceTriggers };
}

/**
 * 为本次 `drizzle-kit generate` 生成的迁移补齐 `FORCE ROW LEVEL SECURITY`。
 * 只处理本次迁移中启用了 RLS 的表；策略缺失时直接抛错，避免生成不完整迁移。
 */
export function postprocessGeneratedMigration(
  sql: string,
  options: PostprocessMigrationOptions = {},
): PostprocessMigrationResult {
  const enabledTables = new Set([...sql.matchAll(ENABLE_RLS_RE)].map((match) => match[1]));
  const forcedTables = new Set([...sql.matchAll(FORCE_RLS_RE)].map((match) => match[1]));
  const policiesByTable = new Map<string, Set<string>>();
  for (const match of sql.matchAll(CREATE_POLICY_RE)) {
    const table = match[2];
    const policies = policiesByTable.get(table) ?? new Set<string>();
    policies.add(match[1]);
    policiesByTable.set(table, policies);
  }

  const problems: string[] = [];
  for (const table of enabledTables) {
    const policies = policiesByTable.get(table) ?? new Set<string>();
    if (!policies.has('tenant_isolation')) problems.push(`${table}: 缺少 tenant_isolation 策略`);
    if (options.inheritedTables?.has(table) && !policies.has('tenant_isolation_read')) {
      problems.push(`${table}: 继承表缺少 tenant_isolation_read 策略`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`RLS 迁移生成不完整：\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }

  const missingForce = [...enabledTables].filter((table) => !forcedTables.has(table));
  if (missingForce.length === 0) return { sql, appendedTables: [] };

  const trimmed = sql.trimEnd();
  const separator = trimmed.endsWith('--> statement-breakpoint') ? '\n' : '\n--> statement-breakpoint\n';
  const additions = missingForce
    .map((table) => `ALTER TABLE "public"."${table}" FORCE ROW LEVEL SECURITY;--> statement-breakpoint`)
    .join('\n');
  return {
    sql: `${trimmed}${separator}${additions}\n`,
    appendedTables: missingForce,
  };
}
