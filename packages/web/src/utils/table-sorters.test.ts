import { describe, expect, it } from 'vitest';
import { booleanSorter, dateTimeSorter, enumSorter, numberSorter, textSorter } from './table-sorters';

type Comparator<T> = (a?: T, b?: T, direction?: 'ascend' | 'descend') => number;

function sorted<T>(values: T[], sorter: Comparator<T>, direction: 'ascend' | 'descend') {
  return [...values].sort((a, b) => sorter(a, b, direction) * (direction === 'ascend' ? 1 : -1));
}

describe('table sorters', () => {
  it('sorts raw numeric values including infinity and preserves missing values at the end', () => {
    const values = [null, Infinity, 100, 2, 0, Infinity, NaN];
    const sorter = numberSorter<number | null>((value) => value);
    expect(sorted(values, sorter, 'ascend')).toEqual([0, 2, 100, Infinity, Infinity, null, NaN]);
    expect(sorted(values, sorter, 'descend')).toEqual([Infinity, Infinity, 100, 2, 0, null, NaN]);
  });

  it('sorts Chinese names by pinyin', () => {
    expect(
      sorted(
        ['系统', '会员', '安全'],
        textSorter<string>((value) => value),
        'ascend',
      ),
    ).toEqual(['安全', '会员', '系统']);
  });

  it('sorts timestamps and missing execution dates in either direction', () => {
    const values = [null, '2026-12-07 09:00:00', '2026-11-01 10:00:00', 'invalid'];
    const sorter = dateTimeSorter<string | null>((value) => value);
    expect(sorted(values, sorter, 'ascend')).toEqual([values[2], values[1], null, 'invalid']);
    expect(sorted(values, sorter, 'descend')).toEqual([values[1], values[2], null, 'invalid']);
    expect(dateTimeSorter<number | Date>((value) => value, 'second')(1, new Date(2000))).toBeLessThan(0);
  });

  it('sorts boolean and ordered enum values', () => {
    expect(
      sorted(
        [true, false],
        booleanSorter<boolean>((value) => value),
        'ascend',
      ),
    ).toEqual([false, true]);
    expect(
      sorted(
        ['unknown', 'enabled', 'disabled'],
        enumSorter<string>((value) => value, ['disabled', 'enabled']),
        'descend',
      ),
    ).toEqual(['enabled', 'disabled', 'unknown']);
  });
});
