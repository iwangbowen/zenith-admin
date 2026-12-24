import { numberOptionField, usePageSearchValue } from '@/lib/page-search';
import {
  reportAssetCatalogSortFields,
  reportAssetTemplateSortFields,
  reportDeprecationSortFields,
} from '@zenith/shared/report';
import { FormJsonEditor } from '@/components/JsonEditor';
import { useState } from 'react';
import {
  Banner,
  Col,
  Empty,
  Form,
  Input,
  Modal,
  Row,
  Select,
  SideSheet,
  Space,
  TabPane,
  Tabs,
  Tag,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type {
  ReportAssetCatalogItem,
  ReportAssetTemplate,
  ReportAssetTemplateType,
  ReportAssetUsageSummary,
  ReportAssetUsageTrendPoint,
  ReportDeprecationNotice,
  ReportResourceType,
} from '@zenith/shared/report';
import { REPORT_DASHBOARD_LIFECYCLE_LABELS } from '@zenith/shared/report';
import ConfigurableTable from '@/components/ConfigurableTable';
import ExportButton from '@/components/ExportButton';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { SearchToolbar } from '@/components/SearchToolbar';
import { useListSearch } from '@/hooks/useListSearch';
import { usePagination } from '@/hooks/usePagination';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  reportAssetKeys,
  useApplyReportAssetTemplate,
  useCloneReportAssetTemplate,
  useDeleteReportAssetTemplate,
  useDeleteReportDeprecation,
  useInactiveReportAssets,
  usePublishReportDeprecation,
  useReportAssetCatalog,
  useReportAssetTemplateList,
  useReportAssetUsage,
  useReportAssetUsageTrend,
  useReportDeprecationList,
  useSaveReportAssetTemplate,
  useSaveReportDeprecation,
  useTopReportAssets,
} from '@/hooks/queries/report-assets';
import { flattenReportFolders, useReportFolderTree } from '@/hooks/queries/report-folders';
import { ReportFolderFilter, ReportOwnerFilter } from './report-filters';
import { useReportOwnerFolderOptions } from './report-lookups';
import { formatDateTimeForApi, formatDateTimeRangeValuesForApi } from '@/utils/date';
import DateTimeText from '@/components/DateTimeText';
import {
  useServerTableSort,
  dateTimeColumn,
  EMPTY_PLACEHOLDER,
  renderEllipsis,
  renderEnabledStatusTag,
} from '@/utils/table-columns';
import { normalizeTemplateApplyValues, parseJsonObject } from './report-platform-utils';
import { REPORT_RESOURCE_TYPE_OPTIONS } from './report-platform-options';
import { CreateButton } from '@/components/toolbar-controls';
import { DateRangeFilter, FilterSelect, KeywordInput, type FilterOption } from '@/components/search-filters';
import { ListSearchToolbar, listTableProps, useCrudOperationColumn } from '@/components/list-page';
import { abortSubmit } from '@/lib/abort-submit';
import { JsonBlock } from '@/components/JsonBlock';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useTabScopedSelection } from '@/hooks/useTabScopedSelection';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';
const resourceTypeOptions = REPORT_RESOURCE_TYPE_OPTIONS;
const templateTypeOptions: FilterOption<ReportAssetTemplateType>[] = [
  { value: 'dashboard', label: '仪表盘模板' },
  { value: 'widget', label: '组件模板' },
  { value: 'print', label: '打印模板' },
  { value: 'semantic_model', label: '语义模型' },
];

interface CatalogSearchParams {
  keyword: string;
  types: ReportResourceType[];
  ownerId?: number;
  folderId?: number;
  lifecycle?: string;
  timeRange: [Date, Date] | null;
}

const defaultCatalogSearch: CatalogSearchParams = {
  keyword: '',
  types: [],
  ownerId: undefined,
  folderId: undefined,
  lifecycle: undefined,
  timeRange: null,
};

interface TemplateSearchParams {
  keyword: string;
  type?: ReportAssetTemplateType;
}

const defaultTemplateSearch: TemplateSearchParams = { keyword: '', type: undefined };

const assetUsageDays = numberOptionField([7, 30, 90], 30);

export default function AssetsPage() {
  const { hasPermission } = usePermission();
  // 三个 Tab 各自分页：资产目录 / 可复用模板走 useListSearch，「使用与弃用」Tab 的闲置资产与弃用公告共用一份分页
  const catalog = useListSearch<CatalogSearchParams>({
    urlKey: 'catalog',
    defaults: defaultCatalogSearch,
    listKey: reportAssetKeys.lists,
  });
  const templates = useListSearch<TemplateSearchParams>({
    urlKey: 'templates',
    defaults: defaultTemplateSearch,
    listKey: reportAssetKeys.templateLists,
  });
  const catalogSort = useServerTableSort(reportAssetCatalogSortFields, {
    urlKey: 'catalog',
    defaultSort: { sortBy: 'updatedAt', sortOrder: 'desc' },
  });
  const templateSort = useServerTableSort(reportAssetTemplateSortFields, { urlKey: 'templates' });
  const noticeSort = useServerTableSort(reportDeprecationSortFields, { urlKey: 'usage' });
  const usagePagination = usePagination({ urlKey: 'usage' });
  const [activeTab, setActiveTab] = useUrlTabState(['catalog', 'templates', 'usage'] as const, 'catalog');
  const [usageTarget, setUsageTarget] = useTabScopedSelection<ReportAssetCatalogItem>(activeTab, 'catalog');
  const [previewTemplate, setPreviewTemplate] = useTabScopedSelection<ReportAssetTemplate>(activeTab, 'templates');
  const [usageDays, setUsageDays] = usePageSearchValue('usage.days', assetUsageDays, { resetListPages: 'usage' });
  const [noticeResourceType, setNoticeResourceType] = useState<ReportResourceType>('dashboard');

  const { userOptions, folders } = useReportOwnerFolderOptions();
  const templateFoldersQuery = useReportFolderTree(
    { resourceType: 'asset_template' },
    hasPermission('report:folder:list'),
  );
  const templateFolders = flattenReportFolders(templateFoldersQuery.data ?? []);
  // 已提交筛选 → 契约查询参数：只映射一次，列表与导出共用
  const submitted = catalog.submittedParams;
  const [updatedStart, updatedEnd] = formatDateTimeRangeValuesForApi(submitted.timeRange);
  const catalogFilterQuery = useFilterQuery({
    keyword: submitted.keyword,
    types: submitted.types.length ? submitted.types.join(',') : undefined,
    ownerId: submitted.ownerId,
    folderId: submitted.folderId,
    lifecycle: submitted.lifecycle,
    updatedStart,
    updatedEnd,
  });
  const templateFilterQuery = useFilterQuery({
    keyword: templates.submittedParams.keyword,
    type: templates.submittedParams.type,
  });
  const catalogQuery = useReportAssetCatalog({
    page: catalog.page,
    pageSize: catalog.pageSize,
    ...catalogFilterQuery,
    ...catalogSort.sort,
  });
  const noticeAssetsQuery = useReportAssetCatalog(
    { page: 1, pageSize: 200, types: noticeResourceType },
    hasPermission('report:asset:list'),
  );
  const usageQuery = useReportAssetUsage(usageTarget?.resourceType, usageTarget?.resourceId, usageDays, !!usageTarget);
  const templatesQuery = useReportAssetTemplateList({
    page: templates.page,
    pageSize: templates.pageSize,
    ...templateFilterQuery,
    ...templateSort.sort,
  });
  const { page, pageSize, buildPagination } = usagePagination;
  const noticesQuery = useReportDeprecationList({ page, pageSize, ...noticeSort.sort });
  const topQuery = useTopReportAssets({ days: usageDays, limit: 20 });
  const inactiveQuery = useInactiveReportAssets({ days: Math.max(usageDays, 90), page, pageSize });
  const trendQuery = useReportAssetUsageTrend({ days: usageDays, bucket: 'day' });
  const saveTemplateMutation = useSaveReportAssetTemplate();
  const deleteTemplateMutation = useDeleteReportAssetTemplate();
  const cloneTemplateMutation = useCloneReportAssetTemplate();
  const applyTemplateMutation = useApplyReportAssetTemplate();
  const saveNoticeMutation = useSaveReportDeprecation();
  const publishNoticeMutation = usePublishReportDeprecation();
  const deleteNoticeMutation = useDeleteReportDeprecation();

  const templateModal = useEditModal<ReportAssetTemplate, Record<string, unknown>>({
    entityName: '资产模板',
    save: saveTemplateMutation,
    defaults: { type: 'dashboard', content: '{}', status: 'enabled' },
    labelWidth: 92,
    toValues: (record) => ({ ...record, content: JSON.stringify(record.content, null, 2) }),
    beforeSave: (values) => {
      const content = parseJsonObject(String(values.content ?? '{}'), '模板内容');
      return {
        ...values,
        code: values.code,
        folderId: values.folderId || null,
        ownerId: values.ownerId || null,
        description: values.description || null,
        content,
        previewFileId: null,
      };
    },
    successMessage: ({ isEdit }) => (isEdit ? '模板已更新' : '模板已创建'),
  });
  const openTemplate = (record?: ReportAssetTemplate) => {
    if (record) templateModal.openEdit(record);
    else templateModal.openCreate();
  };
  const cloneTemplate = (record: ReportAssetTemplate) => {
    Modal.confirm({
      title: `克隆模板「${record.name}」？`,
      content: <Input id="asset-template-clone-name" defaultValue={`${record.name} 副本`} />,
      onOk: async () => {
        const name = (document.querySelector('#asset-template-clone-name') as HTMLInputElement | null)?.value.trim();
        if (!name) {
          Toast.error('请输入副本名称');
          abortSubmit();
        }
        await cloneTemplateMutation.mutateAsync({
          params: { id: record.id },
          body: { name, folderId: record.folderId },
        });
        Toast.success('模板已克隆');
      },
    });
  };
  const applyTemplate = (record: ReportAssetTemplate) => {
    Modal.confirm({
      title: `应用模板「${record.name}」？`,
      content: '系统将按模板类型创建对应资源；如需指定名称，可在创建后继续编辑。',
      onOk: async () => {
        const result = await applyTemplateMutation.mutateAsync({
          params: { id: record.id },
          body: normalizeTemplateApplyValues({}),
        });
        Toast.success(
          `已创建${resourceTypeOptions.find((item) => item.value === result.resourceType)?.label ?? '资源'}：${result.name}`,
        );
      },
    });
  };

  const deprecationModal = useEditModal<ReportDeprecationNotice, Record<string, unknown>>({
    entityName: '弃用公告',
    save: saveNoticeMutation,
    defaults: {},
    labelWidth: 105,
    beforeSave: (values, { isEdit }) => {
      const common = {
        title: values.title,
        message: values.message,
        replacementResourceType: values.replacementResourceType || null,
        replacementResourceId: values.replacementResourceId || null,
        effectiveAt: formatDateTimeForApi(values.effectiveAt as Date),
        expiresAt: values.expiresAt ? formatDateTimeForApi(values.expiresAt as Date) : null,
      };
      return isEdit ? common : { ...common, resourceType: values.resourceType, resourceId: Number(values.resourceId) };
    },
    successMessage: ({ isEdit }) => (isEdit ? '弃用公告已更新' : '弃用公告已创建'),
  });
  const openNotice = (record?: ReportDeprecationNotice) => {
    setNoticeResourceType(record?.resourceType ?? 'dashboard');
    if (record) deprecationModal.openEdit(record);
    else deprecationModal.openCreate();
  };

  const catalogColumns: ColumnProps<ReportAssetCatalogItem>[] = [
    { title: '资产名称', dataIndex: 'name', minWidth: 210, render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'resourceType',
      width: 130,
      render: (v) => resourceTypeOptions.find((item) => item.value === v)?.label ?? v,
    },
    { title: '负责人', dataIndex: 'ownerName', width: 180, render: renderEllipsis },
    { title: '目录', dataIndex: 'folderName', width: 150, render: (v) => v || EMPTY_PLACEHOLDER },
    {
      title: '生命周期',
      dataIndex: 'lifecycleStatus',
      width: 110,
      render: (v: string | null) =>
        v ? (
          <Tag>{REPORT_DASHBOARD_LIFECYCLE_LABELS[v as keyof typeof REPORT_DASHBOARD_LIFECYCLE_LABELS] ?? v}</Tag>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    {
      ...dateTimeColumn('更新时间', 'updatedAt'),
      ...(activeTab === 'catalog' ? catalogSort.sortColumn('updatedAt') : {}),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      fixed: 'right',
      render: (v: string | null, r) =>
        r.deprecationEffectiveAt ? (
          <Tag color="orange">即将弃用</Tag>
        ) : (
          // oxlint-disable-next-line eslint-js/no-restricted-syntax -- 三态：enabled / disabled / 其它生命周期值（正常）
          <Tag color={v === 'enabled' ? 'green' : v === 'disabled' ? 'grey' : undefined}>
            {v === 'enabled' ? '启用' : v === 'disabled' ? '停用' : v || '正常'}
          </Tag>
        ),
    },
    createOperationColumn<ReportAssetCatalogItem>({
      width: 150,
      desktopInlineKeys: ['impact'],
      actions: (record) => [
        {
          key: 'impact',
          label: '使用影响',
          hidden: !hasPermission('report:asset:usage'),
          onClick: () => setUsageTarget(record),
        },
        {
          key: 'deprecate',
          label: '发布弃用',
          danger: true,
          hidden: !hasPermission('report:deprecation:create'),
          onClick: () => {
            deprecationModal.openCreate();
            setTimeout(
              () =>
                deprecationModal.formApi.current?.setValues({
                  resourceType: record.resourceType,
                  resourceId: record.resourceId,
                }),
              0,
            );
          },
        },
      ],
    }),
  ];
  const operationColumn = useCrudOperationColumn<ReportAssetTemplate>({
    permission: 'report:asset-template',
    edit: openTemplate,
    remove: (record) => deleteTemplateMutation.mutateAsync({ params: { id: record.id } }),
    title: (record) => `删除模板「${record.name}」？`,
    successMessage: '模板已删除',
    extra: (record) => [
      {
        key: 'apply',
        label: '应用',
        hidden: !hasPermission('report:asset-template:apply'),
        onClick: () => applyTemplate(record),
      },
    ],
    extraBetween: (record) => [
      { key: 'preview', label: '预览', onClick: () => setPreviewTemplate(record) },
      {
        key: 'clone',
        label: '克隆',
        hidden: !hasPermission('report:asset-template:create'),
        onClick: () => cloneTemplate(record),
      },
    ],
    width: 180,
    desktopInlineKeys: ['apply', 'edit'],
  });

  const templateColumns: ColumnProps<ReportAssetTemplate>[] = [
    { title: '模板名称', dataIndex: 'name', minWidth: 190, ...templateSort.sortColumn('name'), render: renderEllipsis },
    { title: '编码', dataIndex: 'code', width: 150, render: renderEllipsis },
    {
      title: '类型',
      dataIndex: 'type',
      width: 130,
      render: (v) => templateTypeOptions.find((item) => item.value === v)?.label ?? v,
    },
    { title: '负责人', dataIndex: 'ownerName', width: 180, render: renderEllipsis },
    { title: '版本/使用', width: 120, render: (_v, r) => `v${r.version} / ${r.usageCount}` },
    { ...dateTimeColumn('更新时间', 'updatedAt'), ...templateSort.sortColumn('updatedAt') },
    { title: '状态', dataIndex: 'status', width: 100, fixed: 'right', render: renderEnabledStatusTag },
    operationColumn,
  ];
  const operationColumn2 = useCrudOperationColumn<ReportDeprecationNotice>({
    permission: 'report:deprecation',
    edit: openNotice,
    remove: (record) => deleteNoticeMutation.mutateAsync({ params: { id: record.id } }),
    title: '删除弃用公告？',
    successMessage: '公告已删除',
    extra: (record) => [
      {
        key: 'publish',
        label: record.publishedAt ? '撤销发布' : '发布',
        danger: !!record.publishedAt,
        hidden: !hasPermission('report:deprecation:publish'),
        onClick: () => {
          Modal.confirm({
            title: record.publishedAt ? '撤销该弃用公告？' : '发布该弃用公告？',
            onOk: async () => {
              await publishNoticeMutation.mutateAsync({
                params: { id: record.id },
                body: { publish: !record.publishedAt },
              });
              Toast.success(record.publishedAt ? '已撤销发布' : '已发布');
            },
          });
        },
      },
    ],
    width: 210,
    desktopInlineKeys: ['publish', 'edit'],
  });

  const noticeColumns: ColumnProps<ReportDeprecationNotice>[] = [
    { title: '公告标题', dataIndex: 'title', minWidth: 220, render: renderEllipsis },
    { title: '资源', width: 150, render: (_v, r) => `${r.resourceType} #${r.resourceId}` },
    { ...dateTimeColumn('生效时间', 'effectiveAt'), ...noticeSort.sortColumn('effectiveAt') },
    { ...dateTimeColumn('到期时间', 'expiresAt'), ...noticeSort.sortColumn('expiresAt') },
    {
      title: '状态',
      dataIndex: 'publishedAt',
      width: 100,
      fixed: 'right',
      render: (v) => <Tag color={v ? 'orange' : 'grey'}>{v ? '已发布' : '草稿'}</Tag>,
    },
    operationColumn2,
  ];
  const usageColumns: ColumnProps<ReportAssetUsageSummary>[] = [
    { title: '资源', minWidth: 150, render: (_v, r) => `${r.resourceType} #${r.resourceId}` },
    { title: '查看', dataIndex: 'views', width: 90 },
    { title: '查询', dataIndex: 'queries', width: 90 },
    { title: '导出', dataIndex: 'exports', width: 90 },
    { title: '独立用户', dataIndex: 'uniqueUsers', width: 100 },
    dateTimeColumn('最后使用', 'lastUsedAt'),
    {
      title: '状态',
      dataIndex: 'deprecated',
      width: 100,
      fixed: 'right',
      render: (v) => <Tag color={v ? 'orange' : 'green'}>{v ? '已弃用' : '正常'}</Tag>,
    },
  ];
  const trendColumns: ColumnProps<ReportAssetUsageTrendPoint>[] = [
    dateTimeColumn('日期', 'bucket'),
    { title: '查看', dataIndex: 'views', width: 90 },
    { title: '查询', dataIndex: 'queries', width: 90 },
    { title: '导出', dataIndex: 'exports', width: 90 },
    { title: '嵌入', dataIndex: 'embeds', width: 90 },
    { title: '分享', dataIndex: 'shares', width: 90 },
    { title: '独立用户', dataIndex: 'uniqueUsers', width: 100 },
  ];

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        type="line"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as typeof activeTab)}
      >
        <TabPane tab="统一资产目录" itemKey="catalog">
          <ListSearchToolbar
            keyword={<KeywordInput placeholder="搜索资产名称" {...catalog.bindKeyword('keyword')} />}
            filters={
              <>
                <Select
                  multiple
                  maxTagCount={2}
                  showRestTagsPopover
                  placeholder="资产类型"
                  optionList={resourceTypeOptions}
                  style={{ width: 210 }}
                  {...catalog.bind('types', (value) => (value ?? []) as ReportResourceType[])}
                />
                <ReportOwnerFilter items={userOptions} {...catalog.bind('ownerId')} width={150} />
                <ReportFolderFilter
                  items={folders.map((f) => ({ value: f.id, label: `[${f.resourceType}] ${f.name}` }))}
                  {...catalog.bind('folderId')}
                  width={180}
                />
                <FilterSelect
                  placeholder="全部生命周期"
                  items={['draft', 'published', 'deprecated'].map((value) => ({
                    value,
                    label:
                      value === 'deprecated'
                        ? '已弃用'
                        : (REPORT_DASHBOARD_LIFECYCLE_LABELS[value as keyof typeof REPORT_DASHBOARD_LIFECYCLE_LABELS] ??
                          value),
                  }))}
                  {...catalog.bind('lifecycle')}
                  width={140}
                />
                <DateRangeFilter {...catalog.bind('timeRange')} />
              </>
            }
            onSearch={catalog.handleSearch}
            onReset={catalog.handleReset}
            actions={<ExportButton entity="report.assets" query={catalogFilterQuery} />}
          />
          {catalogQuery.isError && (
            <Banner
              type="danger"
              description={catalogQuery.error instanceof Error ? catalogQuery.error.message : '资产目录加载失败'}
            />
          )}
          <ConfigurableTable<ReportAssetCatalogItem>
            columns={catalogColumns}
            onChange={(change) => catalogSort.changeSort(change, catalog.resetPage)}
            {...listTableProps(catalogQuery, {
              rowKey: (r) => `${r!.resourceType}-${r!.resourceId}`,
              pagination: catalog.buildPagination,
              empty: <Empty title="暂无匹配资产" />,
            })}
          />
        </TabPane>

        <TabPane tab="可复用模板" itemKey="templates">
          <ListSearchToolbar
            keyword={<KeywordInput placeholder="搜索模板名称/编码" {...templates.bindKeyword('keyword')} width={230} />}
            filters={
              <FilterSelect
                placeholder="全部模板类型"
                items={templateTypeOptions}
                {...templates.bind('type')}
                width={150}
              />
            }
            onSearch={templates.handleSearch}
            onReset={templates.handleReset}
            create={<CreateButton permission="report:asset-template:create" onClick={() => openTemplate()} />}
          />
          {templatesQuery.isError && <Banner type="danger" description="资产模板加载失败" />}
          <ConfigurableTable<ReportAssetTemplate>
            columns={templateColumns}
            onChange={(change) => templateSort.changeSort(change, templates.resetPage)}
            {...listTableProps(templatesQuery, {
              pagination: templates.buildPagination,
              empty: <Empty title="暂无资产模板" />,
            })}
          />
        </TabPane>

        <TabPane tab="使用与弃用" itemKey="usage">
          <SearchToolbar>
            <Select
              value={usageDays}
              optionList={[
                { value: 7, label: '近 7 天' },
                { value: 30, label: '近 30 天' },
                { value: 90, label: '近 90 天' },
              ]}
              style={{ width: 130 }}
              onChange={(v) => setUsageDays(Number(v))}
            />
            <CreateButton permission="report:deprecation:create" onClick={() => openNotice()}>
              新增弃用公告
            </CreateButton>
          </SearchToolbar>
          {(topQuery.isError || trendQuery.isError || inactiveQuery.isError || noticesQuery.isError) && (
            <Banner type="danger" description="部分资产使用数据加载失败，可点击对应表格刷新重试。" />
          )}
          <Typography.Title heading={5}>高频资产</Typography.Title>
          <ConfigurableTable<ReportAssetUsageSummary>
            columns={usageColumns}
            {...listTableProps(topQuery, {
              rowKey: (r) => `${r!.resourceType}-${r!.resourceId}`,
              empty: <Empty title="暂无使用数据" />,
            })}
          />
          <Typography.Title heading={5} style={{ marginTop: 20 }}>
            使用趋势
          </Typography.Title>
          <ConfigurableTable<ReportAssetUsageTrendPoint>
            columns={trendColumns}
            {...listTableProps(trendQuery, { rowKey: 'bucket', empty: <Empty title="暂无趋势数据" /> })}
          />
          <Typography.Title heading={5} style={{ marginTop: 20 }}>
            闲置资产
          </Typography.Title>
          <ConfigurableTable<ReportAssetCatalogItem>
            columns={catalogColumns}
            {...listTableProps(inactiveQuery, {
              rowKey: (r) => `${r!.resourceType}-${r!.resourceId}`,
              pagination: buildPagination,
              empty: <Empty title="暂无闲置资产" />,
            })}
          />
          <Typography.Title heading={5} style={{ marginTop: 20 }}>
            弃用公告
          </Typography.Title>
          <ConfigurableTable<ReportDeprecationNotice>
            columns={noticeColumns}
            onChange={(change) => noticeSort.changeSort(change, usagePagination.resetPage)}
            {...listTableProps(noticesQuery, { pagination: buildPagination, empty: <Empty title="暂无弃用公告" /> })}
          />
        </TabPane>
      </Tabs>

      <SideSheet
        title={`使用影响：${usageTarget?.name ?? ''}`}
        visible={!!usageTarget}
        width={520}
        onCancel={() => setUsageTarget(undefined)}
      >
        {usageQuery.isError && <Banner type="danger" description="资产使用影响加载失败" />}
        {usageQuery.isFetching && <Typography.Text>正在分析使用影响…</Typography.Text>}
        {usageQuery.data && (
          <Space vertical align="start">
            <Typography.Title heading={4}>
              {usageQuery.data.views} 次查看 · {usageQuery.data.queries} 次查询
            </Typography.Title>
            <Typography.Text>
              导出 {usageQuery.data.exports} 次，独立用户 {usageQuery.data.uniqueUsers} 人
            </Typography.Text>
            <Typography.Text>
              最后使用：
              <DateTimeText value={usageQuery.data.lastUsedAt} empty="从未使用" />
            </Typography.Text>
            {usageQuery.data.deprecated && (
              <Banner type="warning" description={usageQuery.data.deprecationNotice?.message ?? '该资产已弃用'} />
            )}
          </Space>
        )}
      </SideSheet>

      <EditFormModal modal={templateModal} width={680}>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Input field="name" label="模板名称" rules={[{ required: true }]} />
          </Col>
          <Col xs={24} md={12}>
            <Form.Input field="code" label="模板编码" disabled={templateModal.isEdit} rules={[{ required: true }]} />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="type"
              label="模板类型"
              style={{ width: '100%' }}
              optionList={templateTypeOptions}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="status"
              label="状态"
              style={{ width: '100%' }}
              optionList={[
                { value: 'enabled', label: '启用' },
                { value: 'disabled', label: '停用' },
              ]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="ownerId"
              label="负责人"
              filter
              showClear
              style={{ width: '100%' }}
              optionList={userOptions}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="folderId"
              label="模板目录"
              filter
              showClear
              style={{ width: '100%' }}
              optionList={templateFolders.map((f) => ({ value: f.id, label: f.name }))}
            />
          </Col>
        </Row>
        <Form.TextArea field="description" label="说明" autosize rows={2} />
        <FormJsonEditor field="content" height={240} label="模板内容" rules={[{ required: true }]} />
      </EditFormModal>

      <EditFormModal modal={deprecationModal} width={680}>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Select
              field="resourceType"
              label="资源类型"
              disabled={deprecationModal.isEdit}
              style={{ width: '100%' }}
              optionList={resourceTypeOptions}
              rules={[{ required: true }]}
              onChange={(value) => {
                setNoticeResourceType(value as ReportResourceType);
                deprecationModal.formApi.current?.setValue('resourceId', undefined);
              }}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="resourceId"
              label="资源"
              disabled={deprecationModal.isEdit}
              filter
              style={{ width: '100%' }}
              optionList={(noticeAssetsQuery.data?.list ?? []).map((item) => ({
                value: item.resourceId,
                label: item.name,
              }))}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.DatePicker
              field="effectiveAt"
              label="生效时间"
              type="dateTime"
              style={{ width: '100%' }}
              rules={[{ required: true }]}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.DatePicker field="expiresAt" label="到期时间" type="dateTime" style={{ width: '100%' }} />
          </Col>
          <Col xs={24} md={12}>
            <Form.Select
              field="replacementResourceType"
              label="替代资源类型"
              showClear
              style={{ width: '100%' }}
              optionList={resourceTypeOptions}
            />
          </Col>
          <Col xs={24} md={12}>
            <Form.InputNumber field="replacementResourceId" label="替代资源 ID" min={1} style={{ width: '100%' }} />
          </Col>
        </Row>
        <Form.Input field="title" label="公告标题" rules={[{ required: true }]} />
        <Form.TextArea field="message" label="公告内容" autosize rows={4} rules={[{ required: true }]} />
      </EditFormModal>

      <SideSheet
        title={`模板预览：${previewTemplate?.name ?? ''}`}
        visible={!!previewTemplate}
        width={640}
        onCancel={() => setPreviewTemplate(undefined)}
      >
        <Banner type="info" description="以下为模板安全预览，不会创建或修改任何资源。" />
        <JsonBlock value={previewTemplate ? previewTemplate.content : ''} style={{ marginTop: 12 }} maxHeight={480} />
      </SideSheet>
    </div>
  );
}
