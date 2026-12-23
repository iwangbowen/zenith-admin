import { csvCell } from '../core/csv';

/**
 * db-admin 表数据 CSV 编解码。
 *
 * 两种模式语义明确且不互相替代：
 * - `reimport`：可回导 PostgreSQL CSV。NULL 输出为不带引号的空字段，空字符串输出为带引号的 `""`；
 *   其余字段保留原始文本（不做公式前缀、不经 JS Number 归一），可无损回导文本 `NULL`、精确负小数等。
 * - `excel`：Excel 安全 CSV（默认）。文本字段沿用共享办公防公式策略；数值列中的普通负值按数值输出，
 *   不因 `-` 前缀被加上防公式单引号。该模式不承诺 NULL 与空串可回导。
 *
 * 导入解析同样显式区分模式：`standard` 用于 Excel / 外部工具导出的普通 CSV（空字段即空串）；
 * `reimport` 仅用于本工具导出的可回导 CSV（未加引号的空字段为 NULL，带引号 `""` 为空串，短行缺失列省略）。
 */
export const DB_ADMIN_CSV_MODES = ['excel', 'reimport'] as const;

export type DbAdminCsvMode = (typeof DB_ADMIN_CSV_MODES)[number];

export const DB_ADMIN_CSV_MODE_LABELS: Record<DbAdminCsvMode, string> = {
  excel: 'Excel 安全 CSV',
  reimport: '可回导 CSV',
};

export const DB_ADMIN_CSV_MODE_DESCRIPTIONS: Record<DbAdminCsvMode, string> = {
  excel: '办公防公式注入；数值列普通负值保持数值形态；不保证 NULL 与空串可回导',
  reimport: '带引号空串与不带引号 NULL 区分；保留原始字符串、精确负小数与文本 NULL；短行缺失列省略',
};

export const DB_ADMIN_IMPORT_CSV_MODES = ['standard', 'reimport'] as const;

export type DbAdminImportCsvMode = (typeof DB_ADMIN_IMPORT_CSV_MODES)[number];

export const DB_ADMIN_IMPORT_CSV_MODE_LABELS: Record<DbAdminImportCsvMode, string> = {
  standard: '普通 CSV（Excel / 外部工具）',
  reimport: '可回导 CSV（本工具导出）',
};

export interface DbAdminCsvColumn {
  name: string;
  dataType?: string | null;
}

export interface ParsedDbAdminCsv {
  headers: string[];
  rows: Array<Record<string, string | null | undefined>>;
}

const INTEGER_TYPE_RE = /^(?:smallint|integer|bigint|int2|int4|int8|serial|smallserial|bigserial)$/;
const NUMERIC_TYPE_RE =
  /^(?:numeric|decimal|real|double precision|float4|float8|money)(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?$/;
const NUMERIC_LITERAL_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** 是否为 PostgreSQL 数值列（数组不参与；用于 Excel 模式区分普通负数值与文本公式前缀）。 */
export function isDbAdminNumericCsvType(dataType?: string | null): boolean {
  const t = (dataType ?? '').trim().toLowerCase();
  if (!t || t.endsWith('[]') || t.startsWith('_')) return false;
  return INTEGER_TYPE_RE.test(t) || NUMERIC_TYPE_RE.test(t);
}

function cellText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value) ?? '';
  return String(value);
}

function quoteReimportText(text: string): string {
  if (text === '') return '""';
  // 仅在分隔符 / 引号 / 换行或首尾空白时加引号，确保原始字符串逐字保留且 PostgreSQL CSV 可解析。
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

/** 单个单元格编码。NULL / undefined 在两种模式下均输出为空字段。 */
export function encodeDbAdminCsvCell(
  value: unknown,
  dataType: string | null | undefined,
  mode: DbAdminCsvMode,
): string {
  if (value === null || value === undefined) return '';
  const raw = cellText(value);
  if (mode === 'reimport') return quoteReimportText(raw);
  if (isDbAdminNumericCsvType(dataType) && NUMERIC_LITERAL_RE.test(raw)) return raw;
  return csvCell(raw);
}

export function encodeDbAdminCsvHeader(columns: ReadonlyArray<DbAdminCsvColumn>, mode: DbAdminCsvMode): string {
  return columns
    .map((column) => (mode === 'reimport' ? quoteReimportText(column.name) : csvCell(column.name)))
    .join(',');
}

export function encodeDbAdminCsvRow(
  columns: ReadonlyArray<DbAdminCsvColumn>,
  row: Readonly<Record<string, unknown>>,
  mode: DbAdminCsvMode,
): string {
  return columns.map((column) => encodeDbAdminCsvCell(row[column.name], column.dataType, mode)).join(',');
}

/** 完整 CSV 文本（含表头，不含 BOM；下载时由调用方按需添加）。 */
export function encodeDbAdminCsv(
  columns: ReadonlyArray<DbAdminCsvColumn>,
  rows: Iterable<Readonly<Record<string, unknown>>>,
  mode: DbAdminCsvMode = 'excel',
): string {
  if (columns.length === 0) return '';
  const lines = [encodeDbAdminCsvHeader(columns, mode)];
  for (const row of rows) lines.push(encodeDbAdminCsvRow(columns, row, mode));
  // A single-column NULL record is a blank physical line, including when it is the last record.
  const terminateEmptyRecord = mode === 'reimport' && lines.length > 1 && lines.at(-1) === '';
  return lines.join('\n') + (terminateEmptyRecord ? '\n' : '');
}

interface ParsedRecord {
  fields: string[];
  quoted: boolean[];
}

/**
 * 解析 CSV：支持引号包裹、转义双引号、字段内逗号 / 换行与 BOM；第一行为表头。
 * 两种模式均保留字段原始内容且数字不经过 JS Number；短行缺失的尾部字段不写入对象（省略）。
 */
export function parseDbAdminCsv(text: string, mode: DbAdminImportCsvMode = 'standard'): ParsedDbAdminCsv {
  const input = text.replace(/^\uFEFF/, '');
  const records: ParsedRecord[] = [];
  let fields: string[] = [];
  let quotedFields: boolean[] = [];
  let field = '';
  let fieldWasQuoted = false;
  let inQuotes = false;
  let recordHasContent = false;
  let i = 0;

  const pushField = () => {
    fields.push(field);
    quotedFields.push(fieldWasQuoted);
    field = '';
    fieldWasQuoted = false;
  };
  const finishRecord = () => {
    const singleColumnNull = mode === 'reimport' && records[0]?.fields.length === 1;
    if (recordHasContent || fields.length > 0 || field.length > 0 || singleColumnNull) {
      pushField();
      records.push({ fields, quoted: quotedFields });
    }
    fields = [];
    quotedFields = [];
    field = '';
    fieldWasQuoted = false;
    inQuotes = false;
    recordHasContent = false;
  };

  while (i < input.length) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      fieldWasQuoted = true;
      recordHasContent = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      pushField();
      recordHasContent = true;
      i += 1;
      continue;
    }
    if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      finishRecord();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      finishRecord();
      i += 1;
      continue;
    }
    field += ch;
    recordHasContent = true;
    i += 1;
  }

  if (inQuotes) throw new Error('CSV 解析失败：存在未闭合的引号');
  if (recordHasContent || fields.length > 0 || field.length > 0) {
    pushField();
    records.push({ fields, quoted: quotedFields });
  }

  if (records.length === 0) return { headers: [], rows: [] };
  const headers = records[0]!.fields.map((header) => (mode === 'reimport' ? header : header.trim()));
  const rows = records.slice(1).map((record) =>
    Object.fromEntries(
      headers.slice(0, record.fields.length).map((header, index) => {
        const raw = record.fields[index] ?? '';
        // 可回导模式：未加引号的空字段是 NULL，带引号（包括 `""`）保留为字符串；
        // 文本 `NULL` 没有引号也保持字符串 `NULL`。普通模式沿用空字段 = 空串（不区分 NULL）。
        return [header, mode === 'reimport' && !record.quoted[index] && raw === '' ? null : raw];
      }),
    ),
  );
  return { headers, rows };
}
