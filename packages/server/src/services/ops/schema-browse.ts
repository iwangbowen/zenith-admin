import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { DB_ADMIN_PROTECTED_TABLES, isDbAdminProtectedSchema, type DbAdminColumn } from '@zenith/shared/ops';
import { db } from '../../db';
import { formatDateTime, formatNullableDateTime } from '../../lib/datetime';

export const QUERY_TIMEOUT = '60s';
export const MAX_ROWS = 5000;
const HIDDEN_SCHEMAS = new Set(['pg_catalog', 'information_schema', 'pg_toast']);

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

export type ColumnInfo = DbAdminColumn;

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
  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- SQL 控制台响应视图模型，不是列表查询入参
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
  r: 'table',
  p: 'table',
  v: 'view',
  m: 'matview',
};

export function assertWritableTableName(schema: string, name: string): void {
  if (isDbAdminProtectedSchema(schema)) {
    throw new HTTPException(403, { message: `禁止写入系统 schema：${schema}` });
  }
  if (DB_ADMIN_PROTECTED_TABLES.has(`${schema}.${name}`)) {
    throw new HTTPException(403, { message: `禁止写入系统表：${schema}.${name}` });
  }
}

export async function listTables(): Promise<TableItem[]> {
  const hidden = Array.from(HIDDEN_SCHEMAS)
    .map((s) => `'${s}'`)
    .join(', ');
  const rows = await db.execute(
    sql.raw(`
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
  `),
  );
  return (
    rows as unknown as Array<{
      schema: string;
      name: string;
      relkind: string;
      row_estimate: string | number;
      size_bytes: string | number;
      size_text: string;
      comment: string | null;
    }>
  ).map((r) => ({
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
  const hidden = Array.from(HIDDEN_SCHEMAS)
    .map((s) => `'${s}'`)
    .join(', ');
  const [summaryRows, topRows] = await Promise.all([
    db.execute(
      sql.raw(`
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
    `),
    ),
    db.execute(
      sql.raw(`
      SELECT n.nspname AS schema, c.relname AS name,
             pg_total_relation_size(c.oid)::bigint AS size_bytes,
             pg_size_pretty(pg_total_relation_size(c.oid)) AS size_text,
             GREATEST(COALESCE(c.reltuples, 0), 0)::bigint AS row_estimate
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','m') AND n.nspname NOT IN (${hidden})
      ORDER BY pg_total_relation_size(c.oid) DESC
      LIMIT 10
    `),
    ),
  ]);

  const s = (summaryRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const startedAtRaw = s.started_at;
  const topTables: OverviewTopTable[] = (
    topRows as unknown as Array<{
      schema: string;
      name: string;
      size_bytes: string | number;
      size_text: string;
      row_estimate: string | number;
    }>
  ).map((r) => ({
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
    startedAt:
      startedAtRaw instanceof Date
        ? formatDateTime(startedAtRaw)
        : formatNullableDateTime(startedAtRaw as string | null),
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
  (
    tableRows as unknown as Array<{
      schema: string;
      table: string;
      column_name: string;
      data_type: string;
      is_primary_key: boolean;
    }>
  ).forEach((r) => {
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
  return (
    rows as unknown as Array<{
      schema: string;
      table: string;
      columns: string[];
      referenced_schema: string;
      referenced_table: string;
      referenced_columns: string[];
    }>
  ).map((r) => ({
    schema: r.schema,
    table: r.table,
    columns: r.columns ?? [],
    referencedSchema: r.referenced_schema,
    referencedTable: r.referenced_table,
    referencedColumns: r.referenced_columns ?? [],
  }));
}

interface TableColumnCatalogRow {
  relkind: string;
  primary_key: string[] | null;
  name: string | null;
  data_type: string;
  is_nullable: boolean;
  default_value: string | null;
  identity: '' | 'a' | 'd';
  generated: boolean;
  comment: string | null;
  max_length: number | null;
  enum_values: string[] | null;
  as_text: boolean;
  large_value: boolean;
  cursor_sortable: boolean;
}

export type TableDataColumn = ColumnInfo & { asText: boolean; largeValue: boolean; cursorSortable: boolean };

/** 表数据、写入计划和结构页共用同一份列目录。 */
export async function getTableRowMetadata(schema: string, name: string) {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  const rows = (await db.execute(sql`
      SELECT c.relkind, pk.columns AS primary_key, a.attname AS name,
             format_type(a.atttypid, a.atttypmod) AS data_type,
             NOT a.attnotnull AS is_nullable,
             pg_get_expr(d.adbin, d.adrelid) AS default_value,
             a.attidentity AS identity,
             a.attgenerated <> '' AS generated,
             col_description(a.attrelid, a.attnum) AS comment,
             CASE WHEN a.atttypmod >= 4 AND a.atttypid IN (1042, 1043)
                  THEN a.atttypmod - 4
                  WHEN a.atttypmod > 0 AND a.atttypid IN (1560, 1562) THEN a.atttypmod
                  ELSE NULL END AS max_length,
             CASE WHEN t.typtype = 'e' THEN ARRAY(
               SELECT e.enumlabel FROM pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder
             ) END AS enum_values,
             COALESCE(NULLIF(t.typbasetype, 0), t.oid) IN (17, 20, 114, 1082, 1083, 1114, 1184, 1266, 1700, 3802)
               OR a.attndims > 0 OR t.typcategory IN ('A', 'C') OR t.typtype = 'd' AS as_text,
             COALESCE(NULLIF(t.typbasetype, 0), t.oid) IN (17, 25, 114, 142, 1042, 1043, 3802)
               OR t.typcategory IN ('A', 'C') AS large_value,
             t.oid IN (16, 20, 21, 23, 26, 1082, 1083, 1114, 1184, 1266, 1700, 2950) OR t.typtype = 'e' AS cursor_sortable
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_type t ON t.oid = a.atttypid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      LEFT JOIN LATERAL (
        SELECT ARRAY(
          SELECT pa.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute pa ON pa.attrelid = c.oid AND pa.attnum = k.attnum
          ORDER BY k.ord
        ) AS columns
        FROM pg_constraint con WHERE con.conrelid = c.oid AND con.contype = 'p'
        LIMIT 1
      ) pk ON true
      WHERE n.nspname = ${schema} AND c.relname = ${name} AND c.relkind IN ('r', 'p', 'v', 'm')
      ORDER BY a.attnum
  `)) as unknown as TableColumnCatalogRow[];
  const kind = RELKIND_TO_KIND[rows[0]?.relkind ?? ''];
  if (!kind) throw new HTTPException(404, { message: '表或视图不存在' });
  const primaryKey = rows[0]?.primary_key ?? [];
  const pkSet = new Set(primaryKey);
  const columns: TableDataColumn[] = rows.flatMap((row) =>
    row.name === null
      ? []
      : [
          {
            name: row.name,
            dataType: row.data_type,
            isNullable: row.is_nullable,
            defaultValue: row.default_value,
            identity: row.identity === 'a' ? 'always' : row.identity === 'd' ? 'by_default' : null,
            generated: row.generated,
            isPrimaryKey: pkSet.has(row.name),
            comment: row.comment,
            maxLength: row.max_length,
            enumValues: row.enum_values,
            asText: row.as_text,
            largeValue: row.large_value,
            cursorSortable: row.cursor_sortable,
          },
        ],
  );
  return { kind, primaryKey, columns };
}

export async function getTableStructure(schema: string, name: string): Promise<TableStructure> {
  const [metadata, indexesRows, fkRows] = await Promise.all([
    getTableRowMetadata(schema, name),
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
  ]);
  const { primaryKey } = metadata;
  const columns = metadata.columns.map(
    ({ asText: _asText, largeValue: _largeValue, cursorSortable: _cursorSortable, ...column }) => column,
  );

  const indexes: IndexInfo[] = (
    indexesRows as unknown as Array<{
      name: string;
      is_unique: boolean;
      is_primary: boolean;
      definition: string;
      columns: string[];
    }>
  ).map((r) => ({
    name: r.name,
    isUnique: r.is_unique,
    isPrimary: r.is_primary,
    definition: r.definition,
    columns: r.columns ?? [],
  }));

  const fkActionMap: Record<string, string> = {
    a: 'NO ACTION',
    r: 'RESTRICT',
    c: 'CASCADE',
    n: 'SET NULL',
    d: 'SET DEFAULT',
  };
  const foreignKeys: ForeignKeyInfo[] = (
    fkRows as unknown as Array<{
      name: string;
      columns: string[];
      referenced_schema: string;
      referenced_table: string;
      referenced_columns: string[];
      on_update: string;
      on_delete: string;
    }>
  ).map((r) => ({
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
