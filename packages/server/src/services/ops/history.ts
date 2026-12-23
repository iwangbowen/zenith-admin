import { csvCell } from '@zenith/shared/core';
import { sql, desc, eq, and } from 'drizzle-orm';
import { dbQueryFavoriteSchema } from '@zenith/shared/ops';
import { db } from '../../db';
import type { DbTransaction } from '../../db/types';
import { dbAdminQueryHistory, dbQueryFavorites } from '../../db/schema';
import { currentUserId } from '../../lib/context';
import { formatDateTime } from '../../lib/datetime';
import { requireFirstRow } from '../../lib/db-assert';
import { buildListResult } from '../../lib/list-query';
import { pageOffset } from '../../lib/pagination';
import { applyReadonlyTransactionGuards } from '../../lib/db-readonly-role';
import logger from '../../lib/logger';
import type { DbQueryFavoriteRow } from '../../db/schema';
import { pickEntity } from '../../lib/entity-map';
import { MAX_ROWS, QUERY_TIMEOUT, type QueryResult } from './schema-browse';

// ─── 7. SQL 执行历史 ────────────────────────────────────────────────────────────
export async function listQueryHistory(
  page: number,
  pageSize: number,
): Promise<{
  list: Array<{
    id: number;
    sqlText: string;
    durationMs: number;
    rowCount: number;
    success: boolean;
    errorMessage: string | null;
    executedAt: string;
  }>;
  total: number;
  page: number;
  pageSize: number;
}> {
  const userId = currentUserId();
  const offset = pageOffset(page, pageSize);
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(dbAdminQueryHistory, eq(dbAdminQueryHistory.userId, userId)),
    rows: () =>
      db
        .select()
        .from(dbAdminQueryHistory)
        .where(eq(dbAdminQueryHistory.userId, userId))
        .orderBy(desc(dbAdminQueryHistory.id))
        .limit(pageSize)
        .offset(offset),
    map: (r) => ({
      id: r.id,
      sqlText: r.sqlText,
      durationMs: r.durationMs,
      rowCount: r.rowCount,
      success: r.success,
      errorMessage: r.errorMessage,
      executedAt: formatDateTime(r.executedAt),
    }),
  });
}

export async function getQueryHistoryBeforeAudit(id: number) {
  const userId = currentUserId();
  const [row] = await db
    .select()
    .from(dbAdminQueryHistory)
    .where(and(eq(dbAdminQueryHistory.id, id), eq(dbAdminQueryHistory.userId, userId)))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    sqlText: row.sqlText,
    durationMs: row.durationMs,
    rowCount: row.rowCount,
    success: row.success,
    errorMessage: row.errorMessage,
    executedAt: formatDateTime(row.executedAt),
  };
}

export async function getQueryHistoryClearBeforeAudit() {
  const userId = currentUserId();
  const [total, rows] = await Promise.all([
    db.$count(dbAdminQueryHistory, eq(dbAdminQueryHistory.userId, userId)),
    db
      .select()
      .from(dbAdminQueryHistory)
      .where(eq(dbAdminQueryHistory.userId, userId))
      .orderBy(desc(dbAdminQueryHistory.id))
      .limit(20),
  ]);
  return {
    total,
    sample: rows.map((row) => ({
      id: row.id,
      sqlText: row.sqlText,
      durationMs: row.durationMs,
      rowCount: row.rowCount,
      success: row.success,
      errorMessage: row.errorMessage,
      executedAt: formatDateTime(row.executedAt),
    })),
  };
}

export async function clearQueryHistory(): Promise<void> {
  const userId = currentUserId();
  await db.delete(dbAdminQueryHistory).where(eq(dbAdminQueryHistory.userId, userId));
}

export async function deleteQueryHistory(id: number): Promise<void> {
  const userId = currentUserId();
  await db
    .delete(dbAdminQueryHistory)
    .where(and(eq(dbAdminQueryHistory.id, id), eq(dbAdminQueryHistory.userId, userId)));
}

// ─── 内部工具 ──────────────────────────────────────────────────────────────────

/** 在只读事务 + 只读角色中执行回调。任何写操作与服务器端危险函数都会被 PostgreSQL 直接拒绝。 */
export async function runReadOnly<T>(callback: (tx: DbTransaction) => Promise<T>): Promise<T> {
  return await db.transaction(async (tx) => {
    await applyReadonlyTransactionGuards((s) => tx.execute(sql.raw(s)), { timeout: QUERY_TIMEOUT, idleTimeout: true });
    return await callback(tx);
  });
}

/** 常见 PostgreSQL 类型 OID → 可读类型名，未收录的返回空字符串。 */
export const PG_TYPE_NAMES: Record<number, string> = {
  16: 'bool',
  17: 'bytea',
  18: 'char',
  19: 'name',
  20: 'int8',
  21: 'int2',
  23: 'int4',
  25: 'text',
  26: 'oid',
  114: 'json',
  142: 'xml',
  600: 'point',
  700: 'float4',
  701: 'float8',
  829: 'macaddr',
  869: 'inet',
  650: 'cidr',
  1000: 'bool[]',
  1001: 'bytea[]',
  1005: 'int2[]',
  1007: 'int4[]',
  1009: 'text[]',
  1014: 'bpchar[]',
  1015: 'varchar[]',
  1016: 'int8[]',
  1021: 'float4[]',
  1022: 'float8[]',
  1028: 'oid[]',
  1041: 'inet[]',
  1042: 'bpchar',
  1043: 'varchar',
  1082: 'date',
  1083: 'time',
  1114: 'timestamp',
  1115: 'timestamp[]',
  1182: 'date[]',
  1183: 'time[]',
  1184: 'timestamptz',
  1185: 'timestamptz[]',
  1186: 'interval',
  1187: 'interval[]',
  1231: 'numeric[]',
  1700: 'numeric',
  2249: 'record',
  2278: 'void',
  2950: 'uuid',
  2951: 'uuid[]',
  3614: 'tsvector',
  3615: 'tsquery',
  3802: 'jsonb',
  3807: 'jsonb[]',
  3904: 'int4range',
  3906: 'numrange',
  3908: 'tsrange',
  3910: 'tstzrange',
  3912: 'daterange',
  3926: 'int8range',
};

/** postgres-js 内部解析器名（非真实 PG 类型，需要忽略）。 */
const INTERNAL_PARSER_NAMES = new Set(['transparentParser', 'parse', '']);

export function buildQueryResult(rawRows: unknown): QueryResult {
  const arr = rawRows as Array<Record<string, unknown>> & {
    columns?: Array<{ name: string; type?: number; parser?: { name?: string } }>;
  };
  const truncated = arr.length > MAX_ROWS;
  const rows = (truncated ? arr.slice(0, MAX_ROWS) : arr).map(serializeRow);
  // 列信息：优先用 postgres-js 提供的；否则用第一行 keys
  let columns: QueryResult['columns'];
  if (Array.isArray(arr.columns) && arr.columns.length > 0) {
    columns = arr.columns.map((c) => {
      const oid = c.type;
      const mapped = oid == null ? undefined : PG_TYPE_NAMES[oid];
      const parserName = c.parser?.name;
      const fallback = parserName && !INTERNAL_PARSER_NAMES.has(parserName) ? parserName : '';
      let dataType: string;
      if (mapped) {
        dataType = mapped;
      } else if (oid == null) {
        dataType = fallback;
      } else {
        dataType = `oid:${oid}`;
      }
      return { name: c.name, dataType };
    });
  } else if (rows[0]) {
    columns = Object.keys(rows[0]).map((n) => ({ name: n, dataType: '' }));
  } else {
    columns = [];
  }
  return {
    columns,
    rows,
    rowCount: arr.length,
    durationMs: 0,
    truncated,
    paginated: false,
    total: null,
    page: null,
    pageSize: null,
  };
}

/** 行序列化：将 Date/Buffer/复杂对象转为可 JSON 化的形式。 */
export function serializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    out[key] = serializeCell(row[key]);
  }
  return out;
}

export function serializeCell(value: unknown): unknown {
  if (value == null) return null;
  if (value instanceof Date) return formatDateTime(value);
  if (Buffer.isBuffer(value)) return String.raw`\x` + value.toString('hex');
  if (typeof value === 'bigint') return value.toString();
  return value;
}

export const csvEscape = csvCell;

export async function recordHistory(params: {
  sqlText: string;
  durationMs: number;
  rowCount: number;
  success: boolean;
  errorMessage: string | null;
}): Promise<void> {
  try {
    const userId = currentUserId();
    await db.insert(dbAdminQueryHistory).values({
      userId,
      sqlText: params.sqlText.slice(0, 50000),
      durationMs: params.durationMs,
      rowCount: params.rowCount,
      success: params.success,
      errorMessage: params.errorMessage?.slice(0, 5000) ?? null,
    });
  } catch (err) {
    logger.warn('记录 SQL 历史失败', { err: err instanceof Error ? err.message : err });
  }
}

// ─── SQL 收藏夹 ────────────────────────────────────────────────────────────────────

export function mapDbQueryFavorite(row: DbQueryFavoriteRow) {
  return pickEntity(dbQueryFavoriteSchema, row, {
    tags: row.tags ?? [],
  });
}

export async function listQueryFavorites() {
  const userId = currentUserId();
  const rows = await db
    .select()
    .from(dbQueryFavorites)
    .where(eq(dbQueryFavorites.userId, userId))
    .orderBy(desc(dbQueryFavorites.updatedAt));
  return rows.map(mapDbQueryFavorite);
}

export async function getQueryFavoriteBeforeAudit(id: number) {
  const userId = currentUserId();
  const row = await requireFirstRow(
    db
      .select()
      .from(dbQueryFavorites)
      .where(and(eq(dbQueryFavorites.id, id), eq(dbQueryFavorites.userId, userId)))
      .limit(1),
    '收藏记录不存在',
  );
  return mapDbQueryFavorite(row);
}

export async function createQueryFavorite(input: { name: string; sql: string; description?: string; tags?: string[] }) {
  const userId = currentUserId();
  const [row] = await db
    .insert(dbQueryFavorites)
    .values({
      userId,
      name: input.name,
      sql: input.sql,
      description: input.description ?? null,
      tags: input.tags ?? [],
    })
    .returning();
  return mapDbQueryFavorite(row);
}

export async function updateQueryFavorite(
  id: number,
  input: Partial<{ name: string; sql: string; description: string; tags: string[] }>,
) {
  const userId = currentUserId();
  await requireFirstRow(
    db
      .select()
      .from(dbQueryFavorites)
      .where(and(eq(dbQueryFavorites.id, id), eq(dbQueryFavorites.userId, userId)))
      .limit(1),
    '收藏记录不存在',
  );

  const [updated] = await db
    .update(dbQueryFavorites)
    .set({
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.sql === undefined ? {} : { sql: input.sql }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.tags === undefined ? {} : { tags: input.tags }),
    })
    .where(and(eq(dbQueryFavorites.id, id), eq(dbQueryFavorites.userId, userId)))
    .returning();
  return mapDbQueryFavorite(updated);
}

export async function deleteQueryFavorite(id: number): Promise<void> {
  const userId = currentUserId();
  await db.delete(dbQueryFavorites).where(and(eq(dbQueryFavorites.id, id), eq(dbQueryFavorites.userId, userId)));
}
