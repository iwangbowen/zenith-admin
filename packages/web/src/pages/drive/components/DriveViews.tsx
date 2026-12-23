import { useEffect, useMemo, useState } from 'react';
import { Button, Empty, Space, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { RotateCcw, Trash2 } from 'lucide-react';
import { formatBytes } from '@zenith/shared/core';
import {
  DRIVE_ACTIVITY_ACTION_LABELS,
  DRIVE_ROLE_LABELS,
  DRIVE_SUBJECT_TYPE_LABELS,
  DRIVE_NODE_TYPE_OPTIONS,
  type DriveNodeType,
  type DriveNode,
  type DriveRecentItem,
  type DriveSearchItem,
  type DriveShareLink,
  type DriveSharedItem,
  type DriveView,
} from '@zenith/shared/drive';
import ConfigurableTable from '@/components/ConfigurableTable';
import { FileNameCell } from '@/components/FileNameCell';
import { FilePreviewLayer } from '@/components/FilePreviewLayer';
import { FilePreviewModeToggle, FilePreviewSplit } from '@/components/FilePreviewSplit';
import { useFilePreviewWorkspace } from '@/hooks/useFilePreviewWorkspace';
import { DateRangeFilter, KeywordInput, FilterSelect } from '@/components/search-filters';
import UserSelect from '@/components/UserSelect';
import { formatDateTimeRangeForApi } from '@/utils/date';
import { ListSearchToolbar, listTableProps } from '@/components/list-page';
import { createOperationColumn, type ResponsiveTableAction } from '@/components/ResponsiveTableActions';
import { useFilePreview } from '@/hooks/useFilePreview';
import { useAuth } from '@/hooks/useAuth';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import {
  driveKeys,
  useDeleteDriveShareLink,
  useDriveRecent,
  useDriveRecycle,
  useDriveSearch,
  useDriveSharedWithMe,
  useDriveStarred,
  useEmptyDriveRecycle,
  useMyDriveShareLinks,
  useMyDriveSpaces,
  usePurgeDriveNodes,
  useRestoreDriveNodes,
  useRevokeDriveShareLink,
  useStarDriveNode,
  useUnstarDriveNode,
  useDriveTags,
  useDrivePreviewWatermark,
} from '@/hooks/queries/drive';
import { confirmDanger } from '@/utils/confirm';
import { canPreviewFile, fetchManagedFileBlob, isSidebarPreviewFile } from '@/utils/file-utils';
import { downloadBlob } from '@/utils/download';
import { dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis, useServerTableSort } from '@/utils/table-columns';
import { driveShareLinkSortFields } from '@zenith/shared/drive';
import { nodeDownloadUrl, nodeToManagedFile, roleAtLeast } from '../drive-utils';
import {
  shareLinkAccessColumn,
  shareLinkCapabilitiesColumn,
  shareLinkCopyAction,
  shareLinkExpireColumn,
  shareLinkFileColumn,
  shareLinkStateColumn,
} from '../drive-share-link-columns';
import { useFilterQuery } from '@/hooks/useFilterQuery';

type ListView = Exclude<DriveView, 'space'>;

interface DriveViewsProps {
  readonly view: ListView;
  readonly onOpenFolder: (spaceId: number, folderId: number | null) => void;
  readonly onOpenDetail: (nodeId: number) => void;
}

interface ViewSearch {
  keyword: string;
  spaceId: number | undefined;
}

const VIEW_TITLES: Record<ListView, string> = {
  shared: '与我共享',
  starred: '我的收藏',
  recent: '最近访问',
  recycle: '回收站',
  links: '我的外链',
};

const VIEW_EMPTY: Record<ListView, string> = {
  shared: '还没有人给你单独授权的文件',
  starred: '收藏常用文件，方便快速打开',
  recent: '最近预览 / 下载 / 上传过的文件会出现在这里',
  recycle: '回收站为空',
  links: '还没有创建外链',
};

type AnyNode = DriveNode & { spaceName?: string };

/** 跨空间个人视图：与我共享 / 收藏 / 最近 / 回收站 / 我的外链 */
export function DriveViews({ view, onOpenFolder, onOpenDetail }: DriveViewsProps) {
  const { hasPermission } = usePermission();
  const watermark = useDrivePreviewWatermark(useAuth().user);
  const spacesQuery = useMyDriveSpaces();
  const listKey = driveKeys.viewOf(view === 'links' ? 'links' : view);
  const { page, pageSize, setPage, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<ViewSearch>({ urlKey: 'driveViews', defaults: { keyword: '', spaceId: undefined }, listKey });
  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({ keyword: submittedParams.keyword });
  const recycleFilterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    spaceId: submittedParams.spaceId,
  });
  const baseParams = { page, pageSize, ...filterQuery };
  const { sort, sortColumn, changeSort } = useServerTableSort(driveShareLinkSortFields, { urlKey: 'driveViews' });
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const shared = useDriveSharedWithMe(baseParams, view === 'shared');
  const starred = useDriveStarred(baseParams, view === 'starred');
  const recent = useDriveRecent(baseParams, view === 'recent');
  // 个人视图中只有回收站支持按空间筛选
  const recycle = useDriveRecycle({ page, pageSize, ...recycleFilterQuery }, view === 'recycle');
  const links = useMyDriveShareLinks({ ...baseParams, ...sort }, view === 'links');

  const active =
    view === 'shared'
      ? shared
      : view === 'starred'
        ? starred
        : view === 'recent'
          ? recent
          : view === 'recycle'
            ? recycle
            : links;
  const rows = useMemo(() => (active.data?.list ?? []) as AnyNode[] | DriveShareLink[], [active.data?.list]);
  const total = active.data?.total ?? 0;

  const star = useStarDriveNode();
  const unstar = useUnstarDriveNode();
  const restore = useRestoreDriveNodes();
  const purge = usePurgeDriveNodes();
  const emptyRecycle = useEmptyDriveRecycle();
  const revoke = useRevokeDriveShareLink();
  const removeLink = useDeleteDriveShareLink();

  const nodeRows = useMemo(() => (view === 'links' ? [] : (rows as AnyNode[])), [rows, view]);
  const preview = useFilePreview(() => nodeRows.filter((n) => n.type === 'file' && n.url).map(nodeToManagedFile));
  const previewWorkspace = useFilePreviewWorkspace<AnyNode>({
    openDefault: (node) => preview.handlePreview(nodeToManagedFile(node)),
    toTarget: (node) => nodeToManagedFile(node),
    shouldUseSidebar: (node, target) =>
      node.type === 'file' && !!node.url && isSidebarPreviewFile(target.mimeType, target.originalName),
    closeDefault: preview.closeFilePreview,
  });
  const { closeAllPreviews: closeAllViewPreviews } = previewWorkspace;
  useEffect(() => {
    closeAllViewPreviews();
  }, [view, closeAllViewPreviews]);

  const openNode = (node: AnyNode) => {
    if (view === 'recycle') return;
    if (node.type === 'folder') {
      onOpenFolder(node.spaceId, node.id);
      return;
    }
    if (canPreviewFile(node.mimeType, node.name) && node.url) void previewWorkspace.openPreview(node);
    else onOpenDetail(node.id);
  };

  const nodeActions = (node: AnyNode): ResponsiveTableAction[] => {
    if (view === 'recycle') {
      return [
        {
          key: 'restore',
          label: '还原',
          hidden: !hasPermission('drive:recycle:restore'),
          onClick: async () => {
            await restore.mutateAsync({ body: { ids: [node.id] } });
            Toast.success('已还原');
          },
        },
        {
          key: 'purge',
          label: '彻底删除',
          danger: true,
          hidden: !hasPermission('drive:recycle:purge'),
          onClick: () => {
            confirmDanger({
              title: `彻底删除「${node.name}」？`,
              content: '文件将被永久删除且不可恢复。',
              okText: '彻底删除',
              onOk: () => purge.mutateAsync({ body: { ids: [node.id] } }).then(() => Toast.success('已彻底删除')),
            });
          },
        },
      ];
    }
    return [
      ...(node.type === 'file' && canPreviewFile(node.mimeType, node.name)
        ? [{ key: 'preview', label: '预览', onClick: () => openNode(node) }]
        : []),
      ...(node.type === 'file' && hasPermission('drive:node:download') && roleAtLeast(node.myRole, 'downloader')
        ? [
            {
              key: 'download',
              label: '下载',
              onClick: async () => downloadBlob(await fetchManagedFileBlob(nodeDownloadUrl(node)), node.name),
            },
          ]
        : []),
      { key: 'locate', label: '打开所在目录', onClick: () => onOpenFolder(node.spaceId, node.parentId) },
      { key: 'detail', label: '详情', onClick: () => onOpenDetail(node.id) },
      {
        key: 'star',
        label: node.isStarred ? '取消收藏' : '收藏',
        onClick: () => (node.isStarred ? unstar : star).mutate({ params: { id: node.id }, node }),
      },
    ];
  };

  const nameColumn: ColumnProps<AnyNode> = {
    title: '名称',
    dataIndex: 'name',
    minWidth: 240,
    ellipsis: { showTitle: false },
    render: (_: unknown, node: AnyNode) => (
      <FileNameCell
        name={node.name}
        mimeType={node.type === 'folder' ? 'inode/directory' : node.mimeType}
        onClick={view === 'recycle' ? undefined : () => openNode(node)}
      />
    ),
  };
  const spaceColumn: ColumnProps<AnyNode> = {
    title: '所在空间',
    dataIndex: 'spaceName',
    width: 130,
    render: renderEllipsis,
  };
  const sizeColumn: ColumnProps<AnyNode> = {
    title: '大小',
    dataIndex: 'size',
    width: 100,
    render: (v: number, n: AnyNode) => (
      <span className="drive-nowrap">{n.type === 'folder' ? EMPTY_PLACEHOLDER : formatBytes(v)}</span>
    ),
  };

  // 工作台右侧区域在 1440 宽下约 900px：每个视图只保留高频列，保证名称列有足够宽度且不出横向滚动
  const nodeColumns: ColumnProps<AnyNode>[] = (() => {
    switch (view) {
      case 'shared':
        return [
          nameColumn,
          spaceColumn,
          {
            title: '授权',
            width: 130,
            render: (_: unknown, n: AnyNode) => {
              const item = n as unknown as DriveSharedItem;
              return (
                <span className="drive-nowrap">
                  {DRIVE_ROLE_LABELS[item.grantedRole]} · {DRIVE_SUBJECT_TYPE_LABELS[item.grantedVia]}
                </span>
              );
            },
          },
          dateTimeColumn('修改时间', 'updatedAt'),
          createOperationColumn<AnyNode>({
            width: 180,
            desktopInlineKeys: ['preview', 'download'],
            actions: nodeActions,
          }),
        ];
      case 'recent':
        return [
          nameColumn,
          spaceColumn,
          {
            title: '最近操作',
            dataIndex: 'lastAction',
            width: 100,
            render: (v: DriveRecentItem['lastAction']) => DRIVE_ACTIVITY_ACTION_LABELS[v],
          },
          dateTimeColumn('访问时间', 'lastAccessAt'),
          createOperationColumn<AnyNode>({
            width: 180,
            desktopInlineKeys: ['preview', 'download'],
            actions: nodeActions,
          }),
        ];
      case 'recycle':
        return [
          nameColumn,
          spaceColumn,
          sizeColumn,
          dateTimeColumn('删除时间', 'deletedAt'),
          createOperationColumn<AnyNode>({ width: 180, actions: nodeActions }),
        ];
      default:
        return [
          nameColumn,
          spaceColumn,
          sizeColumn,
          dateTimeColumn('修改时间', 'updatedAt'),
          createOperationColumn<AnyNode>({
            width: 180,
            desktopInlineKeys: ['preview', 'download'],
            actions: nodeActions,
          }),
        ];
    }
  })();

  const linkColumns: ColumnProps<DriveShareLink>[] = [
    shareLinkFileColumn((l) => onOpenDetail(l.nodeId)),
    shareLinkStateColumn(),
    shareLinkCapabilitiesColumn,
    { ...shareLinkAccessColumn, dataIndex: 'accessCount', width: 128, ...sortColumn('accessCount') },
    { ...shareLinkExpireColumn, ...sortColumn('expireAt') },
    createOperationColumn<DriveShareLink>({
      width: 150,
      desktopInlineKeys: ['copy'],
      actions: (l) => [
        shareLinkCopyAction(l),
        { key: 'node', label: '查看文件', onClick: () => onOpenDetail(l.nodeId) },
        {
          key: 'revoke',
          label: '撤销',
          hidden: l.state === 'revoked',
          onClick: () => {
            confirmDanger({
              title: '撤销这条外链？',
              content: '撤销后链接立即失效。',
              okText: '撤销',
              onOk: () =>
                revoke.mutateAsync({ params: { id: l.id }, nodeId: l.nodeId }).then(() => Toast.success('已撤销')),
            });
          },
        },
        {
          key: 'delete',
          label: '删除记录',
          danger: true,
          hidden: l.state !== 'revoked' && l.state !== 'expired',
          onClick: async () => {
            await removeLink.mutateAsync({ params: { id: l.id }, nodeId: l.nodeId });
            Toast.success('已删除');
          },
        },
      ],
    }),
  ];

  const spaceOptions = (spacesQuery.data ?? []).map((s) => ({ value: s.id, label: s.name }));

  const recycleBatch = view === 'recycle' && selectedIds.length > 0 && (
    <Space>
      <Button
        size="small"
        icon={<RotateCcw size={14} />}
        onClick={() =>
          restore.mutateAsync({ body: { ids: selectedIds } }).then(() => {
            Toast.success('已还原');
            setSelectedIds([]);
          })
        }
      >
        还原所选
      </Button>
      {hasPermission('drive:recycle:purge') && (
        <Button
          size="small"
          type="danger"
          icon={<Trash2 size={14} />}
          onClick={() =>
            confirmDanger({
              title: `彻底删除选中的 ${selectedIds.length} 项？`,
              content: '永久删除且不可恢复。',
              okText: '彻底删除',
              onOk: () =>
                purge.mutateAsync({ body: { ids: selectedIds } }).then(() => {
                  Toast.success('已彻底删除');
                  setSelectedIds([]);
                }),
            })
          }
        >
          彻底删除所选
        </Button>
      )}
    </Space>
  );

  return (
    <FilePreviewSplit
      mode={previewWorkspace.mode}
      previewTabs={previewWorkspace.previewTabs}
      activePreviewKey={previewWorkspace.activePreviewKey}
      onActivatePreview={previewWorkspace.activatePreview}
      onClosePreviewTab={previewWorkspace.closePreviewTab}
      onPreviewTabAction={previewWorkspace.closePreviewTabAction}
      onCloseAllPreviews={previewWorkspace.closeAllPreviews}
      onReorderPreviews={previewWorkspace.reorderPreviews}
      watermark={watermark}
      persistKey="drive-views-preview"
      defaultSize={420}
      minSize={320}
      maxSize={900}
      detailScroll="hidden"
      detailStyle={{ display: 'flex', flexDirection: 'column' }}
    >
      <div className="drive-views">
        <div className="drive-views__header">
          <Typography.Title heading={5} style={{ margin: 0 }}>
            {VIEW_TITLES[view]}
          </Typography.Title>
          <Space>
            {view === 'recycle' && hasPermission('drive:recycle:purge') && total > 0 && (
              <Button
                size="small"
                type="danger"
                theme="borderless"
                onClick={() =>
                  confirmDanger({
                    title: '清空回收站？',
                    content: submittedParams.spaceId
                      ? '将永久删除该空间回收站中的全部项目。'
                      : '将永久删除你可管理的全部回收站项目。',
                    okText: '清空',
                    onOk: () =>
                      emptyRecycle
                        .mutateAsync({ query: { spaceId: submittedParams.spaceId } })
                        .then(() => Toast.success('回收站已清空')),
                  })
                }
              >
                清空回收站
              </Button>
            )}
            {previewWorkspace.canEditMode && (
              <FilePreviewModeToggle value={previewWorkspace.mode} onChange={previewWorkspace.changeMode} />
            )}
          </Space>
        </div>
        <ListSearchToolbar
          keyword={
            <KeywordInput
              {...bindKeyword('keyword')}
              width={200}
              placeholder={view === 'links' ? '搜索文件名 / 备注' : '搜索名称'}
            />
          }
          filters={
            view === 'recycle' ? (
              <FilterSelect<number> {...bind('spaceId')} placeholder="全部空间" width={160} items={spaceOptions} />
            ) : null
          }
          onSearch={handleSearch}
          onReset={handleReset}
          actions={recycleBatch}
          filterTitle="视图筛选"
        />
        {view === 'links' ? (
          <ConfigurableTable<DriveShareLink>
            columns={linkColumns}
            onChange={(change) => changeSort(change, () => setPage(1))}
            {...listTableProps<DriveShareLink>(
              {
                data: { list: rows as DriveShareLink[], total },
                isFetching: active.isFetching,
                refetch: active.refetch,
              },
              { pagination: buildPagination, empty: <Empty description={VIEW_EMPTY[view]} /> },
            )}
          />
        ) : (
          <ConfigurableTable<AnyNode>
            columns={nodeColumns}
            {...listTableProps<AnyNode>(
              { data: { list: rows as AnyNode[], total }, isFetching: active.isFetching, refetch: active.refetch },
              {
                pagination: buildPagination,
                empty: <Empty description={VIEW_EMPTY[view]} />,
                rowSelection:
                  view === 'recycle'
                    ? { selectedRowKeys: selectedIds, onChange: (keys) => setSelectedIds((keys ?? []).map(Number)) }
                    : undefined,
              },
            )}
            onRow={(record) => ({
              onDoubleClick: () => {
                if (record) openNode(record);
              },
            })}
          />
        )}
        <FilePreviewLayer preview={preview} watermark={watermark} />
      </div>
    </FilePreviewSplit>
  );
}

/** 全局搜索结果视图（工作台顶部搜索框触发） */
export function DriveSearchView({
  keyword,
  fullText,
  onOpenFolder,
  onOpenDetail,
  onClear,
}: {
  readonly keyword: string;
  readonly fullText: boolean;
  readonly onOpenFolder: (spaceId: number, folderId: number | null) => void;
  readonly onOpenDetail: (nodeId: number) => void;
  readonly onClear: () => void;
}) {
  const { hasPermission } = usePermission();
  const watermark = useDrivePreviewWatermark(useAuth().user);
  const filters = useListSearch<{
    spaceId: number | undefined;
    type: DriveNodeType | undefined;
    extension: string;
    tagId: number | undefined;
    createdBy: number | undefined;
    timeRange: [Date, Date] | null;
  }>({
    urlKey: 'driveViewsFilters',
    defaults: {
      spaceId: undefined,
      type: undefined,
      extension: '',
      tagId: undefined,
      createdBy: undefined,
      timeRange: null,
    },
    listKey: driveKeys.viewOf('search'),
    pageSize: 20,
    resetKey: [keyword, fullText],
  });
  const { page, pageSize, buildPagination, draftParams, setDraftParams, bind, bindKeyword, submittedParams } = filters;
  const spaces = useMyDriveSpaces();
  const tags = useDriveTags(draftParams.spaceId);
  // 已提交筛选 → 契约查询参数：只映射一次
  const searchFilterQuery = useFilterQuery({
    spaceId: submittedParams.spaceId,
    type: submittedParams.type,
    extension: submittedParams.extension,
    tagId: submittedParams.tagId,
    createdBy: submittedParams.createdBy,
    ...formatDateTimeRangeForApi(submittedParams.timeRange),
  });
  const query = useDriveSearch({ keyword, fullText, page, pageSize, ...searchFilterQuery });
  const list = query.data?.list ?? [];
  const preview = useFilePreview(() => list.filter((n) => n.type === 'file' && n.url).map(nodeToManagedFile));
  const previewWorkspace = useFilePreviewWorkspace<DriveSearchItem>({
    openDefault: (node) => preview.handlePreview(nodeToManagedFile(node)),
    toTarget: (node) => nodeToManagedFile(node),
    shouldUseSidebar: (node, target) =>
      node.type === 'file' && !!node.url && isSidebarPreviewFile(target.mimeType, target.originalName),
    closeDefault: preview.closeFilePreview,
  });
  const { closeAllPreviews: closeAllSearchPreviews } = previewWorkspace;
  useEffect(() => {
    closeAllSearchPreviews();
  }, [keyword, fullText, closeAllSearchPreviews]);
  const openNode = (node: DriveSearchItem) => {
    if (node.type === 'folder') {
      onOpenFolder(node.spaceId, node.id);
      return;
    }
    if (canPreviewFile(node.mimeType, node.name) && node.url) void previewWorkspace.openPreview(node);
    else onOpenDetail(node.id);
  };
  const columns: ColumnProps<DriveSearchItem>[] = [
    {
      title: '名称',
      dataIndex: 'name',
      minWidth: 240,
      ellipsis: { showTitle: false },
      render: (_: unknown, n: DriveSearchItem) => (
        <div>
          <FileNameCell
            name={n.name}
            highlight={keyword}
            mimeType={n.type === 'folder' ? 'inode/directory' : n.mimeType}
            onClick={() => openNode(n)}
          />
          {n.snippet && (
            <Typography.Text
              type="tertiary"
              size="small"
              ellipsis={{ showTooltip: true }}
              style={{ display: 'block', paddingLeft: 24 }}
            >
              {n.snippet}
            </Typography.Text>
          )}
        </div>
      ),
    },
    { title: '所在空间', dataIndex: 'spaceName', width: 130, render: renderEllipsis },
    {
      title: '大小',
      dataIndex: 'size',
      width: 100,
      render: (v: number, n: DriveSearchItem) => (
        <span className="drive-nowrap">{n.type === 'folder' ? EMPTY_PLACEHOLDER : formatBytes(v)}</span>
      ),
    },
    dateTimeColumn('修改时间', 'updatedAt'),
    createOperationColumn<DriveSearchItem>({
      width: 180,
      desktopInlineKeys: ['preview', 'download'],
      actions: (n) => [
        ...(n.type === 'file' && canPreviewFile(n.mimeType, n.name)
          ? [{ key: 'preview', label: '预览', onClick: () => openNode(n) }]
          : []),
        ...(n.type === 'file' && hasPermission('drive:node:download') && roleAtLeast(n.myRole, 'downloader')
          ? [
              {
                key: 'download',
                label: '下载',
                onClick: async () => downloadBlob(await fetchManagedFileBlob(nodeDownloadUrl(n)), n.name),
              },
            ]
          : []),
        { key: 'locate', label: '打开所在目录', onClick: () => onOpenFolder(n.spaceId, n.parentId) },
        { key: 'detail', label: '详情', onClick: () => onOpenDetail(n.id) },
      ],
    }),
  ];
  return (
    <FilePreviewSplit
      mode={previewWorkspace.mode}
      previewTabs={previewWorkspace.previewTabs}
      activePreviewKey={previewWorkspace.activePreviewKey}
      onActivatePreview={previewWorkspace.activatePreview}
      onClosePreviewTab={previewWorkspace.closePreviewTab}
      onPreviewTabAction={previewWorkspace.closePreviewTabAction}
      onCloseAllPreviews={previewWorkspace.closeAllPreviews}
      onReorderPreviews={previewWorkspace.reorderPreviews}
      watermark={watermark}
      persistKey="drive-views-preview"
      defaultSize={420}
      minSize={320}
      maxSize={900}
      detailScroll="hidden"
      detailStyle={{ display: 'flex', flexDirection: 'column' }}
    >
      <div className="drive-views">
        <div className="drive-views__header">
          <Typography.Title heading={5} style={{ margin: 0 }}>
            搜索「{keyword}」{fullText ? '（含正文）' : ''}
          </Typography.Title>
          <Space>
            {previewWorkspace.canEditMode && (
              <FilePreviewModeToggle value={previewWorkspace.mode} onChange={previewWorkspace.changeMode} />
            )}
            <Button size="small" theme="borderless" onClick={onClear}>
              返回
            </Button>
          </Space>
        </div>
        {/* 关键字来自页头搜索框（keyword prop），这里只有二级筛选 + 查询 / 重置 */}
        <ListSearchToolbar
          filters={
            <>
              <FilterSelect<number>
                value={draftParams.spaceId}
                placeholder="全部空间"
                items={(spaces.data ?? []).map((space) => ({ value: space.id, label: space.name }))}
                onChange={(spaceId) => setDraftParams((previous) => ({ ...previous, spaceId, tagId: undefined }))}
              />
              <FilterSelect<DriveNodeType> {...bind('type')} placeholder="全部类型" items={DRIVE_NODE_TYPE_OPTIONS} />
              <KeywordInput {...bindKeyword('extension')} width={120} placeholder="扩展名，如 pdf" />
              <FilterSelect<number>
                {...bind('tagId')}
                placeholder="全部标签"
                disabled={!draftParams.spaceId}
                items={(tags.data ?? []).map((tag) => ({ value: tag.id, label: tag.name }))}
              />
              <UserSelect
                {...bind('createdBy', (value) => (typeof value === 'number' ? value : undefined))}
                placeholder="全部上传人"
                style={{ width: 160 }}
              />
              <DateRangeFilter {...bind('timeRange')} />
            </>
          }
          onSearch={filters.handleSearch}
          onReset={filters.handleReset}
          filterTitle="搜索筛选"
        />
        <ConfigurableTable<DriveSearchItem>
          columns={columns}
          {...listTableProps(query, { pagination: buildPagination, empty: <Empty description="没有找到匹配的文件" /> })}
        />
        <FilePreviewLayer preview={preview} watermark={watermark} />
      </div>
    </FilePreviewSplit>
  );
}
