import { useCallback, useState } from 'react';
import type { Data, TableProps } from '@douyinfe/semi-ui/lib/es/table';
import { enumValueOf } from '@zenith/shared/core';

export function useServerTableSort<Row extends Data, Field extends string>(fields: readonly Field[]) {
  const [sort, setSort] = useState<{ sortBy?: Field; sortOrder?: 'asc' | 'desc' }>({});

  const changeSort = (change: Parameters<NonNullable<TableProps<Row>['onChange']>>[0], resetPage: () => void) => {
    const { extra, sorter } = change;
    if (extra?.changeType !== 'sorter' || !sorter) return;
    const sortBy = enumValueOf(fields, sorter.dataIndex);
    if (!sortBy) return;
    const order = sorter.sortOrder === 'ascend' ? 'asc' : sorter.sortOrder === 'descend' ? 'desc' : undefined;
    setSort(order ? { sortBy, sortOrder: order } : {});
    resetPage();
  };

  const sortColumn = useCallback((field: Field) => ({
    sorter: true,
    sortOrder: sort.sortBy === field ? (sort.sortOrder === 'asc' ? 'ascend' : 'descend') : false,
  } as const), [sort]);

  return { sort, sortColumn, changeSort };
}
