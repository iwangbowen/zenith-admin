/**
 * 数据库管理（db-admin）表数据导入：只读预检 + 任务中心异步写入。
 *
 * 预检使用 PostgreSQL 目录中的真实列类型（以只读事务做类型转换）、生成 / 缺省 / 必填列规则
 * 以及唯一索引组成的业务键，按源行号返回逐列 / 逐行错误；全程零写入。
 *
 * 正式导入交给任务中心：
 * - duplicateMode = 'error'：整批一个事务，任一校验 / 唯一键 / 数据库约束错误都回滚整批，
 *   属于数据错误的失败不消耗无意义的重试；连接、超时等基础设施异常允许任务中心自动重试（整批重做安全）。
 * - duplicateMode = 'skip'：按块提交，重复业务键跳过、其他行级错误记失败，每一块的业务写入、
 *   成功明细与断点在同一事务内提交；自动重试 / 断点恢复从上次提交的块继续。
 */
import { and, eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  DB_ADMIN_IMPORT_MAX_PREVIEW_ERRORS,
  DB_ADMIN_IMPORT_MAX_ROWS,
  DB_ADMIN_IMPORT_TASK_TYPE,
  dbAdminImportTaskSchema,
  type DbAdminImportError,
  type DbAdminImportPreviewResult,
  type DbAdminImportTaskInput,
  type DbAdminImportTaskResult,
  type DbAdminRow,
} from '@zenith/shared/ops';
import { withDbExecutor } from '../../db';
import { asyncTasks } from '../../db/schema';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { applyAppTimeZoneSession } from '../../lib/db-readonly-role';
import { currentUser } from '../../lib/context';
import { decryptField, encryptField } from '../../lib/encryption';
import { getUserPermissions, isSuperAdmin } from '../../lib/permissions';
import { getPgErrorCode, PG_ERROR_CODES } from '../../lib/db-errors';
import {
  registerTaskHandler,
  submitAsyncTask,
  TaskNonRetryableError,
  type TaskItemReport,
  type TaskRunContext,
} from '../../lib/task-center';
import { runReadOnly } from './history';
import {
  bindValue,
  flushImportRows,
  getWritableTableMetadata,
  insertStatement,
  setWriteLimits,
  tableIdentifier,
  validateImportRow,
  type ColumnValue,
} from './table-write';
import type { TableDataColumn } from './schema-browse';

type TableMetadata = Awaited<ReturnType<typeof getWritableTableMetadata>>;

interface PreviewRowState {
  rowNumber: number;
  values: ColumnValue[];
  /** 列名 → 原始 / 归一化后的文本；未提供的列不存在；空值保留 null */
  normalized: Map<string, string | null>;
  errors: DbAdminImportError[];
}

interface UniqueKey {
  name: string;
  columns: string[];
  primary: boolean;
}

const PREVIEW_ROW_CHUNK = 100;
const PREVIEW_PARAM_LIMIT = 60_000;
const SKIP_IMPORT_CHUNK = 100;

/** 从 PostgreSQL / Drizzle 包装错误中取最内层错误消息，供行级错误与任务失败文案使用。 */
function pgErrorMessage(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    const cause = (current as { cause?: unknown } | null | undefined)?.cause;
    if (!cause || cause === current) break;
    current = cause;
  }
  if (current instanceof Error) return current.message;
  if (error instanceof Error) return error.message;
  return 'PostgreSQL 拒绝了写入';
}

function rowErrorMessage(error: unknown): string {
  if (error instanceof HTTPException) return error.message;
  return pgErrorMessage(error);
}

/** 连接、锁等待 / 超时、死锁 / 序列化失败等基础设施或并发异常：交给任务中心重试。 */
function isInfrastructureCode(code: string | undefined): boolean {
  return Boolean(code && (/^(?:08|40|53|57)/.test(code) || code === '55P03'));
}

/** 单行写入的预期拒绝：类型转换 / 完整性约束（含唯一约束），或显式 400/409。 */
function isRowRejection(error: unknown): boolean {
  if (error instanceof HTTPException) return error.status === 400 || error.status === 409;
  const code = getPgErrorCode(error);
  return Boolean(code && (code.startsWith('22') || code.startsWith('23')));
}

/** 预检中可归因到具体列的类型转换错误（SQLSTATE class 22 / 无法转换 42846）。 */
function isCastDataError(error: unknown): boolean {
  const code = getPgErrorCode(error);
  return Boolean(code && (code.startsWith('22') || code === '42846'));
}

function assertImportRows(rows: readonly DbAdminRow[]): void {
  if (rows.length === 0) throw new HTTPException(400, { message: '没有可导入的数据' });
  if (rows.length > DB_ADMIN_IMPORT_MAX_ROWS) {
    throw new HTTPException(400, { message: `单次导入最多 ${DB_ADMIN_IMPORT_MAX_ROWS} 行` });
  }
}

/** 批量校验一组的类型转换结果；返回按行号索引的归一化文本。 */
async function castRowBatch(
  tx: DbExecutor,
  batch: PreviewRowState[],
): Promise<Map<number, Array<string | null>>> {
  const first = batch[0]!.values;
  const tuples = batch.map((row) => {
    const cells = row.values.map((value) => bindValue(value));
    return sql`(${sql.join([sql`${row.rowNumber}::int`, ...cells], sql`, `)})`;
  });
  const aliases = first.map((_, index) => `c${index}`);
  const aliasList = sql.join(aliases.map((alias) => sql.identifier(alias)), sql`, `);
  const selects = first.map((_, index) => sql`${sql.identifier(`c${index}`)}::text AS ${sql.identifier(`c${index}`)}`);
  const rows = await tx.execute(sql`
    SELECT __row, ${sql.join(selects, sql`, `)}
    FROM (VALUES ${sql.join(tuples, sql`, `)}) AS v(__row, ${aliasList})
  `) as unknown as Array<Record<string, unknown>>;
  const normalized = new Map<number, Array<string | null>>();
  for (const row of rows) {
    const rowNumber = Number(row.__row);
    normalized.set(rowNumber, aliases.map((alias) => {
      const value = row[alias];
      return value === null || value === undefined ? null : String(value);
    }));
  }
  return normalized;
}

async function castSingleRow(tx: DbExecutor, state: PreviewRowState): Promise<Array<string | null>> {
  const [row] = await tx.execute(sql`
    SELECT ${sql.join(state.values.map((value, index) => sql`(${bindValue(value)})::text AS ${sql.identifier(`c${index}`)}`), sql`, `)}
  `) as unknown as Array<Record<string, unknown>>;
  return state.values.map((_, index) => {
    const value = row?.[`c${index}`];
    return value === null || value === undefined ? null : String(value);
  });
}

async function castSingleValue(
  tx: DbTransaction,
  value: ColumnValue,
): Promise<{ ok: true; text: string | null } | { ok: false; error: unknown }> {
  try {
    const [row] = await tx.transaction((savepoint) =>
      savepoint.execute(sql`SELECT (${bindValue(value)})::text AS v`),
    );
    const text = row?.v;
    return { ok: true, text: text === null || text === undefined ? null : String(text) };
  } catch (error) {
    return { ok: false, error };
  }
}

async function validateRowTypes(tx: DbTransaction, state: PreviewRowState): Promise<void> {
  if (state.values.length === 0) return;
  let cast: Array<string | null> | null = null;
  try {
    cast = await tx.transaction((savepoint) => castSingleRow(savepoint, state));
  } catch (error) {
    if (!isCastDataError(error)) throw error;
    // 数据转换错误：逐列定位具体失败列，同时保留其他列的归一化值。
  }
  if (cast) {
    for (let index = 0; index < state.values.length; index += 1) {
      state.normalized.set(state.values[index]!.column.name, cast[index] ?? null);
    }
    return;
  }
  for (const value of state.values) {
    if (value.text === null) {
      state.normalized.set(value.column.name, null);
      continue;
    }
    const cell = await castSingleValue(tx, value);
    if (cell.ok) {
      state.normalized.set(value.column.name, cell.text);
      continue;
    }
    if (!isCastDataError(cell.error)) throw cell.error;
    state.normalized.set(value.column.name, null);
    state.errors.push({
      row: state.rowNumber,
      column: value.column.name,
      message: `字段 ${value.column.name} 类型或取值无效：${pgErrorMessage(cell.error).slice(0, 400)}`,
    });
  }
}

/** 按列形状分批做真实列类型校验；整批失败时回退为逐行 / 逐列，保持错误可归因。 */
async function validateRowTypesInBatches(tx: DbTransaction, rows: PreviewRowState[]): Promise<void> {
  const groups = new Map<string, PreviewRowState[]>();
  for (const row of rows) {
    const shape = row.values.map(({ column }) => column.name).join('\0');
    const group = groups.get(shape);
    if (group) group.push(row);
    else groups.set(shape, [row]);
  }
  for (const group of groups.values()) {
    const width = Math.max(1, group[0]!.values.length);
    const chunkSize = Math.min(PREVIEW_ROW_CHUNK, Math.max(1, Math.floor(PREVIEW_PARAM_LIMIT / (width + 1))));
    for (let offset = 0; offset < group.length; offset += chunkSize) {
      const chunk = group.slice(offset, offset + chunkSize);
      if (!chunk[0]!.values.length) continue;
      let normalized: Map<number, Array<string | null>> | null = null;
      try {
        normalized = await tx.transaction((savepoint) => castRowBatch(savepoint, chunk));
      } catch (error) {
        if (!isCastDataError(error)) throw error;
      }
      if (normalized) {
        for (const row of chunk) {
          const values = normalized.get(row.rowNumber);
          if (!values) {
            await validateRowTypes(tx, row);
            continue;
          }
          for (let index = 0; index < row.values.length; index += 1) {
            row.normalized.set(row.values[index]!.column.name, values[index] ?? null);
          }
        }
      } else {
        for (const row of chunk) await validateRowTypes(tx, row);
      }
    }
  }
}

/** 读取当前表可用于预检的简单唯一索引（排除部分索引与表达式索引）。 */
async function loadUniqueKeys(tx: DbExecutor, schema: string, name: string): Promise<UniqueKey[]> {
  const rows = await tx.execute(sql`
    SELECT i.relname AS name,
           ix.indisprimary AS primary,
           ix.indnkeyatts::int AS key_count,
           (ix.indpred IS NOT NULL OR ix.indexprs IS NOT NULL) AS complex,
           ARRAY(
             SELECT a.attname
             FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
             WHERE k.ord <= ix.indnkeyatts
             ORDER BY k.ord
           ) AS columns
    FROM pg_index ix
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = ${schema} AND t.relname = ${name}
      AND ix.indisunique AND ix.indisvalid AND ix.indisready
    ORDER BY ix.indisprimary DESC, i.relname
  `) as unknown as Array<{
    name: string; primary: boolean; key_count: number; complex: boolean; columns: string[] | null;
  }>;
  const seen = new Set<string>();
  const keys: UniqueKey[] = [];
  for (const row of rows) {
    const columns = row.columns ?? [];
    if (row.complex || columns.length === 0 || columns.length !== Number(row.key_count)) continue;
    const signature = [...columns].sort().join('\0');
    if (seen.has(signature)) continue;
    seen.add(signature);
    keys.push({ name: row.name, columns, primary: row.primary });
  }
  return keys;
}

function keyErrorColumn(key: UniqueKey): string | null {
  return key.columns.length === 1 ? key.columns[0]! : null;
}

async function checkExistingKeyMatches(
  tx: DbExecutor,
  table: ReturnType<typeof tableIdentifier>,
  columns: Map<string, TableDataColumn>,
  key: UniqueKey,
  entries: Array<{ rowNumber: number; values: string[] }>,
): Promise<Set<number>> {
  const matched = new Set<number>();
  const maxChunk = Math.max(1, Math.min(200, Math.floor(10_000 / (key.columns.length + 1))));
  for (let offset = 0; offset < entries.length; offset += maxChunk) {
    const chunk = entries.slice(offset, offset + maxChunk);
    const tuples = chunk.map((entry) => sql`(${sql.join([
      sql`${entry.rowNumber}::int`,
      ...key.columns.map((columnName, index) => {
        const column = columns.get(columnName)!;
        return sql`${entry.values[index]!}::text::${sql.raw(column.dataType)}`;
      }),
    ], sql`, `)})`);
    const aliases = ['idx', ...key.columns.map((_, index) => `k${index}`)];
    const aliasList = sql.join(aliases.map((alias) => sql.identifier(alias)), sql`, `);
    const joins = sql.join(key.columns.map((columnName, index) => sql`t.${sql.identifier(columnName)} = v.${sql.identifier(`k${index}`)}`), sql` AND `);
    const rows = await tx.execute(sql`
      SELECT DISTINCT v.${sql.identifier('idx')} AS idx
      FROM (VALUES ${sql.join(tuples, sql`, `)}) AS v(${aliasList})
      JOIN ${table} AS t ON ${joins}
    `) as unknown as Array<{ idx: number | string }>;
    for (const row of rows) matched.add(Number(row.idx));
  }
  return matched;
}

async function checkDuplicateKeys(
  tx: DbExecutor,
  schema: string,
  name: string,
  columns: Map<string, TableDataColumn>,
  states: PreviewRowState[],
): Promise<void> {
  const keys = await loadUniqueKeys(tx, schema, name);
  if (keys.length === 0) return;
  const table = tableIdentifier(schema, name);
  const eligible = states.filter((state) => state.errors.length === 0);
  if (eligible.length === 0) return;

  for (const key of keys) {
    const seen = new Map<string, number>();
    const withinDuplicateRows = new Set<number>();
    const existingEntries: Array<{ rowNumber: number; values: string[] }> = [];
    for (const state of eligible) {
      if (state.errors.length > 0) continue;
      const values: string[] = [];
      let usable = true;
      for (const columnName of key.columns) {
        if (!state.normalized.has(columnName)) {
          usable = false;
          break;
        }
        const value = state.normalized.get(columnName);
        // 默认唯一语义下任一列为 NULL 不视为重复；含默认值 / 省略列的键无法在预检确定。
        if (value === null || value === undefined) {
          usable = false;
          break;
        }
        values.push(value);
      }
      if (!usable) continue;
      const identity = JSON.stringify(values);
      const firstRow = seen.get(identity);
      if (firstRow !== undefined) {
        withinDuplicateRows.add(state.rowNumber);
        state.errors.push({
          row: state.rowNumber,
          column: keyErrorColumn(key),
          message: `唯一键（${key.columns.join(', ')}）与第 ${firstRow} 行重复`,
        });
        continue;
      }
      seen.set(identity, state.rowNumber);
      existingEntries.push({ rowNumber: state.rowNumber, values });
    }
    if (existingEntries.length === 0) continue;
    const existingRows = await checkExistingKeyMatches(tx, table, columns, key, existingEntries);
    for (const state of eligible) {
      if (!existingRows.has(state.rowNumber) || withinDuplicateRows.has(state.rowNumber)) continue;
      if (state.errors.some((error) => error.message.includes(`唯一键（${key.columns.join(', ')}）`))) continue;
      state.errors.push({
        row: state.rowNumber,
        column: keyErrorColumn(key),
        message: `唯一键（${key.columns.join(', ')}）与已有数据重复`,
      });
    }
  }
}

/** 只读预检：真实列类型、生成 / 缺省 / 必填列、唯一业务键与源行号；不产生任何写入。 */
export async function previewTableImport(
  schema: string,
  name: string,
  rows: DbAdminRow[],
): Promise<DbAdminImportPreviewResult> {
  assertImportRows(rows);
  const metadata = await getWritableTableMetadata(schema, name);
  const columnMap = new Map(metadata.columns.map((column) => [column.name, column]));
  const states: PreviewRowState[] = rows.map((row, index) => {
    const rowNumber = index + 1;
    const local = validateImportRow(row, columnMap, metadata);
    const normalized = new Map<string, string | null>();
    for (const value of local.values) normalized.set(value.column.name, value.text);
    return {
      rowNumber,
      values: local.values,
      normalized,
      errors: local.issues.map((issue) => ({ row: rowNumber, column: issue.column, message: issue.message })),
    };
  });
  const candidates = states.filter((state) => state.errors.length === 0);
  try {
    await runReadOnly(async (tx) => {
      await validateRowTypesInBatches(tx, candidates);
      await checkDuplicateKeys(tx, schema, name, columnMap, states);
    });
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    const code = getPgErrorCode(error);
    if (code && ['55P03', '57014', '40001', '40P01'].includes(code)) {
      throw new HTTPException(409, { message: '导入预检遇到锁等待、超时或并发冲突，请稍后重试' });
    }
    throw new HTTPException(400, { message: `导入预检失败：${pgErrorMessage(error).slice(0, 600)}` });
  }
  const allErrors = states.flatMap((state) => state.errors);
  const valid = states.filter((state) => state.errors.length === 0).length;
  return {
    total: rows.length,
    valid,
    errors: allErrors.slice(0, DB_ADMIN_IMPORT_MAX_PREVIEW_ERRORS),
    truncated: allErrors.length > DB_ADMIN_IMPORT_MAX_PREVIEW_ERRORS,
  };
}

/** 提交表数据导入任务；表可写性与行数在提交时先做快速校验，真正写入由任务中心执行。 */
export async function submitTableImport(
  schema: string,
  name: string,
  input: DbAdminImportTaskInput,
): Promise<DbAdminImportTaskResult> {
  assertImportRows(input.rows);
  await getWritableTableMetadata(schema, name);
  const row = await submitAsyncTask({
    taskType: DB_ADMIN_IMPORT_TASK_TYPE,
    title: `导入数据到 ${schema}.${name}（${input.rows.length} 行）`,
    payload: {
      schema,
      name,
      rowCount: input.rows.length,
      data: encryptField(JSON.stringify(input.rows)),
      duplicateMode: input.duplicateMode,
    },
  });
  return { taskId: row.id };
}

async function insertRowsInTransaction(
  tx: DbTransaction,
  table: ReturnType<typeof tableIdentifier>,
  rows: DbAdminRow[],
  metadata: TableMetadata,
  columns: Map<string, TableDataColumn>,
  onBatchStart: (rowNumber: number, rowCount: number) => void,
): Promise<void> {
  let batch: ColumnValue[][] = [];
  let batchStart = 1;
  let batchCount = 0;
  let lastShape: string | undefined;
  const flush = async () => {
    if (!batch.length) return;
    onBatchStart(batchStart, batchCount);
    await flushImportRows(tx, table, batch);
    batch = [];
    batchCount = 0;
  };
  for (let index = 0; index < rows.length; index += 1) {
    const rowNumber = index + 1;
    const { values, issues } = validateImportRow(rows[index]!, columns, metadata);
    if (issues.length > 0) {
      throw new HTTPException(400, { message: `第 ${rowNumber} 行：${issues.map((issue) => issue.message).join('；')}` });
    }
    const shape = values.map(({ column }) => column.name).join('\0');
    if (batch.length && (shape !== lastShape || batch.length * Math.max(1, values.length) >= 60_000 - values.length || batch.length >= 100)) {
      await flush();
    }
    if (batch.length === 0) batchStart = rowNumber;
    lastShape = shape;
    batch.push(values);
    batchCount += 1;
  }
  await flush();
}

async function runAtomicImport(
  ctx: TaskRunContext,
  schema: string,
  name: string,
  rows: DbAdminRow[],
  metadata: TableMetadata,
  columns: Map<string, TableDataColumn>,
) {
  const initial = await ctx.progress({ processed: 0, failed: 0, total: rows.length, note: '正在预检导入数据', checkpoint: { stage: 'validating', duplicateMode: 'error' } });
  if (initial.cancelRequested) {
    return { total: rows.length, inserted: 0, skipped: 0, failed: 0, duplicateMode: 'error', cancelled: true };
  }
  const preview = await previewTableImport(schema, name, rows);
  if (preview.valid < preview.total) {
    const byRow = new Map<number, string[]>();
    for (const error of preview.errors) {
      const messages = byRow.get(error.row) ?? [];
      messages.push(error.message);
      byRow.set(error.row, messages);
    }
    const items: TaskItemReport[] = [...byRow.entries()].map(([row, messages]) => ({
      key: `row-${row}`,
      label: `第 ${row} 行`,
      status: 'failed',
      message: messages.join('；').slice(0, 2000),
    }));
    if (items.length > 0) await ctx.reportItems(items);
    const sample = preview.errors.slice(0, 5)
      .map((error) => `第 ${error.row} 行${error.column ? `（${error.column}）` : ''}：${error.message}`)
      .join('；');
    throw new TaskNonRetryableError(
      `导入预检未通过（${preview.total - preview.valid}/${preview.total} 行无效）：${sample}`.slice(0, 2000),
    );
  }
  const { cancelRequested } = await ctx.progress({
    processed: 0,
    failed: 0,
    total: rows.length,
    note: '预检通过，准备提交整批事务',
    checkpoint: { stage: 'writing', duplicateMode: 'error', total: rows.length },
  });
  if (cancelRequested) {
    return { total: rows.length, inserted: 0, skipped: 0, failed: 0, duplicateMode: 'error', cancelled: true };
  }
  const table = tableIdentifier(schema, name);
  let activeStart = 1;
  let activeCount = 1;
  try {
    await ctx.transaction((tx) => withDbExecutor(tx, async () => {
      await applyAppTimeZoneSession((statement) => tx.execute(sql.raw(statement)));
      await setWriteLimits(tx);
      await insertRowsInTransaction(tx, table, rows, metadata, columns, (rowNumber, rowCount) => {
        activeStart = rowNumber;
        activeCount = rowCount;
      });
    }));
  } catch (error) {
    if (error instanceof TaskNonRetryableError) throw error;
    const code = getPgErrorCode(error);
    // 连接、超时、锁冲突等基础设施异常与未知系统错误交给任务中心重试（整批事务已回滚）。
    if (isInfrastructureCode(code)) throw error;
    if (error instanceof HTTPException && error.status >= 500) throw error;
    if (!isRowRejection(error) && !(error instanceof HTTPException)) throw error;
    const detail = rowErrorMessage(error).slice(0, 1800);
    const range = activeCount > 1 ? `第 ${activeStart}-${activeStart + activeCount - 1} 行` : `第 ${activeStart} 行`;
    await ctx.reportItems([{
      key: `row-${activeStart}`,
      label: range,
      status: 'failed',
      message: detail.slice(0, 2000),
    }]);
    throw new TaskNonRetryableError(`导入${range}失败，整批已回滚：${detail}`.slice(0, 2000), { cause: error });
  }
  await ctx.progress({
    processed: rows.length,
    failed: 0,
    total: rows.length,
    note: `已提交 ${rows.length} 行`,
    checkpoint: { stage: 'done', duplicateMode: 'error', processed: rows.length, inserted: rows.length, skipped: 0, failed: 0 },
  });
  return { total: rows.length, inserted: rows.length, skipped: 0, failed: 0, duplicateMode: 'error' };
}

interface SkipCheckpoint {
  processed: number;
  inserted: number;
  skipped: number;
  failed: number;
}

function readSkipCheckpoint(checkpoint: Record<string, unknown> | null, total: number): SkipCheckpoint {
  const int = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
  const processed = Math.min(total, int(checkpoint?.processed));
  if (processed <= 0) return { processed: 0, inserted: 0, skipped: 0, failed: 0 };
  return {
    processed,
    inserted: int(checkpoint?.inserted),
    skipped: int(checkpoint?.skipped),
    failed: int(checkpoint?.failed),
  };
}

async function runSkipImport(
  ctx: TaskRunContext,
  schema: string,
  name: string,
  rows: DbAdminRow[],
  metadata: TableMetadata,
  columns: Map<string, TableDataColumn>,
) {
  let { processed, inserted, skipped, failed } = readSkipCheckpoint(ctx.checkpoint, rows.length);
  const table = tableIdentifier(schema, name);
  if (processed < rows.length) {
    const { cancelRequested } = await ctx.progress({
      processed,
      failed,
      total: rows.length,
      note: processed > 0 ? `从第 ${processed + 1} 行继续导入` : '开始导入数据',
      checkpoint: { processed, inserted, skipped, failed, duplicateMode: 'skip' },
    });
    if (cancelRequested) {
      return { total: rows.length, processed, inserted, skipped, failed, duplicateMode: 'skip', cancelled: true };
    }
  }
  while (processed < rows.length) {
    const start = processed;
    const end = Math.min(start + SKIP_IMPORT_CHUNK, rows.length);
    const chunk = await ctx.transaction((tx) => withDbExecutor(tx, async () => {
      await applyAppTimeZoneSession((statement) => tx.execute(sql.raw(statement)));
      await setWriteLimits(tx);
      let nextProcessed = start;
      let nextInserted = inserted;
      let nextSkipped = skipped;
      let nextFailed = failed;
      const items: TaskItemReport[] = [];
      for (let index = start; index < end; index += 1) {
        const rowNumber = index + 1;
        const row = rows[index]!;
        const { values, issues } = validateImportRow(row, columns, metadata);
        if (issues.length > 0) {
          nextFailed += 1;
          items.push({
            key: `row-${rowNumber}`,
            label: `第 ${rowNumber} 行`,
            status: 'failed',
            message: issues.map((issue) => issue.message).join('；').slice(0, 2000),
          });
        } else {
          try {
            await tx.transaction((savepoint) => savepoint.execute(insertStatement(table, values)));
            nextInserted += 1;
            items.push({ key: `row-${rowNumber}`, label: `第 ${rowNumber} 行`, status: 'success', message: null });
          } catch (error) {
            const code = getPgErrorCode(error);
            if (code === PG_ERROR_CODES.uniqueViolation) {
              nextSkipped += 1;
              items.push({ key: `row-${rowNumber}`, label: `第 ${rowNumber} 行`, status: 'skipped', message: '重复业务键，已跳过' });
            } else if (isRowRejection(error)) {
              nextFailed += 1;
              items.push({ key: `row-${rowNumber}`, label: `第 ${rowNumber} 行`, status: 'failed', message: rowErrorMessage(error).slice(0, 2000) });
            } else {
              throw error;
            }
          }
        }
        nextProcessed = index + 1;
      }
      const note = `已处理 ${nextProcessed}/${rows.length} 行（成功 ${nextInserted} / 跳过 ${nextSkipped} / 失败 ${nextFailed}）`;
      const checkpoint = { processed: nextProcessed, inserted: nextInserted, skipped: nextSkipped, failed: nextFailed, duplicateMode: 'skip' };
      await ctx.reportItems(items);
      await tx.update(asyncTasks).set({
        processedCount: nextProcessed,
        failedCount: nextFailed,
        totalCount: rows.length,
        progressNote: note.slice(0, 256),
        checkpoint,
        heartbeatAt: new Date(),
      }).where(and(
        eq(asyncTasks.id, ctx.taskId),
        eq(asyncTasks.dispatchToken, ctx.dispatchToken),
        eq(asyncTasks.status, 'running'),
      ));
      return { processed: nextProcessed, inserted: nextInserted, skipped: nextSkipped, failed: nextFailed, note, checkpoint };
    }));
    processed = chunk.processed;
    inserted = chunk.inserted;
    skipped = chunk.skipped;
    failed = chunk.failed;
    const { cancelRequested } = await ctx.progress({
      processed,
      failed,
      total: rows.length,
      note: chunk.note,
      checkpoint: chunk.checkpoint,
    });
    if (cancelRequested) {
      return { total: rows.length, processed, inserted, skipped, failed, duplicateMode: 'skip', cancelled: true };
    }
  }
  const note = `导入完成：成功 ${inserted} / 跳过 ${skipped} / 失败 ${failed}（共 ${rows.length} 行）`;
  await ctx.progress({
    processed,
    failed,
    total: rows.length,
    note,
    checkpoint: { processed, inserted, skipped, failed, duplicateMode: 'skip', stage: 'done' },
  });
  return { total: rows.length, processed, inserted, skipped, failed, duplicateMode: 'skip' };
}

export function registerDbAdminImportTaskHandler(): void {
  registerTaskHandler({
    taskType: DB_ADMIN_IMPORT_TASK_TYPE,
    title: '数据库表批量导入',
    module: '数据库管理',
    description: '异步导入表数据行：支持重复业务键 error 整批事务 / skip 跳过重复行，带进度、断点恢复与行级明细。',
    allowConcurrent: true,
    maxAttempts: 3,
    retryDelayMs: 5000,
    lane: 'batch',
    async run(ctx) {
      const user = currentUser();
      if (!isSuperAdmin(user) && !(await getUserPermissions(user.userId)).includes('system:db-admin:write')) {
        throw new TaskNonRetryableError('当前账号无权导入数据库表');
      }
      const schema = typeof ctx.payload.schema === 'string' ? ctx.payload.schema : '';
      const name = typeof ctx.payload.name === 'string' ? ctx.payload.name : '';
      const encrypted = typeof ctx.payload.data === 'string' ? ctx.payload.data : null;
      const plaintext = decryptField(encrypted);
      const parsed = dbAdminImportTaskSchema.safeParse({
        rows: plaintext === null ? null : JSON.parse(plaintext),
        duplicateMode: ctx.payload.duplicateMode,
      });
      if (!schema || !name || !parsed.success) {
        throw new TaskNonRetryableError('导入任务参数无效');
      }
      const { rows, duplicateMode } = parsed.data;
      if (rows.length === 0) throw new TaskNonRetryableError('没有可导入的数据');
      let metadata: TableMetadata;
      try {
        metadata = await getWritableTableMetadata(schema, name);
      } catch (error) {
        if (error instanceof HTTPException && error.status < 500) {
          throw new TaskNonRetryableError(error.message, { cause: error });
        }
        throw error;
      }
      const columns = new Map(metadata.columns.map((column) => [column.name, column]));
      if (duplicateMode === 'error') return runAtomicImport(ctx, schema, name, rows, metadata, columns);
      return runSkipImport(ctx, schema, name, rows, metadata, columns);
    },
  });
}
