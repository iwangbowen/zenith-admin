import { sql, type SQL } from 'drizzle-orm';
import { isPlainObject, type QueryOutputOf } from '@zenith/shared/core';
import {
  dbAdminContract, dbAdminFilterNeedsValue, parseDbAdminColumnFilter, parseDbAdminFilterRange,
  type DbAdminBrowseCriteria, type DbAdminBrowseRule, type DbAdminTableRows, type dbAdminBrowsePageSchema,
} from '@zenith/shared/ops';
import type { output } from 'zod';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { HTTPException } from 'hono/http-exception';
import { pageOffset } from '../../lib/pagination';
import { assertNoDangerousSqlFunctions } from '../../lib/report-sql-safety';
import { getTableRowMetadata, type TableDataColumn } from './schema-browse';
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
  return Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0);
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
  const valueOf = (value: string) => textOnly ? sql`${value}` : sql`${value}::text::${sql.raw(column.dataType)}`;
  const operand = textOnly ? sql`${field}::text` : field;
  const first = rule.values[0] ?? '';
  switch (rule.op) {
    case 'isnull': return sql`${field} IS NULL`;
    case 'notnull': return sql`${field} IS NOT NULL`;
    case 'like': return keywordCondition(first, [sql`${field}::text`]);
    case 'ilike': return keywordCondition(first, [sql`${field}::text`], 'ilike');
    case 'in': return sql`${operand} IN (${sql.join(rule.values.map(valueOf), sql`, `)})`;
    case 'between': return sql`${operand} BETWEEN ${valueOf(first)} AND ${valueOf(rule.values[1] ?? '')}`;
    default: return sql`${operand} ${sql.raw(comparisons[rule.op])} ${valueOf(first)}`;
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
  const filterExpressions = (criteria.filters ?? []).map((rule) => compileFilter(rule, requireColumn(rule.column)))
    .filter((filter): filter is SQL => filter !== undefined);
  const join = criteria.join === 'or' ? sql` OR ` : sql` AND `;
  const structured = filterExpressions.length ? sql`(${sql.join(filterExpressions, join)})` : undefined;
  const search = criteria.search?.trim();
  const matching = search ? keywordCondition(search, columns.map((column) => sql`${sql.identifier(column.name)}::text`), 'ilike') : undefined;
  const fragment = criteria.where && sanitizeWhereFragment(criteria.where);
  const where = buildWhere(structured, matching, fragment ? sql`(${sql.raw(fragment)})` : undefined);
  return { columns, columnMap, primaryKey, kind, sort, table, order, where };
}

export async function getTableBrowseRows(schema: string, name: string, params: output<typeof dbAdminBrowsePageSchema>): Promise<DbAdminTableRows> {
  const { page, pageSize } = params;
  const plan = await compileTableBrowse(schema, name, params);
  let versionColumn = '__zenith_row_version';
  while (plan.columnMap.has(versionColumn)) versionColumn += '_';
  const version = plan.kind === 'table' && plan.primaryKey.length ? rowVersionExpression : sql`NULL::text`;
  const projection = sql.join([...tableDataProjection(plan.columns), sql`${version} AS ${sql.identifier(versionColumn)}`], sql`, `);
  const where = plan.where ? sql`WHERE ${plan.where}` : sql.empty();
  try {
    return await runReadOnly(async (tx) => {
      const [listRows, totalRows] = await Promise.all([
        tx.execute(sql`SELECT ${projection} FROM ${plan.table} ${where} ${plan.order} LIMIT ${pageSize} OFFSET ${pageOffset(page, pageSize)}`),
        tx.execute<{ c: string }>(sql`SELECT count(*)::bigint AS c FROM ${plan.table} ${where}`),
      ]);
      const rowVersions: Array<string | null> = [];
      const list = Array.from(listRows, (record) => {
        const { [versionColumn]: rowVersion, ...row } = record;
        rowVersions.push(typeof rowVersion === 'string' ? rowVersion : null);
        return serializeRow(row);
      });
      return { list, rowVersions, total: Number(totalRows[0]?.c ?? 0), page, pageSize };
    });
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    const cause = (err as { cause?: unknown })?.cause ?? err;
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new HTTPException(400, { message: `读取表数据失败：${message.slice(0, 600)}` });
  }
}

export function getTableRows(schema: string, name: string, params: RowsParams): Promise<DbAdminTableRows> {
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
  return getTableBrowseRows(schema, name, {
    page, pageSize, filters, search, where,
    sort: orderBy ? [{ column: orderBy, dir: orderDir }] : undefined,
  });
}

export async function getTableBrowseSql(schema: string, name: string, criteria: DbAdminBrowseCriteria) {
  const plan = await compileTableBrowse(schema, name, criteria);
  const where = plan.where ? sql`WHERE ${plan.where}` : sql.empty();
  return { sql: renderTableStatement(sql`SELECT * FROM ${plan.table} ${where} ${plan.order} LIMIT 500`) + ';' };
}
