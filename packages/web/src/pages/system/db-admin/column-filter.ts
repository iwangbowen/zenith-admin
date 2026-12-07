import { dbAdminFilterNeedsValue, parseDbAdminFilterRange, type DbAdminFilterOperator } from '@zenith/shared/ops';
import { columnKind } from '@/components/data-grid/grid-format';

export type FilterColumn = { name: string; dataType?: string; enumValues?: string[] | null };
export type ColumnFilter = { op: DbAdminFilterOperator; value: string };

export function defaultColumnFilter(column: FilterColumn | undefined): ColumnFilter {
  const kind = columnKind(column?.dataType);
  if (kind === 'date' || kind === 'datetime') return { op: 'between', value: '' };
  if (column?.enumValues?.length || ['bool', 'int', 'number', 'uuid'].includes(kind)) {
    return { op: 'eq', value: '' };
  }
  return { op: 'ilike', value: '' };
}

export function columnFilterError(column: FilterColumn, filter: ColumnFilter): string | null {
  if (!dbAdminFilterNeedsValue(filter.op)) return null;
  if (filter.op === 'between') return parseDbAdminFilterRange(filter.value) ? null : '请选择完整的日期范围';
  const value = filter.value.trim();
  if (!value) return '请输入筛选值';
  if (filter.op === 'ilike' || filter.op === 'like') return null;
  const kind = columnKind(column.dataType);
  if (kind === 'int' && !/^[+-]?\d+$/.test(value)) return '请输入整数';
  if (kind === 'number' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    return '请输入有效的数字';
  }
  return null;
}

export function encodeColumnFilter({ op, value }: ColumnFilter): string {
  return `${op}|${dbAdminFilterNeedsValue(op) ? value.trim() : ''}`;
}
