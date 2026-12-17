import { HttpResponse } from 'msw';
import { csvCell } from '@zenith/shared/core';
import {
  dbAdminContract,
  DB_ADMIN_PROTECTED_SCHEMAS,
  DB_ADMIN_PROTECTED_TABLES,
  DB_ADMIN_IMPORT_TASK_TYPE,
  parseDbAdminColumnFilter,
  parseDbAdminFilterRange,
  type DbAdminBatchMutateInput,
  type DbAdminBrowseCriteria,
  type DbAdminBrowseRule,
  type DbAdminColumn,
  type DbAdminForeignKey,
  type DbAdminIndex,
  type DbAdminQueryHistoryItem,
  type DbAdminQueryResultColumn,
  type DbAdminRow,
  type DbAdminTableKind,
} from '@zenith/shared/ops';
import { MockHttpError, mock } from '@/mocks/utils/contract';
import { badRequest, conflict, forbidden, notFound } from '@/mocks/utils/handlers';
import { mockDateTime } from '@/mocks/utils/date';
import { createImmediateMockTask } from './async-tasks';

// ─── 类型 ──────────────────────────────────────────────────────────────────────
interface MockTableDef {
  schema: string;
  name: string;
  kind: DbAdminTableKind;
  comment: string | null;
  columns: DbAdminColumn[];
  indexes: DbAdminIndex[];
  foreignKeys: DbAdminForeignKey[];
  rows: DbAdminRow[];
}

function col(
  name: string,
  dataType: string,
  opts: Partial<Omit<DbAdminColumn, 'name' | 'dataType'>> = {},
): DbAdminColumn {
  return {
    name,
    dataType,
    isNullable: opts.isNullable ?? false,
    defaultValue: opts.defaultValue ?? null,
    identity: opts.identity ?? null,
    generated: opts.generated ?? false,
    isPrimaryKey: opts.isPrimaryKey ?? false,
    comment: opts.comment ?? null,
    maxLength: opts.maxLength ?? null,
    enumValues: opts.enumValues ?? null,
  };
}

// ─── 行版本（Demo 用版本计数模拟 tableoid:ctid:xmin） ────────────────────────────
const rowVersionByRow = new WeakMap<DbAdminRow, string>();
let rowVersionSeq = 0;

function nextRowVersion(): string {
  rowVersionSeq += 1;
  return `mock:${rowVersionSeq}`;
}

function ensureRowVersion(row: DbAdminRow): string {
  let version = rowVersionByRow.get(row);
  if (!version) {
    version = nextRowVersion();
    rowVersionByRow.set(row, version);
  }
  return version;
}

function bumpRowVersion(row: DbAdminRow): string {
  const version = nextRowVersion();
  rowVersionByRow.set(row, version);
  return version;
}

// ─── 模拟数据 ───────────────────────────────────────────────────────────────────
const usersRows: DbAdminRow[] = Array.from({ length: 42 }, (_, i) => ({
  id: i + 1,
  username: i === 0 ? 'admin' : `user${i + 1}`,
  nickname: i === 0 ? '超级管理员' : `用户${i + 1}`,
  email: i === 0 ? 'admin@zenith.dev' : `user${i + 1}@example.com`,
  status: i % 7 === 0 ? 'disabled' : 'enabled',
  department_id: (i % 5) + 1,
  created_at: mockDateTime(),
}));

const rolesRows: DbAdminRow[] = [
  { id: 1, name: '超级管理员', code: 'super_admin', sort: 1, status: 'enabled', remark: '拥有全部权限', created_at: mockDateTime() },
  { id: 2, name: '系统管理员', code: 'admin', sort: 2, status: 'enabled', remark: '系统管理', created_at: mockDateTime() },
  { id: 3, name: '普通用户', code: 'user', sort: 3, status: 'enabled', remark: null, created_at: mockDateTime() },
  { id: 4, name: '访客', code: 'guest', sort: 4, status: 'disabled', remark: '只读访客', created_at: mockDateTime() },
];

const menusRows: DbAdminRow[] = Array.from({ length: 18 }, (_, i) => ({
  id: i + 1,
  parent_id: i < 4 ? 0 : ((i % 4) + 1),
  title: `菜单${i + 1}`,
  name: `Menu${i + 1}`,
  path: `/module-${i + 1}`,
  type: i < 4 ? 'directory' : 'menu',
  permission: i % 3 === 0 ? `system:module${i + 1}:view` : null,
  sort: i + 1,
  status: 'enabled',
  created_at: mockDateTime(),
}));

const operationLogsRows: DbAdminRow[] = Array.from({ length: 120 }, (_, i) => ({
  id: i + 1,
  username: i % 2 === 0 ? 'admin' : `user${(i % 10) + 1}`,
  module: ['用户管理', '角色管理', '菜单管理', '数据库管理'][i % 4],
  description: ['新增数据', '更新数据', '删除数据', '执行 SQL 查询'][i % 4],
  method: ['POST', 'PATCH', 'DELETE', 'POST'][i % 4],
  duration_ms: 10 + (i % 50) * 3,
  ip: `192.168.1.${(i % 250) + 1}`,
  created_at: mockDateTime(),
}));

const departmentsRows: DbAdminRow[] = [
  { id: 1, parent_id: 0, name: '总公司', sort: 1, status: 'enabled', created_at: mockDateTime() },
  { id: 2, parent_id: 1, name: '研发部', sort: 1, status: 'enabled', created_at: mockDateTime() },
  { id: 3, parent_id: 1, name: '市场部', sort: 2, status: 'enabled', created_at: mockDateTime() },
  { id: 4, parent_id: 1, name: '财务部', sort: 3, status: 'enabled', created_at: mockDateTime() },
  { id: 5, parent_id: 2, name: '前端组', sort: 1, status: 'enabled', created_at: mockDateTime() },
];

const tables: MockTableDef[] = [
  {
    schema: 'public', name: 'users', kind: 'table', comment: '系统用户表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always', comment: '主键' }),
      col('username', 'character varying', { maxLength: 64, comment: '用户名' }),
      col('nickname', 'character varying', { maxLength: 64, isNullable: true, comment: '昵称' }),
      col('email', 'character varying', { maxLength: 128, isNullable: true, comment: '邮箱' }),
      col('status', 'user_status', { defaultValue: "'enabled'::user_status", comment: '状态（枚举）', enumValues: ['enabled', 'disabled'] }),
      col('department_id', 'integer', { isNullable: true, comment: '部门ID' }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()', comment: '创建时间' }),
    ],
    indexes: [
      { name: 'users_pkey', columns: ['id'], isUnique: true, isPrimary: true, definition: 'CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)' },
      { name: 'users_username_key', columns: ['username'], isUnique: true, isPrimary: false, definition: 'CREATE UNIQUE INDEX users_username_key ON public.users USING btree (username)' },
    ],
    foreignKeys: [
      { name: 'users_department_id_fkey', columns: ['department_id'], referencedSchema: 'public', referencedTable: 'departments', referencedColumns: ['id'], onUpdate: 'NO ACTION', onDelete: 'SET NULL' },
    ],
    rows: usersRows,
  },
  {
    schema: 'public', name: 'roles', kind: 'table', comment: '角色表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('name', 'character varying', { maxLength: 64, comment: '角色名称' }),
      col('code', 'character varying', { maxLength: 64, comment: '角色编码' }),
      col('sort', 'integer', { defaultValue: '0' }),
      col('status', 'character varying', { maxLength: 16, defaultValue: "'enabled'::character varying" }),
      col('remark', 'text', { isNullable: true, comment: '备注' }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      { name: 'roles_pkey', columns: ['id'], isUnique: true, isPrimary: true, definition: 'CREATE UNIQUE INDEX roles_pkey ON public.roles USING btree (id)' },
    ],
    foreignKeys: [],
    rows: rolesRows,
  },
  {
    schema: 'public', name: 'menus', kind: 'table', comment: '菜单/权限表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('parent_id', 'integer', { defaultValue: '0', comment: '父级ID' }),
      col('title', 'character varying', { maxLength: 64 }),
      col('name', 'character varying', { maxLength: 64, isNullable: true }),
      col('path', 'character varying', { maxLength: 200, isNullable: true }),
      col('type', 'character varying', { maxLength: 16 }),
      col('permission', 'character varying', { maxLength: 128, isNullable: true }),
      col('sort', 'integer', { defaultValue: '0' }),
      col('status', 'character varying', { maxLength: 16, defaultValue: "'enabled'::character varying" }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      { name: 'menus_pkey', columns: ['id'], isUnique: true, isPrimary: true, definition: 'CREATE UNIQUE INDEX menus_pkey ON public.menus USING btree (id)' },
    ],
    foreignKeys: [],
    rows: menusRows,
  },
  {
    schema: 'public', name: 'departments', kind: 'table', comment: '部门表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('parent_id', 'integer', { defaultValue: '0' }),
      col('name', 'character varying', { maxLength: 64 }),
      col('sort', 'integer', { defaultValue: '0' }),
      col('status', 'character varying', { maxLength: 16, defaultValue: "'enabled'::character varying" }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      { name: 'departments_pkey', columns: ['id'], isUnique: true, isPrimary: true, definition: 'CREATE UNIQUE INDEX departments_pkey ON public.departments USING btree (id)' },
    ],
    foreignKeys: [],
    rows: departmentsRows,
  },
  {
    schema: 'public', name: 'operation_logs', kind: 'table', comment: '操作日志表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('username', 'character varying', { maxLength: 64, isNullable: true }),
      col('module', 'character varying', { maxLength: 64, isNullable: true }),
      col('description', 'text', { isNullable: true }),
      col('method', 'character varying', { maxLength: 10, isNullable: true }),
      col('duration_ms', 'integer', { defaultValue: '0' }),
      col('ip', 'character varying', { maxLength: 64, isNullable: true }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      { name: 'operation_logs_pkey', columns: ['id'], isUnique: true, isPrimary: true, definition: 'CREATE UNIQUE INDEX operation_logs_pkey ON public.operation_logs USING btree (id)' },
    ],
    foreignKeys: [],
    rows: operationLogsRows,
  },
  {
    schema: 'public', name: 'v_active_users', kind: 'view', comment: '启用状态用户视图',
    columns: [
      col('id', 'integer', { isNullable: true }),
      col('username', 'character varying', { maxLength: 64, isNullable: true }),
      col('email', 'character varying', { maxLength: 128, isNullable: true }),
    ],
    indexes: [],
    foreignKeys: [],
    rows: usersRows.filter((r) => r.status === 'enabled').map((r) => ({ id: r.id, username: r.username, email: r.email })),
  },
];

for (const table of tables) {
  if (table.kind !== 'table') continue;
  for (const row of table.rows) ensureRowVersion(row);
}

function findTable(schema: string, name: string): MockTableDef | undefined {
  return tables.find((t) => t.schema === schema && t.name === name);
}

function tableSize(t: MockTableDef): number {
  return 16384 + t.rows.length * 128 + t.columns.length * 96;
}

function prettySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ─── 表写入：保护边界、列校验、精确原值与 SQL 预览 ──────────────────────────────
function failWith(response: Response): never {
  throw new MockHttpError(response);
}

function assertWritableTableName(schema: string, name: string): void {
  if (DB_ADMIN_PROTECTED_SCHEMAS.has(schema) || /^pg_(?:toast_)?temp_/.test(schema)) {
    failWith(forbidden(`禁止写入系统 schema：${schema}`, { status: 403 }));
  }
  if (DB_ADMIN_PROTECTED_TABLES.has(`${schema}.${name}`)) {
    failWith(forbidden(`禁止写入系统表：${schema}.${name}`, { status: 403 }));
  }
}

function writableTable(schema: string, name: string): MockTableDef {
  assertWritableTableName(schema, name);
  const table = findTable(schema, name);
  if (!table) failWith(notFound('表不存在', { status: 404 }));
  if (table.kind !== 'table') failWith(forbidden('只有普通表或分区表支持行写入', { status: 403 }));
  return table;
}

function columnsByName(table: MockTableDef): Map<string, DbAdminColumn> {
  return new Map(table.columns.map((column) => [column.name, column]));
}

function primaryKeyColumns(table: MockTableDef): DbAdminColumn[] {
  return table.columns.filter((column) => column.isPrimaryKey);
}

/** 与服务端写入一致的 PG 数组字面量（保留元素精确文本） */
function pgArrayLiteral(values: unknown[]): string {
  const elements = values.map((value): string => {
    if (Array.isArray(value)) return pgArrayLiteral(value);
    if (value === null) return 'NULL';
    const item = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return '"' + item.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  });
  return '{' + elements.join(',') + '}';
}

/**
 * 列值 → 精确文本（对应服务端 columnValue + bindValue）。
 * decimal / JSON / 数组保留原始文本，SQL NULL 以 null 独立表示，不与 'NULL' / '' 混同。
 */
function columnValueText(column: DbAdminColumn, value: unknown): { text: string | null } | null {
  if (value === null) return { text: null };
  let text: string | undefined;
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') text = String(value);
  else if (Array.isArray(value) && column.dataType.endsWith('[]')) text = pgArrayLiteral(value);
  else if (value !== undefined && /^jsonb?$/.test(column.dataType)) text = JSON.stringify(value);
  if (text === undefined || text.includes('\u0000')) return null;
  return { text };
}

/** 写入后的行值形态：整数保留 number，其余文本化类型保留精确文本 */
function storedValueForColumn(column: DbAdminColumn, text: string | null): unknown {
  if (text === null) return null;
  const type = column.dataType.trim().toLowerCase();
  if (/^(smallint|integer|int2|int4)$/.test(type)) {
    const parsed = Number(text);
    return Number.isInteger(parsed) ? parsed : text;
  }
  if (/^(boolean|bool)$/.test(type)) {
    if (/^(true|t|1|yes|y)$/i.test(text)) return true;
    if (/^(false|f|0|no|n)$/i.test(text)) return false;
  }
  return text;
}

interface WritableEntry {
  column: DbAdminColumn;
  text: string | null;
  value: unknown;
}

function writableEntries(table: MockTableDef, values: DbAdminRow, operation: 'insert' | 'update'): WritableEntry[] {
  const columns = columnsByName(table);
  const entries: WritableEntry[] = [];
  for (const [name, value] of Object.entries(values)) {
    const column = columns.get(name);
    if (!column) failWith(badRequest(`字段不存在：${name}`, { status: 400 }));
    if (column.generated || column.identity === 'always' || (operation === 'update' && column.isPrimaryKey)) {
      failWith(badRequest(`字段不可写：${name}`, { status: 400 }));
    }
    if (value === null && !column.isNullable) {
      failWith(badRequest(`字段 ${name} 不允许为 NULL`, { status: 400 }));
    }
    const converted = columnValueText(column, value);
    if (!converted) failWith(badRequest(`字段 ${name} 的值无效`, { status: 400 }));
    entries.push({ column, text: converted.text, value });
  }
  return entries;
}

function nextIdentityValue(rows: DbAdminRow[], columnName: string): number {
  let max = 0;
  for (const row of rows) {
    const value = Number(row[columnName]);
    if (Number.isFinite(value) && value > max) max = value;
  }
  return max + 1;
}

function parseDefaultLiteral(column: DbAdminColumn, literal: string): unknown {
  const type = column.dataType.trim().toLowerCase();
  const trimmed = literal.trim();
  if (/^(smallint|integer|int2|int4|bigint|int8)$/.test(type) && /^[+-]?\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : trimmed;
  }
  if (/^(boolean|bool)$/.test(type)) {
    if (/^(true|t|1)$/i.test(trimmed)) return true;
    if (/^(false|f|0)$/i.test(trimmed)) return false;
  }
  return literal;
}

function resolveDefaultValue(rows: DbAdminRow[], column: DbAdminColumn): unknown {
  if (column.identity) return nextIdentityValue(rows, column.name);
  const raw = column.defaultValue?.trim();
  if (!raw) return null;
  if (/^now\(\)$/i.test(raw)) return mockDateTime();
  if (/^nextval\(/i.test(raw)) return nextIdentityValue(rows, column.name);
  if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) return parseDefaultLiteral(column, raw);
  const quoted = /^'((?:[^']|'')*)'(?:::[A-Za-z0-9_ ."()[\]]+)?$/s.exec(raw);
  if (quoted) return parseDefaultLiteral(column, quoted[1]!.replaceAll("''", "'"));
  return null;
}

function buildInsertRow(table: MockTableDef, entries: WritableEntry[], rows: DbAdminRow[]): DbAdminRow {
  const provided = new Map(entries.map((entry) => [entry.column.name, entry]));
  const row: DbAdminRow = {};
  for (const column of table.columns) {
    const entry = provided.get(column.name);
    if (entry) {
      row[column.name] = storedValueForColumn(column, entry.text);
      continue;
    }
    if (column.generated) {
      row[column.name] = null;
      continue;
    }
    const fallback = resolveDefaultValue(rows, column);
    const converted = columnValueText(column, fallback);
    row[column.name] = converted ? storedValueForColumn(column, converted.text) : null;
  }
  return row;
}

/** 精确值比较：SQL NULL 独立；decimal / JSON / 数组按原始文本比较（不经过浮点转换） */
function matchesColumnText(column: DbAdminColumn, actual: unknown, expectedText: string | null): boolean {
  const converted = columnValueText(column, actual === undefined ? null : actual);
  if (!converted) return false;
  if (converted.text === null || expectedText === null) return converted.text === expectedText;
  return converted.text === expectedText;
}

interface PkCondition {
  column: DbAdminColumn;
  text: string | null;
}

function locatePkConditions(table: MockTableDef, pk: DbAdminRow, seen: Set<string>): PkCondition[] {
  const pkColumns = primaryKeyColumns(table);
  if (pkColumns.length === 0) failWith(badRequest('该表没有主键，无法定位待修改记录', { status: 400 }));
  const columns = columnsByName(table);
  const conditions: PkCondition[] = [];
  for (const pkColumn of pkColumns) {
    if (!Object.hasOwn(pk, pkColumn.name) || pk[pkColumn.name] == null) {
      failWith(badRequest(`缺少主键值：${pkColumn.name}`, { status: 400 }));
    }
    const column = columns.get(pkColumn.name)!;
    const converted = columnValueText(column, pk[pkColumn.name]);
    if (!converted) failWith(badRequest(`字段 ${pkColumn.name} 的值无效`, { status: 400 }));
    conditions.push({ column, text: converted.text });
  }
  const key = JSON.stringify(conditions.map(({ text }) => text));
  if (seen.has(key)) failWith(badRequest('同一记录在本次提交中出现多次', { status: 400 }));
  seen.add(key);
  return conditions;
}

function rowMatchesPk(row: DbAdminRow, conditions: PkCondition[]): boolean {
  return conditions.every(({ column, text }) => matchesColumnText(column, row[column.name], text));
}

interface OriginalCondition {
  column: DbAdminColumn;
  text: string | null;
}

type BatchChange =
  | { operation: 'insert'; label: string; values: WritableEntry[] }
  | {
      operation: 'update';
      label: string;
      values: WritableEntry[];
      pkConditions: PkCondition[];
      originals: OriginalCondition[];
    }
  | { operation: 'delete'; label: string; pkConditions: PkCondition[]; version: string };

/** 结构预校验（写入与预览共用）：未知 / 不可写列、主键定位、原值存在与字段类型 */
function prepareBatchChanges(table: MockTableDef, input: DbAdminBatchMutateInput): BatchChange[] {
  const seen = new Set<string>();
  const changes: BatchChange[] = [];

  for (const [index, insert] of (input.inserts ?? []).entries()) {
    changes.push({
      operation: 'insert',
      label: `第 ${index + 1} 条新增`,
      values: writableEntries(table, insert, 'insert'),
    });
  }

  for (const [index, update] of (input.updates ?? []).entries()) {
    const values = writableEntries(table, update.changes, 'update');
    if (values.length === 0) failWith(badRequest('更新至少需要一个字段', { status: 400 }));
    const pkConditions = locatePkConditions(table, update.pk, seen);
    const originals: OriginalCondition[] = [];
    for (const { column } of values) {
      if (!Object.hasOwn(update.originals, column.name)) {
        failWith(badRequest(`缺少字段 ${column.name} 的原值，请刷新后编辑`, { status: 400 }));
      }
      const converted = columnValueText(column, update.originals[column.name]);
      if (!converted) failWith(badRequest(`字段 ${column.name} 的值无效`, { status: 400 }));
      originals.push({ column, text: converted.text });
    }
    changes.push({
      operation: 'update',
      label: `第 ${index + 1} 条修改`,
      values,
      pkConditions,
      originals,
    });
  }

  for (const [index, deletion] of (input.deletes ?? []).entries()) {
    changes.push({
      operation: 'delete',
      label: `第 ${index + 1} 条删除`,
      pkConditions: locatePkConditions(table, deletion.pk, seen),
      version: deletion.version,
    });
  }

  if (changes.length === 0) failWith(badRequest('没有需要执行的变更', { status: 400 }));
  return changes;
}

function pkKeyOfRow(columns: DbAdminColumn[], row: DbAdminRow): string {
  return JSON.stringify(columns.map((column) => columnValueText(column, row[column.name] === undefined ? null : row[column.name])?.text ?? null));
}

/**
 * 执行批量变更（单事务语义）：先完成全部结构校验，再在副本上按 INSERT → UPDATE → DELETE 模拟，
 * 任一条未命中原值、删除版本或主键冲突都回滚整批，不修改任何行。
 */
function executeBatchChanges(
  table: MockTableDef,
  input: DbAdminBatchMutateInput,
): { result: { inserted: number; updated: number; deleted: number }; row?: DbAdminRow } {
  const changes = prepareBatchChanges(table, input);
  const originalRows = new Set(table.rows);
  let rows = [...table.rows];
  const simVersions = new Map<DbAdminRow, string>();
  for (const row of table.rows) simVersions.set(row, ensureRowVersion(row));
  let pendingSeq = 0;
  const pendingVersion = () => `mock-pending:${++pendingSeq}`;
  const pkColumns = primaryKeyColumns(table);
  let resultRow: DbAdminRow | undefined;

  for (const change of changes) {
    if (change.operation === 'insert') {
      const row = buildInsertRow(table, change.values, rows);
      if (pkColumns.length > 0) {
        const key = pkKeyOfRow(pkColumns, row);
        if (rows.some((existing) => pkKeyOfRow(pkColumns, existing) === key)) {
          failWith(badRequest(`${change.label}失败：duplicate key value violates unique constraint`, { status: 400 }));
        }
      }
      rows = [...rows, row];
      simVersions.set(row, pendingVersion());
      resultRow = row;
      continue;
    }

    if (change.operation === 'update') {
      const targetIndex = rows.findIndex((row) => rowMatchesPk(row, change.pkConditions));
      const target = targetIndex >= 0 ? rows[targetIndex] : undefined;
      if (
        !target
        || !change.originals.every(({ column, text }) => matchesColumnText(column, target[column.name], text))
      ) {
        failWith(conflict(`${change.label}的字段已变更或记录已删除，整批未保存`, { status: 409 }));
      }
      const nextRow: DbAdminRow = { ...target };
      for (const entry of change.values) {
        nextRow[entry.column.name] = storedValueForColumn(entry.column, entry.text);
      }
      rows = [...rows];
      rows[targetIndex] = nextRow;
      simVersions.set(nextRow, pendingVersion());
      resultRow = nextRow;
      continue;
    }

    const targetIndex = rows.findIndex((row) => rowMatchesPk(row, change.pkConditions));
    const target = targetIndex >= 0 ? rows[targetIndex] : undefined;
    const currentVersion = target ? (simVersions.get(target) ?? ensureRowVersion(target)) : undefined;
    if (!target || currentVersion !== change.version) {
      failWith(conflict(`${change.label}未命中唯一的原记录，整批未保存`, { status: 409 }));
    }
    rows = rows.filter((_, index) => index !== targetIndex);
    simVersions.delete(target);
  }

  for (const row of rows) {
    if (!originalRows.has(row)) bumpRowVersion(row);
  }
  table.rows.splice(0, table.rows.length, ...rows);
  return {
    result: {
      inserted: (input.inserts ?? []).length,
      updated: (input.updates ?? []).length,
      deleted: (input.deletes ?? []).length,
    },
    row: resultRow,
  };
}

function quoteSqlIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function sqlStringLiteral(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/** 对应服务端 bindValue：文本参数按列类型 cast，NULL 单独渲染 */
function previewBindSql(column: DbAdminColumn, text: string | null): string {
  return text === null ? 'NULL' : `${sqlStringLiteral(text)}::text::${column.dataType}`;
}

function buildPreviewSql(table: MockTableDef, changes: BatchChange[]): string {
  const tableSql = `${quoteSqlIdentifier(table.schema)}.${quoteSqlIdentifier(table.name)}`;
  return changes.map((change) => {
    if (change.operation === 'insert') {
      if (change.values.length === 0) return `INSERT INTO ${tableSql} DEFAULT VALUES;`;
      const names = change.values.map(({ column }) => quoteSqlIdentifier(column.name)).join(', ');
      const values = change.values.map(({ column, text }) => previewBindSql(column, text)).join(', ');
      return `INSERT INTO ${tableSql} (${names}) VALUES (${values});`;
    }
    if (change.operation === 'update') {
      const sets = change.values
        .map(({ column, text }) => `${quoteSqlIdentifier(column.name)} = ${previewBindSql(column, text)}`)
        .join(', ');
      const conditions = [
        ...change.pkConditions.map(({ column, text }) =>
          `${quoteSqlIdentifier(column.name)} = ${previewBindSql(column, text)}`),
        ...change.originals.map(({ column, text }) =>
          `${quoteSqlIdentifier(column.name)}::text IS NOT DISTINCT FROM (${previewBindSql(column, text)})::text`),
      ];
      return `UPDATE ${tableSql} SET ${sets} WHERE ${conditions.join(' AND ')};`;
    }
    const conditions = [
      ...change.pkConditions.map(({ column, text }) =>
        `${quoteSqlIdentifier(column.name)} = ${previewBindSql(column, text)}`),
      `(tableoid::text || ':' || ctid::text || ':' || xmin::text) = ${sqlStringLiteral(change.version)}`,
    ];
    return `DELETE FROM ${tableSql} WHERE ${conditions.join(' AND ')};`;
  }).join('\n');
}

function previewWarnings(changes: BatchChange[]): string[] {
  const warnings = new Set<string>();
  for (const change of changes) {
    if (change.operation === 'delete') continue;
    for (const { column, text } of change.values) {
      if (text === null || !/^(numeric|decimal)(?:\b|\()/i.test(column.dataType)) continue;
      const trimmed = text.trim();
      if (trimmed !== text) warnings.add(`${column.name} 按 ${column.dataType} 写入为 ${trimmed}`);
    }
  }
  return [...warnings].slice(0, 50);
}

// ─── 查询历史（内存态） ──────────────────────────────────────────────────────────
let historyId = 6;
const queryHistory: DbAdminQueryHistoryItem[] = [
  { id: 1, sqlText: 'SELECT * FROM users LIMIT 50;', durationMs: 12, rowCount: 42, success: true, errorMessage: null, executedAt: mockDateTime() },
  { id: 2, sqlText: 'SELECT count(*) FROM operation_logs;', durationMs: 8, rowCount: 1, success: true, errorMessage: null, executedAt: mockDateTime() },
  { id: 3, sqlText: 'SELECT r.name, count(*) FROM roles r GROUP BY r.name;', durationMs: 21, rowCount: 4, success: true, errorMessage: null, executedAt: mockDateTime() },
  { id: 4, sqlText: 'SELCT * FROM uxers;', durationMs: 3, rowCount: 0, success: false, errorMessage: 'syntax error at or near "SELCT"', executedAt: mockDateTime() },
  { id: 5, sqlText: 'SELECT * FROM menus WHERE type = \'menu\';', durationMs: 15, rowCount: 9, success: true, errorMessage: null, executedAt: mockDateTime() },
];

function recordHistory(sqlText: string, durationMs: number, rowCount: number, success: boolean, errorMessage: string | null) {
  queryHistory.unshift({ id: historyId++, sqlText, durationMs, rowCount, success, errorMessage, executedAt: mockDateTime() });
  if (queryHistory.length > 200) queryHistory.pop();
}

// ─── 行筛选 / 搜索 / 排序 ────────────────────────────────────────────────────────
function rawCellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function compareBrowseCells(left: string, right: string, type: string): number {
  if (/^(?:smallint|integer|bigint|int[248])$/.test(type) && /^[+-]?\d+$/.test(left) && /^[+-]?\d+$/.test(right)) {
    const a = BigInt(left);
    const b = BigInt(right);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (/^(?:numeric|decimal|real|double precision)\b/.test(type) && Number.isFinite(Number(left)) && Number.isFinite(Number(right))) {
    return Number(left) - Number(right);
  }
  return left.localeCompare(right);
}

function matchBrowseRule(row: DbAdminRow, rule: DbAdminBrowseRule, type: string): boolean {
  const actual = rawCellText(row[rule.column]);
  if (rule.op === 'isnull') return actual === null;
  if (rule.op === 'notnull') return actual !== null;
  if (actual === null) return false;
  const first = rule.values[0] ?? '';
  const compare = (value: string) => compareBrowseCells(actual, value, type);
  switch (rule.op) {
    case 'eq': return compare(first) === 0;
    case 'neq': return compare(first) !== 0;
    case 'gt': return compare(first) > 0;
    case 'gte': return compare(first) >= 0;
    case 'lt': return compare(first) < 0;
    case 'lte': return compare(first) <= 0;
    case 'between': return compare(first) >= 0 && compare(rule.values[1] ?? '') <= 0;
    case 'in': return rule.values.some((value) => compare(value) === 0);
    case 'like': return actual.includes(first);
    case 'ilike': return actual.toLowerCase().includes(first.toLowerCase());
  }
}

function browseRows(table: MockTableDef, criteria: DbAdminBrowseCriteria) {
  const columns = new Map(table.columns.map((column) => [column.name, column]));
  const filters = criteria.filters ?? [];
  const sort = [...(criteria.sort ?? [])];
  for (const column of table.columns) {
    if (column.isPrimaryKey && !sort.some((rule) => rule.column === column.name)) sort.push({ column: column.name, dir: 'asc' });
  }
  const unknown = [...filters, ...sort].find((rule) => !columns.has(rule.column));
  if (unknown) failWith(badRequest(`列不存在：${unknown.column}`, { status: 400 }));
  const keyword = criteria.search?.trim().toLowerCase();
  const matches = (row: DbAdminRow) => {
    const passes = filters.map((rule) => matchBrowseRule(row, rule, columns.get(rule.column)!.dataType));
    const matchFilter = !passes.length || (criteria.join === 'or' ? passes.some(Boolean) : passes.every(Boolean));
    return matchFilter && (!keyword || Object.values(row).some((value) => rawCellText(value)?.toLowerCase().includes(keyword)));
  };
  const rows = table.rows.filter(matches);
  rows.sort((left, right) => {
    for (const { column, dir } of sort) {
      const a = rawCellText(left[column]);
      const b = rawCellText(right[column]);
      if (a === null && b === null) continue;
      if (a === null) return 1;
      if (b === null) return -1;
      const compared = compareBrowseCells(a, b, columns.get(column)!.dataType);
      if (compared) return dir === 'desc' ? -compared : compared;
    }
    return 0;
  });
  return rows;
}

function browseSql(table: MockTableDef, criteria: DbAdminBrowseCriteria): string {
  const target = `${quoteSqlIdentifier(table.schema)}.${quoteSqlIdentifier(table.name)}`;
  const operators = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
  const conditions = criteria.filters?.map((rule) => {
    const field = quoteSqlIdentifier(rule.column);
    const values = rule.values.map(sqlStringLiteral);
    switch (rule.op) {
      case 'isnull': return `${field} IS NULL`;
      case 'notnull': return `${field} IS NOT NULL`;
      case 'between': return `${field} BETWEEN ${values[0]} AND ${values[1]}`;
      case 'in': return `${field} IN (${values.join(', ')})`;
      case 'like':
      case 'ilike': return `${field}::text ${rule.op.toUpperCase()} ${sqlStringLiteral('%' + (rule.values[0] ?? '') + '%')}`;
      default: return `${field} ${operators[rule.op]} ${values[0]}`;
    }
  }) ?? [];
  const where = conditions.length ? [`(${conditions.join(criteria.join === 'or' ? ' OR ' : ' AND ')})`] : [];
  if (criteria.search?.trim()) {
    const needle = sqlStringLiteral('%' + criteria.search.trim() + '%');
    where.push(`(${table.columns.map((column) => `${quoteSqlIdentifier(column.name)}::text ILIKE ${needle}`).join(' OR ')})`);
  }
  const order = criteria.sort?.map((rule) => `${quoteSqlIdentifier(rule.column)} ${rule.dir.toUpperCase()} NULLS LAST`).join(', ');
  return `SELECT * FROM ${target}${where.length ? ' WHERE ' + where.join(' AND ') : ''}${order ? ' ORDER BY ' + order : ''} LIMIT 500;`;
}

async function previewImport(table: MockTableDef, input: DbAdminRow[]) {
  const trial = [...table.rows];
  const accepted: DbAdminRow[] = [];
  const errors: Array<{ row: number; column: string | null; message: string; duplicate: boolean }> = [];
  const keys = primaryKeyColumns(table);
  for (const [index, values] of input.entries()) {
    try {
      const row = buildInsertRow(table, writableEntries(table, values, 'insert'), trial);
      if (keys.length && trial.some((existing) => pkKeyOfRow(keys, existing) === pkKeyOfRow(keys, row))) {
        errors.push({ row: index + 1, column: null, message: '主键重复', duplicate: true });
        continue;
      }
      trial.push(row);
      accepted.push(row);
    } catch (error) {
      const body = error instanceof MockHttpError ? await error.response.json().catch(() => null) as { message?: string } | null : null;
      errors.push({ row: index + 1, column: null, message: body?.message ?? '导入数据无效', duplicate: false });
    }
  }
  return { accepted, errors };
}

function applyRowsQuery(
  t: MockTableDef,
  params: { orderBy?: string; orderDir?: string; filtersStr?: string; search?: string },
): DbAdminRow[] {
  let rows = [...t.rows];
  const { orderBy, orderDir, filtersStr, search } = params;

  if (filtersStr) {
    try {
      const filters = JSON.parse(filtersStr) as Record<string, string>;
      for (const [colName, raw] of Object.entries(filters)) {
        const { op, value: val } = parseDbAdminColumnFilter(raw);
        const range = op === 'between' ? parseDbAdminFilterRange(val) : null;
        rows = rows.filter((r) => {
          const cell = r[colName];
          const cellText = rawCellText(cell);
          switch (op) {
            case 'eq': return cellText !== null && cellText === val;
            case 'neq': return cellText !== null && cellText !== val;
            case 'gt': return cell != null && Number(cell) > Number(val);
            case 'gte': return cell != null && Number(cell) >= Number(val);
            case 'lt': return cell != null && Number(cell) < Number(val);
            case 'lte': return cell != null && Number(cell) <= Number(val);
            case 'like': return cellText !== null && cellText.includes(val);
            case 'between': return cellText !== null && range !== null && cellText >= range[0] && cellText <= range[1];
            case 'isnull': return cell == null;
            case 'notnull': return cell != null;
            default: return cellText !== null && cellText.toLowerCase().includes(val.toLowerCase());
          }
        });
      }
    } catch { /* ignore */ }
  }

  if (search && search.trim()) {
    const kw = search.trim().toLowerCase();
    rows = rows.filter((r) => Object.values(r).some((v) => rawCellText(v)?.toLowerCase().includes(kw) ?? false));
  }

  if (orderBy) {
    const dir = orderDir === 'desc' ? -1 : 1;
    rows.sort((a, b) => {
      const av = a[orderBy];
      const bv = b[orderBy];
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }
  return rows;
}

// ─── 查询执行（简单 SELECT 解析） ────────────────────────────────────────────────
function runMockQuery(sqlText: string): {
  columns: DbAdminQueryResultColumn[];
  rows: DbAdminRow[];
  durationMs: number;
  paginatable: boolean;
} {
  const durationMs = 5 + Math.floor(Math.random() * 30);
  const lower = sqlText.toLowerCase();
  const fromMatch = /from\s+("?public"?\.)?"?([a-z_][a-z0-9_]*)"?/i.exec(sqlText);
  const tableName = fromMatch?.[2];
  const t = tableName ? findTable('public', tableName) : undefined;

  if (/count\s*\(\s*\*\s*\)/i.test(lower) && t) {
    return {
      columns: [{ name: 'count', dataType: 'int8' }],
      rows: [{ count: t.rows.length }],
      durationMs, paginatable: false,
    };
  }

  if (t) {
    const limitMatch = /limit\s+(\d+)/i.exec(lower);
    const rows = limitMatch ? t.rows.slice(0, Number(limitMatch[1])) : [...t.rows];
    return {
      columns: t.columns.map((c) => ({ name: c.name, dataType: c.dataType.split(' ')[0] })),
      rows,
      durationMs,
      paginatable: /^\s*(select|with)\b/i.test(sqlText) && !/;/.test(sqlText.trim().replace(/;\s*$/, '')),
    };
  }

  // 兜底：返回一行示意结果
  return {
    columns: [{ name: 'result', dataType: 'text' }],
    rows: [{ result: 'Demo 模式：仅支持对内置示例表的简单 SELECT 查询' }],
    durationMs, paginatable: false,
  };
}


// ─── Handlers ───────────────────────────────────────────────────────────────────
export const dbAdminHandlers = [
  // 数据库终端可用性（Demo 模式无真实服务端，统一不可用）
  mock(dbAdminContract.terminalAvailability, ({ ok }) =>
    ok({ available: false, version: null, reason: 'Demo 模式不支持数据库终端（psql 会话需真实服务端）' })),

  mock(dbAdminContract.tables, ({ ok }) => {
    return ok(tables.map((t) => {
      const size = tableSize(t);
      return {
        schema: t.schema, name: t.name, kind: t.kind,
        rowEstimate: t.rows.length, sizeBytes: size, sizeText: prettySize(size), comment: t.comment,
      };
    }), 'success');
  }),

  mock(dbAdminContract.overview, ({ ok }) => {
    const tableDefs = tables.filter((t) => t.kind === 'table');
    const viewDefs = tables.filter((t) => t.kind !== 'table');
    const totalRows = tableDefs.reduce((s, t) => s + t.rows.length, 0);
    const dbSize = tables.reduce((s, t) => s + tableSize(t), 0) + 8 * 1024 * 1024;
    const topTables = [...tables]
      .map((t) => ({ schema: t.schema, name: t.name, sizeBytes: tableSize(t), sizeText: prettySize(tableSize(t)), rowEstimate: t.rows.length }))
      .sort((a, b) => b.sizeBytes - a.sizeBytes)
      .slice(0, 10);
    return ok({
      version: '16.4',
      databaseName: 'zenith_admin',
      databaseSize: dbSize,
      databaseSizeText: prettySize(dbSize),
      schemaCount: 3,
      tableCount: tableDefs.length,
      viewCount: viewDefs.length,
      indexCount: tables.reduce((s, t) => s + t.indexes.length, 0),
      totalRowEstimate: totalRows,
      activeConnections: 5,
      maxConnections: 100,
      startedAt: mockDateTime(),
      uptimeSeconds: 86400 * 3 + 3600 * 5,
      topTables,
    }, 'success');
  }),

  mock(dbAdminContract.tableStructure, ({ params, ok }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    return ok({
      columns: t.columns,
      indexes: t.indexes,
      foreignKeys: t.foreignKeys,
      primaryKey: t.columns.filter((c) => c.isPrimaryKey).map((c) => c.name),
    }, 'success');
  }),

  mock(dbAdminContract.tableRows, ({ params, query, ok }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    if (query.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const filtered = applyRowsQuery(t, {
      orderBy: query.orderBy,
      orderDir: query.orderDir,
      filtersStr: query.filters,
      search: query.search,
    });
    const start = (page - 1) * pageSize;
    const list = filtered.slice(start, start + pageSize);
    const hasRowVersions = t.kind === 'table' && t.columns.some((column) => column.isPrimaryKey);
    const rowVersions = list.map((row) => (hasRowVersions ? ensureRowVersion(row) : null));
    return ok({ list, rowVersions, total: filtered.length, page, pageSize }, 'success');
  }),

  mock(dbAdminContract.tableBrowse, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    const { page, pageSize } = body;
    const rows = browseRows(table, body);
    const start = (page - 1) * pageSize;
    const list = rows.slice(start, start + pageSize);
    const versioned = table.kind === 'table' && table.columns.some((column) => column.isPrimaryKey);
    const truncatedCells: Array<{ row: number; column: string }> = [];
    const preview = list.map((record, row) => {
      if (!versioned) return record;
      return Object.fromEntries(Object.entries(record).map(([column, value]) => {
        if (typeof value !== 'string' || value.length <= 1024) return [column, value];
        const characters = Array.from(value);
        if (characters.length <= 1024) return [column, value];
        truncatedCells.push({ row, column });
        return [column, characters.slice(0, 1024).join('')];
      }));
    });
    return ok({
      list: preview,
      rowVersions: list.map((row) => versioned ? ensureRowVersion(row) : null),
      total: null,
      page,
      pageSize,
      hasMore: start + list.length < rows.length,
      nextCursor: null,
      truncatedCells,
    });
  }),

  mock(dbAdminContract.countTableBrowse, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    return ok({ total: browseRows(table, body).length });
  }),

  mock(dbAdminContract.getTableCell, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (!table.columns.some((column) => column.name === body.column)) return badRequest('字段不存在', { status: 400 });
    const keys = table.columns.filter((column) => column.isPrimaryKey);
    if (!keys.length || !body.version) return badRequest('读取完整值需要当前记录的主键和版本', { status: 400 });
    const row = table.rows.find((record) => keys.every(({ name }) => String(record[name]) === String(body.pk[name])));
    if (!row || ensureRowVersion(row) !== body.version) return conflict('记录已变更，请刷新表数据', { status: 409 });
    return ok({ value: row[body.column] ?? null });
  }),

  mock(dbAdminContract.exportBrowseCsv, ({ params, body }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    const names = table.columns.map(({ name }) => name);
    const csv = [names, ...browseRows(table, body).map((row) => names.map((name) => row[name]))]
      .map((row) => row.map(csvCell).join(',')).join('\n');
    return new HttpResponse('\uFEFF' + csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
  }),

  mock(dbAdminContract.tableBrowseSql, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    return ok({ sql: browseSql(table, body) });
  }),

  mock(dbAdminContract.insertRow, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const { row } = executeBatchChanges(t, { inserts: [body.values] });
    return ok(row ?? {}, 'success');
  }),

  mock(dbAdminContract.updateRow, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const { row } = executeBatchChanges(t, { updates: [body] });
    return ok(row ?? {}, 'success');
  }),

  // 批量变更行（事务语义：先全量校验，再按 INSERT → UPDATE → DELETE 应用；失败整批回滚）
  mock(dbAdminContract.batchMutate, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const { result } = executeBatchChanges(t, body);
    return ok(result, 'success');
  }),

  mock(dbAdminContract.previewBatchMutate, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const changes = prepareBatchChanges(t, body);
    return ok({ sql: buildPreviewSql(t, changes), warnings: previewWarnings(changes) }, 'success');
  }),

  mock(dbAdminContract.deleteRow, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    executeBatchChanges(t, { deletes: [body] });
    return ok(null, '已删除');
  }),

  mock(dbAdminContract.truncateTable, ({ params, ok }) => {
    assertWritableTableName(params.schema, params.name);
    const t = findTable(params.schema, params.name);
    if (!t) failWith(notFound('表不存在', { status: 404 }));
    if (t.kind !== 'table') failWith(badRequest('只有普通表支持截断', { status: 400 }));
    t.rows.length = 0;
    return ok(null, '已截断');
  }),

  // 执行 SQL
  mock(dbAdminContract.query, ({ body, ok }) => {
    const r = runMockQuery(body.sql);
    const wantPage = body.page != null && body.pageSize != null && body.pageSize > 0 && r.paginatable;
    if (wantPage) {
      const page = body.page!;
      const pageSize = body.pageSize!;
      const total = r.rows.length;
      const start = (page - 1) * pageSize;
      const rows = r.rows.slice(start, start + pageSize);
      recordHistory(body.sql, r.durationMs, rows.length, true, null);
      return ok({
        columns: r.columns, rows, rowCount: rows.length, durationMs: r.durationMs,
        truncated: false, paginated: true, total, page, pageSize,
      }, 'success');
    }
    const rows = r.rows.slice(0, 5000);
    recordHistory(body.sql, r.durationMs, rows.length, true, null);
    return ok({
      columns: r.columns, rows, rowCount: rows.length, durationMs: r.durationMs,
      truncated: r.rows.length > 5000, paginated: false, total: null, page: null, pageSize: null,
    }, 'success');
  }),

  // 取消查询（Demo 模式下查询瞬时返回，恒为已结束）
  mock(dbAdminContract.cancelQuery, ({ ok }) => ok({ ok: false }, 'success')),

  mock(dbAdminContract.importRows, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    if (body.rows.length === 0) failWith(badRequest('没有可导入的数据', { status: 400 }));
    const entriesList = body.rows.map((row) => writableEntries(t, row, 'insert'));
    const pkColumns = primaryKeyColumns(t);
    const originalRows = new Set(t.rows);
    const rows = [...t.rows];
    let rowNumber = 0;
    for (const entries of entriesList) {
      rowNumber += 1;
      const row = buildInsertRow(t, entries, rows);
      if (pkColumns.length > 0) {
        const key = pkKeyOfRow(pkColumns, row);
        if (rows.some((existing) => pkKeyOfRow(pkColumns, existing) === key)) {
          failWith(badRequest(
            `导入至第 ${rowNumber} 行（已撤销本次写入）失败：duplicate key value violates unique constraint`,
            { status: 400 },
          ));
        }
      }
      rows.push(row);
    }
    for (const row of rows) {
      if (!originalRows.has(row)) bumpRowVersion(row);
    }
    t.rows.splice(0, t.rows.length, ...rows);
    return ok({ inserted: body.rows.length }, 'success');
  }),

  mock(dbAdminContract.previewImportRows, async ({ params, body, ok }) => {
    const table = writableTable(params.schema, params.name);
    const preview = await previewImport(table, body.rows);
    return ok({
      total: body.rows.length,
      valid: preview.accepted.length,
      errors: preview.errors.slice(0, 200).map(({ duplicate: _duplicate, ...error }) => error),
      truncated: preview.errors.length > 200,
    });
  }),

  mock(dbAdminContract.submitImportRows, async ({ params, body, ok }) => {
    const table = writableTable(params.schema, params.name);
    const preview = await previewImport(table, body.rows);
    if (body.duplicateMode === 'error' && preview.errors.length) {
      return badRequest(preview.errors[0]!.message, { status: 400 });
    }
    for (const row of preview.accepted) bumpRowVersion(row);
    table.rows.push(...preview.accepted);
    const task = createImmediateMockTask({
      taskType: DB_ADMIN_IMPORT_TASK_TYPE,
      title: `导入 ${params.schema}.${params.name}`,
      module: '数据库管理',
    });
    task.totalCount = body.rows.length;
    task.processedCount = body.rows.length;
    task.failedCount = preview.errors.filter((error) => !error.duplicate).length;
    task.result = {
      total: body.rows.length, inserted: preview.accepted.length,
      skipped: preview.errors.filter((error) => error.duplicate).length, failed: task.failedCount,
    };
    return ok({ taskId: task.id });
  }),

  mock(dbAdminContract.explain, ({ body, ok }) => {
    const analyze = Boolean(body.analyze);
    const plan = {
      Plan: {
        'Node Type': 'Seq Scan',
        'Relation Name': 'users',
        Alias: 'users',
        'Startup Cost': 0.0,
        'Total Cost': 12.34,
        'Plan Rows': 42,
        'Plan Width': 96,
        ...(analyze ? { 'Actual Startup Time': 0.012, 'Actual Total Time': 0.187, 'Actual Rows': 42, 'Actual Loops': 1 } : {}),
        Filter: "(status = 'enabled'::text)",
      },
      ...(analyze ? { 'Planning Time': 0.123, 'Execution Time': 0.256 } : {}),
    };
    return ok({ plan, durationMs: analyze ? 9 : 4, analyzed: analyze }, 'success');
  }),

  mock(dbAdminContract.history, ({ ok, paginate }) => ok(paginate(queryHistory), 'success')),

  mock(dbAdminContract.removeHistory, ({ params, ok }) => {
    const idx = queryHistory.findIndex((h) => h.id === params.id);
    if (idx !== -1) queryHistory.splice(idx, 1);
    return ok(null, '已删除');
  }),

  mock(dbAdminContract.clearHistory, ({ ok }) => {
    queryHistory.length = 0;
    return ok(null, '已清空');
  }),

  // ER 图
  mock(dbAdminContract.erSchema, ({ ok }) => {
    return ok({
      tables: tables.map((t) => ({
        schema: t.schema, name: t.name,
        columns: t.columns.map((c) => ({ name: c.name, dataType: c.dataType.split(' ')[0], isPrimaryKey: c.isPrimaryKey })),
      })),
      foreignKeys: tables.flatMap((t) => t.foreignKeys.map((fk) => ({
        schema: t.schema, table: t.name, columns: fk.columns,
        referencedSchema: fk.referencedSchema, referencedTable: fk.referencedTable, referencedColumns: fk.referencedColumns,
      }))),
    }, 'success');
  }),

  mock(dbAdminContract.erDiagram, ({ ok }) => {
    return ok(tables.flatMap((t) => t.foreignKeys.map((fk) => ({
      schema: t.schema, table: t.name, columns: fk.columns,
      referencedSchema: fk.referencedSchema, referencedTable: fk.referencedTable, referencedColumns: fk.referencedColumns,
    }))), 'success');
  }),

  // 导出（CSV / JSON）— 返回文本，供下载按钮工作
  mock(dbAdminContract.exportQueryCsv, ({ body }) => {
    const result = runMockQuery(body.sql);
    const header = result.columns.map((c) => c.name).join(',');
    const lines = result.rows.map((r) => result.columns.map((c) => String(r[c.name] ?? '')).join(','));
    return new HttpResponse(`\uFEFF${header}\n${lines.join('\n')}`, {
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    });
  }),

  mock(dbAdminContract.exportQueryJson, ({ body }) => {
    const result = runMockQuery(body.sql);
    return new HttpResponse(JSON.stringify(result.rows, null, 2), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }),

  mock(dbAdminContract.exportTableCsv, ({ params }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    const header = t.columns.map((c) => c.name).join(',');
    const lines = t.rows.map((r) => t.columns.map((c) => String(r[c.name] ?? '')).join(','));
    return new HttpResponse(`\uFEFF${header}\n${lines.join('\n')}`, {
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    });
  }),

  mock(dbAdminContract.exportTableSql, ({ params }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    const lines = t.rows.map((r) => {
      const cols = t.columns.map((c) => `"${c.name}"`).join(', ');
      const vals = t.columns.map((c) => {
        const v = r[c.name];
        if (v == null) return 'NULL';
        return typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`;
      }).join(', ');
      return `INSERT INTO "${t.schema}"."${t.name}" (${cols}) VALUES (${vals});`;
    });
    return new HttpResponse(`-- Demo export: ${t.schema}.${t.name}\n${lines.join('\n')}`, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }),

  // ─── 运维：活动连接 ──────────────────────────────────────────────────────────
  mock(dbAdminContract.activity, ({ ok }) => {
    const now = mockDateTime();
    return ok([
      {
        pid: 101, username: 'postgres', applicationName: 'zenith-admin', clientAddr: '172.18.0.1', database: 'zenith_admin',
        state: 'active', waitEventType: null, waitEvent: null, backendType: 'client backend',
        query: 'SELECT * FROM pg_stat_activity WHERE datname = current_database()',
        querySeconds: 0.03, xactSeconds: 0.03, backendSeconds: 1820,
        queryStart: now, backendStart: now, blockedBy: [], isCurrent: true,
      },
      {
        pid: 102, username: 'postgres', applicationName: 'zenith-admin', clientAddr: '172.18.0.1', database: 'zenith_admin',
        state: 'idle', waitEventType: 'Client', waitEvent: 'ClientRead', backendType: 'client backend',
        query: 'SELECT id, username FROM users WHERE status = $1', querySeconds: 12.4, xactSeconds: null,
        backendSeconds: 3600, queryStart: now, backendStart: now, blockedBy: [], isCurrent: false,
      },
      {
        pid: 103, username: 'app', applicationName: 'worker', clientAddr: '172.18.0.5', database: 'zenith_admin',
        state: 'active', waitEventType: 'Lock', waitEvent: 'transactionid', backendType: 'client backend',
        query: 'UPDATE operation_logs SET module = $1 WHERE id = $2', querySeconds: 45.8, xactSeconds: 46.0,
        backendSeconds: 600, queryStart: now, backendStart: now, blockedBy: [104], isCurrent: false,
      },
      {
        pid: 104, username: 'app', applicationName: 'worker', clientAddr: '172.18.0.6', database: 'zenith_admin',
        state: 'idle in transaction', waitEventType: null, waitEvent: null, backendType: 'client backend',
        query: 'BEGIN', querySeconds: 60.1, xactSeconds: 62.0, backendSeconds: 700,
        queryStart: now, backendStart: now, blockedBy: [], isCurrent: false,
      },
    ], 'success');
  }),

  mock(dbAdminContract.cancelBackend, ({ ok }) => ok({ ok: true }, 'success')),
  mock(dbAdminContract.terminateBackend, ({ ok }) => ok({ ok: true }, 'success')),

  // ─── 运维：表维护 ────────────────────────────────────────────────────────────
  mock(dbAdminContract.maintenanceTables, ({ ok }) => {
    const now = mockDateTime();
    return ok(tables.filter((t) => t.kind === 'table').map((t, i) => {
      const live = t.rows.length;
      const dead = Math.round(live * [0.28, 0.05, 0.12, 0.02, 0.01][i % 5]);
      const total = live + dead;
      const size = tableSize(t);
      return {
        schema: t.schema, name: t.name,
        liveTuples: live, deadTuples: dead,
        deadRatio: total > 0 ? Math.round((dead / total) * 10000) / 100 : 0,
        sizeBytes: size, sizeText: prettySize(size),
        lastVacuum: i % 3 === 0 ? now : null, lastAutovacuum: now,
        lastAnalyze: i % 2 === 0 ? now : null, lastAutoanalyze: now,
        vacuumCount: i, autovacuumCount: i * 3, analyzeCount: i, autoanalyzeCount: i * 2,
      };
    }).sort((a, b) => b.deadTuples - a.deadTuples), 'success');
  }),

  mock(dbAdminContract.runMaintenance, ({ ok }) => ok(null, '已执行')),
  mock(dbAdminContract.refreshMatview, ({ ok }) => ok(null, '已刷新')),

  // ─── 运维：索引健康 ──────────────────────────────────────────────────────────
  mock(dbAdminContract.indexHealth, ({ ok }) => {
    return ok({
      unused: [
        { schema: 'public', table: 'operation_logs', index: 'idx_operation_logs_module', scans: 0, sizeBytes: 32768, sizeText: '32 kB', isUnique: false, isPrimary: false, columns: ['module'], definition: 'CREATE INDEX idx_operation_logs_module ON public.operation_logs USING btree (module)', partitions: 1 },
        { schema: 'public', table: 'users', index: 'idx_users_nickname', scans: 0, sizeBytes: 16384, sizeText: '16 kB', isUnique: false, isPrimary: false, columns: ['nickname'], definition: 'CREATE INDEX idx_users_nickname ON public.users USING btree (nickname)', partitions: 1 },
        { schema: 'public', table: 'menus', index: 'idx_menus_name', scans: 0, sizeBytes: 16384, sizeText: '16 kB', isUnique: true, isPrimary: false, columns: ['name'], definition: 'CREATE UNIQUE INDEX idx_menus_name ON public.menus USING btree (name)', partitions: 1 },
        { schema: 'public', table: 'iot_telemetry', index: 'idx_iot_telemetry_time_brin', scans: 0, sizeBytes: 73728, sizeText: '72 kB', isUnique: false, isPrimary: false, columns: ['reported_at'], definition: 'CREATE INDEX idx_iot_telemetry_time_brin ON ONLY public.iot_telemetry USING brin (reported_at)', partitions: 9 },
      ],
      duplicate: [
        {
          schema: 'public', table: 'users', columns: ['email'], shape: 'USING btree (email)',
          indexes: [
            { schema: 'public', table: 'users', index: 'users_email_key', scans: 1240, sizeBytes: 24576, sizeText: '24 kB', isUnique: true, isPrimary: false, columns: ['email'], definition: 'CREATE UNIQUE INDEX users_email_key ON public.users USING btree (email)', partitions: 1 },
            { schema: 'public', table: 'users', index: 'idx_users_email', scans: 12, sizeBytes: 24576, sizeText: '24 kB', isUnique: false, isPrimary: false, columns: ['email'], definition: 'CREATE INDEX idx_users_email ON public.users USING btree (email)', partitions: 1 },
          ],
        },
      ],
      totalIndexes: 38,
      totalIndexBytes: 1572864,
    }, 'success');
  }),

  // ─── 对象浏览 ────────────────────────────────────────────────────────────────
  mock(dbAdminContract.objects, ({ ok }) => {
    return ok({
      sequences: [
        { schema: 'public', name: 'users_id_seq', dataType: 'bigint', startValue: '1', incrementBy: '1', lastValue: '42' },
        { schema: 'public', name: 'roles_id_seq', dataType: 'bigint', startValue: '1', incrementBy: '1', lastValue: '4' },
        { schema: 'public', name: 'menus_id_seq', dataType: 'bigint', startValue: '1', incrementBy: '1', lastValue: '18' },
      ],
      functions: [
        { schema: 'public', name: 'set_updated_at', kind: 'function', language: 'plpgsql', args: '', result: 'trigger', definition: 'CREATE OR REPLACE FUNCTION public.set_updated_at()\n RETURNS trigger\n LANGUAGE plpgsql\nAS $function$\nBEGIN\n  NEW.updated_at = now();\n  RETURN NEW;\nEND;\n$function$\n' },
        { schema: 'public', name: 'user_full_name', kind: 'function', language: 'sql', args: 'u users', result: 'text', definition: null },
      ],
      triggers: [
        { schema: 'public', table: 'users', name: 'trg_users_updated_at', enabled: true, definition: 'CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION set_updated_at()' },
      ],
      enums: [
        { schema: 'public', name: 'status', values: ['enabled', 'disabled'] },
        { schema: 'public', name: 'menu_type', values: ['directory', 'menu'] },
        { schema: 'public', name: 'data_scope', values: ['all', 'custom', 'dept_only', 'dept', 'self'] },
      ],
      extensions: [
        { name: 'plpgsql', version: '1.0', schema: 'pg_catalog', comment: 'PL/pgSQL procedural language' },
        { name: 'pg_trgm', version: '1.6', schema: 'public', comment: 'text similarity measurement' },
      ],
    }, 'success');
  }),

  // ─── Drizzle Schema 漂移对照 ──────────────────────────────────────────────────
  mock(dbAdminContract.schemaDrift, ({ ok }) => {
    return ok({
      inSync: false,
      expectedTables: 109,
      actualTables: 110,
      drifts: [
        {
          schema: 'public', table: 'users', status: 'column_diff',
          columns: [
            { column: 'avatar_url', issue: 'missing_in_db', expected: 'varchar(255)', actual: null },
            { column: 'last_login_at', issue: 'type_mismatch', expected: 'timestamptz', actual: 'timestamp' },
            { column: 'legacy_flag', issue: 'extra_in_db', expected: null, actual: 'boolean' },
          ],
        },
        { schema: 'public', table: 'audit_archive', status: 'extra_in_db', columns: [] },
      ],
    }, 'success');
  }),
];
