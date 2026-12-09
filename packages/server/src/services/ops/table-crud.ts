import { sql, type SQL } from 'drizzle-orm';
import { isPlainObject, type QueryOutputOf } from '@zenith/shared/core';
import { dbAdminContract, dbAdminFilterNeedsValue, parseDbAdminColumnFilter, parseDbAdminFilterRange } from '@zenith/shared/ops';
import { keywordCondition } from '../../lib/where-helpers';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { requireRow } from '../../lib/db-assert';
import { pageOffset } from '../../lib/pagination';
import { applyAppTimeZoneSession, withAppTimeZoneSession } from '../../lib/db-readonly-role';
import { assertNoDangerousSqlFunctions } from '../../lib/report-sql-safety';
import { assertIdent, getTableStructure, quoteIdent } from './schema-browse';
import { runReadOnly, serializeRow } from './history';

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
  total: number;
  page: number;
  pageSize: number;
}> {
  const { page, pageSize, orderBy, orderDir = 'asc', filters, search, where } = params;
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  // 原生 WHERE 片段只读事务内执行，经 sanitizeWhereFragment 校验；权限门（system:db-admin:query）由路由把守
  const safeWhereRaw = where?.trim() ? sanitizeWhereFragment(where) : undefined;

  // 收集需要校验存在性的列（orderBy + filters 列名），一次性查 information_schema
  const filterEntries = parseColumnFilters(filters);
  if (orderBy) assertIdent(orderBy, 'orderBy');
  for (const [col] of filterEntries) assertIdent(col, 'filter列');

  const colsToCheck = Array.from(
    new Set<string>([
      ...(orderBy ? [orderBy] : []),
      ...filterEntries.map(([c]) => c),
    ]),
  );
  if (colsToCheck.length > 0) {
    const validCols = await db.execute(sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${name}
        AND column_name IN (${sql.join(colsToCheck.map((c) => sql`${c}`), sql`, `)})
    `);
    const validSet = new Set(
      (validCols as unknown as Array<{ column_name: string }>).map((r) => r.column_name),
    );
    if (orderBy && !validSet.has(orderBy)) {
      throw new HTTPException(400, { message: `列不存在：${orderBy}` });
    }
    for (const [col] of filterEntries) {
      if (!validSet.has(col)) throw new HTTPException(400, { message: `筛选列不存在：${col}` });
    }
  }

  const fullName = `${quoteIdent(schema)}.${quoteIdent(name)}`;
  const offset = pageOffset(page, pageSize);
  const dir = orderDir === 'desc' ? 'DESC' : 'ASC';

  // 未指定排序时回退到主键 ASC，避免 UPDATE 后行的物理顺序漂移
  let effectiveOrderClause: ReturnType<typeof sql.raw> = sql.raw('');
  if (orderBy) {
    effectiveOrderClause = sql.raw(`ORDER BY ${quoteIdent(orderBy)} ${dir}`);
  } else {
    const pkRows = await db.execute(sql`
      SELECT a.attname AS col
      FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = ${`${schema}.${name}`}::regclass AND i.indisprimary
      ORDER BY array_position(i.indkey, a.attnum)
    `);
    const pkCols = (pkRows as unknown as Array<{ col: string }>).map((r) => r.col);
    if (pkCols.length > 0) {
      const orderExpr = pkCols.map((c) => quoteIdent(c) + ' ASC').join(', ');
      effectiveOrderClause = sql.raw(`ORDER BY ${orderExpr}`);
    }
  }
  const orderClause = effectiveOrderClause;

  // 全列模糊搜索：对该表所有列做 col::text ILIKE %kw% 的 OR 组合
  let searchCond: SQL | undefined;
  const searchKw = search?.trim();
  if (searchKw) {
    const allColsRows = await db.execute(sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${name}
      ORDER BY ordinal_position
    `);
    const allCols = (allColsRows as unknown as Array<{ column_name: string }>).map((r) => r.column_name);
    searchCond = keywordCondition(searchKw, allCols.map((col) => sql`${sql.raw(quoteIdent(col))}::text`), 'ilike');
  }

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
    return await runReadOnly(async (tx) => {
      const [listRows, totalRows] = await Promise.all([
        tx.execute(sql`SELECT * FROM ${sql.raw(fullName)} ${whereSql} ${orderClause} LIMIT ${pageSize} OFFSET ${offset}`),
        tx.execute(sql`SELECT count(*)::bigint AS c FROM ${sql.raw(fullName)} ${whereSql}`),
      ]);
      const total = Number((totalRows as unknown as Array<{ c: string | number }>)[0]?.c ?? 0);
      return {
        list: (listRows as unknown as Array<Record<string, unknown>>).map(serializeRow),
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

// ─── 3.5. 表数据写入（INSERT / UPDATE / DELETE） ────────────────────────────────
/** 禁止写入的 schema（系统 / 元数据） */
const SCHEMA_FORBIDDEN_WRITE = new Set<string>([
  'pg_catalog', 'information_schema', 'pg_toast', 'drizzle',
]);
/** 禁止写入的表（{schema}.{name}） */
const TABLE_FORBIDDEN_WRITE = new Set<string>([
  'public.db_admin_query_history',
  'public.audit_logs',
  'public.__drizzle_migrations',
]);

function assertWritable(schema: string, name: string): void {
  if (SCHEMA_FORBIDDEN_WRITE.has(schema)) {
    throw new HTTPException(403, { message: `禁止写入系统 schema：${schema}` });
  }
  if (TABLE_FORBIDDEN_WRITE.has(`${schema}.${name}`)) {
    throw new HTTPException(403, { message: `禁止写入系统表：${schema}.${name}` });
  }
}

/** 把前端传来的 JSON 值转为带 cast 的 SQL 片段；null/undefined → NULL */
function toBoundSql(value: unknown, dataType: string): ReturnType<typeof sql> {
  if (value === null || value === undefined) return sql.raw('NULL');
  let bound: unknown = value;
  if (typeof value === 'object') {
    // jsonb / array / 其他对象：以 JSON 字符串传入，由 PG ::dataType cast
    bound = JSON.stringify(value);
  }
  // dataType 来自 format_type()，对 PG 是安全的合法类型字面量
  return sql`${bound}::${sql.raw(dataType)}`;
}

export async function insertTableRow(
  schema: string, name: string, values: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  assertWritable(schema, name);

  const struct = await getTableStructure(schema, name);
  const colMap = new Map(struct.columns.map((c) => [c.name, c]));
  const entries = Object.entries(values).filter(([col]) => colMap.has(col));
  if (entries.length === 0) {
    throw new HTTPException(400, { message: '至少需要一个有效字段' });
  }
  for (const [col] of entries) assertIdent(col, '列名');

  const cols = entries.map(([c]) => sql.raw(quoteIdent(c)));
  const vals = entries.map(([c, v]) => toBoundSql(v, colMap.get(c)!.dataType));
  const full = sql.raw(`${quoteIdent(schema)}.${quoteIdent(name)}`);

  try {
    // 数据浏览的时间输入按业务时区解释：会话时区切到 APP_TIME_ZONE
    const inserted = await withAppTimeZoneSession(async (tx) => tx.execute(sql`
      INSERT INTO ${full} (${sql.join(cols, sql.raw(', '))})
      VALUES (${sql.join(vals, sql.raw(', '))})
      RETURNING *
    `));
    const row = (inserted as unknown as Array<Record<string, unknown>>)[0];
    return serializeRow(row ?? {});
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HTTPException(400, { message: `插入失败：${msg}` });
  }
}

export async function updateTableRow(
  schema: string, name: string,
  pkValues: Record<string, unknown>,
  changes: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  assertWritable(schema, name);

  const {
    columnMap: colMap,
    primaryKeyColumns: pkCols,
    whereClauses: wheres,
    tableSql: full,
  } = await preparePrimaryKeyTarget(schema, name, pkValues, '该表没有主键，无法编辑');
  const changeEntries = Object.entries(changes).filter(
    ([col]) => colMap.has(col) && !pkCols.includes(col),
  );
  if (changeEntries.length === 0) {
    throw new HTTPException(400, { message: '没有可更新的字段' });
  }
  for (const [col] of changeEntries) assertIdent(col, '列名');

  const sets = changeEntries.map(
    ([c, v]) => sql`${sql.raw(quoteIdent(c))} = ${toBoundSql(v, colMap.get(c)!.dataType)}`,
  );
  try {
    const updated = await withAppTimeZoneSession(async (tx) => tx.execute(sql`
      UPDATE ${full} SET ${sql.join(sets, sql.raw(', '))}
      WHERE ${sql.join(wheres, sql.raw(' AND '))}
      RETURNING *
    `));
    const row = requireRow((updated as unknown as Array<Record<string, unknown>>)[0], '记录不存在或未更新');
    return serializeRow(row);
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new HTTPException(400, { message: `更新失败：${msg}` });
  }
}

async function preparePrimaryKeyTarget(
  schema: string,
  name: string,
  primaryKeyValues: Record<string, unknown>,
  missingPrimaryKeyMessage: string,
) {
  const structure = await getTableStructure(schema, name);
  if (structure.primaryKey.length === 0) {
    throw new HTTPException(400, { message: missingPrimaryKeyMessage });
  }

  const columnMap = new Map(structure.columns.map((column) => [column.name, column]));
  const primaryKeyColumns = structure.primaryKey;
  for (const column of primaryKeyColumns) {
    if (!(column in primaryKeyValues)) {
      throw new HTTPException(400, { message: `缺少主键值：${column}` });
    }
    assertIdent(column, '主键列');
  }

  return {
    columnMap,
    primaryKeyColumns,
    whereClauses: primaryKeyColumns.map(
      (column) => sql`${sql.raw(quoteIdent(column))} = ${toBoundSql(primaryKeyValues[column], columnMap.get(column)!.dataType)}`,
    ),
    tableSql: sql.raw(`${quoteIdent(schema)}.${quoteIdent(name)}`),
  };
}

export async function getTableRowBeforeAudit(
  schema: string,
  name: string,
  pkValues: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');

  const { whereClauses: wheres, tableSql: full } = await preparePrimaryKeyTarget(
    schema,
    name,
    pkValues,
    '该表没有主键，无法定位记录',
  );
  const rows = await withAppTimeZoneSession(async (tx) => tx.execute(sql`
    SELECT * FROM ${full}
    WHERE ${sql.join(wheres, sql.raw(' AND '))}
    LIMIT 1
  `));
  const row = (rows as unknown as Array<Record<string, unknown>>)[0];
  return row ? serializeRow(row) : null;
}

export interface BatchUpdateItem {
  pk: Record<string, unknown>;
  changes: Record<string, unknown>;
}

export interface BatchMutations {
  inserts?: Array<Record<string, unknown>>;
  updates?: BatchUpdateItem[];
  deletes?: Array<{ pk: Record<string, unknown> }>;
}

/**
 * 批量变更（单事务，全部成功或全部回滚）。
 * 供内联编辑「暂存 → 统一保存」流程调用；执行顺序 INSERT → UPDATE → DELETE，
 * 任意一条失败或未命中记录即整体回滚。
 */
export async function batchMutateTableRows(
  schema: string, name: string, mutations: BatchMutations,
): Promise<{ inserted: number; updated: number; deleted: number }> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  assertWritable(schema, name);

  const inserts = mutations.inserts ?? [];
  const updates = mutations.updates ?? [];
  const deletes = mutations.deletes ?? [];
  if (inserts.length + updates.length + deletes.length === 0) {
    throw new HTTPException(400, { message: '没有需要执行的变更' });
  }

  const struct = await getTableStructure(schema, name);
  if ((updates.length > 0 || deletes.length > 0) && struct.primaryKey.length === 0) {
    throw new HTTPException(400, { message: '该表没有主键，无法更新或删除' });
  }
  const colMap = new Map(struct.columns.map((c) => [c.name, c]));
  const pkCols = struct.primaryKey;
  for (const pk of pkCols) assertIdent(pk, '主键列');

  // ── 事务前统一预校验，避免执行到一半才发现结构性错误 ──
  const preparedInserts = inserts.map((values, i) => {
    const entries = Object.entries(values).filter(([col]) => colMap.has(col));
    if (entries.length === 0) {
      throw new HTTPException(400, { message: `第 ${i + 1} 条插入没有有效字段` });
    }
    for (const [col] of entries) assertIdent(col, '列名');
    return entries;
  });

  const preparedUpdates = updates.map((u, i) => {
    for (const pk of pkCols) {
      if (!(pk in u.pk)) {
        throw new HTTPException(400, { message: `第 ${i + 1} 条更新缺少主键值：${pk}` });
      }
    }
    const changeEntries = Object.entries(u.changes).filter(
      ([col]) => colMap.has(col) && !pkCols.includes(col),
    );
    if (changeEntries.length === 0) {
      throw new HTTPException(400, { message: `第 ${i + 1} 条更新没有可更新的字段` });
    }
    for (const [col] of changeEntries) assertIdent(col, '列名');
    return { pk: u.pk, changeEntries };
  });

  for (const [i, d] of deletes.entries()) {
    for (const pk of pkCols) {
      if (!(pk in d.pk)) {
        throw new HTTPException(400, { message: `第 ${i + 1} 条删除缺少主键值：${pk}` });
      }
    }
  }

  const full = sql.raw(`${quoteIdent(schema)}.${quoteIdent(name)}`);
  const pkWheres = (pk: Record<string, unknown>) => pkCols.map(
    (c) => sql`${sql.raw(quoteIdent(c))} = ${toBoundSql(pk[c], colMap.get(c)!.dataType)}`,
  );

  try {
    await db.transaction(async (tx) => {
      await applyAppTimeZoneSession((statement) => tx.execute(sql.raw(statement)));
      for (const [i, entries] of preparedInserts.entries()) {
        const cols = entries.map(([c]) => sql.raw(quoteIdent(c)));
        const vals = entries.map(([c, v]) => toBoundSql(v, colMap.get(c)!.dataType));
        try {
          await tx.execute(sql`
            INSERT INTO ${full} (${sql.join(cols, sql.raw(', '))})
            VALUES (${sql.join(vals, sql.raw(', '))})
          `);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new HTTPException(400, { message: `第 ${i + 1} 条插入失败：${msg}` });
        }
      }
      for (const [i, item] of preparedUpdates.entries()) {
        const sets = item.changeEntries.map(
          ([c, v]) => sql`${sql.raw(quoteIdent(c))} = ${toBoundSql(v, colMap.get(c)!.dataType)}`,
        );
        const updated = await tx.execute(sql`
          UPDATE ${full} SET ${sql.join(sets, sql.raw(', '))}
          WHERE ${sql.join(pkWheres(item.pk), sql.raw(' AND '))}
          RETURNING 1
        `);
        if ((updated as unknown as Array<unknown>).length === 0) {
          throw new HTTPException(404, {
            message: `第 ${i + 1} 条更新未命中记录（可能已被删除或主键变更），已回滚全部变更`,
          });
        }
      }
      for (const [i, d] of deletes.entries()) {
        const deleted = await tx.execute(sql`
          DELETE FROM ${full}
          WHERE ${sql.join(pkWheres(d.pk), sql.raw(' AND '))}
          RETURNING 1
        `);
        if ((deleted as unknown as Array<unknown>).length === 0) {
          throw new HTTPException(404, {
            message: `第 ${i + 1} 条删除未命中记录（可能已被删除），已回滚全部变更`,
          });
        }
      }
    });
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new HTTPException(400, { message: `批量变更失败（已回滚全部变更）：${msg}` });
  }
  return { inserted: preparedInserts.length, updated: preparedUpdates.length, deleted: deletes.length };
}

export async function deleteTableRow(
  schema: string, name: string, pkValues: Record<string, unknown>,
): Promise<void> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  assertWritable(schema, name);

  const { whereClauses: wheres, tableSql: full } = await preparePrimaryKeyTarget(
    schema,
    name,
    pkValues,
    '该表没有主键，无法删除',
  );

  try {
    const deleted = await withAppTimeZoneSession(async (tx) => tx.execute(sql`
      DELETE FROM ${full} WHERE ${sql.join(wheres, sql.raw(' AND '))}
      RETURNING 1
    `));
    if ((deleted as unknown as Array<unknown>).length === 0) {
      throw new HTTPException(404, { message: '记录不存在' });
    }
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new HTTPException(400, { message: `删除失败：${msg}` });
  }
}

// ─── 3.6. 批量数据导入（CSV / JSON） ────────────────────────────────────────────
const MAX_IMPORT_ROWS = 100_000;

export async function importTableData(
  schema: string,
  name: string,
  rows: Array<Record<string, unknown>>,
): Promise<{ inserted: number }> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  assertWritable(schema, name);

  if (!Array.isArray(rows) || rows.length === 0) {
    throw new HTTPException(400, { message: '没有可导入的数据' });
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new HTTPException(400, { message: `单次导入最多 ${MAX_IMPORT_ROWS} 行` });
  }

  const struct = await getTableStructure(schema, name);
  const colMap = new Map(struct.columns.map((c) => [c.name, c]));
  // 收集所有行出现过且属于该表的列
  const usedCols = Array.from(new Set(rows.flatMap((r) => Object.keys(r)))).filter((c) => colMap.has(c));
  if (usedCols.length === 0) {
    throw new HTTPException(400, { message: '导入数据的列与表结构不匹配' });
  }
  for (const c of usedCols) assertIdent(c, '列名');

  const full = sql.raw(`${quoteIdent(schema)}.${quoteIdent(name)}`);
  const colList = sql.join(usedCols.map((c) => sql.raw(quoteIdent(c))), sql.raw(', '));
  // 控制单条 INSERT 的绑定参数数量（PG 上限 65535）
  const batchSize = Math.max(1, Math.min(500, Math.floor(60000 / usedCols.length)));

  let inserted = 0;
  try {
    await db.transaction(async (tx) => {
      await applyAppTimeZoneSession((statement) => tx.execute(sql.raw(statement)));
      for (let i = 0; i < rows.length; i += batchSize) {
        const slice = rows.slice(i, i + batchSize);
        const valuesSql = slice.map((row) => {
          const cells = usedCols.map((c) =>
            toBoundSql(row[c] === undefined ? null : row[c], colMap.get(c)!.dataType),
          );
          return sql`(${sql.join(cells, sql.raw(', '))})`;
        });
        await tx.execute(sql`INSERT INTO ${full} (${colList}) VALUES ${sql.join(valuesSql, sql.raw(', '))}`);
        inserted += slice.length;
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HTTPException(400, { message: `导入失败（已回滚，未写入任何数据）：${msg}` });
  }
  return { inserted };
}
