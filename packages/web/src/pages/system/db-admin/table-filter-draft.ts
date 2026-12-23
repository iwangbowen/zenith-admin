import { createLabelOptionsFromMap } from '@zenith/shared/core';
import { DB_ADMIN_FILTER_OPERATOR_LABELS, type DbAdminBrowseRule, type DbAdminBrowseSort } from '@zenith/shared/ops';
import { columnKind } from '@/components/data-grid/grid-format';
import type { FilterColumn } from './column-filter';

export type BrowseOperator = DbAdminBrowseRule['op'];
export type TableFilterJoin = 'and' | 'or';
export type TableFilterTab = 'conditions' | 'sort' | 'sql';

export interface TableFilterDraft {
  filters: DbAdminBrowseRule[];
  join: TableFilterJoin;
  sort: DbAdminBrowseSort[];
  where: string;
}

export interface TableFilterIssue {
  tab: TableFilterTab;
  message: string;
}

export type TableFilterValidation = { ok: true; draft: TableFilterDraft } | { ok: false; issue: TableFilterIssue };

export interface BuildTableFilterInput {
  columns: readonly FilterColumn[];
  rules: readonly DbAdminBrowseRule[];
  join: TableFilterJoin;
  sort: readonly DbAdminBrowseSort[];
  where: string;
  canQuery: boolean;
}

export const BROWSE_OPERATOR_LABELS: Readonly<Record<BrowseOperator, string>> = {
  ...DB_ADMIN_FILTER_OPERATOR_LABELS,
  in: '在列表中',
};

export const BROWSE_OPERATOR_OPTIONS = createLabelOptionsFromMap(BROWSE_OPERATOR_LABELS);

export const BROWSE_SORT_DIRECTION_LABELS = {
  asc: '升序',
  desc: '降序',
} as const;

export const BROWSE_SORT_DIRECTION_OPTIONS = createLabelOptionsFromMap(BROWSE_SORT_DIRECTION_LABELS);

const COMMON_OPERATORS = ['eq', 'neq', 'in', 'isnull', 'notnull'] as const satisfies readonly BrowseOperator[];
const ORDERED_NUMERIC_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'in',
  'isnull',
  'notnull',
] as const satisfies readonly BrowseOperator[];
const ORDERED_TEMPORAL_OPERATORS = ORDERED_NUMERIC_OPERATORS;
const ORDERED_TEXT_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'like',
  'ilike',
  'in',
  'isnull',
  'notnull',
] as const satisfies readonly BrowseOperator[];

export function browseOperatorsForColumn(column: FilterColumn | undefined): readonly BrowseOperator[] {
  if (!column) return [];
  if (column.enumValues?.length) return COMMON_OPERATORS;
  const kind = columnKind(column.dataType);
  if (kind === 'bool' || kind === 'uuid') return COMMON_OPERATORS;
  if (kind === 'int' || kind === 'number') return ORDERED_NUMERIC_OPERATORS;
  if (kind === 'date' || kind === 'datetime') return ORDERED_TEMPORAL_OPERATORS;
  return ORDERED_TEXT_OPERATORS;
}

export function operatorNeedsValues(op: BrowseOperator): boolean {
  return op !== 'isnull' && op !== 'notnull';
}

export function defaultBrowseRule(column?: FilterColumn): DbAdminBrowseRule {
  const name = column?.name ?? '';
  const kind = columnKind(column?.dataType);
  if (kind === 'date' || kind === 'datetime') return { column: name, op: 'between', values: ['', ''] };
  if (column?.enumValues?.length || kind === 'bool' || kind === 'int' || kind === 'number' || kind === 'uuid') {
    return { column: name, op: 'eq', values: [''] };
  }
  return { column: name, op: 'ilike', values: [''] };
}

export function changeBrowseOperator(rule: DbAdminBrowseRule, op: BrowseOperator): DbAdminBrowseRule {
  if (rule.op === op) return rule;
  if (!operatorNeedsValues(op)) return { ...rule, op, values: [] };
  if (op === 'in') {
    const values = operatorNeedsValues(rule.op) ? rule.values.map((value) => value.trim()).filter(Boolean) : [];
    return { ...rule, op, values: [...new Set(values)] };
  }
  if (op === 'between') {
    return { ...rule, op, values: [rule.values[0] ?? '', rule.values[1] ?? ''] };
  }
  const first = rule.values.find((value) => value.trim()) ?? '';
  return { ...rule, op, values: [first] };
}

const INTEGER_RE = /^[+-]?\d+$/;
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function isValidDateTime(value: string): boolean {
  const match = DATETIME_RE.exec(value);
  if (!match || !isValidDate(match[1])) return false;
  return Number(match[2]) <= 23 && Number(match[3]) <= 59 && Number(match[4]) <= 59;
}

function isValidTime(value: string): boolean {
  const match = TIME_RE.exec(value);
  if (!match) return false;
  return Number(match[1]) <= 23 && Number(match[2]) <= 59 && (match[3] === undefined || Number(match[3]) <= 59);
}

function emptyValueMessage(column: FilterColumn): string {
  const kind = columnKind(column.dataType);
  if (kind === 'date') return '请选择日期';
  if (kind === 'datetime') return '请选择日期时间';
  if (kind === 'bool' || column.enumValues?.length) return '请选择值';
  if (kind === 'int' || kind === 'number') return '请输入数值';
  return '请输入筛选值';
}

function scalarValueError(column: FilterColumn, value: string, op: BrowseOperator): string | null {
  if (op === 'like' || op === 'ilike') return null;
  const kind = columnKind(column.dataType);
  if (column.enumValues?.length) {
    return column.enumValues.includes(value) ? null : '请选择有效的枚举值';
  }
  if (kind === 'bool') return value === 'true' || value === 'false' ? null : '请选择 true 或 false';
  if (kind === 'int') return INTEGER_RE.test(value) ? null : '请输入整数';
  if (kind === 'number') {
    return NUMBER_RE.test(value) && Number.isFinite(Number(value)) ? null : '请输入有效的数字';
  }
  if (kind === 'date') return isValidDate(value) ? null : '请输入有效日期（YYYY-MM-DD）';
  if (kind === 'datetime') return isValidDateTime(value) ? null : '请输入有效日期时间（YYYY-MM-DD HH:mm:ss）';
  if (kind === 'time') return isValidTime(value) ? null : '请输入有效时间（HH:mm:ss）';
  if (kind === 'uuid') return UUID_RE.test(value) ? null : '请输入有效的 UUID';
  return null;
}

function betweenError(column: FilterColumn, values: readonly string[]): string | null {
  const kind = columnKind(column.dataType);
  const start = values[0]?.trim() ?? '';
  const end = values[1]?.trim() ?? '';
  if (!start || !end) {
    if (kind === 'date') return '请选择完整的日期范围';
    if (kind === 'datetime') return '请选择完整的日期时间范围';
    return '请输入完整的数值范围';
  }
  const startError = scalarValueError(column, start, 'between');
  if (startError) return `起始值：${startError}`;
  const endError = scalarValueError(column, end, 'between');
  if (endError) return `结束值：${endError}`;
  if ((kind === 'int' || kind === 'number') && Number(start) > Number(end)) return '起始值不能大于结束值';
  if (kind === 'date' && start > end) return '开始日期不能晚于结束日期';
  if (kind === 'datetime' && start > end) return '开始时间不能晚于结束时间';
  return null;
}

export function browseRuleError(column: FilterColumn, rule: DbAdminBrowseRule): string | null {
  if (!browseOperatorsForColumn(column).includes(rule.op)) return '当前字段不支持该运算符';
  if (!operatorNeedsValues(rule.op)) return null;
  if (rule.op === 'between') return betweenError(column, rule.values);
  if (rule.op === 'in') {
    const values = rule.values.map((value) => value.trim()).filter(Boolean);
    if (!values.length) return '请至少输入一个值';
    for (const value of values) {
      const reason = scalarValueError(column, value, rule.op);
      if (reason) return `${value}：${reason}`;
    }
    return null;
  }
  const value = rule.values[0]?.trim() ?? '';
  if (!value) return emptyValueMessage(column);
  return scalarValueError(column, value, rule.op);
}

export function normalizeBrowseRule(rule: DbAdminBrowseRule): DbAdminBrowseRule {
  if (!operatorNeedsValues(rule.op)) return { column: rule.column, op: rule.op, values: [] };
  if (rule.op === 'between') {
    return {
      column: rule.column,
      op: rule.op,
      values: [rule.values[0]?.trim() ?? '', rule.values[1]?.trim() ?? ''],
    };
  }
  if (rule.op === 'in') {
    const values = rule.values.map((value) => value.trim()).filter(Boolean);
    return { column: rule.column, op: rule.op, values: [...new Set(values)] };
  }
  return { column: rule.column, op: rule.op, values: [(rule.values[0] ?? '').trim()] };
}

export function validateTableFilterDraft({
  columns,
  rules,
  join,
  sort,
  where,
  canQuery,
}: BuildTableFilterInput): TableFilterValidation {
  const byName = new Map(columns.map((column) => [column.name, column]));
  const filters: DbAdminBrowseRule[] = [];
  for (const [index, rule] of rules.entries()) {
    const label = rule.column ? rule.column : `条件 ${index + 1}`;
    if (!rule.column) return { ok: false, issue: { tab: 'conditions', message: `${label}：请选择字段` } };
    const column = byName.get(rule.column);
    if (!column) return { ok: false, issue: { tab: 'conditions', message: `${label}：字段不存在` } };
    const reason = browseRuleError(column, rule);
    if (reason) return { ok: false, issue: { tab: 'conditions', message: `${label}：${reason}` } };
    filters.push(normalizeBrowseRule(rule));
  }

  const seenSort = new Set<string>();
  const normalizedSort: DbAdminBrowseSort[] = [];
  for (const [index, item] of sort.entries()) {
    const label = item.column || `排序 ${index + 1}`;
    if (!item.column) return { ok: false, issue: { tab: 'sort', message: `${label}：请选择排序字段` } };
    if (!byName.has(item.column)) return { ok: false, issue: { tab: 'sort', message: `${label}：字段不存在` } };
    if (seenSort.has(item.column)) return { ok: false, issue: { tab: 'sort', message: `${label}：排序列不能重复` } };
    if (item.dir !== 'asc' && item.dir !== 'desc') {
      return { ok: false, issue: { tab: 'sort', message: `${label}：请选择排序方向` } };
    }
    seenSort.add(item.column);
    normalizedSort.push({ column: item.column, dir: item.dir });
  }

  return {
    ok: true,
    draft: {
      filters,
      join,
      sort: normalizedSort,
      where: canQuery ? where.trim() : '',
    },
  };
}

export function isEmptyTableFilterDraft(draft: TableFilterDraft): boolean {
  return draft.filters.length === 0 && draft.sort.length === 0 && draft.where.length === 0;
}
