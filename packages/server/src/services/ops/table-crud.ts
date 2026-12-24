import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { createHash } from 'node:crypto';
import { isPlainObject, type BodyOf, type QueryOutputOf } from '@zenith/shared/core';
import {
  dbAdminContract,
  dbAdminFilterNeedsValue,
  encodeDbAdminCsvHeader,
  encodeDbAdminCsvRow,
  parseDbAdminColumnFilter,
  parseDbAdminFilterRange,
  type DbAdminBrowseCriteria,
  type DbAdminBrowseRows,
  type DbAdminBrowseRule,
  type DbAdminCsvMode,
  type DbAdminTableRows,
  type dbAdminBrowsePageSchema,
} from '@zenith/shared/ops';
import type { output } from 'zod';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { HTTPException } from 'hono/http-exception';
import { pageOffset } from '../../lib/pagination';
import { assertNoDangerousSqlFunctions } from '../../lib/report-sql-safety';
import { decryptField, encryptField } from '../../lib/encryption';
import { adminPgClient } from '../../db';
import { requireDbScope } from '../../db/scoped-client';
import { applyReadonlyTransactionGuards } from '../../lib/db-readonly-role';
import { getTableRowMetadata, QUERY_TIMEOUT, type TableDataColumn } from './schema-browse';
import { runReadOnly, serializeRow } from './history';
import { renderTableStatement, tableDataProjection, rowVersionExpression } from './table-write';

// ─── 3. 表数据分页 ──────────────────────────────────────────────────────────────
type RowsParams = QueryOutputOf<typeof dbAdminContract.tableRows>;

/** 契约 `filters` 为按列组织的 JSON 字符串；非法 JSON / 非对象视为无列筛选 */
function parseColumnFilters(raw: string | undefined): Array<[string, string]> {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isPlainObject(parsed)) return [];
  return Object.entries(parsed).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
  );
}

const WHERE_FRAGMENT_MAX = 2000;

/**
 * 校验原生 WHERE 片段：仅允许单个布尔表达式。
 * 只读事务 + 只读角色 + statement_timeout 已兜底破坏性操作；此处再拦截语句拼接、注释绕过与危险函数。
 */
export function sanitizeWhereFragment(input: string): string | undefined {
  const s = input.trim();
  if (!s) return undefined;
  if (s.length > WHERE_FRAGMENT_MAX) {
    throw new HTTPException(400, { message: `WHERE 条件过长（上限 ${WHERE_FRAGMENT_MAX} 字符）` });
  }
  if (s.includes(';')) {
    throw new HTTPException(400, { message: 'WHERE 条件不允许包含分号' });
  }
  if (s.includes('--') || s.includes('/*') || s.includes('*/')) {
    throw new HTTPException(400, { message: 'WHERE 条件不允许包含注释' });
  }
  assertNoDangerousSqlFunctions(s, 'WHERE 条件');
  return s;
}

const comparisons = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;

function compileFilter(rule: DbAdminBrowseRule, column: TableDataColumn): SQL | undefined {
  const field = sql.identifier(column.name);
  const textOnly = /^(?:json|xml)$/.test(column.dataType);
  const valueOf = (value: string) => (textOnly ? sql`${value}` : sql`${value}::text::${sql.raw(column.dataType)}`);
  const operand = textOnly ? sql`${field}::text` : field;
  const first = rule.values[0] ?? '';
  switch (rule.op) {
    case 'isnull':
      return sql`${field} IS NULL`;
    case 'notnull':
      return sql`${field} IS NOT NULL`;
    case 'like':
      return keywordCondition(first, [sql`${field}::text`]);
    case 'ilike':
      return keywordCondition(first, [sql`${field}::text`], 'ilike');
    case 'in':
      return sql`${operand} IN (${sql.join(rule.values.map(valueOf), sql`, `)})`;
    case 'between':
      return sql`${operand} BETWEEN ${valueOf(first)} AND ${valueOf(rule.values[1] ?? '')}`;
    default:
      return sql`${operand} ${sql.raw(comparisons[rule.op])} ${valueOf(first)}`;
  }
}

/** 列名、排序、结构化筛选和原生 WHERE 共用一个查询计划。 */
export async function compileTableBrowse(schema: string, name: string, criteria: DbAdminBrowseCriteria) {
  const { columns, primaryKey, kind } = await getTableRowMetadata(schema, name);
  const columnMap = new Map(columns.map((column) => [column.name, column]));
  const requireColumn = (column: string) => {
    const found = columnMap.get(column);
    if (!found) throw new HTTPException(400, { message: `列不存在：${column}` });
    return found;
  };
  const table = sql`${sql.identifier(schema)}.${sql.identifier(name)}`;
  const sort = [...(criteria.sort ?? [])];
  const sorted = new Set(sort.map(({ column }) => column));
  for (const column of primaryKey) {
    if (!sorted.has(column)) sort.push({ column, dir: 'asc' });
  }
  const orderFields = sort.map(({ column, dir }) => {
    requireColumn(column);
    const direction = dir === 'desc' ? sql`DESC` : sql`ASC`;
    // 使用输入列，避免把精确数值的文本投影当作排序值。
    return sql`${table}.${sql.identifier(column)} ${direction} NULLS LAST`;
  });
  const order = orderFields.length ? sql`ORDER BY ${sql.join(orderFields, sql`, `)}` : sql.empty();
  const filterExpressions = (criteria.filters ?? [])
    .map((rule) => compileFilter(rule, requireColumn(rule.column)))
    .filter((filter): filter is SQL => filter !== undefined);
  const join = criteria.join === 'or' ? sql` OR ` : sql` AND `;
  const structured = filterExpressions.length ? sql`(${sql.join(filterExpressions, join)})` : undefined;
  const search = criteria.search?.trim();
  const matching = search
    ? keywordCondition(
        search,
        columns.map((column) => sql`${sql.identifier(column.name)}::text`),
        'ilike',
      )
    : undefined;
  const fragment = criteria.where && sanitizeWhereFragment(criteria.where);
  const where = buildWhere(structured, matching, fragment ? sql`(${sql.raw(fragment)})` : undefined);
  return { columns, columnMap, primaryKey, kind, sort, table, order, where };
}

const PREVIEW_CHARS = 1024;
const dialect = new PgDialect();
type BrowsePage = output<typeof dbAdminBrowsePageSchema>;

function filterScope(schema: string, name: string, criteria: DbAdminBrowseCriteria): string {
  const fingerprint = JSON.stringify([
    schema,
    name,
    criteria.filters,
    criteria.join,
    criteria.sort,
    criteria.search,
    criteria.where,
  ]);
  return createHash('sha256').update(fingerprint).digest('hex');
}

function cursorValues(cursor: string, scope: string, size: number): Array<string | null> {
  try {
    const payload = JSON.parse(decryptField(cursor) ?? '') as { scope?: string; values?: unknown[] };
    if (
      scope === payload.scope &&
      Array.isArray(payload.values) &&
      payload.values.length === size &&
      payload.values.every((value) => value === null || typeof value === 'string')
    )
      return payload.values as Array<string | null>;
  } catch {
    /* Invalid or unrelated cursor. */
  }
  throw new HTTPException(400, { message: '游标已失效，请重新打开表数据' });
}

type BrowsePlan = Awaited<ReturnType<typeof compileTableBrowse>>;

function keysetCondition(plan: BrowsePlan, values: Array<string | null>): SQL {
  const prior: SQL[] = [];
  const branches: SQL[] = [];
  let leadingBound: SQL | undefined;
  for (const [index, rule] of plan.sort.entries()) {
    const field = sql.identifier(rule.column);
    const current = values[index];
    if (current == null) {
      prior.push(sql`${field} IS NULL`);
      continue;
    }
    const column = plan.columnMap.get(rule.column)!;
    const type = sql.raw(column.dataType);
    const bound = sql`${current}::text::${type}`;
    const comparator = rule.dir === 'desc' ? sql`<` : sql`>`;
    const after = column.isNullable
      ? sql`(${field} ${comparator} ${bound} OR ${field} IS NULL)`
      : sql`${field} ${comparator} ${bound}`;
    if (index === 0 && !column.isNullable) {
      const inclusive = rule.dir === 'desc' ? sql`<=` : sql`>=`;
      leadingBound = sql`${field} ${inclusive} ${bound}`;
    }
    branches.push(sql`(${sql.join([...prior, after], sql` AND `)})`);
    prior.push(sql`${field} = ${bound}`);
  }
  if (!branches.length) return sql`FALSE`;
  return buildWhere(leadingBound, sql`(${sql.join(branches, sql` OR `)})`)!;
}

async function readTableBrowse(
  schema: string,
  name: string,
  params: BrowsePage,
  exact: boolean,
): Promise<DbAdminBrowseRows> {
  const { page, pageSize, mode, cursor } = params;
  const plan = await compileTableBrowse(schema, name, params);
  let versionColumn = '__zenith_row_version';
  while (plan.columnMap.has(versionColumn)) versionColumn += '_';
  const version = plan.kind === 'table' && plan.primaryKey.length ? rowVersionExpression : sql`NULL::text`;
  const canSeek =
    mode === 'scroll' &&
    plan.primaryKey.length > 0 &&
    plan.sort.every((rule) => plan.columnMap.get(rule.column)?.cursorSortable);
  const scope = filterScope(schema, name, params);
  if (cursor && !canSeek) throw new HTTPException(400, { message: '当前排序不支持该游标' });
  const seek = cursor ? keysetCondition(plan, cursorValues(cursor, scope, plan.sort.length)) : undefined;
  const effective = buildWhere(plan.where, seek);
  const where = effective ? sql`WHERE ${effective}` : sql.empty();
  const canPreview = !exact && plan.kind === 'table' && plan.primaryKey.length > 0;
  const largeColumns = canPreview ? plan.columns.filter((column) => column.largeValue && !column.isPrimaryKey) : [];
  const previewColumns = new Set(largeColumns.map((column) => column.name));
  const fields = plan.columns.flatMap((column) => {
    if (!previewColumns.has(column.name)) return tableDataProjection([column]);
    const field = sql.identifier(column.name);
    return [sql`left(${field}::text, ${PREVIEW_CHARS + 1}) AS ${field}`];
  });
  const usedNames = new Set([...plan.columnMap.keys(), versionColumn]);
  const cursorColumns = canSeek
    ? plan.sort.map((rule, index) => {
        let alias = `__zenith_key_${index}`;
        while (usedNames.has(alias)) alias += '_';
        usedNames.add(alias);
        fields.push(sql`${sql.identifier(rule.column)}::text AS ${sql.identifier(alias)}`);
        return alias;
      })
    : [];
  const projection = sql.join([...fields, sql`${version} AS ${sql.identifier(versionColumn)}`], sql`, `);
  const offset = cursor ? 0 : pageOffset(page, pageSize);
  try {
    return await runReadOnly(async (tx) => {
      const [listRows, totalRows] = await Promise.all([
        tx.execute(
          sql`SELECT ${projection} FROM ${plan.table} ${where} ${plan.order} LIMIT ${pageSize + 1} OFFSET ${offset}`,
        ),
        exact ? tx.execute<{ c: string }>(sql`SELECT count(*)::bigint AS c FROM ${plan.table} ${where}`) : undefined,
      ]);
      const hasMore = listRows.length > pageSize;
      const truncatedCells: DbAdminBrowseRows['truncatedCells'] = [];
      const rowVersions: Array<string | null> = [];
      const last = listRows[Math.min(pageSize, listRows.length) - 1];
      let nextCursor: string | null = null;
      if (hasMore && last && canSeek) {
        const values = cursorColumns.map((key) => (typeof last[key] === 'string' ? last[key] : null));
        nextCursor = encryptField(JSON.stringify({ scope, values }));
      }
      const list = listRows.slice(0, pageSize).map((record, index) => {
        const { [versionColumn]: rowVersion, ...row } = record;
        for (const key of cursorColumns) delete row[key];
        for (const column of largeColumns) {
          const value = row[column.name];
          if (typeof value !== 'string' || value.length <= PREVIEW_CHARS) continue;
          const characters = Array.from(value);
          if (characters.length > PREVIEW_CHARS) {
            row[column.name] = characters.slice(0, PREVIEW_CHARS).join('');
            truncatedCells.push({ row: index, column: column.name });
          }
        }
        rowVersions.push(typeof rowVersion === 'string' ? rowVersion : null);
        return serializeRow(row);
      });
      return {
        list,
        rowVersions,
        total: totalRows ? Number(totalRows[0]?.c ?? 0) : null,
        page,
        pageSize,
        hasMore,
        nextCursor,
        truncatedCells,
      };
    });
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    const cause = (err as { cause?: unknown })?.cause ?? err;
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new HTTPException(400, { message: `读取表数据失败：${message.slice(0, 600)}` });
  }
}

export function getTableBrowseRows(schema: string, name: string, params: BrowsePage): Promise<DbAdminBrowseRows> {
  return readTableBrowse(schema, name, params, false);
}

export async function getTableRows(schema: string, name: string, params: RowsParams): Promise<DbAdminTableRows> {
  const { page, pageSize, orderBy, orderDir = 'asc', search, where } = params;
  const filters: DbAdminBrowseRule[] = [];
  for (const [column, encoded] of parseColumnFilters(params.filters)) {
    const { op, value } = parseDbAdminColumnFilter(encoded);
    if (dbAdminFilterNeedsValue(op) && !value) continue;
    if (op === 'between') {
      const bounds = parseDbAdminFilterRange(value);
      if (!bounds) throw new HTTPException(400, { message: `请选择有效的日期范围：${column}` });
      filters.push({ column, op, values: bounds });
    } else {
      filters.push({ column, op, values: dbAdminFilterNeedsValue(op) ? [value] : [] });
    }
  }
  const result = await readTableBrowse(
    schema,
    name,
    {
      page,
      pageSize,
      filters,
      search,
      where,
      mode: 'page',
      sort: orderBy ? [{ column: orderBy, dir: orderDir }] : undefined,
    },
    true,
  );
  return { list: result.list, rowVersions: result.rowVersions, total: result.total ?? 0, page, pageSize };
}

export async function countTableBrowseRows(schema: string, name: string, criteria: DbAdminBrowseCriteria) {
  const plan = await compileTableBrowse(schema, name, criteria);
  return runReadOnly(async (tx) => {
    const where = plan.where ? sql`WHERE ${plan.where}` : sql.empty();
    const [count] = await tx.execute<{ total: string }>(
      sql`SELECT count(*)::bigint AS total FROM ${plan.table} ${where}`,
    );
    return { total: Number(count?.total ?? 0) };
  });
}

export async function getTableCellValue(
  schema: string,
  name: string,
  input: BodyOf<typeof dbAdminContract.getTableCell>,
) {
  const plan = await compileTableBrowse(schema, name, {});
  const column = plan.columnMap.get(input.column);
  if (!column) throw new HTTPException(400, { message: '字段不存在' });
  if (plan.kind !== 'table' || plan.primaryKey.length === 0 || !input.version) {
    throw new HTTPException(400, { message: '读取完整值需要当前记录的主键和版本' });
  }
  const keys = plan.primaryKey.map((name) => {
    const value = input.pk[name];
    if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') {
      throw new HTTPException(400, { message: `缺少主键值：${name}` });
    }
    return sql`${sql.identifier(name)} = ${String(value)}::text::${sql.raw(plan.columnMap.get(name)!.dataType)}`;
  });
  return runReadOnly(async (tx) => {
    const field = sql.identifier(column.name);
    const [row] = await tx.execute(sql`
      SELECT CASE WHEN octet_length(${field}::text) <= 16777216 THEN ${field}::text END AS value,
             octet_length(${field}::text) > 16777216 AS too_large
      FROM ${plan.table} WHERE ${sql.join(keys, sql` AND `)} AND (${rowVersionExpression}) = ${input.version}
      LIMIT 1
    `);
    if (!row) throw new HTTPException(409, { message: '记录已变更，请刷新表数据' });
    if (row.too_large) throw new HTTPException(413, { message: '单元格超过 16 MiB，请通过表导出获取完整值' });
    return { value: row.value };
  });
}

export async function streamTableBrowseCsv(
  schema: string,
  name: string,
  criteria: DbAdminBrowseCriteria,
  mode: DbAdminCsvMode = 'excel',
) {
  const plan = await compileTableBrowse(schema, name, criteria);
  const where = plan.where ? sql`WHERE ${plan.where}` : sql.empty();
  const projection = sql.join(tableDataProjection(plan.columns), sql`, `);
  const query = dialect.sqlToQuery(sql`SELECT ${projection} FROM ${plan.table} ${where} ${plan.order}`);
  const scope = requireDbScope('db-admin:browse-export');
  const encoder = new TextEncoder();
  const stream = new TransformStream<Uint8Array>();
  const writer = stream.writable.getWriter();
  void adminPgClient
    .begin(async (tx) => {
      await applyReadonlyTransactionGuards((statement) => tx.unsafe(statement), {
        timeout: QUERY_TIMEOUT,
        idleTimeout: true,
        scope,
      });
      await writer.write(encoder.encode('\uFEFF' + encodeDbAdminCsvHeader(plan.columns, mode) + '\n'));
      for await (const rows of tx.unsafe(query.sql, query.params as string[]).cursor(250)) {
        const lines = rows.map((row) => encodeDbAdminCsvRow(plan.columns, serializeRow(row), mode));
        await writer.write(encoder.encode(lines.join('\n') + '\n'));
      }
    })
    .then(
      () => writer.close(),
      (error: unknown) => writer.abort(error),
    )
    .catch(() => undefined);
  return stream.readable;
}

/** 导出任务把精确计数和文件中的记录固定在同一只读快照。 */
export async function withTableBrowseSnapshot(
  schema: string,
  name: string,
  criteria: DbAdminBrowseCriteria,
  consume: (rows: AsyncIterable<Record<string, unknown>>, total: number) => Promise<void>,
) {
  const plan = await compileTableBrowse(schema, name, criteria);
  const where = plan.where ? sql`WHERE ${plan.where}` : sql.empty();
  const fields = sql.join(tableDataProjection(plan.columns), sql`, `);
  const countQuery = dialect.sqlToQuery(sql`SELECT count(*)::bigint AS total FROM ${plan.table} ${where}`);
  const rowsQuery = dialect.sqlToQuery(sql`SELECT ${fields} FROM ${plan.table} ${where} ${plan.order}`);
  const scope = requireDbScope('db-admin:browse-export');
  await adminPgClient.begin('isolation level repeatable read read only', async (tx) => {
    await applyReadonlyTransactionGuards((statement) => tx.unsafe(statement), {
      timeout: QUERY_TIMEOUT,
      idleTimeout: true,
      scope,
    });
    const [count] = await tx.unsafe(countQuery.sql, countQuery.params as string[]);
    const rows = async function* () {
      for await (const batch of tx.unsafe(rowsQuery.sql, rowsQuery.params as string[]).cursor(250)) {
        for (const row of batch) yield serializeRow(row);
      }
    };
    await consume(rows(), Number(count?.total ?? 0));
  });
}

export async function getTableBrowseSql(schema: string, name: string, criteria: DbAdminBrowseCriteria) {
  const plan = await compileTableBrowse(schema, name, criteria);
  const where = plan.where ? sql`WHERE ${plan.where}` : sql.empty();
  return { sql: renderTableStatement(sql`SELECT * FROM ${plan.table} ${where} ${plan.order} LIMIT 500`) + ';' };
}
