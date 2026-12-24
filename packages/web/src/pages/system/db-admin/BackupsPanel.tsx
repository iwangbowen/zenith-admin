import { useEffect, useState } from 'react';
import { Form, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import { enumValueOf, formatBytes } from '@zenith/shared/core';
import {
  DB_BACKUP_STATUS_LABELS,
  DB_BACKUP_STATUSES,
  DB_BACKUP_STATUS_OPTIONS,
  DB_BACKUP_TYPE_LABELS,
  DB_BACKUP_TYPE_OPTIONS,
  dbAdminContract,
  dbBackupSortFields,
  type CreateDbBackupInput,
  type DbBackup,
  type DbBackupCreated,
  type DbBackupStatus,
  type DbBackupType,
} from '@zenith/shared/ops';
import ConfigurableTable from '@/components/ConfigurableTable';
import { deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { FilterSelect, StatusSelect } from '@/components/search-filters';
import { CreateButton } from '@/components/toolbar-controls';
import { useEditModal } from '@/hooks/useEditModal';
import { useListSearch, useManualSearchLoading } from '@/hooks/useListSearch';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import {
  dbAdminKeys,
  useCreateDbBackup,
  useDbBackups,
  useDeleteDbBackup,
  useMarkDbBackupFailed,
} from '@/hooks/queries/db-admin';
import { urlOf } from '@/lib/contract-query';
import { formatDurationMs } from '@/utils/format';
import { request } from '@/utils/request';
import { createdAtColumn, EMPTY_PLACEHOLDER, useServerTableSort } from '@/utils/table-columns';
import { EditFormModal } from '@/components/EditFormModal';
import { isDbBackupStuck } from '@/utils/stuck-jobs';
import { confirmDanger } from '@/utils/confirm';

const { Text } = Typography;

interface SearchParams {
  status?: DbBackupStatus;
  type?: DbBackupType;
}

const defaultSearchParams: SearchParams = { status: undefined, type: undefined };

const STATUS_TAG_COLORS: Record<DbBackupStatus, 'grey' | 'blue' | 'green' | 'red'> = {
  pending: 'grey',
  running: 'blue',
  success: 'green',
  failed: 'red',
};

/**
 * 数据库管理 → 备份：备份记录列表 + 创建 / 下载 / 删除。
 * 创建后接口只回任务回执，产物在后台生成，列表在有未完成记录时自动轮询；
 * 查看复用 system:db-admin:view，创建 / 删除与其余运维操作一样要求 system:db-admin:maintain。
 */
export function BackupsPanel({ canMaintain, active }: Readonly<{ canMaintain: boolean; active: boolean }>) {
  // 与其它面板一致：首次切到本 Tab 才开始取数，之后保持挂载以保留筛选与分页
  const [activated, setActivated] = useState(false);
  useEffect(() => {
    if (active) setActivated(true);
  }, [active]);

  const {
    page,
    pageSize,
    setPage,
    resetPage,
    buildPagination,
    bind,
    submittedParams,
    searchVersion,
    handleSearch,
    handleReset,
    applySearch,
  } = useListSearch<SearchParams>({
    urlKey: 'backups',
    defaults: defaultSearchParams,
    listKey: dbAdminKeys.backupLists,
  });
  useListDeepLink(
    ['status'],
    ({ status: value }) => {
      const status = enumValueOf(DB_BACKUP_STATUSES, value);
      if (status) applySearch({ ...submittedParams, status });
    },
    { getNextParams: ({ status }) => (enumValueOf(DB_BACKUP_STATUSES, status) ? { tab: 'backups' } : undefined) },
  );
  const { sort, sortColumn, changeSort } = useServerTableSort(dbBackupSortFields, {
    urlKey: 'backups',
    defaultSort: { sortBy: 'createdAt', sortOrder: 'desc' },
  });
  const listQuery = useDbBackups(
    { page, pageSize, status: submittedParams.status, type: submittedParams.type, ...sort },
    active,
  );
  const manualLoading = useManualSearchLoading(searchVersion, listQuery.isFetching);
  const createMutation = useCreateDbBackup();
  const deleteMutation = useDeleteDbBackup();
  const markFailedMutation = useMarkDbBackupFailed();
  const createModal = useEditModal<DbBackupCreated, Partial<CreateDbBackupInput>>({
    save: {
      isPending: createMutation.isPending,
      mutateAsync: ({ values }) => createMutation.mutateAsync({ body: values as CreateDbBackupInput }),
    },
    defaults: { type: 'pg_dump' },
    successMessage: () => '备份任务已创建',
    onSaved: () => setPage(1),
  });

  const handleDownload = async (record: DbBackup) => {
    if (!record.fileId) {
      Toast.warning('该备份没有关联文件');
      return;
    }
    // 备份产物是 restricted 托管文件，通用 /files/{id}/content 对它返回 404，
    // 只能走带 system:db-admin:view 的专用下载路由
    await request.download(
      urlOf(dbAdminContract.downloadBackup, { params: { id: record.id } }),
      record.name || `backup-${record.id}`,
    );
  };

  const handleMarkFailed = (record: DbBackup) => {
    confirmDanger({
      title: `将卡死备份「${record.name}」标记为失败？`,
      content: '仅能结束运行超过两小时或等待超过十分钟的备份记录。请先确认执行进程已停止，之后可重新创建备份。',
      okText: '标记为失败',
      onOk: async () => {
        await markFailedMutation.mutateAsync({ params: { id: record.id } });
        Toast.success('卡死备份已标记为失败');
      },
    });
  };

  const columns = [
    { title: 'ID', dataIndex: 'id', width: 60 },
    { title: '名称', dataIndex: 'name', minWidth: 260 },
    {
      title: '类型',
      dataIndex: 'type',
      width: 130,
      render: (v: DbBackupType) => <Tag size="small">{DB_BACKUP_TYPE_LABELS[v]}</Tag>,
    },
    {
      title: '文件大小',
      dataIndex: 'fileSize',
      ...sortColumn('fileSize'),
      width: 116,
      align: 'right' as const,
      render: (v: number | null) => (v == null ? EMPTY_PLACEHOLDER : formatBytes(v)),
    },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      ...sortColumn('durationMs'),
      width: 100,
      align: 'right' as const,
      render: (v: number | null) => formatDurationMs(v),
    },
    { title: '创建者', dataIndex: 'createdByName', width: 100, render: (v: string | null) => v || EMPTY_PLACEHOLDER },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      fixed: 'right' as const,
      render: (v: DbBackupStatus, record: DbBackup) => {
        const tag = (
          <Tag color={STATUS_TAG_COLORS[v]} size="small">
            {DB_BACKUP_STATUS_LABELS[v]}
          </Tag>
        );
        return record.errorMessage ? (
          <Tooltip content={<Text style={{ maxWidth: 400, wordBreak: 'break-all' }}>{record.errorMessage}</Text>}>
            {tag}
          </Tooltip>
        ) : (
          tag
        );
      },
    },
    createOperationColumn<DbBackup>({
      width: 150,
      desktopInlineKeys: ['download', 'delete'],
      actions: (record) => [
        {
          key: 'download',
          label: '下载',
          hidden: !(record.fileId && record.status === 'success'),
          onClick: () => void handleDownload(record),
        },
        deleteAction({
          hidden: !canMaintain,
          title: `确定要删除备份「${record.name}」吗？`,
          content: '仅删除备份记录，已归档到文件存储的备份文件不会一并删除。',
          run: () => deleteMutation.mutateAsync({ params: { id: record.id } }),
          successMessage: '已删除',
        }),
        {
          key: 'mark-failed',
          label: '标记为失败',
          danger: true,
          hidden: !canMaintain || !isDbBackupStuck(record),
          loading: markFailedMutation.isPending && markFailedMutation.variables?.params.id === record.id,
          onClick: () => handleMarkFailed(record),
        },
      ],
    }),
  ];

  if (!activated) return null;

  return (
    <div style={{ height: '100%', overflow: 'auto', padding: 4 }}>
      <ListSearchToolbar
        filters={
          <>
            <FilterSelect<DbBackupType>
              placeholder="全部备份类型"
              items={DB_BACKUP_TYPE_OPTIONS}
              {...bind('type')}
              width={150}
            />
            <StatusSelect<DbBackupStatus> items={DB_BACKUP_STATUS_OPTIONS} {...bind('status')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        create={canMaintain && <CreateButton onClick={createModal.openCreate}>新增备份</CreateButton>}
        filterTitle="备份筛选"
      />

      <ConfigurableTable<DbBackup>
        columns={columns}
        onChange={(change) => changeSort(change, resetPage)}
        {...listTableProps(listQuery, { pagination: buildPagination, loadingMode: 'initial', manualLoading })}
      />

      <EditFormModal modal={createModal} title="创建备份" okText="确定" cancelText="取消">
        <Form.Select
          field="type"
          label="备份类型"
          rules={[{ required: true, message: '请选择备份类型' }]}
          optionList={DB_BACKUP_TYPE_OPTIONS}
          style={{ width: '100%' }}
          placeholder="请选择备份类型"
          extraText="pg_dump 生成完整 SQL（gzip 压缩，需服务器安装 PostgreSQL 客户端）；Drizzle 导出逐表生成 JSON"
        />
        <Form.Input field="name" label="备份名称" placeholder="可选，默认自动生成" style={{ width: '100%' }} />
      </EditFormModal>
    </div>
  );
}

BackupsPanel.displayName = 'BackupsPanel';
