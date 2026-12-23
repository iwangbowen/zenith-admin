import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  DB_ADMIN_IMPORT_MAX_PREVIEW_ERRORS,
  type DbAdminImportError,
  type DbAdminImportPreviewResult,
  type DbAdminRow,
} from '@zenith/shared/ops';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { getPgErrorCode } from '../../lib/db-errors';
import { runReadOnly } from './history';
import { assertImportRows, pgErrorMessage } from './table-import-common';
import {
  bindValue,
  getWritableTableMetadata,
  tableIdentifier,
  validateImportRow,
  type ColumnValue,
} from './table-write';
import type { TableDataColumn } from './schema-browse';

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

/** 预检中可归因到具体列的类型转换错误（SQLSTATE class 22 / 无法转换 42846）。 */
function isCastDataError(error: unknown): boolean {
  const code = getPgErrorCode(error);
  return Boolean(code && (code.startsWith('22') || code === '42846'));
}

/** 批量校验一组的类型转换结果；返回按行号索引的归一化文本。 */
async function castRowBatch(tx: DbExecutor, batch: PreviewRowState[]): Promise<Map<number, Array<string | null>>> {
  const first = batch[0]!.values;
  const tuples = batch.map((row) => {
    const cells = row.values.map((value) => bindValue(value));
    return sql`(${sql.join([sql`${row.rowNumber}::int`, ...cells], sql`, `)})`;
  });
  const aliases = first.map((_, index) => `c${index}`);
  const aliasList = sql.join(
    aliases.map((alias) => sql.identifier(alias)),
    sql`, `,
  );
  const selects = first.map((_, index) => sql`${sql.identifier(`c${index}`)}::text AS ${sql.identifier(`c${index}`)}`);
  const rows = (await tx.execute(sql`
    SELECT __row, ${sql.join(selects, sql`, `)}
    FROM (VALUES ${sql.join(tuples, sql`, `)}) AS v(__row, ${aliasList})
  `)) as unknown as Array<Record<string, unknown>>;
  const normalized = new Map<number, Array<string | null>>();
  for (const row of rows) {
    const rowNumber = Number(row.__row);
    normalized.set(
      rowNumber,
      aliases.map((alias) => {
        const value = row[alias];
        return value === null || value === undefined ? null : String(value);
      }),
    );
  }
  return normalized;
}

async function castSingleRow(tx: DbExecutor, state: PreviewRowState): Promise<Array<string | null>> {
  const [row] = (await tx.execute(sql`
    SELECT ${sql.join(
      state.values.map((value, index) => sql`(${bindValue(value)})::text AS ${sql.identifier(`c${index}`)}`),
      sql`, `,
    )}
  `)) as unknown as Array<Record<string, unknown>>;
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
    const [row] = await tx.transaction((savepoint) => savepoint.execute(sql`SELECT (${bindValue(value)})::text AS v`));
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
  const rows = (await tx.execute(sql`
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
  `)) as unknown as Array<{
    name: string;
    primary: boolean;
    key_count: number;
    complex: boolean;
    columns: string[] | null;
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
    const tuples = chunk.map(
      (entry) =>
        sql`(${sql.join(
          [
            sql`${entry.rowNumber}::int`,
            ...key.columns.map((columnName, index) => {
              const column = columns.get(columnName)!;
              return sql`${entry.values[index]!}::text::${sql.raw(column.dataType)}`;
            }),
          ],
          sql`, `,
        )})`,
    );
    const aliases = ['idx', ...key.columns.map((_, index) => `k${index}`)];
    const aliasList = sql.join(
      aliases.map((alias) => sql.identifier(alias)),
      sql`, `,
    );
    const joins = sql.join(
      key.columns.map((columnName, index) => sql`t.${sql.identifier(columnName)} = v.${sql.identifier(`k${index}`)}`),
      sql` AND `,
    );
    const rows = (await tx.execute(sql`
      SELECT DISTINCT v.${sql.identifier('idx')} AS idx
      FROM (VALUES ${sql.join(tuples, sql`, `)}) AS v(${aliasList})
      JOIN ${table} AS t ON ${joins}
    `)) as unknown as Array<{ idx: number | string }>;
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
