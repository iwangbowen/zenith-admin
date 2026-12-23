import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { HTTPException } from 'hono/http-exception';
import type { DbAdminBatchMutateInput, DbAdminMutationConflict, DbAdminRow } from '@zenith/shared/ops';
import type { DbTransaction } from '../../db/types';
import { withAppTimeZoneSession } from '../../lib/db-readonly-role';
import { getPgErrorCode } from '../../lib/db-errors';
import { redactBody } from '../../lib/sanitize';
import { assertWritableTableName, getTableRowMetadata, type TableDataColumn } from './schema-browse';
import { runReadOnly, serializeRow } from './history';

export const rowVersionExpression = sql`tableoid::text || ':' || ctid::text || ':' || xmin::text`;

export function tableDataProjection(columns: TableDataColumn[]): SQL[] {
  return columns.map((column) => {
    const identifier = sql.identifier(column.name);
    return column.asText ? sql`${identifier}::text AS ${identifier}` : sql`${identifier}`;
  });
}

type Operation = 'insert' | 'update' | 'delete';
export type ColumnValue = { column: TableDataColumn; text: string | null };
export interface ImportRowIssue {
  column: string | null;
  message: string;
}

interface Change {
  operation: Operation;
  label: string;
  statement: SQL;
  pk: DbAdminRow | null;
  values: ColumnValue[];
  condition?: SQL;
  rowCheck?: { target: SQL; originals: Array<{ column: string; matches: SQL }> };
}

class PreviewDialect extends PgDialect {
  override escapeString(value: string): string {
    return "E'" + value.replaceAll('\\', '\\\\').replaceAll("'", "''") + "'";
  }
}

const dialect = new PreviewDialect();

export function renderTableStatement(statement: SQL): string {
  return dialect.sqlToQuery(statement.inlineParams()).sql;
}

const joinedConditions = (conditions: SQL[]) => sql.join(conditions, sql` AND `);
export const tableIdentifier = (schema: string, name: string) => sql`${sql.identifier(schema)}.${sql.identifier(name)}`;

function pgArrayLiteral(values: unknown[]): string {
  const elements = values.map((value): string => {
    if (Array.isArray(value)) return pgArrayLiteral(value);
    if (value === null) return 'NULL';
    const item = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return '"' + item.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  });
  return '{' + elements.join(',') + '}';
}

function columnValue(column: TableDataColumn, value: unknown): ColumnValue {
  if (value === null) return { column, text: null };
  let text: string | undefined;
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') text = String(value);
  else if (Array.isArray(value) && column.dataType.endsWith('[]')) text = pgArrayLiteral(value);
  else if (value !== undefined && /^jsonb?$/.test(column.dataType)) text = JSON.stringify(value);
  if (text === undefined || text.includes('\u0000')) {
    throw new HTTPException(400, { message: `字段 ${column.name} 的值无效` });
  }
  return { column, text };
}

export function bindValue({ column, text }: ColumnValue): SQL {
  // 先按 text 绑定；由 PostgreSQL 使用目录中获取的真实列类型解释输入。
  return text === null ? sql`NULL` : sql`${text}::text::${sql.raw(column.dataType)}`;
}

function writableValues(values: DbAdminRow, columns: Map<string, TableDataColumn>, operation: 'insert' | 'update') {
  return Object.entries(values).map(([name, value]) => {
    const column = columns.get(name);
    if (!column) throw new HTTPException(400, { message: `字段不存在：${name}` });
    if (column.generated || column.identity === 'always' || (operation === 'update' && column.isPrimaryKey)) {
      throw new HTTPException(400, { message: `字段不可写：${name}` });
    }
    if (value === null && !column.isNullable) {
      throw new HTTPException(400, { message: `字段 ${name} 不允许为 NULL` });
    }
    if (
      typeof value === 'string' &&
      column.maxLength !== null &&
      value.length > column.maxLength &&
      Array.from(value).length > column.maxLength
    ) {
      throw new HTTPException(400, { message: `字段 ${name} 最多允许 ${column.maxLength} 个字符` });
    }
    return columnValue(column, value);
  });
}

export function insertStatement(table: SQL, values: ColumnValue[]): SQL {
  if (!values.length) return sql`INSERT INTO ${table} DEFAULT VALUES`;
  const names = sql.join(
    values.map(({ column }) => sql.identifier(column.name)),
    sql`, `,
  );
  return sql`INSERT INTO ${table} (${names}) VALUES (${sql.join(values.map(bindValue), sql`, `)})`;
}

export async function getWritableTableMetadata(schema: string, name: string) {
  assertWritableTableName(schema, name);
  const metadata = await getTableRowMetadata(schema, name);
  if (metadata.kind !== 'table') throw new HTTPException(403, { message: '只有普通表或分区表支持行写入' });
  return metadata;
}

/** 单行预检 / 任务写入共用的本地规则：不查库，逐列返回错误，全部通过时给出排序后的写入值。 */
export function validateImportRow(
  row: DbAdminRow,
  columns: Map<string, TableDataColumn>,
  metadata: { columns: TableDataColumn[] },
): { values: ColumnValue[]; issues: ImportRowIssue[] } {
  const issues: ImportRowIssue[] = [];
  const values: ColumnValue[] = [];
  const provided = new Set<string>();
  for (const [name, value] of Object.entries(row)) {
    provided.add(name);
    const column = columns.get(name);
    if (!column) {
      issues.push({ column: name, message: `字段不存在：${name}` });
      continue;
    }
    if (column.generated || column.identity === 'always') {
      issues.push({ column: name, message: `字段不可写：${name}` });
      continue;
    }
    if (value === null && !column.isNullable) {
      issues.push({ column: name, message: `字段 ${name} 不允许为 NULL` });
      continue;
    }
    if (
      typeof value === 'string' &&
      column.maxLength !== null &&
      value.length > column.maxLength &&
      Array.from(value).length > column.maxLength
    ) {
      issues.push({ column: name, message: `字段 ${name} 最多允许 ${column.maxLength} 个字符` });
      continue;
    }
    try {
      values.push(columnValue(column, value));
    } catch (error) {
      issues.push({ column: name, message: error instanceof Error ? error.message : `字段 ${name} 的值无效` });
    }
  }
  for (const column of metadata.columns) {
    if (column.isNullable || column.generated || column.identity || column.defaultValue !== null) continue;
    if (!provided.has(column.name)) {
      issues.push({ column: column.name, message: `缺少必填字段：${column.name}` });
    }
  }
  values.sort((a, b) => a.column.name.localeCompare(b.column.name));
  return { values, issues };
}

async function prepareChanges(schema: string, name: string, input: DbAdminBatchMutateInput) {
  const metadata = await getWritableTableMetadata(schema, name);
  const columns = new Map(metadata.columns.map((column) => [column.name, column]));
  const table = tableIdentifier(schema, name);
  const seen = new Set<string>();
  const locate = (pk: DbAdminRow) => {
    if (!metadata.primaryKey.length) throw new HTTPException(400, { message: '该表没有主键，无法定位待修改记录' });
    const values = metadata.primaryKey.map((name) => {
      if (!Object.hasOwn(pk, name) || pk[name] == null) {
        throw new HTTPException(400, { message: `缺少主键值：${name}` });
      }
      return columnValue(columns.get(name)!, pk[name]);
    });
    const key = JSON.stringify(values.map(({ text }) => text));
    if (seen.has(key)) throw new HTTPException(400, { message: '同一记录在本次提交中出现多次' });
    seen.add(key);
    return values.map((value) => sql`${sql.identifier(value.column.name)} = ${bindValue(value)}`);
  };

  const changes: Change[] = [];
  for (const [index, insert] of (input.inserts ?? []).entries()) {
    const values = writableValues(insert, columns, 'insert');
    const provided = new Set(values.map(({ column }) => column.name));
    const missing = metadata.columns.find(
      (column) =>
        !column.isNullable &&
        !column.generated &&
        !column.identity &&
        column.defaultValue === null &&
        !provided.has(column.name),
    );
    if (missing) throw new HTTPException(400, { message: `第 ${index + 1} 条新增缺少必填字段：${missing.name}` });
    changes.push({
      operation: 'insert',
      label: `第 ${index + 1} 条新增`,
      statement: insertStatement(table, values),
      pk: null,
      values,
    });
  }
  for (const [index, update] of (input.updates ?? []).entries()) {
    const values = writableValues(update.changes, columns, 'update');
    if (!values.length) throw new HTTPException(400, { message: '更新至少需要一个字段' });
    const target = joinedConditions(locate(update.pk));
    const originals = values.map(({ column }) => {
      if (!Object.hasOwn(update.originals, column.name)) {
        throw new HTTPException(400, { message: `缺少字段 ${column.name} 的原值，请刷新后编辑` });
      }
      const original = bindValue(columnValue(column, update.originals[column.name]));
      return {
        column: column.name,
        matches: sql`${sql.identifier(column.name)}::text IS NOT DISTINCT FROM (${original})::text`,
      };
    });
    const condition = joinedConditions([target, ...originals.map(({ matches }) => matches)]);
    const sets = sql.join(
      values.map((value) => sql`${sql.identifier(value.column.name)} = ${bindValue(value)}`),
      sql`, `,
    );
    changes.push({
      operation: 'update',
      label: `第 ${index + 1} 条修改`,
      pk: update.pk,
      values,
      condition,
      rowCheck: { target, originals },
      statement: sql`UPDATE ${table} SET ${sets} WHERE ${condition}`,
    });
  }
  for (const [index, deletion] of (input.deletes ?? []).entries()) {
    const target = joinedConditions(locate(deletion.pk));
    const condition = joinedConditions([target, sql`(${rowVersionExpression}) = ${deletion.version}`]);
    changes.push({
      operation: 'delete',
      label: `第 ${index + 1} 条删除`,
      pk: deletion.pk,
      values: [],
      condition,
      rowCheck: { target, originals: [] },
      statement: sql`DELETE FROM ${table} WHERE ${condition}`,
    });
  }
  if (!changes.length) throw new HTTPException(400, { message: '没有需要执行的变更' });
  return { ...metadata, table, changes };
}

function writeError(error: unknown, label: string): never {
  if (error instanceof HTTPException) throw error;
  const code = getPgErrorCode(error);
  if (code && ['55P03', '57014', '40001', '40P01'].includes(code)) {
    throw new HTTPException(409, { message: `${label}遇到锁等待、超时或并发冲突，请刷新后重试` });
  }
  const cause = (error as { cause?: unknown })?.cause ?? error;
  const message = cause instanceof Error ? cause.message : 'PostgreSQL 拒绝了提交';
  throw new HTTPException(400, { message: `${label}失败：${message.slice(0, 600)}` });
}

export async function setWriteLimits(tx: DbTransaction): Promise<void> {
  await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
  await tx.execute(sql`SET LOCAL statement_timeout = '15s'`);
}

async function inspectConflicts(tx: DbTransaction, table: SQL, changes: Change[]) {
  const conflicts: DbAdminMutationConflict[] = [];
  const candidates = changes.filter(
    (change) => change.rowCheck && change.condition && change.pk && change.operation !== 'insert',
  );
  let reportedFields = 0;
  for (let offset = 0; offset < candidates.length; offset += 10) {
    const batch = candidates.slice(offset, offset + 10);
    const queries = batch.map((change, index) => {
      const fields = change.rowCheck!.originals.map(({ column, matches }) => {
        const value = sql`${sql.identifier(column)}::text`;
        return sql`CASE WHEN NOT (${matches}) THEN jsonb_build_object(
          'column', ${column}::text, 'current', left(${value}, 4096),
          'truncated', coalesce(length(${value}) > 4096, false)
        ) END`;
      });
      const diff = fields.length
        ? sql`to_jsonb(array_remove(ARRAY[${sql.join(fields, sql`, `)}], NULL::jsonb))`
        : sql`'[]'::jsonb`;
      return sql`SELECT ${index}::int AS position, target.matched, target.fields
        FROM (SELECT 1) AS item
        LEFT JOIN LATERAL (
          SELECT (${change.condition}) AS matched, ${diff} AS fields
          FROM ${table} WHERE ${change.rowCheck!.target}
        ) AS target ON true WHERE target.matched IS DISTINCT FROM true`;
    });
    const rows = await tx.execute<{
      position: number;
      matched: boolean | null;
      fields: DbAdminMutationConflict['fields'] | null;
    }>(sql.join(queries, sql` UNION ALL `));
    for (const row of rows) {
      const change = batch[row.position]!;
      const fields = row.fields ?? [];
      conflicts.push({
        operation: change.operation === 'delete' ? 'delete' : 'update',
        pk: change.pk!,
        reason: row.matched === null ? 'missing' : 'changed',
        fields,
      });
      reportedFields += fields.length;
      // Rechecking after resolution reveals the next page of conflicts without growing the response with the whole batch.
      if (conflicts.length >= 50 || reportedFields >= 100) return conflicts;
    }
  }
  return conflicts;
}

export async function previewBatchTableRows(
  schema: string,
  name: string,
  input: DbAdminBatchMutateInput & { inspectConflicts?: boolean },
) {
  const { table, changes } = await prepareChanges(schema, name, input);
  const warnings = new Set<string>();
  const conflicts = await runReadOnly(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
    const values = changes.flatMap((change) => change.values);
    for (let offset = 0; offset < values.length; offset += 100) {
      const slice = values.slice(offset, offset + 100);
      const fields = slice.map((value, index) => sql`(${bindValue(value)})::text AS ${sql.identifier(String(index))}`);
      try {
        const [normalized] = await tx.execute(sql`SELECT ${sql.join(fields, sql`, `)}`);
        for (const [index, { column, text }] of slice.entries()) {
          const actual = normalized?.[String(index)];
          if (
            text !== null &&
            typeof actual === 'string' &&
            text !== actual &&
            /^(numeric|decimal)(?:\b|\()/.test(column.dataType)
          ) {
            warnings.add(`${column.name} 按 ${column.dataType} 写入为 ${actual.slice(0, 100)}`);
          }
        }
      } catch (error) {
        writeError(error, '字段类型预检');
      }
    }
    return input.inspectConflicts ? inspectConflicts(tx, table, changes) : [];
  });
  return {
    sql: changes.map(({ statement }) => renderTableStatement(statement) + ';').join('\n'),
    warnings: [...warnings].slice(0, 50),
    conflicts,
  };
}

function auditValues(row: DbAdminRow, columns: TableDataColumn[]): unknown {
  const values = Object.fromEntries(
    columns.map((column) => {
      const value = row[column.name];
      if (value === null || value === undefined) return [column.name, value];
      if (/^jsonb?$/.test(column.dataType) || column.dataType.endsWith('[]')) return [column.name, '（复合值已省略）'];
      return [column.name, value];
    }),
  );
  return redactBody(values);
}

export async function batchMutateTableRows(
  schema: string,
  name: string,
  input: DbAdminBatchMutateInput,
  returnRow = false,
) {
  const { table, columns, changes } = await prepareChanges(schema, name, input);
  const totals = { inserted: 0, updated: 0, deleted: 0 };
  const before: unknown[] = [];
  const after: unknown[] = [];
  let resultRow: DbAdminRow | undefined;
  let activeLabel = '提交事务';
  try {
    await withAppTimeZoneSession(async (tx) => {
      await setWriteLimits(tx);
      for (const change of changes) {
        activeLabel = change.label;
        const fields = new Set(change.values.map(({ column }) => column.name));
        const auditColumns = columns.filter((column) => column.isPrimaryKey || fields.has(column.name));
        const returnColumns = returnRow ? columns : auditColumns;
        const projection = sql.join(returnColumns.length ? tableDataProjection(returnColumns) : [sql`1`], sql`, `);
        const auditProjection = sql.join(auditColumns.length ? tableDataProjection(auditColumns) : [sql`1`], sql`, `);
        const entry = { operation: change.operation, pk: redactBody(change.pk) };
        if (change.operation === 'update') {
          const [original] = await tx.execute(
            sql`SELECT ${auditProjection} FROM ${table} WHERE ${change.condition} FOR UPDATE`,
          );
          if (!original)
            throw new HTTPException(409, { message: `${change.label}的字段已变更或记录已删除，整批未保存` });
          if (before.length < 50) before.push({ ...entry, values: auditValues(serializeRow(original), auditColumns) });
        }
        const returned = await tx.execute(sql`${change.statement} RETURNING ${projection}`);
        if (returned.length !== 1)
          throw new HTTPException(409, { message: `${change.label}未命中唯一的原记录，整批未保存` });
        const row = serializeRow(returned[0]!);
        if (returnRow) resultRow = row;
        if (change.operation === 'delete') {
          totals.deleted += 1;
          if (before.length < 50) before.push({ ...entry, values: auditValues(row, auditColumns) });
          continue;
        }
        if (change.operation === 'insert') totals.inserted += 1;
        else totals.updated += 1;
        if (after.length < 50) after.push({ ...entry, values: auditValues(row, auditColumns) });
      }
    });
  } catch (error) {
    writeError(error, activeLabel);
  }
  return {
    result: totals,
    row: resultRow,
    auditBefore: { schema, name, rows: before },
    auditAfter: { schema, name, rows: after, ...totals },
  };
}

export async function importTableData(schema: string, name: string, rows: DbAdminRow[]): Promise<{ inserted: number }> {
  const metadata = await getWritableTableMetadata(schema, name);
  if (!rows.length) throw new HTTPException(400, { message: '没有可导入的数据' });
  const columns = new Map(metadata.columns.map((column) => [column.name, column]));
  const table = tableIdentifier(schema, name);
  // 连续且字段相同的行共享一条 INSERT，同时保留输入顺序和省略字段的默认值。
  let batch: ColumnValue[][] = [];
  let lastShape: string | undefined;
  let rowNumber = 0;
  try {
    await withAppTimeZoneSession(async (tx) => {
      await setWriteLimits(tx);
      for (const row of rows) {
        rowNumber += 1;
        const values = writableValues(row, columns, 'insert').sort((a, b) =>
          a.column.name.localeCompare(b.column.name),
        );
        const shape = JSON.stringify(values.map(({ column }) => column.name));
        if (
          batch.length &&
          (shape !== lastShape ||
            batch.length * Math.max(1, values.length) >= 60000 - values.length ||
            batch.length >= 100)
        ) {
          await flushImportRows(tx, table, batch);
          batch = [];
        }
        lastShape = shape;
        batch.push(values);
      }
      if (batch.length) await flushImportRows(tx, table, batch);
    });
  } catch (error) {
    writeError(error, `导入至第 ${rowNumber} 行（已撤销本次写入）`);
  }
  return { inserted: rows.length };
}

export async function flushImportRows(tx: DbTransaction, table: SQL, rows: ColumnValue[][]) {
  const first = rows[0]!;
  if (!first.length) {
    for (const row of rows) await tx.execute(insertStatement(table, row));
    return;
  }
  const names = sql.join(
    first.map(({ column }) => sql.identifier(column.name)),
    sql`, `,
  );
  const tuples = rows.map((row) => sql`(${sql.join(row.map(bindValue), sql`, `)})`);
  await tx.execute(sql`INSERT INTO ${table} (${names}) VALUES ${sql.join(tuples, sql`, `)}`);
}
