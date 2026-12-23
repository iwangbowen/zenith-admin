import { appReleaseSortFields } from '@zenith/shared/ops';
/**
 * 应用版本管理页。
 *
 * Tab「版本管理」：应用（对话框内维护）→ 版本（主表格，状态机 draft → published → revoked）
 * → 制品（抽屉内上传 / 外链）。
 * Tab「统计图表」：检查 / 下载 / 安装回执的升级看板（趋势、平台分布、版本分布）。
 */
import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Button, Col, Form, Modal, Row, TabPane, Tabs, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Settings2 } from 'lucide-react';
import {
  APP_KIND_LABELS,
  APP_RELEASE_CHANNEL_LABELS,
  APP_RELEASE_CHANNEL_OPTIONS,
  APP_RELEASE_STATUS_LABELS,
  APP_RELEASE_STATUS_OPTIONS,
  APP_RELEASE_CHANNELS,
  APP_RELEASE_STATUSES,
  type AppRelease,
  type AppReleaseChannel,
  type AppReleaseStatus,
  type CreateAppReleaseInput,
} from '@zenith/shared/ops';
import { enumValueOf } from '@zenith/shared/core';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { CreateButton } from '@/components/toolbar-controls';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { FormSliderInput } from '@/components/SliderInput';
import {
  EMPTY_PLACEHOLDER,
  createdAtColumn,
  dateTimeColumn,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { useEditModal } from '@/hooks/useEditModal';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import {
  appReleaseKeys,
  useAllClientApps,
  useAppReleaseDetail,
  useAppReleaseList,
  useDeleteAppReleases,
  usePublishAppRelease,
  useRevokeAppRelease,
  useSaveAppRelease,
} from '@/hooks/queries/app-releases';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';
import {
  AppsManageModal,
  ArtifactsSheet,
  CHANNEL_TAG_COLORS,
  RolloutModal,
  STATUS_TAG_COLORS,
} from './AppReleaseModals';
import { DevicesTab, ReleaseStatsTab } from './AppReleaseTabs';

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
  const { sort, sortColumn, changeSort } = useServerTableSort(appReleaseSortFields, { urlKey: 'list' });
  const { page, pageSize, buildPagination, resetPage, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<SearchParams>({ urlKey: 'list', defaults: defaultSearchParams, listKey: appReleaseKeys.lists });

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
      title: '版本号',
      dataIndex: 'version',
      width: 120,
      ...sortColumn('version'),
      render: (v: string) => <Text strong>{v}</Text>,
    },
    { title: '应用', dataIndex: 'appName', minWidth: 140, render: renderEllipsis },
    {
      title: '渠道',
      dataIndex: 'channel',
      width: 90,
      render: (v: AppReleaseChannel, record: AppRelease) =>
        appById.get(record.appId)?.kind === 'service' ? (
          EMPTY_PLACEHOLDER
        ) : (
          <Tag color={CHANNEL_TAG_COLORS[v]} size="small">
            {APP_RELEASE_CHANNEL_LABELS[v]}
          </Tag>
        ),
    },
    {
      title: '强制更新',
      dataIndex: 'mandatory',
      width: 130,
      render: (v: boolean, record: AppRelease) => {
        if (appById.get(record.appId)?.kind === 'service') return EMPTY_PLACEHOLDER;
        return v || record.minVersion ? (
          <Tag color="red" size="small">
            {v ? '强更' : `< ${record.minVersion} 强更`}
          </Tag>
        ) : (
          EMPTY_PLACEHOLDER
        );
      },
    },
    {
      title: '灰度',
      dataIndex: 'rolloutPercent',
      width: 80,
      render: (v: number, record: AppRelease) =>
        appById.get(record.appId)?.kind === 'service' ? EMPTY_PLACEHOLDER : v === 100 ? '全量' : `${v}%`,
    },
    { title: '制品数', dataIndex: 'artifactCount', width: 80 },
    dateTimeColumn('发布时间', 'publishedAt', { empty: '未发布' }),
    { ...createdAtColumn, ...sortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      fixed: 'right',
      render: (v: AppReleaseStatus) => (
        <Tag color={STATUS_TAG_COLORS[v]} size="small">
          {APP_RELEASE_STATUS_LABELS[v]}
        </Tag>
      ),
    },
    createOperationColumn<AppRelease>({
      width: 220,
      desktopInlineKeys: ['artifacts', 'deploy', 'edit'],
      actions: (record) => [
        { key: 'artifacts', label: '制品', onClick: () => setArtifactReleaseId(record.id) },
        ...(appById.get(record.appId)?.kind === 'service' && record.status === 'published'
          ? [
              {
                key: 'deploy',
                label: '部署',
                onClick: () => void navigate({ href: `/system/deploy?tab=records&release=${record.id}` }),
              },
            ]
          : []),
        ...(canUpdate ? [{ key: 'edit', label: '编辑', onClick: () => modal.openEdit(record) }] : []),
        ...(canPublish && record.status !== 'published'
          ? [
              {
                key: 'publish',
                label: '发布',
                onClick: () => confirmPublish(record),
              },
            ]
          : []),
        ...(canPublish && record.status === 'published'
          ? [
              {
                key: 'revoke',
                label: '撤回',
                onClick: () => confirmRevoke(record),
              },
            ]
          : []),
        ...(canUpdate && record.status === 'published'
          ? [
              {
                key: 'rollout',
                label: '灰度',
                onClick: () => setRolloutRelease(record),
              },
            ]
          : []),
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
        filters={
          <>
            <FilterSelect placeholder="全部应用" items={appOptions} {...bind('appId')} width={160} />
            <FilterSelect placeholder="全部渠道" items={APP_RELEASE_CHANNEL_OPTIONS} {...bind('channel')} />
            <StatusSelect items={APP_RELEASE_STATUS_OPTIONS} {...bind('status')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        actions={
          <Button icon={<Settings2 size={14} />} theme="light" onClick={() => setAppsModalVisible(true)}>
            应用管理
          </Button>
        }
        create={
          <CreateButton permission="system:app-release:create" onClick={modal.openCreate}>
            新增版本
          </CreateButton>
        }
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
            <Form.Select
              field="appId"
              label="所属应用"
              style={{ width: '100%' }}
              optionList={appOptions}
              disabled={modal.isEdit}
              rules={[{ required: true, message: '请选择应用' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Select
              field="channel"
              label="渠道"
              style={{ width: '100%' }}
              optionList={APP_RELEASE_CHANNEL_OPTIONS}
              disabled={isEditLocked}
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input
              field="version"
              label="版本号"
              placeholder="如 1.86.0"
              disabled={isEditLocked}
              rules={[
                { required: true, message: '版本号不能为空' },
                { pattern: /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/, message: '须为 semver 格式，如 1.2.3' },
              ]}
            />
          </Col>
          <Col span={12}>
            <Form.Input
              field="minVersion"
              label="最低版本"
              placeholder="低于该版本强制更新（选填）"
              rules={[{ pattern: /^$|^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/, message: '须为 semver 格式' }]}
            />
          </Col>
        </Row>
        <FormSliderInput field="rolloutPercent" label="灰度比例" min={0} max={100} suffix="%" />
        <Form.Switch field="mandatory" label="强制更新" />
        <Form.TextArea
          field="notes"
          label="更新日志"
          placeholder="支持 Markdown，客户端更新弹窗展示"
          rows={5}
          maxCount={20000}
        />
      </EditFormModal>

      <AppsManageModal visible={appsModalVisible} onClose={() => setAppsModalVisible(false)} />
      <ArtifactsSheet releaseId={artifactReleaseId} onClose={() => setArtifactReleaseId(null)} />
      <RolloutModal release={rolloutRelease} onClose={() => setRolloutRelease(null)} />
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
