import { sql, type SQL } from 'drizzle-orm';
import { isPlainObject, type QueryOutputOf } from '@zenith/shared/core';
import { dbAdminContract, dbAdminFilterNeedsValue, parseDbAdminColumnFilter, parseDbAdminFilterRange } from '@zenith/shared/ops';
import { keywordCondition } from '../../lib/where-helpers';
import { HTTPException } from 'hono/http-exception';
import { pageOffset } from '../../lib/pagination';
import { assertNoDangerousSqlFunctions } from '../../lib/report-sql-safety';
import { getTableRowMetadata, quoteIdent } from './schema-browse';
import { runReadOnly, serializeRow } from './history';
import { tableDataProjection, rowVersionExpression } from './table-write';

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

export async function getTableRows(schema: string, name: string, params: RowsParams): Promise<{
  list: Array<Record<string, unknown>>;
  rowVersions: Array<string | null>;
  total: number;
  page: number;
  pageSize: number;
}> {
  const { page, pageSize, orderBy, orderDir = 'asc', filters, search, where } = params;
  const { columns, primaryKey, kind } = await getTableRowMetadata(schema, name);
  // 原生 WHERE 片段只读事务内执行，经 sanitizeWhereFragment 校验；权限门（system:db-admin:query）由路由把守
  const safeWhereRaw = where?.trim() ? sanitizeWhereFragment(where) : undefined;

  const filterEntries = parseColumnFilters(filters);
  const validSet = new Set(columns.map((column) => column.name));
  if (orderBy && !validSet.has(orderBy)) throw new HTTPException(400, { message: `列不存在：${orderBy}` });
  for (const [col] of filterEntries) {
    if (!validSet.has(col)) throw new HTTPException(400, { message: `筛选列不存在：${col}` });
  }

  const fullName = `${quoteIdent(schema)}.${quoteIdent(name)}`;
  const offset = pageOffset(page, pageSize);
  const dir = orderDir === 'desc' ? 'DESC' : 'ASC';

  // 排序使用源列，投影中的精确值文本只用于传输。
  const orderFields = primaryKey.filter((column) => column !== orderBy).map((column) => `${fullName}.${quoteIdent(column)} ASC`);
  if (orderBy) orderFields.unshift(`${fullName}.${quoteIdent(orderBy)} ${dir} NULLS LAST`);
  const orderClause = orderFields.length ? sql.raw(`ORDER BY ${orderFields.join(', ')}`) : sql.empty();
  const searchKw = search?.trim();
  const searchCond = searchKw
    ? keywordCondition(searchKw, columns.map((column) => sql`${sql.identifier(column.name)}::text`), 'ilike')
    : undefined;

  const whereSql = (() => {
    const parsed = filterEntries
      .map(([col, raw]) => ({ col, ...parseDbAdminColumnFilter(raw) }))
      .filter(({ op, value }) => !dbAdminFilterNeedsValue(op) || value.length > 0);
    const conds = parsed.map(({ col, op, value }): SQL | undefined => {
      const c = sql.raw(quoteIdent(col));
      switch (op) {
        case 'eq': return sql`${c}::text = ${value}`;
        case 'neq': return sql`${c}::text <> ${value}`;
        case 'gt': return sql`${c} > ${value}`;
        case 'gte': return sql`${c} >= ${value}`;
        case 'lt': return sql`${c} < ${value}`;
        case 'lte': return sql`${c} <= ${value}`;
        case 'like': return keywordCondition(value, [sql`${c}::text`]);
        case 'ilike': return keywordCondition(value, [sql`${c}::text`], 'ilike');
        case 'between': {
          const range = parseDbAdminFilterRange(value);
          if (!range) throw new HTTPException(400, { message: `请选择有效的日期范围：${col}` });
          return sql`${c} BETWEEN ${range[0]} AND ${range[1]}`;
        }
        case 'isnull': return sql`${c} IS NULL`;
        case 'notnull': return sql`${c} IS NOT NULL`;
      }
    }).filter((cond): cond is SQL => cond !== undefined);
    if (searchCond) conds.push(searchCond);
    if (safeWhereRaw) conds.push(sql`(${sql.raw(safeWhereRaw)})`);
    if (conds.length === 0) return sql.raw('');
    return sql`WHERE ${sql.join(conds, sql.raw(' AND '))}`;
  })();

  try {
    let versionColumn = '__zenith_row_version';
    while (validSet.has(versionColumn)) versionColumn += '_';
    const version = kind === 'table' && primaryKey.length ? rowVersionExpression : sql`NULL::text`;
    const projection = sql.join([...tableDataProjection(columns), sql`${version} AS ${sql.identifier(versionColumn)}`], sql`, `);
    return await runReadOnly(async (tx) => {
      const [listRows, totalRows] = await Promise.all([
        tx.execute(sql`SELECT ${projection} FROM ${sql.raw(fullName)} ${whereSql} ${orderClause} LIMIT ${pageSize} OFFSET ${offset}`),
        tx.execute(sql`SELECT count(*)::bigint AS c FROM ${sql.raw(fullName)} ${whereSql}`),
      ]);
      const total = Number((totalRows as unknown as Array<{ c: string | number }>)[0]?.c ?? 0);
      const rowVersions: Array<string | null> = [];
      const list = Array.from(listRows, (record) => {
        const { [versionColumn]: rowVersion, ...row } = record;
        rowVersions.push(typeof rowVersion === 'string' ? rowVersion : null);
        return serializeRow(row);
      });
      return {
        list,
        rowVersions,
        total,
        page,
        pageSize,
      };
    });
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    // 原生 WHERE 片段语法/类型错误 → 400 透出给用户修正
    if (safeWhereRaw) {
      // drizzle 包装的错误信息含完整 SQL 噪音，优先取 PG 原生 cause
      const cause = (err as { cause?: unknown })?.cause;
      const msg =
        cause instanceof Error ? cause.message
        : err instanceof Error ? err.message
        : String(err);
      throw new HTTPException(400, { message: `WHERE 条件执行失败：${msg}` });
    }
    throw err;
  }
}
