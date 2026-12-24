import PageLoading from '@/components/PageLoading';
import { lazy, Suspense, useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Banner,
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  Pagination,
  Select,
  TreeSelect,
  SideSheet,
  Space,
  TabPane,
  Tabs,
  Tag,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { XCircle } from 'lucide-react';
import {
  CMS_PUBLISH_ARTIFACT_STATUS_LABELS,
  CMS_PUBLISH_TARGET_TYPE_LABELS,
  CMS_PUBLISH_TARGET_TYPES,
} from '@zenith/shared/cms';
import type {
  CmsPublishingTask,
  CmsPublishArtifact,
  CmsPublishArtifactStatus,
  CmsPublishTargetType,
} from '@zenith/shared/cms';
import { isAsyncTaskTerminal } from '@zenith/shared/tasks';
import ConfigurableTable from '@/components/ConfigurableTable';
import AsyncTaskProgress from '@/components/AsyncTaskProgress';
import AppModal from '@/components/AppModal';
import ExportButton from '@/components/ExportButton';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { COMPACT_PAGINATION_PROPS, usePagination } from '@/hooks/usePagination';
import { useListSearch, useManualSearchLoading } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import { useTaskProgressEvents } from '@/hooks/useAsyncTasks';
import { useAllCmsSites, useCmsChannelTree, useCmsPageList } from '@/hooks/queries/cms';
import CmsContentReferenceInput from './CmsContentReferenceInput';
import { channelsToSelectTree } from './channel-tree';
import {
  cmsPublishingKeys,
  invalidateCmsPublishingViews,
  useBatchCmsPublishingAction,
  useCmsPublishArtifactList,
  useCmsPublishingAction,
  useCmsPublishingDetail,
  useCmsPublishingList,
  useSubmitCmsPublish,
} from '@/hooks/queries/cms-stage3';
import { ASYNC_TASK_STATUS_TAG_MAP } from '@/utils/async-task';
import { formatDateTime, formatDateTimeRangeValuesForApi } from '@/utils/date';
import { EMPTY_PLACEHOLDER, createdAtColumn, dateTimeColumn, renderEllipsis } from '@/utils/table-columns';
import { CreateButton } from '@/components/toolbar-controls';
import { DateRangeFilter, FilterSelect, KeywordInput } from '@/components/search-filters';
import { ListSearchToolbar, listTableProps } from '@/components/list-page';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useListScope } from '@/lib/page-search';
import { parseListDeepLinkId, useListDeepLink } from '@/hooks/useListDeepLink';
import { useTabScopedSelection } from '@/hooks/useTabScopedSelection';
import { useFilterQuery } from '@/hooks/useFilterQuery';

const CmsReleasesPanel = lazy(() => import('./CmsReleasesPanel'));
const CmsDeploymentCapacityPanel = lazy(() => import('./CmsDeploymentCapacityPanel'));
const CmsDeliveryPanel = lazy(() => import('./CmsDeliveryPanel'));

type TabKey = 'releases' | 'queue' | 'history' | 'artifacts' | 'failed' | 'capacity' | 'delivery';

interface Filters {
  siteId?: number;
  targetType?: CmsPublishTargetType;
  createdBy: string;
  keyword: string;
  timeRange: [Date, Date] | null;
}

const EMPTY_FILTERS: Filters = {
  siteId: undefined,
  targetType: undefined,
  createdBy: '',
  keyword: '',
  timeRange: null,
};

/** 目标页面选择器每页条数 */
const PAGE_PICKER_PAGE_SIZE = 30;

export default function PublishingPage() {
  const queryClient = useQueryClient();
  const { hasPermission } = usePermission();
  const canBuild = hasPermission('cms:publish:build');
  const canManage = hasPermission('cms:publish:manage');
  const sitesQuery = useAllCmsSites();
  const sites = sitesQuery.data ?? [];
  const siteOptions = sites.map((site) => ({ value: site.id, label: site.name }));
  const [activeTab, setActiveTab] = useUrlTabState(
    ['releases', 'queue', 'history', 'artifacts', 'failed', 'capacity', 'delivery'] as const,
    'releases',
  );
  const [releaseSiteId, setReleaseSiteId] = useListScope('siteId');
  const [releaseId, setReleaseId] = useTabScopedSelection<number>(activeTab, 'releases');
  useListDeepLink(
    ['release', 'site'],
    ({ site, release }) => {
      const siteId = parseListDeepLinkId(site);
      const id = parseListDeepLinkId(release);
      if (siteId !== undefined) setReleaseSiteId(siteId);
      if (siteId !== undefined || id !== undefined) setReleaseId(id);
    },
    {
      getNextParams: ({ site, release }) =>
        parseListDeepLinkId(site) || parseListDeepLinkId(release) ? { tab: 'releases' } : undefined,
    },
  );
  const [selected, setSelected] = useState<number[]>([]);
  // 同一组筛选驱动任务列表与产物列表：任务列表分页由 useListSearch 托管，产物列表另有独立分页，查询 / 重置时同步回首页
  const artifactPagination = usePagination({ urlKey: 'artifact' });
  const {
    bind,
    bindKeyword,
    submittedParams: submitted,
    searchVersion,
    handleSearch: applySearch,
    handleReset: resetSearch,
    ...taskPagination
  } = useListSearch<Filters>({
    urlKey: 'publishing',
    defaults: EMPTY_FILTERS,
    listKey: cmsPublishingKeys.lists,
    extraKeys: [cmsPublishingKeys.artifacts],
    onSearch: () => {
      artifactPagination.setPage(1);
      setSelected([]);
    },
    onReset: () => {
      artifactPagination.setPage(1);
      setSelected([]);
    },
  });
  const taskStatus: 'active' | 'failed' | 'terminal' =
    activeTab === 'queue' ? 'active' : activeTab === 'failed' ? 'failed' : 'terminal';
  // 已提交筛选 → 契约查询参数：任务 / 产物两个列表与导出共用同一份时间区间映射
  const [startTime, endTime] = formatDateTimeRangeValuesForApi(submitted.timeRange);
  const taskFilterQuery = useFilterQuery({
    siteId: submitted.siteId,
    targetType: submitted.targetType,
    createdBy: submitted.createdBy,
    keyword: submitted.keyword,
    startTime,
    endTime,
    status: taskStatus,
  });
  const artifactFilterQuery = useFilterQuery({
    siteId: submitted.siteId,
    targetType: submitted.targetType,
    startTime,
    endTime,
    keyword: submitted.keyword,
  });

  const taskListQuery = useCmsPublishingList(
    {
      page: taskPagination.page,
      pageSize: taskPagination.pageSize,
      ...taskFilterQuery,
    },
    activeTab !== 'artifacts' && activeTab !== 'releases' && activeTab !== 'capacity' && activeTab !== 'delivery',
  );
  const manualLoading = useManualSearchLoading(searchVersion, taskListQuery.isFetching);
  const artifactListQuery = useCmsPublishArtifactList(
    {
      page: artifactPagination.page,
      pageSize: artifactPagination.pageSize,
      ...artifactFilterQuery,
    },
    activeTab === 'artifacts',
  );
  // Keep the id independent from the currently loaded tab. Artifact rows can
  // point to a task that is not present in the history page cache.
  const [detailTaskId, setDetailTaskId] = useState<number | null>(null);
  const openTaskDetail = (taskId: number) => setDetailTaskId(taskId);
  const closeTaskDetail = () => setDetailTaskId(null);
  const detailQuery = useCmsPublishingDetail(detailTaskId ?? undefined, detailTaskId != null);
  const actionMutation = useCmsPublishingAction();
  const batchMutation = useBatchCmsPublishingAction();
  const submitMutation = useSubmitCmsPublish();
  const [submitVisible, setSubmitVisible] = useState(false);
  const [submitForm, setSubmitForm] = useState({
    siteId: undefined as number | undefined,
    targetType: 'site' as CmsPublishTargetType,
    contentIds: [] as number[],
    channelId: undefined as number | undefined,
    pageId: undefined as number | undefined,
    reason: '',
  });

  const targetChannels = useCmsChannelTree(submitForm.siteId);
  const [pageKeyword, setPageKeyword] = useState('');
  const [pagePickerPage, setPagePickerPage] = useState(1);
  const targetPages = useCmsPageList({
    siteId: submitForm.siteId,
    page: pagePickerPage,
    pageSize: PAGE_PICKER_PAGE_SIZE,
    keyword: pageKeyword,
  });
  useTaskProgressEvents(
    useCallback(() => {
      invalidateCmsPublishingViews(queryClient);
    }, [queryClient]),
  );

  const runAction = async (record: CmsPublishingTask, action: 'cancel' | 'resume' | 'restart' | 'rebuild') => {
    await actionMutation.mutateAsync({ params: { id: record.id, action } });
    Toast.success(action === 'cancel' ? '已请求取消' : action === 'resume' ? '已从断点恢复' : '已重新提交执行');
  };

  const runBatch = (action: 'cancel' | 'resume' | 'restart' | 'rebuild') => {
    if (!selected.length) return;
    Modal.confirm({
      title: '批量操作发布任务',
      content: `将对选中的 ${selected.length} 个发布任务执行「${action}」，不满足状态条件的任务会返回可行动错误。`,
      onOk: async () => {
        const result = await batchMutation.mutateAsync({ body: { ids: selected, action } });
        if (result.errors.length) {
          Toast.warning(
            `已处理 ${result.affected} 个，${result.errors.length} 个失败：${result.errors[0]?.message ?? '请刷新后重试'}`,
          );
        } else {
          Toast.success(`已处理 ${result.affected} 个任务`);
        }
        setSelected([]);
      },
    });
  };

  const submitBuild = async () => {
    if (!submitForm.siteId) return Toast.warning('请选择站点');
    const contentIds = submitForm.contentIds;
    await submitMutation.mutateAsync({
      body: {
        siteId: submitForm.siteId,
        targetType: submitForm.targetType,
        contentIds: ['content', 'contents'].includes(submitForm.targetType) ? contentIds : undefined,
        channelId: submitForm.targetType === 'channel' ? Number(submitForm.channelId) || undefined : undefined,
        pageId: submitForm.targetType === 'page' ? Number(submitForm.pageId) || undefined : undefined,
        reason: submitForm.reason || undefined,
      },
    });
    Toast.success('构建任务已提交，配置变更须在发布单中激活');
    setSubmitVisible(false);
  };

  const taskColumns: ColumnProps<CmsPublishingTask>[] = [
    { title: '任务ID', dataIndex: 'id', width: 90 },
    {
      title: '任务标题',
      dataIndex: 'title',
      minWidth: 220,
      render: (value: string) => (
        <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }}>
          {value}
        </Typography.Text>
      ),
    },
    {
      title: '任务类型',
      dataIndex: 'taskType',
      width: 180,
      render: (value: string) => (
        <Typography.Text type="tertiary" size="small" ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }}>
          {value}
        </Typography.Text>
      ),
    },
    { title: '站点', dataIndex: 'siteName', width: 140, render: renderEllipsis },
    {
      title: '目标',
      dataIndex: 'targetType',
      width: 120,
      render: (value: CmsPublishTargetType) => CMS_PUBLISH_TARGET_TYPE_LABELS[value],
    },
    {
      title: '进度',
      width: 280,
      render: (_: unknown, record) => <AsyncTaskProgress task={record} noteDisplay="tooltip" fluid />,
    },
    {
      title: '产物',
      width: 110,
      render: (_: unknown, record) =>
        record.failedArtifactCount ? (
          <Typography.Text type="danger">
            {record.artifactCount}（失败 {record.failedArtifactCount}）
          </Typography.Text>
        ) : (
          record.artifactCount
        ),
    },
    {
      title: '创建人',
      dataIndex: 'createdByName',
      width: 120,
      render: (value: string | null) => value || EMPTY_PLACEHOLDER,
    },
    createdAtColumn,
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      fixed: 'right',
      render: (value: CmsPublishingTask['status'], record) => {
        const meta = ASYNC_TASK_STATUS_TAG_MAP[value];
        return (
          <Tag color={record.cancelRequested && value === 'running' ? 'orange' : meta.color}>
            {record.cancelRequested && value === 'running' ? '取消中' : meta.label}
          </Tag>
        );
      },
    },
    createOperationColumn<CmsPublishingTask>({
      // 取消 / 断点恢复 / 重新开始 / 重建 随任务状态出现，进更多；行内只保留详情
      width: 120,
      desktopInlineKeys: ['detail'],
      actions: (record) => [
        { key: 'detail', label: '详情', onClick: () => openTaskDetail(record.id) },
        {
          key: 'cancel',
          label: '取消',
          danger: true,
          onClick: () => runAction(record, 'cancel'),
          hidden: !['pending', 'running'].includes(record.status),
          disabled: !canManage,
          disabledReason: '缺少发布管理权限',
        },
        {
          key: 'resume',
          label: '断点恢复',
          onClick: () => runAction(record, 'resume'),
          hidden: !['failed', 'cancelled'].includes(record.status),
          disabled: !canManage,
          disabledReason: '缺少发布管理权限',
        },
        {
          key: 'restart',
          label: '重新开始',
          onClick: () => runAction(record, 'restart'),
          hidden: !isAsyncTaskTerminal(record.status),
          disabled: !canManage,
          disabledReason: '缺少发布管理权限',
        },
        {
          key: 'rebuild',
          label: '重建',
          onClick: () => runAction(record, 'rebuild'),
          hidden: record.status !== 'success',
          disabled: !canManage,
          disabledReason: '缺少发布管理权限',
        },
      ],
    }),
  ];

  const artifactColumns: ColumnProps<CmsPublishArtifact>[] = [
    { title: '任务ID', dataIndex: 'taskId', width: 100 },
    {
      title: '目标',
      dataIndex: 'targetType',
      width: 120,
      render: (value: CmsPublishTargetType) => CMS_PUBLISH_TARGET_TYPE_LABELS[value],
    },
    { title: '路径', dataIndex: 'path', minWidth: 320, render: renderEllipsis },
    { title: 'URL', dataIndex: 'url', width: 320, render: renderEllipsis },
    {
      title: '大小',
      dataIndex: 'size',
      width: 100,
      align: 'right',
      render: (value: number | null) => (value == null ? EMPTY_PLACEHOLDER : `${value} B`),
    },
    dateTimeColumn('生成时间', 'generatedAt'),
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      fixed: 'right',
      render: (value: CmsPublishArtifactStatus) => (
        <Tag color={value === 'generated' ? 'green' : value === 'failed' ? 'red' : 'grey'}>
          {CMS_PUBLISH_ARTIFACT_STATUS_LABELS[value]}
        </Tag>
      ),
    },
    createOperationColumn<CmsPublishArtifact>({
      desktopInlineKeys: ['task'],
      width: 150,
      actions: (record) => [
        {
          key: 'error',
          label: '失败原因',
          hidden: !record.error,
          danger: true,
          onClick: () => {
            Modal.error({ title: '产物生成失败', content: record.error });
          },
        },
        { key: 'task', label: '任务详情', onClick: () => openTaskDetail(record.taskId) },
      ],
    }),
  ];

  const keywordInput = <KeywordInput placeholder="任务/路径关键词" {...bindKeyword('keyword')} />;

  const filters = (
    <>
      <FilterSelect placeholder="全部站点" items={siteOptions} {...bind('siteId')} width={150} />
      <FilterSelect
        placeholder="全部目标类型"
        items={CMS_PUBLISH_TARGET_TYPES.map((value) => ({ value, label: CMS_PUBLISH_TARGET_TYPE_LABELS[value] }))}
        {...bind('targetType')}
        width={150}
      />
      <KeywordInput placeholder="创建人" {...bindKeyword('createdBy')} width={130} />
      <DateRangeFilter {...bind('timeRange')} />
    </>
  );

  const createBuildButton = canBuild ? (
    <CreateButton
      onClick={() => {
        setSubmitVisible(true);
        setSubmitForm((prev) => ({ ...prev, siteId: sites[0]?.id }));
      }}
    >
      新建发布
    </CreateButton>
  ) : null;

  const batchActions =
    selected.length > 0 && canManage ? (
      <>
        <Button type="warning" onClick={() => runBatch('cancel')}>
          批量取消（{selected.length}）
        </Button>
        <Button onClick={() => runBatch('resume')}>批量重试</Button>
        <Button onClick={() => runBatch('rebuild')}>批量重建</Button>
      </>
    ) : null;

  const taskActions = (
    <>
      <ExportButton
        entity="cms.publish-artifacts"
        permission="cms:publish:view"
        label="导出产物"
        query={taskFilterQuery}
      />
      <ExportButton entity="cms.publish-logs" permission="cms:publish:view" label="导出日志" query={taskFilterQuery} />
    </>
  );

  const artifactActions = (
    <>
      <ExportButton
        entity="cms.publish-artifacts"
        permission="cms:publish:view"
        label="导出产物"
        query={artifactFilterQuery}
      />
      <ExportButton
        entity="cms.publish-logs"
        permission="cms:publish:view"
        label="导出日志"
        query={artifactFilterQuery}
      />
    </>
  );

  const taskPane = (
    <>
      <ListSearchToolbar
        keyword={keywordInput}
        filters={filters}
        onSearch={applySearch}
        onReset={resetSearch}
        create={createBuildButton}
        actions={
          <>
            {batchActions}
            {taskActions}
          </>
        }
      />
      {taskListQuery.isError ? (
        <Banner type="danger" description="发布任务加载失败，请确认站点权限或网络后刷新重试。" />
      ) : null}
      <ConfigurableTable<CmsPublishingTask>
        columns={taskColumns}
        {...listTableProps(taskListQuery, {
          rowKey: (record) => String(record?.id ?? ''),
          loadingMode: 'initial',
          manualLoading,
          pagination: (total) => taskPagination.buildPagination(total, () => setSelected([])),
          rowSelection: canManage
            ? { selectedRowKeys: selected.map(String), onChange: (keys) => setSelected((keys ?? []).map(Number)) }
            : undefined,
        })}
      />
    </>
  );

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        type="line"
        activeKey={activeTab}
        onChange={(key) => {
          setActiveTab(key as TabKey);
          setSelected([]);
        }}
      >
        <TabPane tab="发布单" itemKey="releases">
          {activeTab === 'releases' && (
            <Suspense fallback={<PageLoading inline />}>
              <CmsReleasesPanel
                siteId={releaseSiteId}
                onSiteChange={(siteId) => {
                  if (releaseSiteId !== undefined && releaseSiteId !== siteId) setReleaseId(undefined);
                  setReleaseSiteId(siteId);
                }}
                detailId={releaseId}
                setDetailId={setReleaseId}
              />
            </Suspense>
          )}
        </TabPane>
        <TabPane tab="队列" itemKey="queue">
          {taskPane}
        </TabPane>
        <TabPane tab="历史" itemKey="history">
          {taskPane}
        </TabPane>
        <TabPane tab="产物" itemKey="artifacts">
          <ListSearchToolbar
            keyword={keywordInput}
            filters={filters}
            onSearch={applySearch}
            onReset={resetSearch}
            create={createBuildButton}
            actions={
              <>
                {batchActions}
                {artifactActions}
              </>
            }
          />
          {artifactListQuery.isError ? (
            <Banner type="danger" description="发布产物加载失败，请确认任务/站点权限后刷新重试。" />
          ) : null}
          <ConfigurableTable<CmsPublishArtifact>
            columns={artifactColumns}
            {...listTableProps(artifactListQuery, {
              rowKey: (record) => String(record?.id ?? ''),
              pagination: artifactPagination.buildPagination,
            })}
          />
        </TabPane>
        <TabPane tab="失败" itemKey="failed">
          {taskPane}
        </TabPane>
        <TabPane tab="交付验证" itemKey="delivery">
          <Suspense fallback={<PageLoading inline />}>
            {activeTab === 'delivery' ? <CmsDeliveryPanel /> : null}
          </Suspense>
        </TabPane>
        <TabPane tab="部署容量" itemKey="capacity">
          <Suspense fallback={<PageLoading inline />}>
            {activeTab === 'capacity' ? <CmsDeploymentCapacityPanel /> : null}
          </Suspense>
        </TabPane>
      </Tabs>

      <AppModal
        title="新建 CMS 发布"
        visible={submitVisible}
        onCancel={() => setSubmitVisible(false)}
        onOk={() => void submitBuild()}
        confirmLoading={submitMutation.isPending}
        width={560}
        closeOnEsc
      >
        <Form labelPosition="left" labelWidth={90}>
          <Space vertical align="start" spacing={12} style={{ width: '100%' }}>
            <Select
              prefix="站点"
              optionList={siteOptions}
              value={submitForm.siteId}
              onChange={(value) =>
                setSubmitForm((prev) => ({
                  ...prev,
                  siteId: Number(value),
                  contentIds: [],
                  channelId: undefined,
                  pageId: undefined,
                }))
              }
              style={{ width: '100%' }}
            />
            <Select
              prefix="目标"
              optionList={CMS_PUBLISH_TARGET_TYPES.filter((value) =>
                ['content', 'contents', 'channel', 'site', 'page'].includes(value),
              ).map((value) => ({ value, label: CMS_PUBLISH_TARGET_TYPE_LABELS[value] }))}
              value={submitForm.targetType}
              onChange={(value) => setSubmitForm((prev) => ({ ...prev, targetType: value as CmsPublishTargetType }))}
              style={{ width: '100%' }}
            />
            {['content', 'contents'].includes(submitForm.targetType) ? (
              <CmsContentReferenceInput
                siteId={submitForm.siteId}
                multiple
                value={submitForm.contentIds}
                onChange={(value) =>
                  setSubmitForm((prev) => ({ ...prev, contentIds: Array.isArray(value) ? value : [] }))
                }
              />
            ) : null}
            {submitForm.targetType === 'channel' ? (
              <TreeSelect
                placeholder="选择栏目"
                treeData={channelsToSelectTree(targetChannels.data ?? [])}
                value={submitForm.channelId}
                onChange={(value) => setSubmitForm((prev) => ({ ...prev, channelId: Number(value) }))}
                style={{ width: '100%' }}
              />
            ) : null}
            {submitForm.targetType === 'page' ? (
              <Space vertical align="start" style={{ width: '100%' }}>
                <Select
                  placeholder="搜索并选择页面"
                  remote
                  filter
                  loading={targetPages.isFetching}
                  value={submitForm.pageId}
                  onSearch={(value) => {
                    setPageKeyword(value);
                    setPagePickerPage(1);
                  }}
                  optionList={(targetPages.data?.list ?? []).map((page) => ({ value: page.id, label: page.name }))}
                  onChange={(value) => setSubmitForm((prev) => ({ ...prev, pageId: Number(value) }))}
                  style={{ width: '100%' }}
                />
                <Pagination
                  currentPage={pagePickerPage}
                  pageSize={PAGE_PICKER_PAGE_SIZE}
                  total={targetPages.data?.total ?? 0}
                  onPageChange={setPagePickerPage}
                  {...COMPACT_PAGINATION_PROPS}
                />
              </Space>
            ) : null}
            <Input
              prefix="原因"
              placeholder="可选，便于任务审计"
              value={submitForm.reason}
              onChange={(reason) => setSubmitForm((prev) => ({ ...prev, reason }))}
            />
          </Space>
        </Form>
      </AppModal>

      <SideSheet
        title={detailTaskId != null ? `发布详情 #${detailTaskId}` : '发布详情'}
        visible={detailTaskId != null}
        onCancel={closeTaskDetail}
        width={760}
      >
        {detailQuery.isError ? (
          <Banner type="danger" description="详情加载失败。请确认任务仍存在且你拥有该站点访问权限。" />
        ) : detailQuery.data ? (
          // align="start"：Semi Space 默认 align="center"，会让收缩到内容宽的 Descriptions 与进度条整体居中
          <Space vertical align="start" spacing={16} style={{ width: '100%' }}>
            <Descriptions
              data={[
                { key: '任务', value: detailQuery.data.task.title },
                { key: '站点', value: detailQuery.data.task.siteName ?? String(detailQuery.data.task.siteId) },
                { key: '目标', value: CMS_PUBLISH_TARGET_TYPE_LABELS[detailQuery.data.task.targetType] },
                { key: '状态', value: ASYNC_TASK_STATUS_TAG_MAP[detailQuery.data.task.status].label },
                { key: '执行次数', value: `${detailQuery.data.task.attempts}/${detailQuery.data.task.maxAttempts}` },
                { key: '创建时间', value: formatDateTime(detailQuery.data.task.createdAt) },
              ]}
            />
            <AsyncTaskProgress task={detailQuery.data.task} />
            {detailQuery.data.task.errorMessage ? (
              <Banner
                type="danger"
                icon={<XCircle size={16} />}
                description={`${detailQuery.data.task.errorMessage}；可选择断点恢复或重新开始。`}
              />
            ) : null}
            <Typography.Title heading={6}>逐路径明细</Typography.Title>
            {detailQuery.data.items.length ? (
              detailQuery.data.items.map((item) => (
                <div
                  key={item.id}
                  style={{ width: '100%', padding: '10px 0', borderBottom: '1px solid var(--semi-color-border)' }}
                >
                  <Typography.Text strong>{item.label ?? item.itemKey}</Typography.Text>
                  <div>
                    <Typography.Text type={item.status === 'failed' ? 'danger' : 'tertiary'} size="small">
                      {item.message ?? item.status}
                    </Typography.Text>
                  </div>
                </div>
              ))
            ) : (
              <Typography.Text type="tertiary">暂无逐路径明细</Typography.Text>
            )}
            <Typography.Title heading={6}>产物</Typography.Title>
            {detailQuery.data.artifacts.length ? (
              detailQuery.data.artifacts.map((artifact) => (
                <div
                  key={artifact.id}
                  style={{ width: '100%', padding: '10px 0', borderBottom: '1px solid var(--semi-color-border)' }}
                >
                  <Typography.Text code>{artifact.path}</Typography.Text>{' '}
                  <Tag color={artifact.status === 'failed' ? 'red' : 'green'}>
                    {CMS_PUBLISH_ARTIFACT_STATUS_LABELS[artifact.status]}
                  </Tag>
                  {artifact.error ? (
                    <div>
                      <Typography.Text type="danger" size="small">
                        {artifact.error}
                      </Typography.Text>
                    </div>
                  ) : null}
                </div>
              ))
            ) : (
              <Typography.Text type="tertiary">暂无产物</Typography.Text>
            )}
          </Space>
        ) : (
          <Typography.Text>加载中…</Typography.Text>
        )}
      </SideSheet>
    </div>
  );
}
