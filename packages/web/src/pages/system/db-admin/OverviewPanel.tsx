import { Button, Empty, Typography, Tag, Space } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import {
  BarChart,
  EmptyChart,
  chartOptions,
  makeBarSpec,
  useChartPalette,
  datumNumber,
  datumText,
  StatCard,
  StatGrid,
} from '@/components/charts';
import {
  RefreshCw,
  Database,
  Table as TableIcon,
  Eye,
  KeyRound,
  Network,
  Activity,
  HardDrive,
  Server,
} from 'lucide-react';
import { useDbAdminOverview } from '@/hooks/queries/db-admin';
import { formatUptime } from '@/utils/format';

const { Text } = Typography;

export interface OverviewTopTable {
  schema: string;
  name: string;
  sizeBytes: number;
  sizeText: string;
  rowEstimate: number;
}

export interface DbOverview {
  version: string;
  databaseName: string;
  databaseSize: number;
  databaseSizeText: string;
  schemaCount: number;
  tableCount: number;
  viewCount: number;
  indexCount: number;
  totalRowEstimate: number;
  activeConnections: number;
  maxConnections: number;
  startedAt: string | null;
  uptimeSeconds: number;
  topTables: OverviewTopTable[];
}

const BAR_COLORS = [
  '#3b82f6',
  '#06b6d4',
  '#8b5cf6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#14b8a6',
  '#6366f1',
  '#84cc16',
];

export function OverviewPanel({ onSelectTable }: Readonly<{ onSelectTable?: (schema: string, name: string) => void }>) {
  const overviewQuery = useDbAdminOverview();
  const data = overviewQuery.data ?? null;
  const loading = overviewQuery.isFetching;
  const palette = useChartPalette();

  const chartData = (data?.topTables ?? []).map((t, i) => ({
    label: t.name,
    full: `${t.schema}.${t.name}`,
    sizeMB: Number((t.sizeBytes / 1024 / 1024).toFixed(2)),
    sizeText: t.sizeText,
    rowEstimate: t.rowEstimate,
    __fill: BAR_COLORS[i % BAR_COLORS.length],
  }));

  const tableSpec = makeBarSpec({
    data: chartData,
    xField: 'label',
    series: [{ field: 'sizeMB', name: '大小', color: BAR_COLORS[0] }],
    palette,
    horizontal: true,
    categoryAxisWidth: 140,
    colorByDatum: (d) => datumText(d, '__fill') || BAR_COLORS[0],
    axis: { xLabel: (v) => `${v} MB` },
    tooltip: {
      value: (_v, _name, d) => `${datumText(d, 'sizeText')} · 约 ${datumNumber(d, 'rowEstimate').toLocaleString()} 行`,
    },
  });

  function handleBarClick(full?: string) {
    if (full && onSelectTable) {
      const [s, n] = full.split('.');
      onSelectTable(s, n);
    }
  }

  const connPercent =
    data && data.maxConnections > 0 ? Math.round((data.activeConnections / data.maxConnections) * 100) : 0;

  return (
    <div style={{ height: '100%', overflow: 'auto', padding: 4 }}>
      <Space style={{ marginBottom: 12 }}>
        <Button icon={<RefreshCw size={14} />} onClick={() => void overviewQuery.refetch()} loading={loading}>
          刷新
        </Button>
        {data && (
          <Text type="tertiary" size="small">
            <Server size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
            {data.databaseName} · PostgreSQL {data.version} · 已运行 {formatUptime(data.uptimeSeconds)}
            {data.startedAt ? `（自 ${data.startedAt}）` : ''}
          </Text>
        )}
      </Space>

      {!data &&
        (overviewQuery.isLoading ? (
          <PageLoading inline />
        ) : (
          <Empty title={overviewQuery.isError ? '数据库概览加载失败' : '暂无数据'} />
        ))}

      {data && (
        <>
          <StatGrid minItemWidth={170} style={{ marginBottom: 16 }}>
            <StatCard
              icon={<HardDrive size={15} />}
              title="数据库大小"
              value={data.databaseSizeText}
              accent="#3b82f6"
            />
            <StatCard
              icon={<TableIcon size={15} />}
              title="表"
              value={data.tableCount}
              sub={`约 ${data.totalRowEstimate.toLocaleString()} 行`}
              accent="#10b981"
            />
            <StatCard icon={<Eye size={15} />} title="视图 / 物化视图" value={data.viewCount} accent="#8b5cf6" />
            <StatCard icon={<KeyRound size={15} />} title="索引" value={data.indexCount} accent="#f59e0b" />
            <StatCard icon={<Network size={15} />} title="Schema" value={data.schemaCount} accent="#06b6d4" />
            <StatCard
              icon={<Activity size={15} />}
              title="活动连接"
              value={`${data.activeConnections} / ${data.maxConnections}`}
              sub={`占用 ${connPercent}%`}
              accent={connPercent > 80 ? '#ef4444' : '#14b8a6'}
            />
          </StatGrid>

          <div className="zx-panel">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <Database size={15} style={{ color: 'var(--semi-color-primary)' }} />
              <Text strong>占用空间 Top {chartData.length} 表</Text>
            </div>
            {chartData.length === 0 ? (
              <EmptyChart height={220} />
            ) : (
              <BarChart
                {...tableSpec}
                options={chartOptions}
                height={Math.max(220, chartData.length * 34)}
                onClick={(e) => handleBarClick((e?.datum as { full?: string } | undefined)?.full)}
              />
            )}
            <div style={{ marginTop: 8 }}>
              <Text type="tertiary" size="small">
                提示：点击柱状图或纵轴标签可跳转到对应表
              </Text>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

OverviewPanel.displayName = 'OverviewPanel';

export function KindTag({ kind }: Readonly<{ kind: 'table' | 'view' | 'matview' }>) {
  if (kind === 'view')
    return (
      <Tag size="small" color="violet">
        视图
      </Tag>
    );
  if (kind === 'matview')
    return (
      <Tag size="small" color="purple">
        物化视图
      </Tag>
    );
  return (
    <Tag size="small" color="blue">
      表
    </Tag>
  );
}
