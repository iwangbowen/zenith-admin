import { BASIC_COMPARISON_OPERATOR_LABELS } from '../core/constants';
import { createLabelOptionsFromMap } from '../core/enum-options';

export const DB_ADMIN_PROTECTED_SCHEMAS = new Set(['pg_catalog', 'information_schema', 'pg_toast', 'drizzle']);
export const DB_ADMIN_PROTECTED_TABLES = new Set([
  'public.db_admin_query_history',
  'public.audit_logs',
  'public.operation_logs',
  'public.operation_log_subjects',
  'public.__drizzle_migrations',
]);

/** CMS 自动生成的发布代次与构建暂存 Schema。 */
export function isCmsGenerationSchema(schema: string): boolean {
  return /^cms_generation_[0-9]+(?:_build)?$/.test(schema);
}

export function isDbAdminProtectedSchema(schema: string): boolean {
  return DB_ADMIN_PROTECTED_SCHEMAS.has(schema)
    || /^pg_(?:toast_)?temp_/.test(schema)
    || isCmsGenerationSchema(schema);
}

export const DB_ADMIN_FILTER_OPERATOR_LABELS = {
  ilike: '包含',
  ...BASIC_COMPARISON_OPERATOR_LABELS,
  like: '包含（区分大小写）',
  between: '在范围内',
  isnull: '为空',
  notnull: '非空',
} as const;

export type DbAdminFilterOperator = keyof typeof DB_ADMIN_FILTER_OPERATOR_LABELS;
export const DB_ADMIN_FILTER_OPERATOR_OPTIONS = createLabelOptionsFromMap(DB_ADMIN_FILTER_OPERATOR_LABELS);

/** 解码现有 op|value 协议，兼容直接传包含关键字的调用方。 */
export function parseDbAdminColumnFilter(encoded: string): { op: DbAdminFilterOperator; value: string } {
  const separator = encoded.indexOf('|');
  if (separator > 0) {
    const op = encoded.slice(0, separator);
    if (Object.hasOwn(DB_ADMIN_FILTER_OPERATOR_LABELS, op)) {
      return { op: op as DbAdminFilterOperator, value: encoded.slice(separator + 1) };
    }
  }
  return { op: 'ilike', value: encoded };
}

export function dbAdminFilterNeedsValue(op: DbAdminFilterOperator): boolean {
  return op !== 'isnull' && op !== 'notnull';
}

const DATE_BOUND = /^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/;

export function parseDbAdminFilterRange(value: string): [string, string] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [start, end] = parsed;
    if (typeof start !== 'string' || typeof end !== 'string') return null;
    return DATE_BOUND.test(start) && DATE_BOUND.test(end) && start <= end ? [start, end] : null;
  } catch {
    return null;
  }
}
