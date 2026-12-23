import { useCallback, useMemo } from 'react';
import { Typography } from '@douyinfe/semi-ui';
import type { DbAdminColumn, RetentionPolicy } from '@zenith/shared/ops';
import type { DataGridColumn, SortState } from '@/components/data-grid';
import { TableDataSheet, type TableDataSheetPage, type TableDataSheetQuery } from '@/components/table-data';
import { fetchRetentionPolicyRows } from '@/hooks/queries/retention';

const { Text } = Typography;

function toGridColumns(columns: DbAdminColumn[]): DataGridColumn[] {
  return columns.map((column) => ({
    name: column.name,
    dataType: column.dataType,
    isPrimaryKey: column.isPrimaryKey,
    pinned: column.isPrimaryKey,
    nullable: column.isNullable,
    comment: column.comment,
    enumValues: column.enumValues,
  }));
}

interface Props {
  policy: RetentionPolicy | null;
  visible: boolean;
  onClose: () => void;
}

/**
 * 保留策略目标表只读预览：表名由服务端按 policyKey 解析，
 * 前端只传策略键，不传物理表名。
 */
export default function RetentionTableDataSheet({ policy, visible, onClose }: Props) {
  const loadPage = useCallback(
    async (query: TableDataSheetQuery): Promise<TableDataSheetPage | null> => {
      if (!policy) return null;
      const data = await fetchRetentionPolicyRows(policy.key, query);
      return {
        list: data.list,
        total: data.total,
        columns: toGridColumns(data.columns),
      };
    },
    [policy],
  );

  const initialSort = useMemo<SortState | null>(
    () => (policy ? { column: policy.timeColumn, dir: 'desc' } : null),
    [policy],
  );

  return (
    <TableDataSheet
      visible={visible}
      onClose={onClose}
      title={policy ? `查看数据 · ${policy.title}` : '查看数据'}
      subtitle={
        policy && (
          <>
            数据表 <Text code>{policy.tableName}</Text>
            {' · '}
            默认按 <Text code>{policy.timeColumn}</Text> 倒序
          </>
        )
      }
      identity={policy?.key ?? ''}
      loadPage={loadPage}
      initialSort={initialSort}
      storageKey={policy ? `retention:grid:${policy.tableName}` : undefined}
      emptyText="该表暂无数据"
      searchPlaceholder="全列模糊搜索…"
    />
  );
}
