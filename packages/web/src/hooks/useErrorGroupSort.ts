import { useCallback, useState } from 'react';
import type { TableProps } from '@douyinfe/semi-ui/lib/es/table';
import { errorGroupSortFields, type ErrorGroup, type ErrorGroupSort } from '@zenith/shared/analytics';
import { enumValueOf } from '@zenith/shared/core';

export function useErrorGroupSort(resetPage: () => void) {
  const [sort, setSort] = useState<ErrorGroupSort>({});

  const onSortChange: TableProps<ErrorGroup>['onChange'] = ({ extra, sorter }) => {
    if (extra?.changeType !== 'sorter' || !sorter) return;
    const sortBy = enumValueOf(errorGroupSortFields, sorter.dataIndex);
    if (!sortBy) return;
    const order = sorter.sortOrder === 'ascend' ? 'asc' : sorter.sortOrder === 'descend' ? 'desc' : undefined;
    setSort(order ? { sortBy, sortOrder: order } : {});
    resetPage();
  };

  const sortColumn = useCallback((field: NonNullable<ErrorGroupSort['sortBy']>) => ({
    sorter: true,
    sortOrder: sort.sortBy === field ? (sort.sortOrder === 'asc' ? 'ascend' : 'descend') : false,
  } as const), [sort]);

  return { sort, sortColumn, onSortChange };
}
