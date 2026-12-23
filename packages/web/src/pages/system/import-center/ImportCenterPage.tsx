/**
 * 数据导入中心：导入历史列表（任务中心 data-import 过滤视图）+「新建导入」统一入口。
 * 与导出中心页对偶：筛选工具栏 + 表格为主体，实体选择收进新建弹窗。
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Tabs, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { AsyncTask, ImportEntityMeta } from '@zenith/shared/tasks';
import { ASYNC_TASK_STATUSES, IMPORT_TASK_TYPES } from '@zenith/shared/tasks';
import { enumValueOf } from '@zenith/shared/core';
import { ImportProgressModal } from '@/components/ImportButton';
import AsyncTaskProgress from '@/components/AsyncTaskProgress';
import ConfigurableTable from '@/components/ConfigurableTable';
import { ListSearchToolbar, listTableProps } from '@/components/list-page';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { CreateButton } from '@/components/toolbar-controls';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { dateTimeColumn, EMPTY_PLACEHOLDER, useServerTableSort } from '@/utils/table-columns';
import { asyncTaskSortFields } from '@zenith/shared/tasks';
import { useListSearch, useManualSearchLoading } from '@/hooks/useListSearch';
import { importJobKeys, useImportEntities } from '@/hooks/queries/import-jobs';
import { asyncTaskKeys, useAsyncTaskList } from '@/hooks/queries/async-tasks';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import NewImportModal from './NewImportModal';
import { groupImportEntitiesByModule } from './import-entity-groups';
import ImportJobStatsTab from './ImportJobStatsTab';
import { useFilterQuery } from '@/hooks/useFilterQuery';

type TabKey = 'list' | 'stats';

const { Text } = Typography;

interface SearchParams {
  entity?: string;
  status?: string;
  keyword: string;
}

const defaultSearchParams: SearchParams = { entity: undefined, status: undefined, keyword: '' };
const EMPTY_ENTITIES: ImportEntityMeta[] = [];
const EMPTY_TASKS: AsyncTask[] = [];

const TASK_STATUS_META = {
  pending: { label: '排队中', color: 'grey' },
  running: { label: '执行中', color: 'blue' },
  success: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'grey' },
} as const satisfies Record<AsyncTask['status'], { label: string; color: string }>;

const statusOptions = [
  { value: 'pending', label: '排队中' },
  { value: 'running', label: '执行中' },
  { value: 'success', label: '成功' },
  { value: 'failed', label: '失败' },
  { value: 'cancelled', label: '已取消' },
];

/** 从任务 payload 提取实体标识与预检标记 */
function parsePayload(task: AsyncTask): { entity: string | null; dryRun: boolean } {
  const payload = task.payload as { entity?: string; dryRun?: boolean } | null;
  return { entity: payload?.entity ?? null, dryRun: Boolean(payload?.dryRun) };
}

export default function ImportCenterPage() {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useUrlTabState(['list', 'stats'] as const, 'list');
  const { sort, sortColumn, changeSort } = useServerTableSort(asyncTaskSortFields, { urlKey: 'list' });
  const {
    page,
    pageSize,
    resetPage,
    buildPagination,
    bind,
    bindKeyword,
    submittedParams,
    searchVersion,
    handleSearch,
    handleReset,
  } = useListSearch<SearchParams>({ urlKey: 'list', defaults: defaultSearchParams, listKey: asyncTaskKeys.lists });

  const [newImportVisible, setNewImportVisible] = useState(false);
  const [hasActiveTask, setHasActiveTask] = useState(false);
  /** 进度弹窗当前查看的任务（新提交或历史行「查看明细」） */
  const [progressTask, setProgressTask] = useState<{ id: number; title: string } | null>(null);

  const entitiesQuery = useImportEntities();
  const entities = entitiesQuery.data ?? EMPTY_ENTITIES;
  const entityMap = useMemo(() => new Map(entities.map((e) => [e.entity, e])), [entities]);
  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    status: enumValueOf(ASYNC_TASK_STATUSES, submittedParams.status),
    keyword: submittedParams.keyword,
    // 实体标识存于任务 payload，走内容匹配筛选
    content: submittedParams.entity,
  });

  const listQuery = useAsyncTaskList(
    { page, pageSize, taskTypes: [...IMPORT_TASK_TYPES], ...filterQuery, ...sort },
    // 有进行中的任务时轮询列表（渲染期重新求值，任务终态后自动停止）
    { refetchInterval: hasActiveTask ? 3000 : false },
  );
  const manualLoading = useManualSearchLoading(searchVersion, listQuery.isFetching);
  const list = listQuery.data?.list ?? EMPTY_TASKS;

  useEffect(() => {
    setHasActiveTask(list.some((t) => t.status === 'pending' || t.status === 'running'));
  }, [list]);

  const entityOptions = useMemo(() => groupImportEntitiesByModule(entities), [entities]);

  const columns: ColumnProps<AsyncTask>[] = [
    { title: 'ID', dataIndex: 'id', width: 70 },
    {
      title: '任务',
      dataIndex: 'title',
      minWidth: 280,
      ellipsis: { showTitle: false },
      render: (v: string) => (
        <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }}>
          {v}
        </Text>
      ),
    },
    {
      title: '实体',
      width: 110,
      render: (_: unknown, r: AsyncTask) => {
        const { entity } = parsePayload(r);
        if (!entity) return EMPTY_PLACEHOLDER;
        return entityMap.get(entity)?.title ?? entity;
      },
    },
    {
      title: '模式',
      width: 80,
      render: (_: unknown, r: AsyncTask) =>
        parsePayload(r).dryRun ? (
          <Tag size="small" color="orange">
            预检
          </Tag>
        ) : (
          <Tag size="small" color="light-blue">
            导入
          </Tag>
        ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v: AsyncTask['status']) => {
        const meta = TASK_STATUS_META[v] ?? { label: v, color: 'grey' as const };
        return (
          <Tag size="small" color={meta.color as 'grey'}>
            {meta.label}
          </Tag>
        );
      },
    },
    {
      title: '进度',
      width: 220,
      render: (_: unknown, r: AsyncTask) => <AsyncTaskProgress task={r} noteDisplay="tooltip" />,
    },
    { title: '提交人', dataIndex: 'createdByName', width: 110, render: (v: string | null) => v ?? EMPTY_PLACEHOLDER },
    { ...dateTimeColumn('提交时间', 'createdAt'), ...sortColumn('createdAt') },
    createOperationColumn<AsyncTask>({
      width: 120,
      desktopInlineKeys: ['detail'],
      actions: (record) => [
        {
          key: 'detail',
          label: '查看明细',
          onClick: () => {
            const { entity } = parsePayload(record);
            setProgressTask({ id: record.id, title: entityMap.get(entity ?? '')?.title ?? '数据' });
          },
        },
      ],
    }),
  ];

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        collapsible="auto"
        type="line"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as TabKey)}
        lazyRender
      >
        <Tabs.TabPane tab="导入记录" itemKey="list">
          <ListSearchToolbar
            keyword={<KeywordInput placeholder="搜索任务名/文件名" {...bindKeyword('keyword')} width={220} />}
            filters={
              <>
                <FilterSelect
                  placeholder="全部导入实体"
                  groups={entityOptions.map(([module, items]) => ({
                    label: module,
                    items: items.map((e) => ({ value: e.entity, label: e.title })),
                  }))}
                  {...bind('entity')}
                  width={160}
                />
                <StatusSelect items={statusOptions} {...bind('status')} />
              </>
            }
            onSearch={handleSearch}
            onReset={handleReset}
            create={<CreateButton onClick={() => setNewImportVisible(true)}>新建导入</CreateButton>}
          />

          <ConfigurableTable
            columns={columns}
            onChange={(change) => changeSort(change, resetPage)}
            {...listTableProps(listQuery, {
              pagination: buildPagination,
              empty: '暂无导入记录，点击「新建导入」开始',
              loadingMode: 'initial',
              manualLoading,
            })}
          />
        </Tabs.TabPane>

        <Tabs.TabPane tab="导入统计" itemKey="stats">
          <ImportJobStatsTab />
        </Tabs.TabPane>
      </Tabs>

      <NewImportModal
        visible={newImportVisible}
        entities={entities}
        entitiesLoading={entitiesQuery.isPending}
        onClose={() => setNewImportVisible(false)}
        onSubmitted={(taskId, title) => {
          setNewImportVisible(false);
          setProgressTask({ id: taskId, title });
        }}
      />

      <ImportProgressModal
        taskId={progressTask?.id ?? null}
        title={progressTask?.title ?? '数据'}
        onClose={() => setProgressTask(null)}
        onFinished={() => {
          void qc.invalidateQueries({ queryKey: asyncTaskKeys.lists });
          void qc.invalidateQueries({ queryKey: asyncTaskKeys.stats });
          void qc.invalidateQueries({ queryKey: importJobKeys.stats });
        }}
      />
    </div>
  );
}
