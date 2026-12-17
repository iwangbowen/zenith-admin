import { Empty, Space, Spin, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { renderEllipsis } from '@/utils/table-columns';
import {
  ColumnInfo,
  ForeignKeyInfo,
  IndexInfo,
  TableStructure,
} from './db-admin-helpers';

const { Text } = Typography;

const structureColumns: ColumnProps<ColumnInfo>[] = [
  { title: '列名', dataIndex: 'name', width: 200, render: (v: string, r) => (
    <Space>
      <Text strong>{v}</Text>
      {r.isPrimaryKey && <Tag color="orange" size="small">PK</Tag>}
    </Space>
  )},
  { title: '类型', dataIndex: 'dataType', width: 180 },
  { title: '可空', dataIndex: 'isNullable', width: 80, render: (v: boolean) => v ? '是' : '否' },
  { title: '默认值', dataIndex: 'defaultValue', width: 180, render: renderEllipsis },
  { title: '注释', dataIndex: 'comment', render: renderEllipsis },
];

const indexColumns: ColumnProps<IndexInfo>[] = [
  { title: '索引名', dataIndex: 'name' },
  { title: '列', dataIndex: 'columns', render: (v: string[]) => v.join(', ') },
  { title: '类型', render: (_, r) => (
    <Space>
      {r.isPrimary && <Tag color="orange" size="small">PRIMARY</Tag>}
      {r.isUnique && !r.isPrimary && <Tag color="blue" size="small">UNIQUE</Tag>}
      {!r.isUnique && !r.isPrimary && <Tag size="small">INDEX</Tag>}
    </Space>
  )},
];

const fkColumns: ColumnProps<ForeignKeyInfo>[] = [
  { title: '约束名', dataIndex: 'name' },
  { title: '本表列', dataIndex: 'columns', render: (v: string[]) => v.join(', ') },
  { title: '引用表', render: (_, r) => `${r.referencedSchema}.${r.referencedTable}` },
  { title: '引用列', dataIndex: 'referencedColumns', render: (v: string[]) => v.join(', ') },
  { title: 'ON DELETE', dataIndex: 'onDelete', width: 120 },
  { title: 'ON UPDATE', dataIndex: 'onUpdate', width: 120 },
];

interface StructureTabProps {
  structure: TableStructure | null;
  loading: boolean;
}

export function TableStructureTabContent({ structure, loading }: StructureTabProps) {
  if (loading) return <Spin />;
  if (!structure) return null;
  return (
    <ConfigurableTable<ColumnInfo>
      bordered
      columns={structureColumns}
      dataSource={structure.columns}
      rowKey="name"
      pagination={false}
      size="small"
    />
  );
}

export function TableIndexesTabContent({ structure, loading }: StructureTabProps) {
  if (loading) return <Spin />;
  if (!structure) return null;
  if (structure.indexes.length === 0) {
    return <Empty title="无索引" />;
  }
  return (
    <ConfigurableTable<IndexInfo>
      bordered
      columns={indexColumns}
      dataSource={structure.indexes}
      rowKey="name"
      pagination={false}
      size="small"
    />
  );
}

export function TableForeignKeysTabContent({ structure, loading }: StructureTabProps) {
  if (loading) return <Spin />;
  if (!structure) return null;
  if (structure.foreignKeys.length === 0) {
    return <Empty title="无外键" />;
  }
  return (
    <ConfigurableTable<ForeignKeyInfo>
      bordered
      columns={fkColumns}
      dataSource={structure.foreignKeys}
      rowKey="name"
      pagination={false}
      size="small"
    />
  );
}
