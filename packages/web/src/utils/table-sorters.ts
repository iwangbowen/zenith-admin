import type { ColumnProps, Data } from '@douyinfe/semi-ui/lib/es/table';
import { parseDateTimeParam } from './date';

type SortDirection = 'ascend' | 'descend';
type ValuePicker<Row, Value> = (row: Row) => Value | null | undefined;

/** Semi reverses the comparator result for descending order. Keep missing values last in both directions. */
function valueSorter<Row, Value>(pick: ValuePicker<Row, Value>, compare: (a: Value, b: Value) => number) {
  return (a?: Row, b?: Row, direction?: SortDirection): number => {
    const left = a == null ? null : pick(a);
    const right = b == null ? null : pick(b);
    if (left == null && right == null) return 0;
    const missingOrder = direction === 'descend' ? -1 : 1;
    if (left == null) return missingOrder;
    if (right == null) return -missingOrder;
    return compare(left, right);
  };
}

export function numberSorter<Row>(pick: ValuePicker<Row, number>) {
  return valueSorter(
    (row: Row) => {
      const value = pick(row);
      return Number.isNaN(value) ? null : value;
    },
    (a, b) => (a === b ? 0 : a < b ? -1 : 1),
  );
}

const textCollator = new Intl.Collator('zh-Hans-CN-u-co-pinyin');

export function textSorter<Row>(pick: ValuePicker<Row, string>) {
  return valueSorter((row: Row) => pick(row) || null, textCollator.compare);
}

export function dateTimeSorter<Row>(
  pick: ValuePicker<Row, Date | string | number>,
  unit: 'second' | 'millisecond' = 'millisecond',
) {
  return numberSorter((row: Row) => {
    const value = pick(row);
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value * (unit === 'second' ? 1000 : 1);
    return parseDateTimeParam(value)?.getTime();
  });
}

export function booleanSorter<Row>(pick: ValuePicker<Row, boolean>) {
  return numberSorter((row: Row) => {
    const value = pick(row);
    return value == null ? null : Number(value);
  });
}

export function enumSorter<Row>(pick: ValuePicker<Row, string>, order: readonly string[]) {
  const ranks = new Map(order.map((value, index) => [value, index]));
  return numberSorter((row: Row) => {
    const value = pick(row);
    return value == null ? null : ranks.get(value);
  });
}

export function getNextSortTip(direction: 'asc' | 'desc' | null): string {
  if (direction === 'asc') return '点击降序';
  if (direction === 'desc') return '取消排序';
  return '点击升序';
}

/** Semi 在传入 sortOrder 时会关闭原生提示，用表头 title 补齐并保留原生排序控件。 */
export function withTableSortTips<RecordType extends Data>(
  columns: ColumnProps<RecordType>[],
): ColumnProps<RecordType>[] {
  return columns.map((column) => {
    const children = column.children ? withTableSortTips(column.children) : undefined;
    const next = children ? { ...column, children } : column;
    if (!column.sorter || column.showSortTip === false) return next;
    if (!('sortOrder' in column)) return { ...next, showSortTip: true };

    const order = column.sortOrder ?? column.defaultSortOrder;
    const direction = order === 'ascend' ? 'asc' : order === 'descend' ? 'desc' : null;
    const tip = getNextSortTip(direction);
    return {
      ...next,
      showSortTip: true,
      onHeaderCell: (...args) => {
        const props = column.onHeaderCell?.(...args);
        return { ...props, title: props?.title ? `${props.title}\n${tip}` : tip };
      },
    };
  });
}
