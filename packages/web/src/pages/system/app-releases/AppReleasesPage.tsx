import { appReleaseSortFields } from '@zenith/shared/ops';
/**
 * 应用版本管理页。
 *
 * Tab「版本管理」：应用（对话框内维护）→ 版本（主表格，状态机 draft → published → revoked）
 * → 制品（抽屉内上传 / 外链）。
 * Tab「统计图表」：检查 / 下载 / 安装回执的升级看板（趋势、平台分布、版本分布）。
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Col, Empty, Form, Modal, Row, Select, Skeleton, Space, TabPane, Tabs, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import {
  Activity,
  CheckCircle2,
  Download,
  MonitorSmartphone,
  Settings2,
  XCircle,
} from 'lucide-react';
import {
  APP_ARCH_LABELS,
  APP_KIND_LABELS,
  APP_PLATFORM_LABELS,
  APP_PLATFORM_OPTIONS,
  APP_RELEASE_CHANNEL_LABELS,
  APP_RELEASE_CHANNEL_OPTIONS,
  APP_RELEASE_STATUS_LABELS,
  APP_RELEASE_STATUS_OPTIONS,
  APP_PLATFORMS,
  APP_RELEASE_CHANNELS,
  APP_RELEASE_STATUSES,
  DEVICE_SUBJECT_TYPES,
  type AppPlatform,
  type AppRelease,
  type AppReleaseChannel,
  type AppReleaseStatus,
  type ClientDevice,
  type CreateAppReleaseInput,
} from '@zenith/shared/ops';
import { enumValueOf } from '@zenith/shared/core';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { CreateButton, RefreshButton } from '@/components/toolbar-controls';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { FormSliderInput } from '@/components/SliderInput';
import {
  BarChart,
  LineChart,
  PieChart,
  chartOptions,
  makeBarSpec,
  makeLineSpec,
  makePieSpec,
  useChartPalette,
  ChartCard,
  StatCard,
  StatGrid,
} from '@/components/charts';
import { EMPTY_PLACEHOLDER, createdAtColumn, dateTimeColumn, renderEllipsis, useServerTableSort } from '@/utils/table-columns';
import { useEditModal } from '@/hooks/useEditModal';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import {
  appReleaseKeys,
  clientDeviceKeys,
  useAllClientApps,
  useAppReleaseDetail,
  useAppReleaseList,
  useAppReleaseStats,
  useClientDeviceList,
  useDeleteAppReleases,
  useDeleteClientDevice,
  usePublishAppRelease,
  useRevokeAppRelease,
  useSaveAppRelease,
  useUnbindDevicePush,
} from '@/hooks/queries/app-releases';
import { shortDate } from '@/utils/date';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';
import { AppsManageModal, ArtifactsSheet, CHANNEL_TAG_COLORS, RolloutModal, STATUS_TAG_COLORS } from './AppReleaseModals';

const { Text } = Typography;



// ─── 版本管理 Tab ─────────────────────────────────────────────────────────────

interface SearchParams {
  appId?: number;
  channel?: string;
  status?: string;
  keyword: string;
}

const defaultSearchParams: SearchParams = { appId: undefined, channel: undefined, status: undefined, keyword: '' };

function ReleaseManageTab({ active }: { active: boolean }) {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { sort, sortColumn, changeSort } = useServerTableSort(appReleaseSortFields);
  const {
    page, pageSize, buildPagination, resetPage,
    bind, bindKeyword, submittedParams,
    handleSearch, handleReset,
  } = useListSearch<SearchParams>({ defaults: defaultSearchParams, listKey: appReleaseKeys.lists });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    appId: submittedParams.appId,
    channel: enumValueOf(APP_RELEASE_CHANNELS, submittedParams.channel),
    status: enumValueOf(APP_RELEASE_STATUSES, submittedParams.status),
    keyword: submittedParams.keyword,
  });

  const listQuery = useAppReleaseList({ page, pageSize, ...filterQuery, ...sort }, active);

  const appsQuery = useAllClientApps(active);
  const apps = useMemo(() => appsQuery.data ?? [], [appsQuery.data]);
  const appById = useMemo(() => new Map(apps.map((a) => [a.id, a])), [apps]);
  const appOptions = apps.map((a) => ({ value: a.id, label: `${a.name} · ${APP_KIND_LABELS[a.kind]}` }));

  const modal = useEditModal<AppRelease, Partial<CreateAppReleaseInput>>({
    entityName: '版本',
    save: useSaveAppRelease(),
    useDetail: useAppReleaseDetail,
    defaults: { channel: 'stable', mandatory: false, rolloutPercent: 100 },
    toValues: (r) => ({
      appId: r.appId,
      channel: r.channel,
      version: r.version,
      minVersion: r.minVersion ?? '',
      rolloutPercent: r.rolloutPercent,
      mandatory: r.mandatory,
      notes: r.notes ?? '',
    }),
    // minVersion 留空须转 null（后端 semver 校验拒绝空串）
    beforeSave: (values) => ({
      ...values,
      version: typeof values.version === 'string' ? values.version.trim() : values.version,
      minVersion: typeof values.minVersion === 'string' && values.minVersion.trim() ? values.minVersion.trim() : null,
    }),
  });

  const publishMutation = usePublishAppRelease();
  const revokeMutation = useRevokeAppRelease();
  const deleteMutation = useDeleteAppReleases();

  const [appsModalVisible, setAppsModalVisible] = useState(false);
  const [artifactReleaseId, setArtifactReleaseId] = useState<number | null>(null);
  const [rolloutRelease, setRolloutRelease] = useState<AppRelease | null>(null);

  const canUpdate = hasPermission('system:app-release:update');
  const canPublish = hasPermission('system:app-release:publish');

  function confirmPublish(record: AppRelease) {
    Modal.confirm({
      title: `确认发布 v${record.version}？`,
      content: '发布后该版本立即对客户端可见（按灰度比例放量）',
      onOk: async () => {
        await publishMutation.mutateAsync({ params: { id: record.id } });
        Toast.success('发布成功');
      },
    });
  }

  function confirmRevoke(record: AppRelease) {
    Modal.confirm({
      title: `确认撤回 v${record.version}？`,
      content: '撤回后客户端将不再收到该版本，已下载的不受影响',
      onOk: async () => {
        await revokeMutation.mutateAsync({ params: { id: record.id } });
        Toast.success('已撤回');
      },
    });
  }

  const columns: ColumnProps<AppRelease>[] = [
    {
      title: '版本号', dataIndex: 'version', width: 120, ...sortColumn('version'),
      render: (v: string) => <Text strong>{v}</Text>,
    },
    { title: '应用', dataIndex: 'appName', minWidth: 140, render: renderEllipsis },
    {
      title: '渠道', dataIndex: 'channel', width: 90,
      render: (v: AppReleaseChannel, record: AppRelease) => appById.get(record.appId)?.kind === 'service'
        ? EMPTY_PLACEHOLDER
        : <Tag color={CHANNEL_TAG_COLORS[v]} size="small">{APP_RELEASE_CHANNEL_LABELS[v]}</Tag>,
    },
    {
      title: '强制更新', dataIndex: 'mandatory', width: 130,
      render: (v: boolean, record: AppRelease) => {
        if (appById.get(record.appId)?.kind === 'service') return EMPTY_PLACEHOLDER;
        return v || record.minVersion
          ? <Tag color="red" size="small">{v ? '强更' : `< ${record.minVersion} 强更`}</Tag>
          : EMPTY_PLACEHOLDER;
      },
    },
    {
      title: '灰度', dataIndex: 'rolloutPercent', width: 80,
      render: (v: number, record: AppRelease) => appById.get(record.appId)?.kind === 'service' ? EMPTY_PLACEHOLDER : (v === 100 ? '全量' : `${v}%`),
    },
    { title: '制品数', dataIndex: 'artifactCount', width: 80 },
    dateTimeColumn('发布时间', 'publishedAt', { empty: '未发布' }),
    { ...createdAtColumn, ...sortColumn('createdAt') },
    {
      title: '状态', dataIndex: 'status', width: 90, fixed: 'right',
      render: (v: AppReleaseStatus) => <Tag color={STATUS_TAG_COLORS[v]} size="small">{APP_RELEASE_STATUS_LABELS[v]}</Tag>,
    },
    createOperationColumn<AppRelease>({
      width: 220,
      desktopInlineKeys: ['artifacts', 'deploy', 'edit'],
      actions: (record) => [
        { key: 'artifacts', label: '制品', onClick: () => setArtifactReleaseId(record.id) },
        ...(appById.get(record.appId)?.kind === 'service' && record.status === 'published' ? [{
          key: 'deploy', label: '部署', onClick: () => navigate(`/system/deploy?tab=records&release=${record.id}`),
        }] : []),
        ...(canUpdate ? [{ key: 'edit', label: '编辑', onClick: () => modal.openEdit(record) }] : []),
        ...(canPublish && record.status !== 'published' ? [{
          key: 'publish', label: '发布', onClick: () => confirmPublish(record),
        }] : []),
        ...(canPublish && record.status === 'published' ? [{
          key: 'revoke', label: '撤回', onClick: () => confirmRevoke(record),
        }] : []),
        ...(canUpdate && record.status === 'published' ? [{
          key: 'rollout', label: '灰度', onClick: () => setRolloutRelease(record),
        }] : []),
        deleteAction({
          hidden: !hasPermission('system:app-release:delete') || record.status === 'published',
          title: `确定要删除版本 v${record.version} 吗？`,
          content: '版本下的制品文件将一并删除，不可恢复',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  const isEditLocked = modal.isEdit && modal.editing?.status !== 'draft';

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索版本号 / 更新日志..." {...bindKeyword('keyword')} />}
        filters={<>
          <FilterSelect
            placeholder="全部应用"
            items={appOptions}
            {...bind('appId')}
            width={160}
          />
          <FilterSelect
            placeholder="全部渠道"
            items={APP_RELEASE_CHANNEL_OPTIONS}
            {...bind('channel')}
          />
          <StatusSelect
            items={APP_RELEASE_STATUS_OPTIONS}
            {...bind('status')}
          />
        </>}
        onSearch={handleSearch}
        onReset={handleReset}
        actions={(
          <Button icon={<Settings2 size={14} />} theme="light" onClick={() => setAppsModalVisible(true)}>应用管理</Button>
        )}
        create={<CreateButton permission="system:app-release:create" onClick={modal.openCreate}>新增版本</CreateButton>}
        filterTitle="筛选条件"
      />

      <ConfigurableTable<AppRelease>
        columns={columns}
        empty="暂无版本，点击「新增版本」创建草稿"
        onChange={(change) => changeSort(change, resetPage)}
        {...listTableProps(listQuery, { pagination: buildPagination })}
      />

      <EditFormModal modal={modal} width={660}>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select field="appId" label="所属应用" style={{ width: '100%' }}
              optionList={appOptions} disabled={modal.isEdit}
              rules={[{ required: true, message: '请选择应用' }]} />
          </Col>
          <Col span={12}>
            <Form.Select field="channel" label="渠道" style={{ width: '100%' }}
              optionList={APP_RELEASE_CHANNEL_OPTIONS} disabled={isEditLocked} />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input field="version" label="版本号" placeholder="如 1.86.0" disabled={isEditLocked}
              rules={[
                { required: true, message: '版本号不能为空' },
                { pattern: /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/, message: '须为 semver 格式，如 1.2.3' },
              ]} />
          </Col>
          <Col span={12}>
            <Form.Input field="minVersion" label="最低版本" placeholder="低于该版本强制更新（选填）"
              rules={[{ pattern: /^$|^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/, message: '须为 semver 格式' }]} />
          </Col>
        </Row>
        <FormSliderInput field="rolloutPercent" label="灰度比例" min={0} max={100} suffix="%" />
        <Form.Switch field="mandatory" label="强制更新" />
        <Form.TextArea field="notes" label="更新日志" placeholder="支持 Markdown，客户端更新弹窗展示" rows={5} maxCount={20000} />
      </EditFormModal>

      <AppsManageModal visible={appsModalVisible} onClose={() => setAppsModalVisible(false)} />
      <ArtifactsSheet releaseId={artifactReleaseId} onClose={() => setArtifactReleaseId(null)} />
      <RolloutModal release={rolloutRelease} onClose={() => setRolloutRelease(null)} />
    </>
  );
}

// ─── 统计图表 Tab ─────────────────────────────────────────────────────────────

const DAYS_OPTIONS = [
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
];

function ReleaseStatsTab({ active }: { active: boolean }) {
  const palette = useChartPalette();
  const appsQuery = useAllClientApps(active);
  const apps = (appsQuery.data ?? []).filter((a) => a.kind === 'client');
  const [selectedAppId, setSelectedAppId] = useState<number>();
  const appId = selectedAppId ?? apps[0]?.id;
  const [days, setDays] = useState(30);

  const statsQuery = useAppReleaseStats(active ? appId : undefined, days);
  const stats = statsQuery.data ?? null;
  const loading = statsQuery.isFetching;

  const trendSpec = useMemo(() => makeLineSpec({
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
  }), [stats, palette]);

  const platformData = useMemo(() => (stats?.platforms ?? []).map((p) => ({
    name: APP_PLATFORM_LABELS[p.platform],
    value: p.count,
  })), [stats]);
  const platformSpec = useMemo(() => makePieSpec({
    data: platformData,
    categoryField: 'name',
    valueField: 'value',
    donut: true,
    palette,
    label: 'percent',
    valueUnit: '次',
  }), [platformData, palette]);

  const versionSpec = useMemo(() => makeBarSpec({
    data: stats?.versions ?? [],
    xField: 'version',
    series: [{ field: 'devices', name: '设备数', color: '#13C2C2' }],
    palette,
    showLabel: true,
    tooltip: { value: (v) => `${v} 台设备` },
  }), [stats, palette]);

  const statItems = [
    { key: 'checks', label: '检查次数', icon: <Activity size={19} />, color: '#4A90E2', value: stats?.totals.checks },
    { key: 'downloads', label: '下载次数', icon: <Download size={19} />, color: '#722ED1', value: stats?.totals.downloads },
    { key: 'devices', label: '活跃设备', icon: <MonitorSmartphone size={19} />, color: '#13C2C2', value: stats?.totals.devices },
    { key: 'installSuccess', label: '安装成功', icon: <CheckCircle2 size={19} />, color: '#52C41A', value: stats?.totals.installSuccess },
    { key: 'installFail', label: '安装失败', icon: <XCircle size={19} />, color: '#F5222D', value: stats?.totals.installFail },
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

          <div className="chart-grid" style={{ marginTop: 12 }}>
            <ChartCard title="升级事件趋势" loading={loading} placeholder={chartSkeleton}>
              <LineChart {...trendSpec} options={chartOptions} height={240} />
            </ChartCard>
            <ChartCard
              title="平台分布（按检查请求）"
              loading={loading}
              placeholder={chartSkeleton}
              empty={platformData.length === 0 ? <Empty description="暂无检查数据" style={{ padding: '48px 0' }} /> : null}
            >
              <PieChart {...platformSpec} options={chartOptions} height={240} />
            </ChartCard>
          </div>

          <div className="chart-grid" style={{ marginTop: 12 }}>
            <ChartCard
              title="在网版本分布（按活跃设备）"
              loading={loading}
              placeholder={chartSkeleton}
              empty={(stats?.versions.length ?? 0) === 0 ? <Empty description="暂无设备版本数据" style={{ padding: '48px 0' }} /> : null}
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

const PUSH_BOUND_OPTIONS = [
  { value: 'true', label: '已绑定推送' },
];

interface DeviceSearchParams {
  appId?: number;
  platform?: string;
  subjectType?: string;
  pushBound?: string;
  keyword: string;
}

const defaultDeviceSearchParams: DeviceSearchParams = {
  appId: undefined, platform: undefined, subjectType: undefined, pushBound: undefined, keyword: '',
};

function DevicesTab({ active }: { active: boolean }) {
  const { hasPermission } = usePermission();
  const {
    page, pageSize, buildPagination,
    bind, bindKeyword, submittedParams,
    handleSearch, handleReset,
  } = useListSearch<DeviceSearchParams>({ defaults: defaultDeviceSearchParams, listKey: clientDeviceKeys.lists });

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
  const appOptions = (appsQuery.data ?? []).filter((a) => a.kind === 'client').map((a) => ({ value: a.id, label: a.name }));

  const unbindMutation = useUnbindDevicePush();
  const deleteMutation = useDeleteClientDevice();
  const canUpdate = hasPermission('system:app-release:update');

  const columns: ColumnProps<ClientDevice>[] = [
    { title: '设备标识', dataIndex: 'deviceId', minWidth: 180, render: renderEllipsis },
    { title: '应用', dataIndex: 'appName', width: 130, render: renderEllipsis },
    {
      title: '平台', dataIndex: 'platform', width: 100,
      render: (v: AppPlatform, record: ClientDevice) => (
        <>{APP_PLATFORM_LABELS[v]}{record.arch ? ` / ${APP_ARCH_LABELS[record.arch]}` : ''}</>
      ),
    },
    { title: '设备型号', dataIndex: 'deviceModel', width: 140, render: renderEllipsis },
    {
      title: '客户端版本', dataIndex: 'appVersion', width: 110,
      render: (v: string | null) => v ?? EMPTY_PLACEHOLDER,
    },
    {
      title: '绑定人', dataIndex: 'subjectName', width: 130,
      render: (_: unknown, record: ClientDevice) => (record.subjectType
        ? <Tag color={record.subjectType === 'user' ? 'blue' : 'cyan'} size="small">
            {record.subjectName ?? `${record.subjectType}#${record.subjectId}`}
          </Tag>
        : <Text type="tertiary">匿名</Text>),
    },
    {
      title: '推送', dataIndex: 'pushRegistrationId', width: 90,
      render: (v: string | null, record: ClientDevice) => (v
        ? <Tag color={record.pushEnabled ? 'green' : 'grey'} size="small">{record.pushEnabled ? '已绑定' : '已关闭'}</Tag>
        : EMPTY_PLACEHOLDER),
    },
    dateTimeColumn('最近活跃', 'lastActiveAt'),
    createdAtColumn,
    createOperationColumn<ClientDevice>({
      width: 180,
      actions: (record) => [
        ...(canUpdate && (record.pushRegistrationId || record.subjectType) ? [{
          key: 'unbind', label: '解绑推送',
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
        }] : []),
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
        filters={<>
          <FilterSelect
            placeholder="全部应用"
            items={appOptions}
            {...bind('appId')}
            width={160}
          />
          <FilterSelect
            placeholder="全部平台"
            items={APP_PLATFORM_OPTIONS}
            {...bind('platform')}
          />
          <FilterSelect
            placeholder="全部绑定人类型"
            items={SUBJECT_TYPE_OPTIONS}
            {...bind('subjectType')}
            width={140}
          />
          <FilterSelect
            placeholder="全部推送绑定"
            width={130}
            items={PUSH_BOUND_OPTIONS}
            {...bind('pushBound')}
          />
        </>}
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

// ─── 页面入口 ─────────────────────────────────────────────────────────────────

export default function AppReleasesPage() {
  const [activeTab, setActiveTab] = useUrlTabState(['manage', 'stats', 'devices'] as const, 'manage');

  return (
    <div className="page-container page-tabs-page zx-flat-panels">
      <Tabs
        collapsible="auto"
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as typeof activeTab)}
        type="line"
        lazyRender
        keepDOM={false}
      >
        <TabPane tab="版本管理" itemKey="manage">
          <ReleaseManageTab active={activeTab === 'manage'} />
        </TabPane>
        <TabPane tab="统计分析" itemKey="stats">
          <ReleaseStatsTab active={activeTab === 'stats'} />
        </TabPane>
        <TabPane tab="设备" itemKey="devices">
          <DevicesTab active={activeTab === 'devices'} />
        </TabPane>
      </Tabs>
    </div>
  );
}
