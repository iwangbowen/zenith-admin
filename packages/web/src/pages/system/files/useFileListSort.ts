import type { TableProps } from '@douyinfe/semi-ui/lib/es/table';
import { enumValueOf } from '@zenith/shared/core';
import type { ManagedFile } from '@zenith/shared/platform';
import type { FileListParams } from '@/hooks/queries/files';
import { useListUrl } from '@/hooks/useListUrl';

export function useFileListSort() {
  const fileUrl = useListUrl('list');
  const sortBy = enumValueOf(['size', 'createdAt', 'name'] as const, fileUrl.sortBy);
  const sortOrder = enumValueOf(['asc', 'desc'] as const, fileUrl.sortOrder);
  const fileSort = sortBy && sortOrder ? { sortBy, sortOrder } : {};
  const handleTableChange: NonNullable<TableProps<ManagedFile>['onChange']> = ({ extra, sorter }) => {
    if (extra?.changeType !== 'sorter' || !sorter) return;
    const { dataIndex, sortOrder } = sorter;
    if (dataIndex !== 'size' && dataIndex !== 'createdAt' && dataIndex !== 'originalName') return;
    const order = sortOrder === 'ascend' ? 'asc' : sortOrder === 'descend' ? 'desc' : undefined;
    fileUrl.update({
      sortBy: order ? (dataIndex === 'originalName' ? 'name' : dataIndex) : null,
      sortOrder: order,
      page: null,
    });
  };
  const columnSortOrder = (field: NonNullable<FileListParams['sortBy']>) => {
    if (fileSort.sortBy !== field) return false;
    return fileSort.sortOrder === 'asc' ? 'ascend' : 'descend';
  };
  return { fileSort, handleTableChange, columnSortOrder };
}
