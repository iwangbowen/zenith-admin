import type { ReactNode } from 'react';
import type { Data } from '@douyinfe/semi-ui/lib/es/table';
import type { UseQueryResult } from '@tanstack/react-query';
import ConfigurableTable from '@/components/ConfigurableTable';
import { listTableProps } from '@/components/list-page';
import { usePagination } from '@/hooks/usePagination';

type PaginatedData<T> = { list: T[]; total: number };

interface OpenPlatformPaginatedTabProps<T extends Data> {
  /** 每个页签使用独立的列表状态 key，避免不同页签互相串页码 */
  urlKey: string;
  /** 作用域（应用 id / clientId）变化时回到第 1 页 */
  resetKey?: unknown;
  useList: (page: number, pageSize: number) => UseQueryResult<PaginatedData<T>>;
  columns: React.ComponentProps<typeof ConfigurableTable<T>>['columns'];
  rowKey: React.ComponentProps<typeof ConfigurableTable<T>>['rowKey'];
  empty: ReactNode;
  pageSize?: number;
}

export function OpenPlatformPaginatedTab<T extends Data>({
  urlKey,
  resetKey,
  useList,
  columns,
  rowKey,
  empty,
  pageSize: initialPageSize = 10,
}: OpenPlatformPaginatedTabProps<T>) {
  const { page, pageSize, buildPagination } = usePagination({
    pageSize: initialPageSize,
    urlKey,
    resetKey,
  });
  const query = useList(page, pageSize);

  return (
    <ConfigurableTable<T>
      columns={columns}
      {...listTableProps(query, { rowKey, empty, pagination: buildPagination })}
    />
  );
}
