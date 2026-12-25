import { EMPTY_PLACEHOLDER, renderCodeEllipsis, renderEllipsis } from '@/utils/table-columns';
import { type SqlMonitorQuery } from '@zenith/shared/platform';
import { type SqlMonitorQueriesParams } from '@/hooks/queries/sql-monitor';
import type { ColumnProps, TableProps } from '@douyinfe/semi-ui/lib/es/table';
import { Typography } from '@douyinfe/semi-ui';
import ConfigurableTable from '@/components/ConfigurableTable';

const { Text } = Typography;
const numberFormatter = new Intl.NumberFormat('zh-CN');

export function formatNumber(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? EMPTY_PLACEHOLDER : numberFormatter.format(value);
}

export function formatMs(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return EMPTY_PLACEHOLDER;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)} s`;
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(2)} ms`;
}

export function formatRatio(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? EMPTY_PLACEHOLDER : `${value.toFixed(2)}%`;
}

export function renderQueryText(value: string | null | undefined) {
  return value ? (
    <Text code className="sql-monitor-query-text" ellipsis={{ showTooltip: true }}>
      {value}
    </Text>
  ) : (
    <Text type="tertiary">{EMPTY_PLACEHOLDER}</Text>
  );
}

export function QueryTable({
  queries,
  loading,
  fetching,
  onRefresh,
  sort,
  onChange,
  emptyText = '暂无 SQL 统计',
}: Readonly<{
  queries: SqlMonitorQuery[];
  loading: boolean;
  fetching: boolean;
  onRefresh: () => void;
  sort?: Pick<SqlMonitorQueriesParams, 'sort' | 'sortOrder'>;
  onChange?: TableProps<SqlMonitorQuery>['onChange'];
  emptyText?: string;
}>) {
  const sortable = (field: SqlMonitorQueriesParams['sort']) =>
    onChange
      ? ({
          sorter: true,
          sortOrder:
            sort?.sort === field && sort?.sortOrder ? (sort.sortOrder === 'asc' ? 'ascend' : 'descend') : false,
        } as const)
      : {};
  const columns: ColumnProps<SqlMonitorQuery>[] = [
    {
      key: 'query',
      title: 'SQL 查询',
      dataIndex: 'query',
      minWidth: 360,
      render: (value: string | null) => renderQueryText(value),
    },
    { key: 'databaseName', title: '数据库', dataIndex: 'databaseName', width: 220, render: renderEllipsis },
    {
      key: 'queryId',
      title: 'Query ID',
      dataIndex: 'queryId',
      width: 190,
      render: (value: string) => renderCodeEllipsis(value),
    },
    {
      key: 'calls',
      title: '调用次数',
      dataIndex: 'calls',
      ...sortable('calls'),
      width: 120,
      align: 'right',
      render: (value: number) => formatNumber(value),
    },
    {
      key: 'totalMs',
      title: '总耗时',
      dataIndex: 'totalMs',
      ...sortable('totalMs'),
      width: 110,
      align: 'right',
      render: (value: number) => formatMs(value),
    },
    {
      key: 'meanMs',
      title: '平均耗时',
      dataIndex: 'meanMs',
      ...sortable('meanMs'),
      width: 120,
      align: 'right',
      render: (value: number) => formatMs(value),
    },
    {
      key: 'rows',
      title: '返回行数',
      dataIndex: 'rows',
      ...sortable('rows'),
      width: 120,
      align: 'right',
      render: (value: number) => formatNumber(value),
    },
    {
      key: 'cacheHitRatio',
      title: '缓存命中',
      dataIndex: 'cacheHitRatio',
      width: 105,
      align: 'right',
      render: (value: number | null) => formatRatio(value),
    },
  ];

  return (
    <ConfigurableTable<SqlMonitorQuery>
      rowKey="queryId"
      columns={columns}
      onChange={onChange}
      dataSource={queries}
      loading={loading}
      pagination={false}
      size="small"
      empty={emptyText}
      onRefresh={onRefresh}
      refreshLoading={fetching}
    />
  );
}
