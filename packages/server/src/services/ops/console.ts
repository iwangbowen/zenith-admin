/**
 * 数据库管理（DB Inspector）服务层。
 *
 * 安全策略：
 *  1. 所有用户提交的 SQL 都在 BEGIN; SET LOCAL TRANSACTION READ ONLY; SET LOCAL ROLE zenith_readonly;
 *     ... ROLLBACK; 中执行：只读事务由 PostgreSQL 原生拒绝写操作，最小权限角色拒绝
 *     pg_read_file / COPY TO PROGRAM / lo_export 等服务器端函数（见 lib/db-readonly-role.ts）。
 *  2. 提交前经 assertConsoleReadOnlySql 白名单（语句首关键字）+ 危险函数黑名单校验，
 *     控制台、EXPLAIN、CSV / JSON 导出、原生 WHERE 片段共用同一套闸门。
 *  3. 设置 statement_timeout 防止长查询拖垮数据库。
 *  4. 单次查询最多返回 MAX_ROWS 行，超出会被自动截断。
 *  5. 表数据浏览接口对 schema/table/column 名做白名单校验，避免拼接注入。
 *  6. 路由层通过 guard({ permission: 'system:db-admin:*' }) 双层鉴权。
 */
import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { encodeDbAdminCsvCell } from '@zenith/shared/ops';
import { adminPgClient, db } from '../../db';
import { requireDbScope } from '../../db/scoped-client';
import { applyReadonlyTransactionGuards } from '../../lib/db-readonly-role';
import logger from '../../lib/logger';
import { assertNoDangerousSqlFunctions } from '../../lib/report-sql-safety';
import {
  QUERY_TIMEOUT,
  assertIdent,
  assertWritableTableName,
  getTableStructure,
  quoteIdent,
  type QueryResult,
  type TableStructure,
} from './schema-browse';
import { buildQueryResult, csvEscape, recordHistory, runReadOnly, serializeCell } from './history';
import {
  consoleCsvColumnType,
  consoleQueryParsers,
  createConsoleJsonRowSerializer,
  readConsoleColumns,
} from './console-values';

/** 运行中查询的 backend pid 注册表：queryId -> pid，用于取消 */
const runningQueries = new Map<string, number>();

/** 判断是否为可分页的单条 SELECT/WITH 查询（无内部分号、无尾分号） */
function isPaginatableSelect(trimmed: string): boolean {
  if (/;/.test(trimmed)) return false;
  return /^(select|with)\b/i.test(trimmed);
}

const CONSOLE_READONLY_MESSAGE =
  'SQL 控制台为只读模式，仅允许 SELECT / WITH / EXPLAIN / SHOW 等查询语句；如需修改数据，请在表浏览中编辑';

/**
 * 控制台只读闸门：先拦截危险函数（含引号 / Unicode 转义绕过），再要求每条语句都以查询关键字开头。
 * 字符串字面量与注释已被 assertNoDangerousSqlFunctions 屏蔽为空白，分号拆分不会被其中内容干扰。
 */
export function assertConsoleReadOnlySql(text: string): void {
  const masked = assertNoDangerousSqlFunctions(text, '控制台 SQL ');
  for (const statement of masked.split(';')) {
    const effective = statement.trim();
    if (!effective) continue;
    if (!/^(select|with|explain|show|table|values)\b/i.test(effective)) {
      throw new HTTPException(400, { message: CONSOLE_READONLY_MESSAGE });
    }
  }
}

/** 提取更贴近 PostgreSQL 原始报错的信息（drizzle 外层是 "Failed query: ..."，真实原因在 cause 链上） */
function extractQueryErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.cause instanceof Error && err.cause.message) return err.cause.message;
    return err.message;
  }
  return String(err);
}

/** 自定义类型（枚举/域等）oid → typname 的进程级缓存；内置常见类型见 PG_TYPE_NAMES */
const resolvedTypeNameCache = new Map<number, string>();

/** 把结果列中的 oid:N 占位解析为 pg_type 里的真实类型名（如自定义枚举名） */
async function resolveOidTypeNames(columns: QueryResult['columns']): Promise<void> {
  const pattern = /^oid:(\d+)$/;
  const oids = [
    ...new Set(
      columns
        .map((c) => pattern.exec(c.dataType)?.[1])
        .filter((v): v is string => !!v)
        .map(Number),
    ),
  ];
  const missing = oids.filter((oid) => !resolvedTypeNameCache.has(oid));
  if (missing.length > 0) {
    try {
      // oid 均来自 ^oid:(\d+)$ 提取的安全整数，可直接内联，避免数组参数的类型推断问题
      const rows = (await db.execute(
        sql.raw(`SELECT oid::int AS oid, typname FROM pg_type WHERE oid IN (${missing.join(',')})`),
      )) as unknown as Array<{ oid: number; typname: string }>;
      for (const row of rows) resolvedTypeNameCache.set(Number(row.oid), row.typname);
    } catch (err) {
      logger.warn('解析 pg_type 类型名失败', { err: err instanceof Error ? err.message : err });
      return; // 解析失败保持 oid:N 展示，不影响查询结果
    }
  }
  for (const column of columns) {
    const match = pattern.exec(column.dataType);
    if (!match) continue;
    const name = resolvedTypeNameCache.get(Number(match[1]));
    if (name) column.dataType = name;
  }
}

export interface QueryOptions {
  queryId?: string;
  page?: number;
  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- SQL 控制台请求体选项，非契约 query 入参
  pageSize?: number;
}

export async function executeReadonlyQuery(sqlText: string, options: QueryOptions = {}): Promise<QueryResult> {
  const trimmed = sqlText.trim().replace(/;\s*$/, '');
  if (!trimmed) {
    throw new HTTPException(400, { message: 'SQL 不能为空' });
  }
  assertConsoleReadOnlySql(trimmed);

  const { queryId, page, pageSize } = options;
  const wantPagination = page != null && pageSize != null && pageSize > 0 && isPaginatableSelect(trimmed);
  const scope = requireDbScope('db-admin:console');

  const start = Date.now();
  let success = false;
  let errorMessage: string | null = null;
  let result: QueryResult = {
    columns: [],
    rows: [],
    rowCount: 0,
    durationMs: 0,
    truncated: false,
    paginated: false,
    total: null,
    page: null,
    pageSize: null,
  };

  try {
    result = await adminPgClient.begin(async (tx) => {
      await applyReadonlyTransactionGuards((s) => tx.unsafe(s), {
        timeout: QUERY_TIMEOUT,
        idleTimeout: true,
        scope,
      });
      // 记录当前事务连接的 backend pid，用于取消
      if (queryId) {
        const pidRows = await tx.unsafe('SELECT pg_backend_pid() AS pid');
        const pid = Number((pidRows as unknown as Array<{ pid: number }>)[0]?.pid);
        if (pid) runningQueries.set(queryId, pid);
      }

      if (wantPagination) {
        const offset = (page! - 1) * pageSize!;
        const [listRows, countRows] = await Promise.all([
          tx
            .unsafe(`SELECT * FROM (${trimmed}) AS _sub LIMIT ${pageSize} OFFSET ${offset}`)
            .parsers(consoleQueryParsers),
          tx.unsafe(`SELECT count(*)::bigint AS c FROM (${trimmed}) AS _sub`),
        ]);
        const total = Number((countRows as unknown as Array<{ c: string | number }>)[0]?.c ?? 0);
        const built = buildQueryResult(listRows);
        return {
          ...built,
          rowCount: built.rows.length,
          truncated: false,
          paginated: true,
          total,
          page: page!,
          pageSize: pageSize!,
        };
      }

      const rows = await tx.unsafe(trimmed).parsers(consoleQueryParsers);
      return buildQueryResult(rows);
    });
    await resolveOidTypeNames(result.columns);
    success = true;
    return result;
  } catch (err) {
    const pgMessage = extractQueryErrorMessage(err);
    errorMessage = pgMessage;
    if (/canceling statement due to user request/i.test(pgMessage)) {
      throw new HTTPException(400, { message: '查询已取消' });
    }
    // 兜底：绕过前置白名单的写操作（如 WITH ... DELETE）会被只读事务拒绝，统一给出原因
    if (/read-only transaction/i.test(pgMessage)) {
      errorMessage = CONSOLE_READONLY_MESSAGE;
      throw new HTTPException(400, { message: CONSOLE_READONLY_MESSAGE });
    }
    throw new HTTPException(400, { message: `SQL 执行失败：${pgMessage}` });
  } finally {
    if (queryId) runningQueries.delete(queryId);
    const durationMs = Date.now() - start;
    result.durationMs = durationMs;
    await recordHistory({ sqlText: trimmed, durationMs, rowCount: result.rowCount, success, errorMessage });
  }
}

/** 取消正在执行的查询（按客户端提交的 queryId 定位 backend pid） */
export async function cancelQuery(queryId: string): Promise<boolean> {
  const pid = runningQueries.get(queryId);
  if (!pid) return false;
  const rows = (await adminPgClient.unsafe('SELECT pg_cancel_backend($1) AS ok', [pid])) as Array<{ ok: boolean }>;
  return Boolean(rows[0]?.ok);
}

// ─── 5. EXPLAIN ────────────────────────────────────────────────────────────────
export async function explainQuery(
  sqlText: string,
  analyze = false,
): Promise<{ plan: unknown; durationMs: number; analyzed: boolean }> {
  const trimmed = sqlText.trim().replace(/;\s*$/, '');
  if (!trimmed) throw new HTTPException(400, { message: 'SQL 不能为空' });
  assertConsoleReadOnlySql(trimmed);

  // EXPLAIN ANALYZE 会真正执行查询；只读事务 + 只读角色会拒绝任何写操作与危险函数，SELECT 安全
  const options = analyze ? 'ANALYZE, BUFFERS, FORMAT JSON' : 'FORMAT JSON';

  const start = Date.now();
  try {
    const plan = await runReadOnly(async (tx) => {
      const rows = await tx.execute(sql.raw(`EXPLAIN (${options}) ${trimmed}`));
      const first = (rows as unknown as Array<Record<string, unknown>>)[0];
      // PostgreSQL 返回的字段名是 'QUERY PLAN'，是个数组
      const planValue = first?.['QUERY PLAN'] ?? first?.['query plan'] ?? first;
      return Array.isArray(planValue) ? planValue[0] : planValue;
    });
    return { plan, durationMs: Date.now() - start, analyzed: analyze };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HTTPException(400, { message: `EXPLAIN 失败：${msg}` });
  }
}

// ─── 6. 导出 CSV ────────────────────────────────────────────────────────────────
export async function exportQueryCsv(sqlText: string): Promise<ReadableStream<Uint8Array>> {
  const trimmed = sqlText.trim().replace(/;\s*$/, '');
  if (!trimmed) throw new HTTPException(400, { message: 'SQL 不能为空' });
  assertConsoleReadOnlySql(trimmed);
  const scope = requireDbScope('db-admin:query-export');

  const encoder = new TextEncoder();
  const BATCH_SIZE = 1000;

  // 用底层 postgres-js client：begin() 内开启只读事务 + cursor() 分批读取，
  // 避免一次性把全部结果集载入内存，导出 100w 行也只需 ~ batch 大小的临时空间。
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let headersWritten = false;
      let headerKeys: string[] = [];
      const numericTypes = new Map<string, 'numeric' | undefined>();
      try {
        await adminPgClient.begin(async (tx) => {
          await applyReadonlyTransactionGuards((s) => tx.unsafe(s), {
            timeout: QUERY_TIMEOUT,
            idleTimeout: true,
            scope,
          });
          const cursor = tx.unsafe(trimmed).parsers(consoleQueryParsers).cursor(BATCH_SIZE);
          for await (const rows of cursor) {
            if (!Array.isArray(rows) || rows.length === 0) continue;
            if (!headersWritten) {
              headerKeys = Object.keys(rows[0] as Record<string, unknown>);
              for (const { name, oid } of readConsoleColumns(rows)) numericTypes.set(name, consoleCsvColumnType(oid));
              controller.enqueue(encoder.encode('\uFEFF' + headerKeys.map(csvEscape).join(',') + '\n'));
              headersWritten = true;
            }
            const chunk: string[] = [];
            for (const row of rows as Array<Record<string, unknown>>) {
              chunk.push(
                headerKeys
                  .map((h) => encodeDbAdminCsvCell(serializeCell(row[h]), numericTypes.get(h), 'excel'))
                  .join(','),
              );
            }
            controller.enqueue(encoder.encode(chunk.join('\n') + '\n'));
          }
          if (!headersWritten) {
            controller.enqueue(encoder.encode('\uFEFF'));
          }
        });
        controller.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.error(new HTTPException(400, { message: `导出失败：${msg}` }));
      }
    },
  });
}

// ─── 6a. 导出查询结果 JSON ───────────────────────────────────────────────────────
/** 将查询结果以流式 JSON 数组导出，分批游标读取避免内存峰值 */
export async function exportQueryJson(sqlText: string): Promise<ReadableStream<Uint8Array>> {
  const trimmed = sqlText.trim().replace(/;\s*$/, '');
  if (!trimmed) throw new HTTPException(400, { message: 'SQL 不能为空' });
  assertConsoleReadOnlySql(trimmed);
  const scope = requireDbScope('db-admin:query-export');

  const encoder = new TextEncoder();
  const BATCH_SIZE = 1000;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let first = true;
      let serializeRowJson: ((row: Record<string, unknown>) => string) | null = null;
      try {
        controller.enqueue(encoder.encode('['));
        await adminPgClient.begin(async (tx) => {
          await applyReadonlyTransactionGuards((s) => tx.unsafe(s), {
            timeout: QUERY_TIMEOUT,
            idleTimeout: true,
            scope,
          });
          const cursor = tx.unsafe(trimmed).parsers(consoleQueryParsers).cursor(BATCH_SIZE);
          for await (const rows of cursor) {
            if (!Array.isArray(rows) || rows.length === 0) continue;
            serializeRowJson ??= createConsoleJsonRowSerializer(readConsoleColumns(rows));
            const chunk: string[] = [];
            for (const row of rows as Array<Record<string, unknown>>) {
              chunk.push(serializeRowJson(row));
            }
            controller.enqueue(encoder.encode((first ? '' : ',') + chunk.join(',')));
            first = false;
          }
        });
        controller.enqueue(encoder.encode(']'));
        controller.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.error(new HTTPException(400, { message: `导出失败：${msg}` }));
      }
    },
  });
}

// ─── 6c. 导出表 SQL (DDL / INSERT / 完整) ────────────────────────────────────────

/** 将值转换为 PostgreSQL SQL 字面量，用于生成 INSERT 语句 */
function toSqlLiteral(value: unknown, dataType: string): string {
  if (value === null || value === undefined) return 'NULL';

  const dt = dataType.toLowerCase();

  // 数值型：直接输出，不加引号
  if (
    typeof value === 'number' ||
    dt === 'integer' ||
    dt === 'int' ||
    dt === 'int2' ||
    dt === 'int4' ||
    dt === 'int8' ||
    dt === 'bigint' ||
    dt === 'smallint' ||
    dt === 'serial' ||
    dt === 'bigserial' ||
    dt === 'real' ||
    dt === 'double precision' ||
    dt === 'float4' ||
    dt === 'float8' ||
    dt.startsWith('numeric') ||
    dt.startsWith('decimal')
  ) {
    return typeof value === 'number' ? String(value) : JSON.stringify(value);
  }

  if (typeof value === 'boolean' || dt === 'boolean' || dt === 'bool') {
    return value ? 'TRUE' : 'FALSE';
  }

  // 字符串型：转义单引号
  const str = typeof value === 'object' ? JSON.stringify(value) : `${value as string | number | boolean}`;
  const escaped = str.replaceAll("'", "''");

  // jsonb / json：加类型转换
  if (dt === 'jsonb' || dt === 'json') {
    return `'${escaped}'::${dt}`;
  }

  return `'${escaped}'`;
}

/** 生成 CREATE TABLE DDL（含索引和外键） */
function buildTableDdl(schema: string, name: string, structure: TableStructure): string {
  const fullName = `${quoteIdent(schema)}.${quoteIdent(name)}`;
  const parts: string[] = [`-- DDL: ${schema}.${name}`];

  const colDefs: string[] = structure.columns.map((col) => {
    let line = `  ${quoteIdent(col.name)} ${col.dataType}`;
    if (!col.isNullable) line += ' NOT NULL';
    if (col.defaultValue !== null) line += ` DEFAULT ${col.defaultValue}`;
    if (col.comment) line += ` -- ${col.comment.replaceAll('\n', ' ')}`;
    return line;
  });

  if (structure.primaryKey.length > 0) {
    colDefs.push(`  PRIMARY KEY (${structure.primaryKey.map(quoteIdent).join(', ')})`);
  }

  const tableDef = [`CREATE TABLE IF NOT EXISTS ${fullName} (`, colDefs.join(',\n'), ');'].join('\n');
  parts.push(tableDef);

  // 非主键索引
  for (const idx of structure.indexes) {
    if (!idx.isPrimary) {
      parts.push(`${idx.definition};`);
    }
  }

  for (const fk of structure.foreignKeys) {
    const cols = fk.columns.map(quoteIdent).join(', ');
    const refCols = fk.referencedColumns.map(quoteIdent).join(', ');
    const refTable = `${quoteIdent(fk.referencedSchema)}.${quoteIdent(fk.referencedTable)}`;
    parts.push(
      `ALTER TABLE ${fullName} ADD CONSTRAINT ${quoteIdent(fk.name)} ` +
        `FOREIGN KEY (${cols}) REFERENCES ${refTable} (${refCols}) ` +
        `ON UPDATE ${fk.onUpdate} ON DELETE ${fk.onDelete};`,
    );
  }

  return parts.join('\n\n');
}

export type SqlExportMode = 'ddl' | 'data' | 'full';

/**
 * 以流式方式导出表的 SQL 文件。
 * - mode=ddl  : CREATE TABLE + 索引 + 外键
 * - mode=data : INSERT INTO 语句
 * - mode=full : DDL + 数据
 */
export async function exportTableSql(
  schema: string,
  name: string,
  mode: SqlExportMode,
): Promise<ReadableStream<Uint8Array>> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');

  const structure = await getTableStructure(schema, name);
  const colNames = structure.columns.map((c) => c.name);
  const colTypes = new Map(structure.columns.map((c) => [c.name, c.dataType]));
  const fullName = `${quoteIdent(schema)}.${quoteIdent(name)}`;
  const scope = requireDbScope('db-admin:table-export');
  const encoder = new TextEncoder();
  const BATCH_SIZE = 500;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (s: string) => controller.enqueue(encoder.encode(s));

      try {
        emit(`-- SQL export: ${schema}.${name}\n`);
        emit(`-- Generated: ${new Date().toISOString()}\n\n`);

        // ── DDL 部分 ────────────────────────────────────────────────────────
        if (mode === 'ddl' || mode === 'full') {
          emit(buildTableDdl(schema, name, structure));
          emit('\n');
        }

        // ── INSERT 数据部分 ──────────────────────────────────────────────────
        if (mode === 'data' || mode === 'full') {
          if (mode === 'full') emit('\n');

          await adminPgClient.begin(async (tx) => {
            await applyReadonlyTransactionGuards((s) => tx.unsafe(s), { timeout: QUERY_TIMEOUT, scope });
            const cursor = tx.unsafe(`SELECT * FROM ${fullName}`).cursor(BATCH_SIZE);
            const colHeader = colNames.map(quoteIdent).join(', ');

            for await (const rows of cursor) {
              if (!Array.isArray(rows) || rows.length === 0) continue;
              for (const row of rows as Array<Record<string, unknown>>) {
                const vals = colNames.map((c) => toSqlLiteral(row[c], colTypes.get(c) ?? 'text')).join(', ');
                emit(`INSERT INTO ${fullName} (${colHeader}) VALUES (${vals});\n`);
              }
            }
          });
        }

        controller.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.error(new HTTPException(400, { message: `导出 SQL 失败：${msg}` }));
      }
    },
  });
}

// ─── 6d. 截断表 ──────────────────────────────────────────────────────────────────
/** TRUNCATE TABLE — 清空整张表数据，不可恢复 */
export async function truncateTable(schema: string, name: string): Promise<void> {
  assertIdent(schema, 'schema');
  assertIdent(name, 'table');
  assertWritableTableName(schema, name);
  await adminPgClient.unsafe(`TRUNCATE TABLE ${quoteIdent(schema)}.${quoteIdent(name)}`);
}
