import type { DbAdminColumn } from '@zenith/shared/ops';

/**
 * db-admin 行表单 / 导入共用的列类型与值转换。
 *
 * 与服务端写入契约保持一致：
 * - 数字（含 bigint / numeric）以精确文本提交，由 PostgreSQL 按列类型解释，避免 JS Number 丢精度；
 * - JSON / JSONB 以 JSON 文本提交，`null` 文本表示 JSON null，与 SQL NULL 区分；
 * - PostgreSQL 数组以 `{...}` 字面量文本提交；
 * - 空字符串、NULL 与数据库默认值（新增时省略字段）分别表达，不互相折叠。
 */
export type ColumnValueKind = 'bool' | 'integer' | 'numeric' | 'json' | 'array' | 'text';

export type FieldDraft =
  | { mode: 'default' }
  | { mode: 'null' }
  | { mode: 'value'; text: string };

export type ParseDraftResult =
  | { ok: true; value: unknown; omit?: boolean }
  | { ok: false; error: string };

export interface DraftBuildResult<T> {
  ok: boolean;
  values?: T;
  error?: string;
}

const TEXT_TYPE_RE = /^(text|character varying|character|varchar|char|citext|name)(?:\s*\(\s*\d+\s*\))?$/;
const INTEGER_TYPE_RE = /^(smallint|integer|bigint|int2|int4|int8|serial|smallserial|bigserial)$/;
const NUMERIC_TYPE_RE = /^(numeric|decimal|real|double precision|money)(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?$/;
const NON_EMPTY_SPECIAL_TEXT_RE = /^(uuid|date|time(?:stamp)?(?:tz)?(?:\s+(?:with|without)\s+time\s+zone)?|interval|inet|cidr|macaddr|bytea|bit varying|bit)(?:\s*\(\s*\d+\s*\))?$/i;

export function columnValueKind(dataType: string): ColumnValueKind {
  const t = dataType.trim().toLowerCase();
  if (t.endsWith('[]') || t === 'array' || t.startsWith('_')) return 'array';
  if (t === 'boolean' || t === 'bool') return 'bool';
  if (INTEGER_TYPE_RE.test(t)) return 'integer';
  if (NUMERIC_TYPE_RE.test(t)) return 'numeric';
  if (/^jsonb?$/.test(t)) return 'json';
  return 'text';
}

/** generated 列与 identity always 列完全只读：网格不可编辑，表单不提交 */
export function isColumnReadOnly(column: DbAdminColumn): boolean {
  return column.generated || column.identity === 'always';
}

/** 新增行可省略该列（使用数据库默认值 / identity / 生成列） */
export function columnHasDefault(column: DbAdminColumn): boolean {
  return column.defaultValue !== null || column.identity !== null || column.generated;
}

function allowsEmptyString(column: DbAdminColumn): boolean {
  if (column.enumValues && column.enumValues.length > 0) return false;
  const dataType = column.dataType.trim().toLowerCase();
  if (TEXT_TYPE_RE.test(dataType)) return true;
  return columnValueKind(column.dataType) === 'text' && !NON_EMPTY_SPECIAL_TEXT_RE.test(dataType);
}

/** 原始数组值 → PostgreSQL 数组字面量（仅用于回填表单；文本输入原样保留） */
export function formatPgArrayLiteral(value: unknown[]): string {
  const elements = value.map((item): string => {
    if (Array.isArray(item)) return formatPgArrayLiteral(item);
    if (item === null || item === undefined) return 'NULL';
    const text = typeof item === 'object' ? JSON.stringify(item) : String(item);
    return '"' + text.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  });
  return '{' + elements.join(',') + '}';
}

/** 表单文本回填：精确保留数字 / JSON 文本与数组字面量 */
export function formatColumnText(raw: unknown, column: DbAdminColumn): string {
  const kind = columnValueKind(column.dataType);
  if (raw === null || raw === undefined) return '';
  if (kind === 'bool') {
    if (typeof raw === 'boolean') return raw ? 'true' : 'false';
    const s = String(raw).trim().toLowerCase();
    return s === 't' || s === 'true' || s === '1' ? 'true' : 'false';
  }
  if (kind === 'json') {
    if (typeof raw === 'string') return raw;
    return JSON.stringify(raw, null, 2) ?? '';
  }
  if (kind === 'array') {
    if (Array.isArray(raw)) return formatPgArrayLiteral(raw);
    return String(raw);
  }
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'bigint') return String(raw);
  if (typeof raw === 'boolean') return String(raw);
  if (typeof raw === 'object') return JSON.stringify(raw) ?? '';
  return String(raw);
}

/** 忽略结构空白，保留数字字面量及字符串内容。 */
export function canonicalJsonText(raw: unknown): string {
  if (raw === null || raw === undefined) return 'null';
  if (typeof raw === 'string') {
    return raw.match(/"(?:[^"\\]|\\[\s\S])*"|\S/g)?.join('') ?? '';
  }
  try {
    return JSON.stringify(raw);
  } catch {
    return String(raw);
  }
}

/** 原始行值 → 与表单提交值同口径的比较值 */
export function comparableFromRaw(raw: unknown, column: DbAdminColumn): unknown {
  if (raw === null || raw === undefined) return null;
  const kind = columnValueKind(column.dataType);
  switch (kind) {
    case 'bool': {
      if (typeof raw === 'boolean') return raw;
      const s = String(raw).trim().toLowerCase();
      if (s === 'true' || s === 't' || s === '1') return true;
      if (s === 'false' || s === 'f' || s === '0') return false;
      return raw;
    }
    case 'json':
      return canonicalJsonText(raw);
    case 'array':
      return Array.isArray(raw) ? formatPgArrayLiteral(raw).trim() : String(raw).trim();
    case 'integer':
    case 'numeric':
      return String(raw).trim();
    default:
      return String(raw);
  }
}

/** 表单提交值 → 与原始行值同口径的比较值 */
export function comparableFromSubmission(value: unknown, column: DbAdminColumn): unknown {
  if (value === null || value === undefined) return null;
  const kind = columnValueKind(column.dataType);
  switch (kind) {
    case 'bool':
      return Boolean(value);
    case 'json':
      return canonicalJsonText(value);
    case 'array':
      return typeof value === 'string' ? value.trim() : comparableFromRaw(value, column);
    case 'integer':
    case 'numeric':
      return String(value).trim();
    default:
      return String(value);
  }
}

/** 打开表单时的初始草稿：保留 NULL / 空字符串 / 默认值 / 精确文本的区别 */
export function initialFieldDraft(raw: unknown, column: DbAdminColumn, options: { create: boolean }): FieldDraft {
  if (column.generated || column.identity === 'always') return { mode: 'default' };
  if (options.create) {
    if (columnHasDefault(column)) return { mode: 'default' };
    if (raw === null || raw === undefined) {
      if (column.isNullable) return { mode: 'null' };
      if (columnValueKind(column.dataType) === 'bool') return { mode: 'value', text: 'false' };
      return { mode: 'value', text: '' };
    }
  }
  if (raw === undefined) {
    if (columnHasDefault(column)) return { mode: 'default' };
    if (column.isNullable) return { mode: 'null' };
    return { mode: 'value', text: '' };
  }
  if (raw === null) return { mode: 'null' };
  return { mode: 'value', text: formatColumnText(raw, column) };
}

const INTEGER_TEXT_RE = /^[+-]?\d+$/;
const NUMERIC_TEXT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** 单个字段草稿 → 提交值（或省略） */
export function parseFieldDraft(draft: FieldDraft, column: DbAdminColumn): ParseDraftResult {
  if (draft.mode === 'default') return { ok: true, value: undefined, omit: true };
  if (draft.mode === 'null') {
    if (!column.isNullable) return { ok: false, error: '该列不允许为 NULL' };
    return { ok: true, value: null };
  }
  const kind = columnValueKind(column.dataType);
  const text = draft.text;
  switch (kind) {
    case 'bool': {
      const normalized = text.trim().toLowerCase();
      if (normalized === 'true' || normalized === 't' || normalized === '1') return { ok: true, value: true };
      if (normalized === 'false' || normalized === 'f' || normalized === '0') return { ok: true, value: false };
      return { ok: false, error: '请输入 true / false' };
    }
    case 'integer': {
      const trimmed = text.trim();
      if (!INTEGER_TEXT_RE.test(trimmed)) return { ok: false, error: '请输入整数' };
      return { ok: true, value: trimmed };
    }
    case 'numeric': {
      const trimmed = text.trim();
      if (!NUMERIC_TEXT_RE.test(trimmed)) return { ok: false, error: '请输入数字' };
      return { ok: true, value: trimmed };
    }
    case 'json': {
      const trimmed = text.trim();
      if (trimmed === '') return { ok: false, error: '请输入 JSON 文本（SQL NULL 请选择 NULL）' };
      try {
        JSON.parse(trimmed);
      } catch (err) {
        return { ok: false, error: `JSON 无效：${err instanceof Error ? err.message : String(err)}` };
      }
      // 保留原始 JSON 文本：JSON null 与 SQL NULL 区分，数字精度不经 JS Number 转换
      return { ok: true, value: trimmed };
    }
    case 'array': {
      const trimmed = text.trim();
      if (trimmed === '') return { ok: false, error: '请输入 PG 数组文本（如 {1,2}）' };
      if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
        return { ok: false, error: 'PG 数组格式应形如 {…}' };
      }
      return { ok: true, value: trimmed };
    }
    default: {
      if (allowsEmptyString(column)) return { ok: true, value: text };
      const trimmed = text.trim();
      if (trimmed === '') return { ok: false, error: '不能为空' };
      return { ok: true, value: trimmed };
    }
  }
}

/** 新增行：跳过不可写列与默认值列，空字段集使用 DEFAULT VALUES。 */
export function buildInsertValues(
  drafts: Record<string, FieldDraft>,
  columns: DbAdminColumn[],
): DraftBuildResult<Record<string, unknown>> {
  const values: Record<string, unknown> = {};
  for (const column of columns) {
    if (isColumnReadOnly(column)) continue;
    const draft = drafts[column.name];
    if (!draft) continue;
    const parsed = parseFieldDraft(draft, column);
    if (!parsed.ok) return { ok: false, error: `${column.name}：${parsed.error}` };
    if (parsed.omit) continue;
    values[column.name] = parsed.value;
  }
  return { ok: true, values };
}

/** 编辑行：只输出与打开表单时 effectiveRow 不同的字段 */
export function buildUpdateChanges(
  drafts: Record<string, FieldDraft>,
  columns: DbAdminColumn[],
  initialRow: Record<string, unknown>,
): DraftBuildResult<Record<string, unknown>> {
  const changes: Record<string, unknown> = {};
  for (const column of columns) {
    if (isColumnReadOnly(column)) continue;
    const draft = drafts[column.name];
    if (!draft) continue;
    if (draft.mode === 'default') {
      // 仅允许未设置的草稿字段保持省略；已有值字段在表单中不提供「默认」切换
      if (initialRow[column.name] === undefined) continue;
      return { ok: false, error: `${column.name}：不能将已有值改回默认值` };
    }
    const parsed = parseFieldDraft(draft, column);
    if (!parsed.ok) return { ok: false, error: `${column.name}：${parsed.error}` };
    const raw = initialRow[column.name];
    const before = comparableFromRaw(raw, column);
    const after = comparableFromSubmission(parsed.value, column);
    if (before === after) continue;
    changes[column.name] = parsed.value;
  }
  return { ok: true, values: changes };
}

/** 导入界面轻量类型转换：数字 / JSON / 数组保持文本，由服务端按列类型解析 */
export function coerceImportCell(value: unknown, dataType: string): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const kind = columnValueKind(dataType);
  if (kind === 'bool') {
    if (/^(true|t|1|yes|y)$/i.test(trimmed)) return true;
    if (/^(false|f|0|no|n)$/i.test(trimmed)) return false;
    return trimmed;
  }
  if (kind === 'integer' || kind === 'numeric') return trimmed;
  if (kind === 'json' || kind === 'array') return trimmed;
  return trimmed;
}
