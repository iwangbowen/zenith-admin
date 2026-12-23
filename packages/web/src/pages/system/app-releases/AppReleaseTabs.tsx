import { useMemo, useState } from 'react';
import { Empty, Modal, Select, Skeleton, Space, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Activity, CheckCircle2, Download, MonitorSmartphone, XCircle } from 'lucide-react';
import {
  APP_ARCH_LABELS,
  APP_PLATFORM_LABELS,
  APP_PLATFORM_OPTIONS,
  APP_PLATFORMS,
  DEVICE_SUBJECT_TYPES,
  type AppPlatform,
  type ClientDevice,
} from '@zenith/shared/ops';
import { enumValueOf } from '@zenith/shared/core';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { FilterSelect, KeywordInput } from '@/components/search-filters';
import { RefreshButton } from '@/components/toolbar-controls';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import {
  BarChart,
  ChartCard,
  LineChart,
  PieChart,
  StatCard,
  StatGrid,
  StatGridSkeleton,
  chartOptions,
  makeBarSpec,
  makeLineSpec,
  makePieSpec,
  useChartPalette,
} from '@/components/charts';
import { EMPTY_PLACEHOLDER, createdAtColumn, dateTimeColumn, renderEllipsis } from '@/utils/table-columns';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import {
  clientDeviceKeys,
  useAllClientApps,
  useAppReleaseStats,
  useClientDeviceList,
  useDeleteClientDevice,
  useUnbindDevicePush,
} from '@/hooks/queries/app-releases';
import { shortDate } from '@/utils/date';

const { Text } = Typography;

/** 应用版本管理的统计图表与设备页签（原 AppReleasesPage.tsx 内嵌）。 */
// ─── 统计图表 Tab ─────────────────────────────────────────────────────────────

const DAYS_OPTIONS = [
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
];

export function ReleaseStatsTab({ active }: { active: boolean }) {
  const palette = useChartPalette();
  const appsQuery = useAllClientApps(active);
  const apps = (appsQuery.data ?? []).filter((a) => a.kind === 'client');
  const [selectedAppId, setSelectedAppId] = useState<number>();
  const appId = selectedAppId ?? apps[0]?.id;
  const [days, setDays] = useState(30);

  const statsQuery = useAppReleaseStats(active ? appId : undefined, days);
  const stats = statsQuery.data ?? null;
  const loading = statsQuery.isFetching;

  const trendSpec = useMemo(
    () =>
      makeLineSpec({
        data: stats?.trend ?? [],
        xField: 'date',
        series: [
          { field: 'checks', name: '检查更新', color: '#4A90E2' },
          { field: 'downloads', name: '下载', color: '#722ED1' },
          { field: 'installSuccess', name: '安装成功', color: '#52C41A' },
          { field: 'installFail', name: '安装失败', color: '#F5222D' },
        ],
        palette,
        axis: { xLabel: shortDate },
      }),
    [stats, palette],
  );

  const platformData = useMemo(
    () =>
      (stats?.platforms ?? []).map((p) => ({
        name: APP_PLATFORM_LABELS[p.platform],
        value: p.count,
      })),
    [stats],
  );
  const platformSpec = useMemo(
    () =>
      makePieSpec({
        data: platformData,
        categoryField: 'name',
        valueField: 'value',
        donut: true,
        palette,
        label: 'percent',
        valueUnit: '次',
      }),
    [platformData, palette],
  );

  const versionSpec = useMemo(
    () =>
      makeBarSpec({
        data: stats?.versions ?? [],
        xField: 'version',
        series: [{ field: 'devices', name: '设备数', color: '#13C2C2' }],
        palette,
        showLabel: true,
        tooltip: { value: (v) => `${v} 台设备` },
      }),
    [stats, palette],
  );

  const statItems = [
    { key: 'checks', label: '检查次数', icon: <Activity size={19} />, color: '#4A90E2', value: stats?.totals.checks },
    {
      key: 'downloads',
      label: '下载次数',
      icon: <Download size={19} />,
      color: '#722ED1',
      value: stats?.totals.downloads,
    },
    {
      key: 'devices',
      label: '活跃设备',
      icon: <MonitorSmartphone size={19} />,
      color: '#13C2C2',
      value: stats?.totals.devices,
    },
    {
      key: 'installSuccess',
      label: '安装成功',
      icon: <CheckCircle2 size={19} />,
      color: '#52C41A',
      value: stats?.totals.installSuccess,
    },
    {
      key: 'installFail',
      label: '安装失败',
      icon: <XCircle size={19} />,
      color: '#F5222D',
      value: stats?.totals.installFail,
    },
  ];

  const chartSkeleton = (
    <Skeleton
      active
      loading
      placeholder={<Skeleton.Image style={{ height: 240, width: '100%' }} />}
      style={{ width: '100%' }}
    />
  );

  return (
    <>
      <Space style={{ marginBottom: 12 }} spacing={8} wrap>
        <Select
          prefix="应用"
          placeholder="选择应用"
          value={appId}
          onChange={(v) => setSelectedAppId(v as number)}
          optionList={apps.map((a) => ({ value: a.id, label: a.name }))}
          style={{ width: 200 }}
        />
        <Select value={days} onChange={(v) => setDays(v as number)} optionList={DAYS_OPTIONS} style={{ width: 120 }} />
        <RefreshButton onClick={() => void statsQuery.refetch()} loading={loading} />
      </Space>

      {appId === undefined ? (
        <Empty description="暂无应用，请先在「版本管理」中创建应用" style={{ marginTop: 60 }} />
      ) : (
        <>
          {statsQuery.isLoading ? (
            <StatGridSkeleton count={5} minItemWidth={170} />
          ) : (
            <StatGrid minItemWidth={170}>
              {statItems.map((item) => (
                <StatCard
                  key={item.key}
                  title={item.label}
                  value={item.value ?? EMPTY_PLACEHOLDER}
                  icon={item.icon}
                  accent={item.color}
                />
              ))}
            </StatGrid>
          )}

          <div className="chart-grid" style={{ marginTop: 12 }}>
            <ChartCard title="升级事件趋势" loading={statsQuery.isLoading} placeholder={chartSkeleton}>
              <LineChart {...trendSpec} options={chartOptions} height={240} />
            </ChartCard>
            <ChartCard
              title="平台分布（按检查请求）"
              loading={statsQuery.isLoading}
              placeholder={chartSkeleton}
              empty={
                platformData.length === 0 ? <Empty description="暂无检查数据" style={{ padding: '48px 0' }} /> : null
              }
            >
              <PieChart {...platformSpec} options={chartOptions} height={240} />
            </ChartCard>
          </div>

          <div className="chart-grid" style={{ marginTop: 12 }}>
            <ChartCard
              title="在网版本分布（按活跃设备）"
              loading={statsQuery.isLoading}
              placeholder={chartSkeleton}
              empty={
                (stats?.versions.length ?? 0) === 0 ? (
                  <Empty description="暂无设备版本数据" style={{ padding: '48px 0' }} />
                ) : null
              }
            >
              <BarChart {...versionSpec} options={chartOptions} height={240} />
            </ChartCard>
          </div>
        </>
      )}
    </>
  );
}

// ─── 设备 Tab（统一设备中心:升级心跳与推送绑定共用的设备档案）──────────────────

const SUBJECT_TYPE_OPTIONS = [
  { value: 'user', label: '系统用户' },
  { value: 'member', label: '会员' },
];

const PUSH_BOUND_OPTIONS = [{ value: 'true', label: '已绑定推送' }];

interface DeviceSearchParams {
  appId?: number;
  platform?: string;
  subjectType?: string;
  pushBound?: string;
  keyword: string;
}

const defaultDeviceSearchParams: DeviceSearchParams = {
  appId: undefined,
  platform: undefined,
  subjectType: undefined,
  pushBound: undefined,
  keyword: '',
};

export function DevicesTab({ active }: { active: boolean }) {
  const { hasPermission } = usePermission();
  const { page, pageSize, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<DeviceSearchParams>({
      urlKey: 'appReleaseTabs',
      defaults: defaultDeviceSearchParams,
      listKey: clientDeviceKeys.lists,
    });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    appId: submittedParams.appId,
    platform: enumValueOf(APP_PLATFORMS, submittedParams.platform),
    subjectType: enumValueOf(DEVICE_SUBJECT_TYPES, submittedParams.subjectType),
    pushBound: submittedParams.pushBound === undefined ? undefined : submittedParams.pushBound === 'true',
    keyword: submittedParams.keyword,
  });

  const listQuery = useClientDeviceList({ page, pageSize, ...filterQuery }, active);

  const appsQuery = useAllClientApps(active);
  const appOptions = (appsQuery.data ?? [])
    .filter((a) => a.kind === 'client')
    .map((a) => ({ value: a.id, label: a.name }));

  const unbindMutation = useUnbindDevicePush();
  const deleteMutation = useDeleteClientDevice();
  const canUpdate = hasPermission('system:app-release:update');

  const columns: ColumnProps<ClientDevice>[] = [
    { title: '设备标识', dataIndex: 'deviceId', minWidth: 180, render: renderEllipsis },
    { title: '应用', dataIndex: 'appName', width: 130, render: renderEllipsis },
    {
      title: '平台',
      dataIndex: 'platform',
      width: 100,
      render: (v: AppPlatform, record: ClientDevice) => (
        <>
          {APP_PLATFORM_LABELS[v]}
          {record.arch ? ` / ${APP_ARCH_LABELS[record.arch]}` : ''}
        </>
      ),
    },
    { title: '设备型号', dataIndex: 'deviceModel', width: 140, render: renderEllipsis },
    {
      title: '客户端版本',
      dataIndex: 'appVersion',
      width: 110,
      render: (v: string | null) => v ?? EMPTY_PLACEHOLDER,
    },
    {
      title: '绑定人',
      dataIndex: 'subjectName',
      width: 130,
      render: (_: unknown, record: ClientDevice) =>
        record.subjectType ? (
          <Tag color={record.subjectType === 'user' ? 'blue' : 'cyan'} size="small">
            {record.subjectName ?? `${record.subjectType}#${record.subjectId}`}
          </Tag>
        ) : (
          <Text type="tertiary">匿名</Text>
        ),
    },
    {
      title: '推送',
      dataIndex: 'pushRegistrationId',
      width: 90,
      render: (v: string | null, record: ClientDevice) =>
        v ? (
          <Tag color={record.pushEnabled ? 'green' : 'grey'} size="small">
            {record.pushEnabled ? '已绑定' : '已关闭'}
          </Tag>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    dateTimeColumn('最近活跃', 'lastActiveAt'),
    createdAtColumn,
    createOperationColumn<ClientDevice>({
      width: 180,
      actions: (record) => [
        ...(canUpdate && (record.pushRegistrationId || record.subjectType)
          ? [
              {
                key: 'unbind',
                label: '解绑推送',
                onClick: () => {
                  Modal.confirm({
                    title: `确认解绑设备「${record.deviceId}」的推送？`,
                    content: '解绑后该设备不再接收 App 推送,设备档案保留',
                    onOk: async () => {
                      await unbindMutation.mutateAsync({ params: { id: record.id } });
                      Toast.success('已解绑');
                    },
                  });
                },
              },
            ]
          : []),
        deleteAction({
          hidden: !hasPermission('system:app-release:delete'),
          title: `确定要删除设备「${record.deviceId}」的档案吗？`,
          content: '删除后该设备的活跃与版本信息将从统计中消失,下次心跳会重新登记',
          run: () => deleteMutation.mutateAsync({ params: { id: record.id } }),
        }),
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索设备标识 / 型号 / 版本..." {...bindKeyword('keyword')} />}
        filters={
          <>
            <FilterSelect placeholder="全部应用" items={appOptions} {...bind('appId')} width={160} />
            <FilterSelect placeholder="全部平台" items={APP_PLATFORM_OPTIONS} {...bind('platform')} />
            <FilterSelect
              placeholder="全部绑定人类型"
              items={SUBJECT_TYPE_OPTIONS}
              {...bind('subjectType')}
              width={140}
            />
            <FilterSelect placeholder="全部推送绑定" width={130} items={PUSH_BOUND_OPTIONS} {...bind('pushBound')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        filterTitle="筛选条件"
      />

      <ConfigurableTable<ClientDevice>
        columns={columns}
        empty="暂无设备,客户端检查更新或绑定推送后自动登记"
        {...listTableProps(listQuery, { pagination: buildPagination })}
      />
    </>
  );
}
