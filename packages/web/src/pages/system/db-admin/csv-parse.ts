import { columnValueKind, formatPgArrayLiteral } from './column-value';

/** 映射到该值时表示不导入该源列 */
export const SKIP_IMPORT_COLUMN = '__skip__';

/** 同步原子导入的行数上限；超过后改为异步任务导入 */
export const SYNC_IMPORT_MAX_ROWS = 500;

export type ImportDuplicateMode = 'error' | 'skip';
export type ImportExecutionMode = 'sync' | 'async';

export interface ImportPreviewError {
  row: number;
  column: string | null;
  message: string;
}

export interface ImportPreviewResult {
  total: number;
  valid: number;
  errors: ImportPreviewError[];
  truncated: boolean;
}

/** 超过上限或选择跳过重复策略时走异步任务，其余走旧的同步原子接口 */
export function planImportExecution(rowCount: number, duplicateMode: ImportDuplicateMode): ImportExecutionMode {
  return duplicateMode === 'skip' || rowCount > SYNC_IMPORT_MAX_ROWS ? 'async' : 'sync';
}

/** 只有当前载荷的预检完整通过（无错误、未截断、总数一致）才允许严格提交 */
export function isImportPreviewPassed(preview: ImportPreviewResult | null, rowCount: number): boolean {
  return preview !== null
    && rowCount > 0
    && preview.total === rowCount
    && preview.valid === preview.total
    && preview.errors.length === 0
    && !preview.truncated;
}

/** 服务端预检会把重复键冲突也列为错误；skip 策略下仅这类错误可在异步任务中被跳过 */
export function isDuplicateImportError(error: ImportPreviewError): boolean {
  return error.message.includes('唯一键') && error.message.includes('重复');
}

export interface ImportPreviewSummary {
  /** 无任何错误且未截断 */
  strictPassed: boolean;
  /** 仅重复键错误的行数 */
  duplicateRowCount: number;
  /** 含其他错误的行数 */
  blockingRowCount: number;
  truncated: boolean;
}

export function summarizeImportPreview(preview: ImportPreviewResult | null): ImportPreviewSummary {
  if (!preview) {
    return { strictPassed: false, duplicateRowCount: 0, blockingRowCount: 0, truncated: false };
  }
  const duplicateRows = new Set<number>();
  const blockingRows = new Set<number>();
  for (const error of preview.errors) {
    if (isDuplicateImportError(error)) duplicateRows.add(error.row);
    else blockingRows.add(error.row);
  }
  return {
    strictPassed: preview.valid === preview.total && preview.errors.length === 0 && !preview.truncated,
    duplicateRowCount: duplicateRows.size,
    blockingRowCount: blockingRows.size,
    truncated: preview.truncated,
  };
}

/**
 * 按当前重复策略判断预检结果是否允许提交：
 * - error：必须完整通过；
 * - skip：允许仅有重复键错误的行（异步任务跳过），其他错误或错误明细截断时仍禁止提交。
 */
export function canSubmitImportPreview(
  preview: ImportPreviewResult | null,
  rowCount: number,
  duplicateMode: ImportDuplicateMode,
): boolean {
  if (!preview || rowCount <= 0 || preview.total !== rowCount) return false;
  const summary = summarizeImportPreview(preview);
  if (summary.strictPassed) return true;
  if (duplicateMode !== 'skip' || preview.truncated) return false;
  if (preview.errors.length === 0) return false;
  return summary.blockingRowCount === 0;
}

/** JSON 解析时保留数字原始字面量，避免 bigint / numeric 经过 JS Number 丢精度 */
export class RawJsonNumber {
  constructor(readonly raw: string) {}
}

export function isRawJsonNumber(value: unknown): value is RawJsonNumber {
  return value instanceof RawJsonNumber;
}

/** 无损序列化 JSON 值：保留数字字面量，嵌套对象 / 数组按结构输出 */
export function stringifyJsonLossless(value: unknown): string {
  if (value === null) return 'null';
  if (value instanceof RawJsonNumber) return value.raw;
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return `[${value.map((item) => stringifyJsonLossless(item)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => `${JSON.stringify(key)}:${stringifyJsonLossless(item)}`);
    return `{${entries.join(',')}}`;
  }
  return 'null';
}

const JSON_WHITESPACE = new Set([' ', '\t', '\n', '\r']);

/** 手写最小 JSON 解析器：结构解析与 JSON.parse 一致，但数字保留原始文本 */
function parseJsonLossless(text: string): unknown {
  let index = 0;
  const length = text.length;

  const fail = (message: string): never => {
    throw new Error(`JSON 解析失败（位置 ${index + 1}）：${message}`);
  };

  const skipWhitespace = () => {
    while (index < length && JSON_WHITESPACE.has(text[index]!)) index += 1;
  };

  const parseString = (): string => {
    const start = index;
    index += 1;
    while (index < length) {
      const ch = text[index]!;
      if (ch === '\\') {
        index += 2;
        continue;
      }
      if (ch === '"') {
        index += 1;
        try {
          return JSON.parse(text.slice(start, index)) as string;
        } catch {
          return fail('字符串格式无效');
        }
      }
      if (ch < ' ') fail('字符串包含未转义的控制字符');
      index += 1;
    }
    return fail('字符串未闭合');
  };

  const parseNumber = (): RawJsonNumber => {
    const numberPattern = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    numberPattern.lastIndex = index;
    const match = numberPattern.exec(text);
    if (!match) return fail('数字格式无效');
    index = numberPattern.lastIndex;
    const next = text[index];
    if (next !== undefined && !JSON_WHITESPACE.has(next) && next !== ',' && next !== '}' && next !== ']') {
      return fail('数字格式无效');
    }
    return new RawJsonNumber(match[0]);
  };

  const parseObject = (): Record<string, unknown> => {
    index += 1; // {
    skipWhitespace();
    const result: Record<string, unknown> = {};
    if (text[index] === '}') {
      index += 1;
      return result;
    }
    while (index < length) {
      skipWhitespace();
      if (text[index] !== '"') fail('对象的键必须是字符串');
      const key = parseString();
      skipWhitespace();
      if (text[index] !== ':') fail('缺少冒号');
      index += 1;
      const value = parseValue();
      Object.defineProperty(result, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipWhitespace();
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      if (text[index] === '}') {
        index += 1;
        return result;
      }
      fail('对象缺少逗号或右花括号');
    }
    return fail('对象未闭合');
  };

  const parseArray = (): unknown[] => {
    index += 1; // [
    skipWhitespace();
    const result: unknown[] = [];
    if (text[index] === ']') {
      index += 1;
      return result;
    }
    while (index < length) {
      result.push(parseValue());
      skipWhitespace();
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      if (text[index] === ']') {
        index += 1;
        return result;
      }
      fail('数组缺少逗号或右方括号');
    }
    return fail('数组未闭合');
  };

  const parseValue = (): unknown => {
    skipWhitespace();
    if (index >= length) return fail('意外结束');
    const ch = text[index]!;
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '"') return parseString();
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();
    if (text.startsWith('true', index)) { index += 4; return true; }
    if (text.startsWith('false', index)) { index += 5; return false; }
    if (text.startsWith('null', index)) { index += 4; return null; }
    return fail(`无法识别的字符「${ch}」`);
  };

  const parsed = parseValue();
  skipWhitespace();
  if (index < length) fail('存在多余内容');
  return parsed;
}

/** 轻量 CSV 解析：支持引号包裹、转义双引号、字段内逗号/换行。第一行作为表头。
 *
 * 显式空字段（如 `a,,c` 或 `a,"",c`）解析为 `''`；
 * 短行缺失的尾部字段不写入对象（视为省略输入，交给数据库默认值 / 后续校验），两者不折叠。
 * 所有字段保持原始字符串，数字精度不经过 JS Number。
 */
export function parseCsv(text: string): { headers: string[]; rows: Array<Record<string, string | undefined>> } {
  const input = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;
  let recordHasContent = false;
  let i = 0;

  const pushField = () => {
    record.push(field);
    field = '';
  };
  const finishRecord = () => {
    if (recordHasContent || record.length > 0 || field.length > 0) {
      pushField();
      records.push(record);
    }
    record = [];
    field = '';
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
  if (recordHasContent || record.length > 0 || field.length > 0) {
    pushField();
    records.push(record);
  }

  if (records.length === 0) return { headers: [], rows: [] };
  const headers = records[0]!.map((header) => header.trim());
  const rows = records.slice(1).map((line) => {
    const row: Record<string, string | undefined> = {};
    headers.forEach((header, index) => {
      if (index < line.length) row[header] = line[index];
    });
    return row;
  });
  return { headers, rows };
}

/** 解析 JSON：接受对象数组，或 { list: [...] } 包裹；数字与嵌套 JSON 无损保留 */
export function parseJsonRows(text: string): { headers: string[]; rows: Array<Record<string, unknown>> } {
  const parsed = parseJsonLossless(text.replace(/^\uFEFF/, ''));
  let arr: unknown[];
  if (Array.isArray(parsed)) {
    arr = parsed;
  } else if (
    parsed !== null
    && typeof parsed === 'object'
    && !(parsed instanceof RawJsonNumber)
    && Array.isArray((parsed as { list?: unknown }).list)
  ) {
    arr = (parsed as { list: unknown[] }).list;
  } else {
    throw new Error('JSON 必须是对象数组，或 { list: [...] } 结构');
  }
  const rows = arr.filter((item): item is Record<string, unknown> => (
    Boolean(item)
    && typeof item === 'object'
    && !Array.isArray(item)
    && !(item instanceof RawJsonNumber)
  ));
  const headerSet = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) headerSet.add(key);
  }
  return { headers: Array.from(headerSet), rows };
}

function parseBooleanText(text: string): boolean | string {
  const trimmed = text.trim();
  if (/^(true|t|1|yes|y)$/i.test(trimmed)) return true;
  if (/^(false|f|0|no|n)$/i.test(trimmed)) return false;
  return trimmed;
}

function normalizeJsonForPgArray(value: unknown): unknown {
  if (value instanceof RawJsonNumber) return value.raw;
  if (Array.isArray(value)) return value.map(normalizeJsonForPgArray);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, normalizeJsonForPgArray(item)]),
    );
  }
  return value;
}

/** 单个源单元格 → 提交值；字符串保持精度，显式空串原样保留，省略（undefined）由上层跳过 */
export function convertImportValue(value: unknown, dataType: string): unknown {
  if (value === null) return null;
  const kind = columnValueKind(dataType);

  if (value instanceof RawJsonNumber) {
    if (kind === 'bool') return parseBooleanText(value.raw);
    return value.raw;
  }

  if (typeof value === 'string') {
    if (kind === 'text') return value;
    if (kind === 'bool') return parseBooleanText(value);
    if (kind === 'json') return value.trim();
    if (kind === 'array') return value.trim();
    // integer / numeric：只去首尾空白，保留精确数字文本
    return value.trim();
  }

  if (typeof value === 'number') {
    if (kind === 'bool') return value !== 0;
    return String(value);
  }

  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();

  if (Array.isArray(value)) {
    if (kind === 'array') return formatPgArrayLiteral(normalizeJsonForPgArray(value) as unknown[]);
    return stringifyJsonLossless(value);
  }

  if (typeof value === 'object') {
    return stringifyJsonLossless(value);
  }
  return value;
}

/**
 * 按列映射生成导入请求体：
 * - `undefined` / 缺失键 → 省略目标字段（数据库默认值），不伪造 NULL；
 * - 显式 `''` / JSON `null` / 嵌套 JSON / 精确数字文本按原值转换。
 */
export function buildImportRows(
  rawRows: ReadonlyArray<Record<string, unknown>>,
  mapping: Readonly<Record<string, string>>,
  columns: ReadonlyArray<{ name: string; dataType: string }>,
): Array<Record<string, unknown>> {
  const active = Object.entries(mapping).filter(([, target]) => target !== SKIP_IMPORT_COLUMN);
  const typeByColumn = new Map(columns.map((column) => [column.name, column.dataType]));
  return rawRows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [source, target] of active) {
      if (!Object.hasOwn(row, source)) continue;
      const value = row[source];
      if (value === undefined) continue;
      out[target] = convertImportValue(value, typeByColumn.get(target) ?? 'text');
    }
    return out;
  });
}

/** 导入预览表格展示文本：区分未提供 / NULL / 空串 / 无损 JSON */
export function importPreviewText(value: unknown): string {
  if (value === undefined) return '（省略）';
  if (value === null) return 'NULL';
  if (value === '') return '（空串）';
  if (value instanceof RawJsonNumber) return value.raw;
  if (typeof value === 'object') return stringifyJsonLossless(value);
  return String(value);
}
