import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { formatDateTime, formatNullableDateTime } from '../../lib/datetime';

export const QUERY_TIMEOUT = '60s';
export const MAX_ROWS = 5000;
const HIDDEN_SCHEMAS = new Set([
  'pg_catalog',
  'information_schema',
  'pg_toast',
]);

// ─── 类型 ──────────────────────────────────────────────────────────────────────
export interface TableItem {
  schema: string;
  name: string;
  kind: 'table' | 'view' | 'matview';
  rowEstimate: number;
  sizeBytes: number;
  sizeText: string;
  comment: string | null;
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  isNullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  comment: string | null;
  maxLength: number | null;
  /** PG 枚举列的取值列表（非枚举列为 null），供前端渲染枚举下拉编辑器 */
  enumValues: string[] | null;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  isUnique: boolean;
  isPrimary: boolean;
  definition: string;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate: string;
  onDelete: string;
}

export interface TableStructure {
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  primaryKey: string[];
}

export interface QueryResult {
  columns: Array<{ name: string; dataType: string }>;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  durationMs: number;
  truncated: boolean;
  /** 是否服务端分页（单条 SELECT/WITH 自动启用）；false 时为整段执行 + 5000 行硬截断 */
  paginated: boolean;
  /** 分页时的总行数；非分页为 null */
  total: number | null;
  page: number | null;
  // eslint-disable-next-line no-restricted-syntax -- SQL 控制台响应视图模型，不是列表查询入参
  pageSize: number | null;
}

// ─── 工具：标识符白名单校验 ────────────────────────────────────────────────────
const IDENT_PATTERN = /^[A-Za-z_]\w*$/;

export function assertIdent(value: string, label: string): void {
  if (!IDENT_PATTERN.test(value)) {
    throw new HTTPException(400, { message: `非法的${label}：${value}` });
  }
}

export function quoteIdent(value: string): string {
  return '"' + value.replaceAll('"', '""') + '"';
}

// ─── 1. 表列表 ──────────────────────────────────────────────────────────────────
const RELKIND_TO_KIND: Record<string, TableItem['kind']> = {
  r: 'table', p: 'table', v: 'view', m: 'matview',
};

export async function listTables(): Promise<TableItem[]> {
  const hidden = Array.from(HIDDEN_SCHEMAS).map((s) => `'${s}'`).join(', ');
  const rows = await db.execute(sql.raw(`
    SELECT n.nspname AS schema,
           c.relname AS name,
           c.relkind AS relkind,
           GREATEST(COALESCE(c.reltuples, 0), 0)::bigint AS row_estimate,
           pg_total_relation_size(c.oid)::bigint AS size_bytes,
           pg_size_pretty(pg_total_relation_size(c.oid)) AS size_text,
           obj_description(c.oid, 'pg_class') AS comment
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm')
      AND n.nspname NOT IN (${hidden})
      AND n.nspname NOT LIKE 'pg_temp_%'
      AND n.nspname NOT LIKE 'pg_toast_temp_%'
    ORDER BY n.nspname, c.relname
  `));
  return (rows as unknown as Array<{
    schema: string; name: string; relkind: string; row_estimate: string | number;
    size_bytes: string | number; size_text: string; comment: string | null;
  }>).map((r) => ({
    schema: r.schema,
    name: r.name,
    kind: RELKIND_TO_KIND[r.relkind] ?? 'table',
    rowEstimate: Number(r.row_estimate),
    sizeBytes: Number(r.size_bytes),
    sizeText: r.size_text,
    comment: r.comment,
  }));
}

// ─── 1b. 数据库总览 ──────────────────────────────────────────────────────────────
export interface OverviewTopTable {
  schema: string;
  name: string;
  sizeBytes: number;
  sizeText: string;
  rowEstimate: number;
}

export interface DbOverview {
  version: string;
  databaseName: string;
  databaseSize: number;
  databaseSizeText: string;
  schemaCount: number;
  tableCount: number;
  viewCount: number;
  indexCount: number;
  totalRowEstimate: number;
  activeConnections: number;
  maxConnections: number;
  startedAt: string | null;
  uptimeSeconds: number;
  topTables: OverviewTopTable[];
}

/** 数据库总览：版本、容量、对象计数、连接数、Top 表 */
export async function getOverview(): Promise<DbOverview> {
  const hidden = Array.from(HIDDEN_SCHEMAS).map((s) => `'${s}'`).join(', ');
  const [summaryRows, topRows] = await Promise.all([
    db.execute(sql.raw(`
      SELECT
        current_setting('server_version') AS version,
        current_database() AS database_name,
        pg_database_size(current_database())::bigint AS database_size,
        pg_size_pretty(pg_database_size(current_database())) AS database_size_text,
        current_setting('max_connections')::int AS max_connections,
        (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::int AS active_connections,
        EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::bigint AS uptime_seconds,
        pg_postmaster_start_time() AS started_at,
        (SELECT count(*) FROM pg_namespace n
           WHERE n.nspname NOT IN (${hidden})
             AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%')::int AS schema_count,
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r','p') AND n.nspname NOT IN (${hidden}))::int AS table_count,
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('v','m') AND n.nspname NOT IN (${hidden}))::int AS view_count,
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind = 'i' AND n.nspname NOT IN (${hidden}))::int AS index_count,
        (SELECT COALESCE(sum(GREATEST(c.reltuples, 0)), 0) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r','p') AND n.nspname NOT IN (${hidden}))::bigint AS total_row_estimate
    `)),
    db.execute(sql.raw(`
      SELECT n.nspname AS schema, c.relname AS name,
             pg_total_relation_size(c.oid)::bigint AS size_bytes,
             pg_size_pretty(pg_total_relation_size(c.oid)) AS size_text,
             GREATEST(COALESCE(c.reltuples, 0), 0)::bigint AS row_estimate
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','m') AND n.nspname NOT IN (${hidden})
      ORDER BY pg_total_relation_size(c.oid) DESC
      LIMIT 10
    `)),
  ]);

  const s = (summaryRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const startedAtRaw = s.started_at;
  const topTables: OverviewTopTable[] = (topRows as unknown as Array<{
    schema: string; name: string; size_bytes: string | number; size_text: string; row_estimate: string | number;
  }>).map((r) => ({
    schema: r.schema,
    name: r.name,
    sizeBytes: Number(r.size_bytes),
    sizeText: r.size_text,
    rowEstimate: Number(r.row_estimate),
  }));

  return {
    version: String(s.version ?? ''),
    databaseName: String(s.database_name ?? ''),
    databaseSize: Number(s.database_size ?? 0),
    databaseSizeText: String(s.database_size_text ?? ''),
    schemaCount: Number(s.schema_count ?? 0),
    tableCount: Number(s.table_count ?? 0),
    viewCount: Number(s.view_count ?? 0),
    indexCount: Number(s.index_count ?? 0),
    totalRowEstimate: Number(s.total_row_estimate ?? 0),
    activeConnections: Number(s.active_connections ?? 0),
    maxConnections: Number(s.max_connections ?? 0),
    startedAt: startedAtRaw instanceof Date ? formatDateTime(startedAtRaw) : formatNullableDateTime(startedAtRaw as string | null),
    uptimeSeconds: Number(s.uptime_seconds ?? 0),
    topTables,
  };
}
export interface ErDiagramFk {
  schema: string;
  table: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
}

export interface ErDiagramColumn {
  name: string;
  dataType: string;
  isPrimaryKey: boolean;
}

export interface ErDiagramTable {
  schema: string;
  name: string;
  columns: ErDiagramColumn[];
}

export interface ErDiagramSchema {
  tables: ErDiagramTable[];
  foreignKeys: ErDiagramFk[];
}

/** 一次性读取数据库内所有用户表 + 列 + 主键标记，用于 ER 图渲染 */
export async function getErSchema(): Promise<ErDiagramSchema> {
  const [tableRows, foreignKeys] = await Promise.all([
    db.execute(sql`
      SELECT ns.nspname AS schema,
             cls.relname AS "table",
             a.attname AS column_name,
             format_type(a.atttypid, a.atttypmod) AS data_type,
             COALESCE(pk.is_pk, FALSE) AS is_primary_key,
             a.attnum AS attnum
      FROM pg_class cls
      JOIN pg_namespace ns ON ns.oid = cls.relnamespace
      JOIN pg_attribute a ON a.attrelid = cls.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN LATERAL (
        SELECT TRUE AS is_pk
        FROM pg_index i
        WHERE i.indrelid = cls.oid
          AND i.indisprimary
          AND a.attnum = ANY (i.indkey)
        LIMIT 1
      ) pk ON TRUE
      WHERE cls.relkind IN ('r', 'p')
        AND ns.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      ORDER BY ns.nspname, cls.relname, a.attnum
    `),
    listAllForeignKeys(),
  ]);

  const tablesMap = new Map<string, ErDiagramTable>();
  (tableRows as unknown as Array<{
    schema: string; table: string; column_name: string; data_type: string; is_primary_key: boolean;
  }>).forEach((r) => {
    const key = `${r.schema}.${r.table}`;
    let t = tablesMap.get(key);
    if (!t) {
      t = { schema: r.schema, name: r.table, columns: [] };
      tablesMap.set(key, t);
    }
    t.columns.push({
      name: r.column_name,
      dataType: r.data_type,
      isPrimaryKey: r.is_primary_key,
    });
  });

  return {
    tables: Array.from(tablesMap.values()),
    foreignKeys,
  };
}

/** 一次性读取数据库内所有外键关系，用于 ER 图渲染 */
export async function listAllForeignKeys(): Promise<ErDiagramFk[]> {
  const rows = await db.execute(sql`
    SELECT ns.nspname AS schema,
           cls.relname AS "table",
           ARRAY(
             SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
             ORDER BY k.ord
           ) AS columns,
           ref_ns.nspname AS referenced_schema,
           ref_cls.relname AS referenced_table,
           ARRAY(
             SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
             ORDER BY k.ord
           ) AS referenced_columns
    FROM pg_constraint con
    JOIN pg_class cls ON cls.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = cls.relnamespace
    JOIN pg_class ref_cls ON ref_cls.oid = con.confrelid
    JOIN pg_namespace ref_ns ON ref_ns.oid = ref_cls.relnamespace
    WHERE con.contype = 'f'
      AND ns.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    ORDER BY ns.nspname, cls.relname, con.conname
  `);
  return (rows as unknown as Array<{
    schema: string; table: string; columns: string[];
    referenced_schema: string; referenced_table: string; referenced_columns: string[];
  }>).map((r) => ({
    schema: r.schema,
    table: r.table,
    columns: r.columns ?? [],
    referencedSchema: r.referenced_schema,
    referencedTable: r.referenced_table,
    referencedColumns: r.referenced_columns ?? [],
  }));
}

export async function getTableStructure(schema: string, name: string): Promise<TableStructure> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');

  const [columnsRows, indexesRows, fkRows, pkRows, enumRows] = await Promise.all([
    db.execute(sql`
      SELECT a.attname AS name,
             format_type(a.atttypid, a.atttypmod) AS data_type,
             NOT a.attnotnull AS is_nullable,
             pg_get_expr(d.adbin, d.adrelid) AS default_value,
             col_description(a.attrelid, a.attnum) AS comment,
             CASE WHEN a.atttypmod > 0 AND format_type(a.atttypid, NULL) IN ('character varying', 'character', 'bit varying', 'bit')
                  THEN a.atttypmod - 4
                  ELSE NULL END AS max_length,
             a.attnum
      FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = (${`${schema}.${name}`}::regclass)
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum
    `),
    db.execute(sql`
      SELECT i.relname AS name,
             ix.indisunique AS is_unique,
             ix.indisprimary AS is_primary,
             pg_get_indexdef(ix.indexrelid) AS definition,
             ARRAY(
               SELECT a.attname
               FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
               ORDER BY k.ord
             ) AS columns
      FROM pg_index ix
      JOIN pg_class i ON i.oid = ix.indexrelid
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = ${schema} AND t.relname = ${name}
      ORDER BY ix.indisprimary DESC, i.relname
    `),
    db.execute(sql`
      SELECT con.conname AS name,
             ARRAY(
               SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
               ORDER BY k.ord
             ) AS columns,
             ref_ns.nspname AS referenced_schema,
             ref_cls.relname AS referenced_table,
             ARRAY(
               SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
               ORDER BY k.ord
             ) AS referenced_columns,
             con.confupdtype AS on_update,
             con.confdeltype AS on_delete
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = cls.relnamespace
      JOIN pg_class ref_cls ON ref_cls.oid = con.confrelid
      JOIN pg_namespace ref_ns ON ref_ns.oid = ref_cls.relnamespace
      WHERE con.contype = 'f' AND ns.nspname = ${schema} AND cls.relname = ${name}
      ORDER BY con.conname
    `),
    db.execute(sql`
      SELECT ARRAY(
        SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
        ORDER BY k.ord
      ) AS columns
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = cls.relnamespace
      WHERE con.contype = 'p' AND ns.nspname = ${schema} AND cls.relname = ${name}
      LIMIT 1
    `),
    db.execute(sql`
      SELECT a.attname AS name,
             ARRAY(
               SELECT e.enumlabel FROM pg_enum e
               WHERE e.enumtypid = t.oid
               ORDER BY e.enumsortorder
             ) AS enum_values
      FROM pg_attribute a
      JOIN pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid = (${`${schema}.${name}`}::regclass)
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND t.typtype = 'e'
    `),
  ]);

  const pkArr = (pkRows as unknown as Array<{ columns: string[] }>)[0];
  const primaryKey = pkArr?.columns ?? [];
  const pkSet = new Set(primaryKey);
  const enumByColumn = new Map(
    (enumRows as unknown as Array<{ name: string; enum_values: string[] }>).map(
      (r) => [r.name, r.enum_values ?? []],
    ),
  );

  const columns: ColumnInfo[] = (columnsRows as unknown as Array<{
    name: string; data_type: string; is_nullable: boolean;
    default_value: string | null; comment: string | null; max_length: number | string | null;
  }>).map((r) => ({
    name: r.name,
    dataType: r.data_type,
    isNullable: r.is_nullable,
    defaultValue: r.default_value,
    isPrimaryKey: pkSet.has(r.name),
    comment: r.comment,
    maxLength: r.max_length == null ? null : Number(r.max_length),
    enumValues: enumByColumn.get(r.name) ?? null,
  }));

  const indexes: IndexInfo[] = (indexesRows as unknown as Array<{
    name: string; is_unique: boolean; is_primary: boolean; definition: string; columns: string[];
  }>).map((r) => ({
    name: r.name,
    isUnique: r.is_unique,
    isPrimary: r.is_primary,
    definition: r.definition,
    columns: r.columns ?? [],
  }));

  const fkActionMap: Record<string, string> = {
    a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT',
  };
  const foreignKeys: ForeignKeyInfo[] = (fkRows as unknown as Array<{
    name: string; columns: string[]; referenced_schema: string; referenced_table: string;
    referenced_columns: string[]; on_update: string; on_delete: string;
  }>).map((r) => ({
    name: r.name,
    columns: r.columns ?? [],
    referencedSchema: r.referenced_schema,
    referencedTable: r.referenced_table,
    referencedColumns: r.referenced_columns ?? [],
    onUpdate: fkActionMap[r.on_update] ?? r.on_update,
    onDelete: fkActionMap[r.on_delete] ?? r.on_delete,
  }));

  return { columns, indexes, foreignKeys, primaryKey };
}
