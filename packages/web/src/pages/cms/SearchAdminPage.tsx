import { jsonField, optionalNumberField, stringField, usePageSearch } from '@/lib/page-search';
import { useEffect, useState } from 'react';
import { compactParams } from '@/lib/query';
import { Button, Form, Input, Tag, Toast, Typography, Tabs, TabPane, Modal, Select } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { RefreshCw, SplitSquareHorizontal, Plus, Trash2 } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import AsyncTaskProgress from '@/components/AsyncTaskProgress';
import { SearchToolbar } from '@/components/SearchToolbar';
import { useMyAsyncTasks } from '@/hooks/useAsyncTasks';
import { useEditModal } from '@/hooks/useEditModal';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import {
  useCmsSearchTest,
  useCmsSegmentPreview,
  useCmsSearchReindex,
  useCmsSearchWordList,
  useSaveCmsSearchWord,
  useDeleteCmsSearchWord,
  useCmsHotKeywords,
  useClearCmsHotKeywords,
  useBatchCmsSearchWords,
  useCmsHotwordGroups,
  useSaveCmsHotwordGroup,
  useDeleteCmsHotwordGroup,
  useSaveCmsHotword,
  useDeleteCmsHotword,
  cmsSearchKeys,
  cmsSearchWordKeys,
} from '@/hooks/queries/cms';
import { CMS_SEARCH_WORD_TYPES, CMS_SEARCH_WORD_TYPE_LABELS } from '@zenith/shared/cms';
import { COMMON_STATUS_OPTIONS, enumValueOf, USER_STATUSES } from '@zenith/shared/core';
import type { CmsSearchResult, CmsSearchWord, CmsHotKeyword } from '@zenith/shared/cms';
import { CmsSiteSelect } from './CmsSiteSelect';
import { formatDateTimeRangeForApi } from '@/utils/date';
import { CreateButton, SearchButton } from '@/components/toolbar-controls';
import { DateRangeFilter, FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { dateTimeColumn, renderEllipsis, renderEnabledStatusTag } from '@/utils/table-columns';
import { abortSubmit } from '@/lib/abort-submit';
import {
  confirmAndDelete,
  deleteAction,
  ListSearchToolbar,
  listTableProps,
  useCrudOperationColumn,
} from '@/components/list-page';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';
// ─── 检索测试 Tab ─────────────────────────────────────────────────────────────
interface SearchTestParams {
  keyword: string;
}

const defaultSearchTestParams: SearchTestParams = { keyword: '' };

function SearchTestTab({
  siteId,
  onSiteChange,
}: Readonly<{ siteId: number | undefined; onSiteChange: (v: number) => void }>) {
  const { hasPermission } = usePermission();
  // 「检索测试」是可重复点击的动作型按钮：关键词未变时 query key 不变，useListSearch 保证每次点击都失效回源；
  // 分词预览与检索结果同源于关键词，一并失效
  const { page, buildPagination, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<SearchTestParams>({
      urlKey: 'searchTest',
      defaults: defaultSearchTestParams,
      listKey: cmsSearchKeys.tests,
      extraKeys: [cmsSearchKeys.segments],
      pageSize: 10,
    });
  const keyword = submittedParams.keyword.trim();

  const searchQuery = useCmsSearchTest({ siteId, keyword, page }, !!keyword && siteId !== undefined);
  const segmentQuery = useCmsSegmentPreview(siteId, keyword, !!keyword && siteId !== undefined);
  const reindexMutation = useCmsSearchReindex();
  const { tasks, loading: tasksLoading, refresh } = useMyAsyncTasks({ taskTypes: ['cms-search-reindex'] });

  const total = searchQuery.data?.total ?? 0;

  async function handleReindex() {
    await reindexMutation.mutateAsync({ body: { siteId: siteId ?? null } });
    Toast.success('索引重建任务已提交');
    refresh();
  }

  const columns: ColumnProps<CmsSearchResult>[] = [
    {
      title: '标题（高亮）',
      dataIndex: 'titleHighlight',
      width: 320,
      render: (v: string) => <span dangerouslySetInnerHTML={{ __html: v }} />,
    },
    {
      title: '摘要片段',
      dataIndex: 'snippet',
      width: 380,
      render: (v: string) => <span dangerouslySetInnerHTML={{ __html: v }} />,
    },
    { title: '栏目', dataIndex: 'channelName', width: 110 },
    {
      title: '访问地址',
      dataIndex: 'url',
      width: 300,
      render: (v: string, record: CmsSearchResult) => (
        <Typography.Text
          ellipsis={{ showTooltip: true }}
          style={{ maxWidth: 280 }}
          link={{
            href: v,
            target: record.isExternal ? '_blank' : undefined,
            rel: record.isExternal ? 'noreferrer' : undefined,
          }}
        >
          {v}
        </Typography.Text>
      ),
    },
    { title: '相关度', dataIndex: 'rank', width: 90, align: 'right', render: (v: number) => v.toFixed(4) },
    dateTimeColumn('发布时间', 'publishedAt'),
  ];

  const taskColumns: ColumnProps[] = [
    { title: '任务', dataIndex: 'title', width: 260 },
    {
      title: '进度',
      width: 190,
      render: (_: unknown, record) => <AsyncTaskProgress task={record} noteDisplay="tooltip" />,
    },
    dateTimeColumn('提交时间', 'createdAt'),
  ];

  return (
    <>
      <SearchToolbar>
        <CmsSiteSelect
          value={siteId}
          onChange={(v) => {
            onSiteChange(v);
            handleReset();
          }}
          width={180}
        />
        <KeywordInput placeholder="输入关键词测试检索效果..." {...bindKeyword('keyword')} width={260} />
        <SearchButton onClick={handleSearch}>检索测试</SearchButton>
        {hasPermission('cms:search:manage') ? (
          <Button
            icon={<RefreshCw size={14} />}
            loading={reindexMutation.isPending}
            onClick={() => void handleReindex()}
          >
            重建索引{siteId ? '（当前站点）' : '（全部站点）'}
          </Button>
        ) : null}
      </SearchToolbar>

      {keyword && segmentQuery.data ? (
        <div style={{ margin: '12px 0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <SplitSquareHorizontal size={14} style={{ color: 'var(--semi-color-text-2)' }} />
          <Typography.Text type="secondary" size="small">
            分词结果：
          </Typography.Text>
          {segmentQuery.data.tokens.map((t) => (
            <Tag key={t} size="small" color="blue">
              {t}
            </Tag>
          ))}
          <Typography.Text type="secondary" size="small">
            命中 {total} 条
          </Typography.Text>
        </div>
      ) : null}

      <ConfigurableTable<CmsSearchResult>
        columns={columns}
        {...listTableProps(
          { ...searchQuery, data: searchQuery.data },
          {
            rowKey: (record) => String(record?.id ?? ''),
            pagination: buildPagination,
            empty: keyword ? '未检索到内容' : '输入关键词开始检索测试',
          },
        )}
      />

      <Typography.Title heading={6} style={{ margin: '20px 0 8px' }}>
        索引重建任务
      </Typography.Title>
      <ConfigurableTable
        columns={taskColumns}
        {...listTableProps({ data: tasks, isFetching: tasksLoading, refetch: refresh }, { empty: '暂无重建任务' })}
      />
    </>
  );
}

// ─── 自定义词典 Tab ───────────────────────────────────────────────────────────
function DictTab({
  siteId,
  onSiteChange,
}: Readonly<{ siteId: number | undefined; onSiteChange: (value: number) => void }>) {
  const { hasPermission } = usePermission();
  const { page, pageSize, setPage, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<{
      keyword: string;
      type?: 'extension' | 'stop';
      groupName: string;
      status?: string;
    }>({
      urlKey: 'dict',
      defaults: { keyword: '', type: undefined, groupName: '', status: undefined },
      listKey: cmsSearchWordKeys.lists,
      onSearch: () => setSelectedIds([]),
      onReset: () => setSelectedIds([]),
    });
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    type: submittedParams.type,
    groupName: submittedParams.groupName,
    status: enumValueOf(USER_STATUSES, submittedParams.status),
  });
  const listQuery = useCmsSearchWordList(
    {
      page,
      pageSize,
      siteId: siteId ?? 0,
      ...filterQuery,
    },
    siteId !== undefined,
  );
  const saveMutation = useSaveCmsSearchWord();
  const modal = useEditModal<CmsSearchWord, Partial<CmsSearchWord>, Record<string, unknown>>({
    entityName: '词条',
    save: saveMutation,
    defaults: { type: 'extension', groupName: '默认分组', weight: 1000, status: 'enabled' },
    toValues: (record) => ({
      word: record.word,
      type: record.type,
      groupName: record.groupName,
      weight: record.weight,
      status: record.status,
      remark: record.remark ?? '',
    }),
    beforeSave: (values, { isEdit }) => {
      if (!isEdit && !siteId) abortSubmit('validation');
      return { ...values, ...(!isEdit ? { siteId } : {}) };
    },
  });
  const deleteMutation = useDeleteCmsSearchWord();
  const batchMutation = useBatchCmsSearchWords();
  const canManage = hasPermission('cms:search:manage');

  const operationColumn = useCrudOperationColumn<CmsSearchWord>({
    edit: modal,
    remove: (record) => deleteMutation.mutateAsync({ params: { id: record.id } }),
    allow: { edit: canManage, remove: canManage },
    title: '确定要删除该词条吗？',
    content: '词典会即时重建；历史内容索引仍建议重新构建',
    width: 150,
    desktopInlineKeys: ['edit', 'delete'],
  });

  const columns: ColumnProps<CmsSearchWord>[] = [
    { title: '词条', dataIndex: 'word', width: 200 },
    {
      title: '类型',
      dataIndex: 'type',
      width: 100,
      render: (value: CmsSearchWord['type']) => CMS_SEARCH_WORD_TYPE_LABELS[value],
    },
    { title: '分组', dataIndex: 'groupName', width: 130 },
    { title: '词频权重', dataIndex: 'weight', width: 110, align: 'right' },
    { title: '备注', dataIndex: 'remark', minWidth: 220, render: renderEllipsis },
    {
      title: '状态',
      dataIndex: 'status',
      width: 80,
      fixed: 'right',
      render: renderEnabledStatusTag,
    },
    operationColumn,
  ];

  // 批量操作按钮组：桌面 `actions` 与移动端更多菜单共用一份定义（菜单内视觉由容器样式统一）
  const batchActions =
    canManage && selectedIds.length > 0 ? (
      <>
        <Button
          onClick={() =>
            void batchMutation
              .mutateAsync({ action: 'update', body: { ids: selectedIds, status: 'enabled' } })
              .then(() => setSelectedIds([]))
          }
        >
          批量启用
        </Button>
        <Button
          onClick={() => {
            let nextGroup = '';
            Modal.confirm({
              title: '批量调整词典分组',
              content: (
                <Input
                  placeholder="目标分组"
                  onChange={(value) => {
                    nextGroup = value;
                  }}
                />
              ),
              onOk: async () => {
                if (!nextGroup.trim()) abortSubmit('validation');
                await batchMutation.mutateAsync({
                  action: 'update',
                  body: { ids: selectedIds, groupName: nextGroup.trim() },
                });
                setSelectedIds([]);
              },
            });
          }}
        >
          批量分组
        </Button>
        <Button
          type="danger"
          onClick={() => {
            confirmAndDelete({
              title: `删除 ${selectedIds.length} 个词条？`,
              content: '删除后不可恢复。',
              run: () => batchMutation.mutateAsync({ action: 'delete', body: { ids: selectedIds } }),
              successMessage: null,
              onDeleted: () => setSelectedIds([]),
            });
          }}
        >
          批量删除
        </Button>
      </>
    ) : null;

  return (
    <>
      <ListSearchToolbar
        keyword={
          <>
            <CmsSiteSelect
              value={siteId}
              onChange={(value) => {
                onSiteChange(value);
                setPage(1);
                setSelectedIds([]);
              }}
              width={180}
            />
            <KeywordInput placeholder="搜索词条..." {...bindKeyword('keyword')} width={200} />
          </>
        }
        filters={
          <>
            <FilterSelect
              placeholder="全部词典类型"
              items={CMS_SEARCH_WORD_TYPES.map((value) => ({ value, label: CMS_SEARCH_WORD_TYPE_LABELS[value] }))}
              {...bind('type')}
              width={140}
            />
            <KeywordInput placeholder="分组" {...bindKeyword('groupName')} width={130} />
            <StatusSelect items={COMMON_STATUS_OPTIONS} {...bind('status')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        create={canManage ? <CreateButton onClick={modal.openCreate}>新增词条</CreateButton> : null}
        actions={batchActions}
      />
      <ConfigurableTable<CmsSearchWord>
        columns={columns}
        {...listTableProps(listQuery, {
          rowKey: (record) => String(record?.id ?? ''),
          pagination: (total) => buildPagination(total, () => setSelectedIds([])),
          empty: '暂无自定义词条',
          rowSelection: {
            selectedRowKeys: selectedIds.map(String),
            onChange: (keys) => setSelectedIds((keys ?? []).map(Number)),
          },
        })}
      />
      <EditFormModal modal={modal} width={480}>
        <Form.Input
          field="word"
          label="词条"
          placeholder="如：泽尼斯系统"
          rules={[{ required: true, message: '请输入词条' }]}
        />
        <Form.TagInput
          field="synonyms"
          label="同义词"
          placeholder="输入词语后回车"
          extraText="扩展词可配置等价检索词；随站点发布版本生效。"
        />
        <Form.Select
          field="type"
          label="类型"
          optionList={CMS_SEARCH_WORD_TYPES.map((value) => ({ value, label: CMS_SEARCH_WORD_TYPE_LABELS[value] }))}
        />
        <Form.Input field="groupName" label="分组" />
        <Form.InputNumber
          field="weight"
          label="词频权重"
          min={1}
          max={999999}
          style={{ width: 180 }}
          extraText="越大越优先成词，默认 1000"
        />
        <FormStatusRadioGroup />
        <Form.Input field="remark" label="备注" />
      </EditFormModal>
    </>
  );
}

// ─── 搜索热词 Tab ─────────────────────────────────────────────────────────────
const hotKeywordSearch = {
  'hot.groupId': optionalNumberField({ integer: true, positive: true }),
  'hot.keyword': stringField(),
  'hot.timeRange': jsonField<[string, string] | null>(
    null,
    (value): value is [string, string] | null =>
      value === null ||
      (Array.isArray(value) &&
        value.length === 2 &&
        value.every((part) => typeof part === 'string' && Number.isFinite(Date.parse(part)))),
  ),
};
const searchSiteScope = {
  siteId: optionalNumberField({ integer: true, positive: true }),
  'hot.groupId': hotKeywordSearch['hot.groupId'],
};

function HotKeywordsTab({
  siteId,
  onSiteChange,
}: Readonly<{ siteId: number | undefined; onSiteChange: (v: number) => void }>) {
  const { hasPermission } = usePermission();
  const { values, set: setHotSearch } = usePageSearch(hotKeywordSearch);
  const { 'hot.groupId': requestedGroupId, 'hot.keyword': keyword, 'hot.timeRange': storedRange } = values;
  const timeRange: [Date, Date] | null = storedRange ? [new Date(storedRange[0]), new Date(storedRange[1])] : null;
  const setGroupId = (id: number | undefined) => setHotSearch({ 'hot.groupId': id });
  const groupsQuery = useCmsHotwordGroups(siteId);
  const groupId = groupsQuery.data?.some((group) => group.id === requestedGroupId) ? requestedGroupId : undefined;
  useEffect(() => {
    if (requestedGroupId === undefined || !groupsQuery.isSuccess || groupsQuery.isFetching || groupId !== undefined)
      return;
    setHotSearch((current) => (current['hot.groupId'] === requestedGroupId ? { 'hot.groupId': undefined } : {}), {
      replace: true,
    });
  }, [requestedGroupId, groupsQuery.isSuccess, groupsQuery.isFetching, groupId, setHotSearch]);
  // 选中即查询（无查询按钮语义），筛选值直接进查询参数
  const hotQuery = useCmsHotKeywords({
    siteId: requestedGroupId === undefined || groupId !== undefined || groupsQuery.isError ? siteId : undefined,
    ...compactParams({ groupId, keyword, ...formatDateTimeRangeForApi(timeRange) }),
  });
  const clearMutation = useClearCmsHotKeywords();
  const saveGroupMutation = useSaveCmsHotwordGroup();
  const deleteGroupMutation = useDeleteCmsHotwordGroup();
  const saveHotwordMutation = useSaveCmsHotword();
  const deleteHotwordMutation = useDeleteCmsHotword();
  const canManage = hasPermission('cms:search:manage');

  const columns: ColumnProps<CmsHotKeyword>[] = [
    { title: '排名', width: 80, render: (_: unknown, __: CmsHotKeyword, index: number) => index + 1 },
    { title: '关键词', dataIndex: 'keyword', minWidth: 260 },
    { title: '分组', dataIndex: 'groupName', width: 140, render: (value: string | null) => value ?? '未分组' },
    { title: '搜索次数', dataIndex: 'count', width: 120, align: 'right' },
    { title: '排序', dataIndex: 'sort', width: 90 },
    createOperationColumn<CmsHotKeyword>({
      width: 150,
      desktopInlineKeys: ['edit', 'delete'],
      actions: (record) =>
        canManage && record.id
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => {
                  let sort = record.sort;
                  let status: 'enabled' | 'disabled' = record.status;
                  Modal.confirm({
                    title: `编辑热词「${record.keyword}」`,
                    content: (
                      <div style={{ display: 'grid', gap: 8 }}>
                        <Input
                          defaultValue={String(sort)}
                          placeholder="排序"
                          onChange={(value) => {
                            sort = Number(value) || 0;
                          }}
                        />
                        <Select
                          defaultValue={status}
                          optionList={COMMON_STATUS_OPTIONS}
                          onChange={(value) => {
                            status = value as 'enabled' | 'disabled';
                          }}
                        />
                      </div>
                    ),
                    onOk: async () => {
                      await saveHotwordMutation.mutateAsync({ id: record.id!, values: { sort, status } });
                      Toast.success('热词已更新');
                    },
                  });
                },
              },
              // oxlint-disable-next-line eslint-js/no-restricted-syntax -- 按权限条件拼装的动作数组，保留 createOperationColumn
              deleteAction({
                hidden: !canManage || !record.id,
                title: `删除热词「${record.keyword}」？`,
                run: () => deleteHotwordMutation.mutateAsync({ params: { id: record.id! } }),
                successMessage: '热词已删除',
              }),
            ]
          : [],
    }),
  ];

  return (
    <>
      <SearchToolbar>
        <CmsSiteSelect value={siteId} onChange={onSiteChange} width={180} />
        <FilterSelect
          placeholder="全部热词分组"
          items={(groupsQuery.data ?? []).map((group) => ({ value: group.id, label: group.name }))}
          value={groupId}
          onChange={(value) => setGroupId(value as number | undefined)}
          width={150}
        />
        <KeywordInput
          placeholder="关键词"
          value={keyword}
          onChange={(value) => setHotSearch({ 'hot.keyword': value }, { replace: true })}
          width={150}
        />
        <DateRangeFilter
          value={timeRange}
          onChange={(range) =>
            setHotSearch({ 'hot.timeRange': range ? [range[0].toISOString(), range[1].toISOString()] : undefined })
          }
        />
        {canManage && siteId ? (
          <Button
            icon={<Plus size={14} />}
            onClick={() => {
              let name = '';
              Modal.confirm({
                title: '新建热词分组',
                content: (
                  <Input
                    placeholder="分组名称"
                    onChange={(value) => {
                      name = value;
                    }}
                  />
                ),
                onOk: async () => {
                  if (!name.trim()) abortSubmit('validation');
                  await saveGroupMutation.mutateAsync({
                    values: { siteId, name: name.trim(), sort: 0, status: 'enabled' },
                  });
                  Toast.success('分组已创建');
                },
              });
            }}
          >
            新建分组
          </Button>
        ) : null}
        {canManage && siteId ? (
          <CreateButton
            onClick={() => {
              let word = '';
              Modal.confirm({
                title: '添加可管理热词',
                content: (
                  <Input
                    placeholder="热词"
                    onChange={(value) => {
                      word = value;
                    }}
                  />
                ),
                onOk: async () => {
                  if (!word.trim()) abortSubmit('validation');
                  await saveHotwordMutation.mutateAsync({
                    values: { siteId, groupId: groupId ?? null, keyword: word.trim(), sort: 0, status: 'enabled' },
                  });
                  Toast.success('热词已添加');
                },
              });
            }}
          >
            添加热词
          </CreateButton>
        ) : null}
        {canManage && groupId ? (
          <Button
            onClick={() => {
              const current = groupsQuery.data?.find((group) => group.id === groupId);
              let name = current?.name ?? '';
              Modal.confirm({
                title: '重命名当前热词分组',
                content: (
                  <Input
                    defaultValue={name}
                    onChange={(value) => {
                      name = value;
                    }}
                  />
                ),
                onOk: async () => {
                  if (!name.trim()) abortSubmit('validation');
                  await saveGroupMutation.mutateAsync({ id: groupId, values: { name: name.trim() } });
                  Toast.success('分组已更新');
                },
              });
            }}
          >
            重命名分组
          </Button>
        ) : null}
        {canManage && groupId ? (
          <Button
            type="danger"
            onClick={() => {
              confirmAndDelete({
                title: '删除当前热词分组？',
                content: '仅空分组可删除。',
                run: () => deleteGroupMutation.mutateAsync({ params: { id: groupId } }),
                successMessage: '分组已删除',
                onDeleted: () => setGroupId(undefined),
              });
            }}
          >
            删除分组
          </Button>
        ) : null}
        {canManage && siteId ? (
          <Button
            type="danger"
            icon={<Trash2 size={14} />}
            onClick={() => {
              confirmAndDelete({
                title: '清空当前站点的搜索热词？',
                run: () => clearMutation.mutateAsync({ body: { siteId } }),
                successMessage: '已清空',
                onDeleted: () => {
                  void hotQuery.refetch();
                },
              });
            }}
          >
            清空热词
          </Button>
        ) : null}
      </SearchToolbar>
      <ConfigurableTable<CmsHotKeyword>
        columns={columns}
        {...listTableProps(hotQuery, { rowKey: 'keyword', empty: '暂无搜索记录' })}
      />
    </>
  );
}

// ════════════════════════════════════════════════════════════════════════════
export default function SearchAdminPage() {
  const {
    values: { siteId },
    set,
  } = usePageSearch(searchSiteScope);
  const setSiteId = (next: number) => {
    if (next !== siteId) set({ siteId: next, 'hot.groupId': undefined }, { resetListPages: ['searchTest', 'dict'] });
  };
  const [activeTab, setActiveTab] = useUrlTabState(['test', 'dict', 'hot'] as const, 'test');

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as typeof activeTab)}
        type="line"
        lazyRender
        keepDOM={false}
      >
        <TabPane tab="检索测试" itemKey="test">
          <SearchTestTab siteId={siteId} onSiteChange={setSiteId} />
        </TabPane>
        <TabPane tab="自定义词典" itemKey="dict">
          <DictTab siteId={siteId} onSiteChange={setSiteId} />
        </TabPane>
        <TabPane tab="搜索热词" itemKey="hot">
          <HotKeywordsTab siteId={siteId} onSiteChange={setSiteId} />
        </TabPane>
      </Tabs>
    </div>
  );
}
