import {
  DB_ADMIN_PROTECTED_TABLES,
  isDbAdminProtectedSchema,
  type DbAdminBatchMutateInput,
  type DbAdminColumn,
  type DbAdminRow,
} from '@zenith/shared/ops';
import { MockHttpError } from '@/mocks/utils/contract';
import { badRequest, conflict, forbidden, notFound } from '@/mocks/utils/handlers';
import { mockDateTime } from '@/mocks/utils/date';
import { bumpRowVersion, ensureRowVersion, findTable, type MockTableDef } from './db-admin-demo-tables';

export function failWith(response: Response): never {
  throw new MockHttpError(response);
}

export function assertWritableTableName(schema: string, name: string): void {
  if (isDbAdminProtectedSchema(schema)) {
    failWith(forbidden(`禁止写入系统 schema：${schema}`, { status: 403 }));
  }
  if (DB_ADMIN_PROTECTED_TABLES.has(`${schema}.${name}`)) {
    failWith(forbidden(`禁止写入系统表：${schema}.${name}`, { status: 403 }));
  }
}

export function writableTable(schema: string, name: string): MockTableDef {
  assertWritableTableName(schema, name);
  const table = findTable(schema, name);
  if (!table) failWith(notFound('表不存在', { status: 404 }));
  if (table.kind !== 'table') failWith(forbidden('只有普通表或分区表支持行写入', { status: 403 }));
  return table;
}

function columnsByName(table: MockTableDef): Map<string, DbAdminColumn> {
  return new Map(table.columns.map((column) => [column.name, column]));
}

export function primaryKeyColumns(table: MockTableDef): DbAdminColumn[] {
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
export function columnValueText(column: DbAdminColumn, value: unknown): { text: string | null } | null {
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

export function writableEntries(
  table: MockTableDef,
  values: DbAdminRow,
  operation: 'insert' | 'update',
): WritableEntry[] {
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

export function buildInsertRow(table: MockTableDef, entries: WritableEntry[], rows: DbAdminRow[]): DbAdminRow {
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
export function matchesColumnText(column: DbAdminColumn, actual: unknown, expectedText: string | null): boolean {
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

export function rowMatchesPk(row: DbAdminRow, conditions: PkCondition[]): boolean {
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
      pk: DbAdminRow;
      pkConditions: PkCondition[];
      originals: OriginalCondition[];
    }
  | { operation: 'delete'; label: string; pk: DbAdminRow; pkConditions: PkCondition[]; version: string };

/** 结构预校验（写入与预览共用）：未知 / 不可写列、主键定位、原值存在与字段类型 */
export function prepareBatchChanges(table: MockTableDef, input: DbAdminBatchMutateInput): BatchChange[] {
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
      pk: update.pk,
      pkConditions,
      originals,
    });
  }

  for (const [index, deletion] of (input.deletes ?? []).entries()) {
    changes.push({
      operation: 'delete',
      label: `第 ${index + 1} 条删除`,
      pk: deletion.pk,
      pkConditions: locatePkConditions(table, deletion.pk, seen),
      version: deletion.version,
    });
  }

  if (changes.length === 0) failWith(badRequest('没有需要执行的变更', { status: 400 }));
  return changes;
}

export function pkKeyOfRow(columns: DbAdminColumn[], row: DbAdminRow): string {
  return JSON.stringify(
    columns.map(
      (column) => columnValueText(column, row[column.name] === undefined ? null : row[column.name])?.text ?? null,
    ),
  );
}

/**
 * 执行批量变更（单事务语义）：先完成全部结构校验，再在副本上按 INSERT → UPDATE → DELETE 模拟，
 * 任一条未命中原值、删除版本或主键冲突都回滚整批，不修改任何行。
 */
export function executeBatchChanges(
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
        !target ||
        !change.originals.every(({ column, text }) => matchesColumnText(column, target[column.name], text))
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

export function quoteSqlIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function sqlStringLiteral(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/** 对应服务端 bindValue：文本参数按列类型 cast，NULL 单独渲染 */
function previewBindSql(column: DbAdminColumn, text: string | null): string {
  return text === null ? 'NULL' : `${sqlStringLiteral(text)}::text::${column.dataType}`;
}

export function buildPreviewSql(table: MockTableDef, changes: BatchChange[]): string {
  const tableSql = `${quoteSqlIdentifier(table.schema)}.${quoteSqlIdentifier(table.name)}`;
  return changes
    .map((change) => {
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
          ...change.pkConditions.map(
            ({ column, text }) => `${quoteSqlIdentifier(column.name)} = ${previewBindSql(column, text)}`,
          ),
          ...change.originals.map(
            ({ column, text }) =>
              `${quoteSqlIdentifier(column.name)}::text IS NOT DISTINCT FROM (${previewBindSql(column, text)})::text`,
          ),
        ];
        return `UPDATE ${tableSql} SET ${sets} WHERE ${conditions.join(' AND ')};`;
      }
      const conditions = [
        ...change.pkConditions.map(
          ({ column, text }) => `${quoteSqlIdentifier(column.name)} = ${previewBindSql(column, text)}`,
        ),
        `(tableoid::text || ':' || ctid::text || ':' || xmin::text) = ${sqlStringLiteral(change.version)}`,
      ];
      return `DELETE FROM ${tableSql} WHERE ${conditions.join(' AND ')};`;
    })
    .join('\n');
}

export function previewWarnings(changes: BatchChange[]): string[] {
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

export async function previewImport(table: MockTableDef, input: DbAdminRow[]) {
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
      const body =
        error instanceof MockHttpError
          ? ((await error.response.json().catch(() => null)) as { message?: string } | null)
          : null;
      errors.push({ row: index + 1, column: null, message: body?.message ?? '导入数据无效', duplicate: false });
    }
  }
  return { accepted, errors };
}
