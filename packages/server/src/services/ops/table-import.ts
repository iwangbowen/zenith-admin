/**
 * 数据库管理表数据导入任务。
 * - duplicateMode = 'error'：整批一个事务，任一校验 / 唯一键 / 数据库约束错误都回滚整批，
 *   属于数据错误的失败不消耗无意义的重试；连接、超时等基础设施异常允许任务中心自动重试（整批重做安全）。
 * - duplicateMode = 'skip'：按块提交，重复业务键跳过、其他行级错误记失败，每一块的业务写入、
 *   成功明细与断点在同一事务内提交；自动重试 / 断点恢复从上次提交的块继续。
 */
import { and, eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  DB_ADMIN_IMPORT_TASK_TYPE,
  dbAdminImportTaskSchema,
  type DbAdminImportTaskInput,
  type DbAdminImportTaskResult,
  type DbAdminRow,
} from '@zenith/shared/ops';
import { withDbExecutor } from '../../db';
import { asyncTasks } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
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
import { assertImportRows, pgErrorMessage } from './table-import-common';
import { previewTableImport } from './table-import-preview';
import {
  flushImportRows,
  getWritableTableMetadata,
  insertStatement,
  setWriteLimits,
  tableIdentifier,
  validateImportRow,
  type ColumnValue,
} from './table-write';
import type { TableDataColumn } from './schema-browse';

export { previewTableImport };

type TableMetadata = Awaited<ReturnType<typeof getWritableTableMetadata>>;

const SKIP_IMPORT_CHUNK = 100;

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
      throw new HTTPException(400, {
        message: `第 ${rowNumber} 行：${issues.map((issue) => issue.message).join('；')}`,
      });
    }
    const shape = values.map(({ column }) => column.name).join('\0');
    if (
      batch.length &&
      (shape !== lastShape ||
        batch.length * Math.max(1, values.length) >= 60_000 - values.length ||
        batch.length >= 100)
    ) {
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
  const initial = await ctx.progress({
    processed: 0,
    failed: 0,
    total: rows.length,
    note: '正在预检导入数据',
    checkpoint: { stage: 'validating', duplicateMode: 'error' },
  });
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
    const sample = preview.errors
      .slice(0, 5)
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
    await ctx.transaction((tx) =>
      withDbExecutor(tx, async () => {
        await applyAppTimeZoneSession((statement) => tx.execute(sql.raw(statement)));
        await setWriteLimits(tx);
        await insertRowsInTransaction(tx, table, rows, metadata, columns, (rowNumber, rowCount) => {
          activeStart = rowNumber;
          activeCount = rowCount;
        });
      }),
    );
  } catch (error) {
    if (error instanceof TaskNonRetryableError) throw error;
    const code = getPgErrorCode(error);
    // 连接、超时、锁冲突等基础设施异常与未知系统错误交给任务中心重试（整批事务已回滚）。
    if (isInfrastructureCode(code)) throw error;
    if (error instanceof HTTPException && error.status >= 500) throw error;
    if (!isRowRejection(error) && !(error instanceof HTTPException)) throw error;
    const detail = rowErrorMessage(error).slice(0, 1800);
    const range = activeCount > 1 ? `第 ${activeStart}-${activeStart + activeCount - 1} 行` : `第 ${activeStart} 行`;
    await ctx.reportItems([
      {
        key: `row-${activeStart}`,
        label: range,
        status: 'failed',
        message: detail.slice(0, 2000),
      },
    ]);
    throw new TaskNonRetryableError(`导入${range}失败，整批已回滚：${detail}`.slice(0, 2000), { cause: error });
  }
  await ctx.progress({
    processed: rows.length,
    failed: 0,
    total: rows.length,
    note: `已提交 ${rows.length} 行`,
    checkpoint: {
      stage: 'done',
      duplicateMode: 'error',
      processed: rows.length,
      inserted: rows.length,
      skipped: 0,
      failed: 0,
    },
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
  const int = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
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
    const chunk = await ctx.transaction((tx) =>
      withDbExecutor(tx, async () => {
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
              message: issues
                .map((issue) => issue.message)
                .join('；')
                .slice(0, 2000),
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
                items.push({
                  key: `row-${rowNumber}`,
                  label: `第 ${rowNumber} 行`,
                  status: 'skipped',
                  message: '重复业务键，已跳过',
                });
              } else if (isRowRejection(error)) {
                nextFailed += 1;
                items.push({
                  key: `row-${rowNumber}`,
                  label: `第 ${rowNumber} 行`,
                  status: 'failed',
                  message: rowErrorMessage(error).slice(0, 2000),
                });
              } else {
                throw error;
              }
            }
          }
          nextProcessed = index + 1;
        }
        const note = `已处理 ${nextProcessed}/${rows.length} 行（成功 ${nextInserted} / 跳过 ${nextSkipped} / 失败 ${nextFailed}）`;
        const checkpoint = {
          processed: nextProcessed,
          inserted: nextInserted,
          skipped: nextSkipped,
          failed: nextFailed,
          duplicateMode: 'skip',
        };
        await ctx.reportItems(items);
        await tx
          .update(asyncTasks)
          .set({
            processedCount: nextProcessed,
            failedCount: nextFailed,
            totalCount: rows.length,
            progressNote: note.slice(0, 256),
            checkpoint,
            heartbeatAt: new Date(),
          })
          .where(
            and(
              eq(asyncTasks.id, ctx.taskId),
              eq(asyncTasks.dispatchToken, ctx.dispatchToken),
              eq(asyncTasks.status, 'running'),
            ),
          );
        return {
          processed: nextProcessed,
          inserted: nextInserted,
          skipped: nextSkipped,
          failed: nextFailed,
          note,
          checkpoint,
        };
      }),
    );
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
