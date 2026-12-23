import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Breadcrumb,
  Button,
  Dropdown,
  Empty,
  Form,
  Progress,
  Space,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { ChevronDown, Copy, Download, FolderPlus, Lock, MoveRight, Star, Trash2, Upload } from 'lucide-react';
import { formatBytes } from '@zenith/shared/core';
import {
  DRIVE_NODE_SORT_FIELD_OPTIONS,
  DRIVE_ROLE_LABELS,
  type DriveNode,
  type DriveNodeListResult,
  type DriveNodeSortField,
} from '@zenith/shared/drive';
import { EditFormModal } from '@/components/EditFormModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import PageLoading from '@/components/PageLoading';
import { ListPagination } from '@/components/ListPagination';
import { CursorContextDropdown, type CursorPoint } from '@/components/CursorContextDropdown';
import { FileNameCell } from '@/components/FileNameCell';
import { FilePreviewLayer } from '@/components/FilePreviewLayer';
import { FilterSelect, KeywordInput } from '@/components/search-filters';
import { createOperationColumn, type ResponsiveTableAction } from '@/components/ResponsiveTableActions';
import { useFilePreview } from '@/hooks/useFilePreview';
import { useFilePreviewWorkspace } from '@/hooks/useFilePreviewWorkspace';
import { FilePreviewModeToggle, FilePreviewSplit } from '@/components/FilePreviewSplit';
import { FileViewModeToggle } from '@/components/file-views';
import { useAuth } from '@/hooks/useAuth';
import { useEditModal } from '@/hooks/useEditModal';
import { useEventCallback } from '@/hooks/useEventCallback';
import { useListSearch } from '@/hooks/useListSearch';
import { usePermission } from '@/hooks/usePermission';
import {
  batchDownloadDriveNodes,
  deleteDriveNodesVariables,
  driveKeys,
  useCopyDriveNodes,
  useCreateDriveFolder,
  useDeleteDriveNodes,
  useDriveDir,
  useDrivePreviewWatermark,
  useDriveTags,
  useLockDriveNode,
  useMoveDriveNodes,
  useRenameDriveNode,
  useStarDriveNode,
  useUnlockDriveNode,
  useUnstarDriveNode,
} from '@/hooks/queries/drive';
import { confirmDangerAsync } from '@/utils/confirm';
import { confirmAndDelete, listTableProps } from '@/components/list-page';
import { canPreviewFile, fetchManagedFileBlob, isSidebarPreviewFile } from '@/utils/file-utils';
import { downloadBlob } from '@/utils/download';
import { dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import OverflowTagList from '@/components/OverflowTagList';
import { DriveFolderPicker, type FolderTarget } from './DriveFolderPicker';
import { DriveNodeCard } from './DriveNodeCard';
import type { UploaderTarget } from '../hooks/useDriveUploader';
import { nodeDownloadUrl, nodeToManagedFile, roleAtLeast, usagePercent } from '../drive-utils';
import { collectDroppedDirectory, type DirectoryUploadFile } from '@/utils/directory-upload';
import { useFilterQuery } from '@/hooks/useFilterQuery';

type ViewMode = 'list' | 'grid';
type SortBy = DriveNodeSortField;
const VIEW_MODE_KEY = 'drive.viewMode';

interface SearchParams {
  keyword: string;
  tagId: number | undefined;
  sortBy: SortBy;
  order: 'asc' | 'desc';
}

interface DriveBrowserProps {
  readonly spaceId: number;
  readonly folderId: number | null;
  readonly onNavigate: (folderId: number | null) => void;
  readonly onOpenDetail: (nodeId: number) => void;
  readonly onUpload: (files: Array<File | DirectoryUploadFile>, target: UploaderTarget, directories?: string[]) => void;
  /** 由外部（外链创建等）触发的刷新计数 */
  readonly refreshToken?: number;
}

/** 目录浏览器：面包屑 + 工具栏 + 列表 / 网格 + 拖拽上传 + 右键菜单 */
export function DriveBrowser({ spaceId, folderId, onNavigate, onOpenDetail, onUpload }: DriveBrowserProps) {
  const { hasPermission } = usePermission();
  const watermark = useDrivePreviewWatermark(useAuth().user);
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    localStorage.getItem(VIEW_MODE_KEY) === 'grid' ? 'grid' : 'list',
  );
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [ctx, setCtx] = useState<{ node: DriveNode; point: CursorPoint } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [picker, setPicker] = useState<{ mode: 'move' | 'copy'; nodes: DriveNode[] } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const directoryInputRef = useRef<HTMLInputElement>(null);

  const listKey = driveKeys.dir(spaceId, folderId);
  const {
    page,
    pageSize,
    buildPagination,
    draftParams,
    setDraftParams,
    setField,
    submittedParams,
    handleSearch,
    handleReset,
    applySearch,
  } = useListSearch<SearchParams>({
    urlKey: 'driveBrowser',
    defaults: { keyword: '', tagId: undefined, sortBy: 'name', order: 'asc' },
    listKey,
    pageSize: 50,
    resetKey: [spaceId, folderId],
  });
  const tags = useDriveTags(spaceId);

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    sortBy: submittedParams.sortBy,
    order: submittedParams.order,
    tagId: submittedParams.tagId,
  });
  const dirQuery = useDriveDir({
    spaceId,
    parentId: folderId,
    page,
    pageSize,
    ...filterQuery,
  });
  const data: DriveNodeListResult | undefined = dirQuery.data;
  const list = useMemo(() => data?.list ?? [], [data?.list]);
  const myRole = data?.myRole ?? null;
  const canUpload = hasPermission('drive:node:upload') && roleAtLeast(myRole, 'editor');
  const canEdit = hasPermission('drive:node:edit') && roleAtLeast(myRole, 'editor');
  const canDelete = hasPermission('drive:node:delete');
  const canDownload = hasPermission('drive:node:download');
  useEffect(() => {
    directoryInputRef.current?.setAttribute('webkitdirectory', '');
  }, [canUpload]);

  useEffect(() => {
    setSelectedIds([]);
  }, [spaceId, folderId, page]);

  const rename = useRenameDriveNode();
  const createFolder = useCreateDriveFolder();
  const move = useMoveDriveNodes();
  const copy = useCopyDriveNodes();
  const remove = useDeleteDriveNodes();
  const star = useStarDriveNode();
  const unstar = useUnstarDriveNode();
  const lock = useLockDriveNode();
  const unlock = useUnlockDriveNode();
  // 命名弹窗：无记录 = 在当前目录新建文件夹，有记录 = 重命名该节点
  const nameModal = useEditModal<DriveNode, { name: string }>({
    save: {
      mutateAsync: ({ id, values }) =>
        id === undefined
          ? createFolder.mutateAsync({ body: { spaceId, parentId: folderId, name: values.name } })
          : rename.mutateAsync({ params: { id }, body: { name: values.name } }),
      isPending: rename.isPending || createFolder.isPending,
    },
    defaults: { name: '' },
    toValues: (node) => ({ name: node.name }),
    successMessage: ({ isEdit }) => (isEdit ? '已重命名' : '文件夹已创建'),
    labelWidth: 70,
  });

  const preview = useFilePreview(() => list.filter((n) => n.type === 'file' && n.url).map(nodeToManagedFile));
  const previewWorkspace = useFilePreviewWorkspace<DriveNode>({
    openDefault: (node) => preview.handlePreview(nodeToManagedFile(node)),
    toTarget: (node) => nodeToManagedFile(node),
    shouldUseSidebar: (node, target) =>
      node.type === 'file' && !!node.url && isSidebarPreviewFile(target.mimeType, target.originalName),
    closeDefault: preview.closeFilePreview,
  });
  const { closeAllPreviews } = previewWorkspace;
  useEffect(() => {
    closeAllPreviews();
  }, [spaceId, folderId, closeAllPreviews]);

  // 仅在点击 / 双击 / 操作项里调用（不在渲染期），用 useEventCallback 拿稳定引用：
  // useFilePreview 每次渲染都返回新的 handlePreview，否则 openNode → nodeActions → columns 链式失效
  const openNode = useEventCallback((node: DriveNode) => {
    if (node.type === 'folder') {
      onNavigate(node.id);
      return;
    }
    if (canPreviewFile(node.mimeType, node.name) && node.url) {
      void previewWorkspace.openPreview(node);
    } else {
      onOpenDetail(node.id);
    }
  });

  const downloadOne = useCallback(async (node: DriveNode) => {
    if (node.type === 'folder') {
      const result = await batchDownloadDriveNodes([node.id]);
      if (result?.mode === 'task') Toast.info('文件较多，已转为后台打包，完成后会通知你');
      return;
    }
    const blob = await fetchManagedFileBlob(nodeDownloadUrl(node));
    downloadBlob(blob, node.name);
  }, []);

  const downloadSelected = useCallback(async () => {
    const result = await batchDownloadDriveNodes(selectedIds);
    if (result?.mode === 'task') Toast.info('文件较多，已转为后台打包，完成后会通知你');
  }, [selectedIds]);

  const { mutateAsync: removeNodes } = remove;
  const deleteNodes = useCallback(
    (nodes: DriveNode[]) => {
      confirmAndDelete({
        title: nodes.length === 1 ? `删除「${nodes[0].name}」？` : `删除选中的 ${nodes.length} 个项目？`,
        content: '将移入回收站，可在保留期内还原。',
        run: () => removeNodes(deleteDriveNodesVariables(nodes)),
        successMessage: '已移入回收站',
        onDeleted: () => setSelectedIds([]),
      });
    },
    [removeNodes],
  );

  const handlePickerOk = async (target: FolderTarget) => {
    if (!picker) return;
    const ids = picker.nodes.map((n) => n.id);
    if (picker.mode === 'move') {
      if (
        picker.nodes.some((node) => node.spaceId !== target.spaceId) &&
        !(await confirmDangerAsync({
          title: '跨空间移动',
          content: '全部版本和评论会保留，容量转入目标空间；节点改为继承目标权限，原直接授权清除，原外链撤销。',
          okText: '确认移动',
        }))
      )
        return;
      await move.mutateAsync({
        body: { ids, targetSpaceId: target.spaceId, targetParentId: target.parentId },
        sources: picker.nodes,
      });
      Toast.success(`已移动到「${target.label}」`);
    } else {
      const result = await copy.mutateAsync({
        body: { ids, targetSpaceId: target.spaceId, targetParentId: target.parentId },
      });
      Toast.success(result.mode === 'task' ? '项目较多，已转为后台复制' : `已复制到「${target.label}」`);
    }
    setPicker(null);
    setSelectedIds([]);
  };

  // 操作项在渲染期由操作列调用，不能走 useEventCallback（其 ref 在 layout effect 才更新）；显式依赖保证权限 / 回调变化时重算。
  // useMutation 的返回对象每次渲染都是新的，依赖只能取其稳定的 mutate
  const { mutate: starMutate } = star;
  const { mutate: unstarMutate } = unstar;
  const { mutate: lockMutate } = lock;
  const { mutate: unlockMutate } = unlock;
  const { openEdit: openRenameModal } = nameModal;
  const nodeActions = useCallback(
    (node: DriveNode): ResponsiveTableAction[] => {
      const previewable = node.type === 'file' && canPreviewFile(node.mimeType, node.name);
      const nodeCanEdit = canEdit && roleAtLeast(node.myRole, 'editor');
      return [
        ...(previewable ? [{ key: 'preview', label: '预览', onClick: () => openNode(node) }] : []),
        ...(canDownload && roleAtLeast(node.myRole, 'downloader')
          ? [{ key: 'download', label: '下载', onClick: () => void downloadOne(node) }]
          : []),
        { key: 'detail', label: '详情', onClick: () => onOpenDetail(node.id) },
        {
          key: 'star',
          label: node.isStarred ? '取消收藏' : '收藏',
          onClick: () => (node.isStarred ? unstarMutate : starMutate)({ params: { id: node.id }, node }),
        },
        ...(nodeCanEdit
          ? [
              { key: 'rename', label: '重命名', onClick: () => openRenameModal(node), dividerBefore: true },
              { key: 'move', label: '移动到', onClick: () => setPicker({ mode: 'move', nodes: [node] }) },
              { key: 'copy', label: '复制到', onClick: () => setPicker({ mode: 'copy', nodes: [node] }) },
            ]
          : []),
        ...(nodeCanEdit && node.type === 'file'
          ? [
              {
                key: 'lock',
                label: node.lockedBy ? '解除锁定' : '签出锁定',
                onClick: () =>
                  node.lockedBy
                    ? unlockMutate({ params: { id: node.id } })
                    : lockMutate({ params: { id: node.id }, body: {} }),
              },
            ]
          : []),
        ...(canDelete && roleAtLeast(node.myRole, 'editor')
          ? [{ key: 'delete', label: '删除', danger: true, dividerBefore: true, onClick: () => deleteNodes([node]) }]
          : []),
      ];
    },
    [
      canDelete,
      canDownload,
      canEdit,
      deleteNodes,
      downloadOne,
      lockMutate,
      onOpenDetail,
      openNode,
      openRenameModal,
      starMutate,
      unlockMutate,
      unstarMutate,
    ],
  );

  // columns 引用一变，Semi Table 每一行（BaseRow 浅比较 props）都会重渲染：
  // 搜索框每次击键、拖拽悬停、选中变化都不该让 50 行重绘
  const columns = useMemo<ColumnProps<DriveNode>[]>(
    () => [
      {
        title: '名称',
        dataIndex: 'name',
        minWidth: 260,
        ellipsis: { showTitle: false },
        render: (_: unknown, node: DriveNode) => (
          <div className="drive-name-cell">
            <FileNameCell
              name={node.name}
              mimeType={node.type === 'folder' ? 'inode/directory' : node.mimeType}
              onClick={() => openNode(node)}
            />
            {node.isStarred && (
              <Star size={12} className="drive-name-cell__star" fill="currentColor" aria-label="已收藏" />
            )}
            {node.lockedBy && (
              <Tooltip content={`${node.lockedByName ?? ''} 签出锁定中`}>
                <Lock size={12} className="drive-name-cell__lock" />
              </Tooltip>
            )}
            {(node.tags?.length ?? 0) > 0 && (
              <div className="drive-name-cell__tags">
                <OverflowTagList
                  items={(node.tags ?? []).map((t) => ({ key: t.id, label: t.name }))}
                  contentWidth="100%"
                  tagColor="blue"
                  tagSize="small"
                  popoverWidth={240}
                />
              </div>
            )}
          </div>
        ),
      },
      {
        title: '大小',
        dataIndex: 'size',
        width: 100,
        render: (v: number, node: DriveNode) => (
          <span className="drive-nowrap">{node.type === 'folder' ? EMPTY_PLACEHOLDER : formatBytes(v)}</span>
        ),
      },
      { title: '修改人', dataIndex: 'updatedByName', width: 110, render: renderEllipsis },
      dateTimeColumn('修改时间', 'updatedAt'),
      // 「我的角色」在目录内几乎恒定，改到头部展示；节点级差异在详情抽屉查看，让名称列拿到更多宽度
      createOperationColumn<DriveNode>({
        width: 180,
        desktopInlineKeys: ['preview', 'download'],
        actions: nodeActions,
      }),
    ],
    [nodeActions, openNode],
  );

  const onRow = useCallback(
    (record?: DriveNode) => ({
      onContextMenu: (e: React.MouseEvent) => {
        if (!record) return;
        e.preventDefault();
        setCtx({ node: record, point: { x: e.clientX, y: e.clientY } });
      },
      onDoubleClick: () => {
        if (record) openNode(record);
      },
    }),
    [openNode],
  );

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (!canUpload) {
      Toast.warning('当前目录没有上传权限');
      return;
    }
    void collectDroppedDirectory(e.dataTransfer)
      .then(({ files, directories }) => onUpload(files, { spaceId, parentId: folderId }, directories))
      .catch((error) => Toast.error(error instanceof Error ? error.message : '读取拖入目录失败'));
  };

  const usage = data ? usagePercent(data.space) : null;
  const selectedNodes = useMemo(() => list.filter((n) => selectedIds.includes(n.id)), [list, selectedIds]);
  const toggleView = (mode: ViewMode) => {
    setViewMode(mode);
    localStorage.setItem(VIEW_MODE_KEY, mode);
  };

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
      persistKey="drive-preview"
      defaultSize={420}
      minSize={320}
      maxSize={900}
      detailScroll="hidden"
      detailStyle={{ display: 'flex', flexDirection: 'column' }}
    >
      <div
        className={`drive-browser${dragging ? ' drive-browser--dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <div className="drive-browser__header">
          <Breadcrumb compact={false} className="drive-browser__crumbs" showTooltip={{ width: 320 }}>
            <Breadcrumb.Item onClick={() => onNavigate(null)}>{data?.space.name ?? '…'}</Breadcrumb.Item>
            {(data?.breadcrumbs ?? []).map((b, idx, arr) => (
              <Breadcrumb.Item key={b.id} onClick={idx < arr.length - 1 ? () => onNavigate(b.id) : undefined}>
                {b.name}
              </Breadcrumb.Item>
            ))}
          </Breadcrumb>
          {data && (
            <div className="drive-browser__usage">
              {myRole && (
                <Tag size="small" color="light-blue" className="drive-browser__role">
                  我的角色：{DRIVE_ROLE_LABELS[myRole]}
                </Tag>
              )}
              <Typography.Text type="tertiary" size="small" className="drive-nowrap">
                {formatBytes(data.space.usedBytes)}
                {data.space.quotaBytes ? ` / ${formatBytes(data.space.quotaBytes)}` : ' · 不限'}
              </Typography.Text>
              {usage !== null && (
                <Progress
                  percent={usage}
                  size="small"
                  style={{ width: 80 }}
                  stroke={usage >= 90 ? 'var(--semi-color-danger)' : undefined}
                  aria-label="空间用量"
                />
              )}
            </div>
          )}
        </div>

        <div className="drive-browser__toolbar">
          <div className="drive-browser__toolbar-left">
            {canUpload && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    onUpload(Array.from(e.target.files ?? []), { spaceId, parentId: folderId });
                    e.target.value = '';
                  }}
                />
                <input
                  ref={directoryInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    onUpload(Array.from(e.target.files ?? []), { spaceId, parentId: folderId });
                    e.target.value = '';
                  }}
                />
                <Button theme="solid" icon={<Upload size={14} />} onClick={() => fileInputRef.current?.click()}>
                  上传
                </Button>
                <Button icon={<Upload size={14} />} onClick={() => directoryInputRef.current?.click()}>
                  上传文件夹
                </Button>
                <Button icon={<FolderPlus size={14} />} onClick={nameModal.openCreate}>
                  新建文件夹
                </Button>
              </>
            )}
            {selectedIds.length > 0 && (
              <Space className="drive-browser__batch">
                <Typography.Text type="tertiary">已选 {selectedIds.length} 项</Typography.Text>
                {canDownload && (
                  <Button size="small" icon={<Download size={14} />} onClick={() => void downloadSelected()}>
                    下载
                  </Button>
                )}
                {canEdit && (
                  <Button
                    size="small"
                    icon={<MoveRight size={14} />}
                    onClick={() => setPicker({ mode: 'move', nodes: selectedNodes })}
                  >
                    移动
                  </Button>
                )}
                {canEdit && (
                  <Button
                    size="small"
                    icon={<Copy size={14} />}
                    onClick={() => setPicker({ mode: 'copy', nodes: selectedNodes })}
                  >
                    复制
                  </Button>
                )}
                {canDelete && (
                  <Button
                    size="small"
                    type="danger"
                    icon={<Trash2 size={14} />}
                    onClick={() => deleteNodes(selectedNodes)}
                  >
                    删除
                  </Button>
                )}
                <Button size="small" theme="borderless" onClick={() => setSelectedIds([])}>
                  取消
                </Button>
              </Space>
            )}
          </div>
          <div className="drive-browser__toolbar-right">
            <FilterSelect<number>
              value={draftParams.tagId}
              placeholder="全部标签"
              items={(tags.data ?? []).map((tag) => ({ value: tag.id, label: tag.name }))}
              onChange={(value) => applySearch({ ...draftParams, tagId: value })}
            />
            <KeywordInput
              placeholder="搜索当前目录"
              width={200}
              value={draftParams.keyword}
              onChange={(v) => {
                setField('keyword')(v);
                if (v === '' && submittedParams.keyword) setTimeout(handleReset, 0);
              }}
              onSearch={handleSearch}
            />
            <Dropdown
              trigger="click"
              clickToHide
              render={
                <Dropdown.Menu>
                  {DRIVE_NODE_SORT_FIELD_OPTIONS.map((o) => (
                    <Dropdown.Item
                      key={o.value}
                      active={submittedParams.sortBy === o.value}
                      onClick={() => {
                        setField('sortBy')(o.value);
                        setTimeout(handleSearch, 0);
                      }}
                    >
                      {o.label}
                    </Dropdown.Item>
                  ))}
                  <Dropdown.Divider />
                  <Dropdown.Item
                    onClick={() => {
                      setDraftParams((p) => ({ ...p, order: p.order === 'asc' ? 'desc' : 'asc' }));
                      setTimeout(handleSearch, 0);
                    }}
                  >
                    {submittedParams.order === 'asc' ? '切换为降序' : '切换为升序'}
                  </Dropdown.Item>
                </Dropdown.Menu>
              }
            >
              <Button theme="borderless" type="tertiary" icon={<ChevronDown size={14} />} iconPosition="right">
                {DRIVE_NODE_SORT_FIELD_OPTIONS.find((o) => o.value === submittedParams.sortBy)?.label}
              </Button>
            </Dropdown>
            <FileViewModeToggle value={viewMode} onChange={toggleView} />
            {previewWorkspace.canEditMode && (
              <FilePreviewModeToggle value={previewWorkspace.mode} onChange={previewWorkspace.changeMode} />
            )}
          </div>
        </div>

        <div className="drive-browser__body">
          {viewMode === 'list' ? (
            <ConfigurableTable<DriveNode>
              columns={columns}
              {...listTableProps(dirQuery, {
                pagination: buildPagination,
                rowSelection: {
                  selectedRowKeys: selectedIds,
                  onChange: (keys) => setSelectedIds((keys ?? []).map(Number)),
                },
              })}
              onRow={onRow}
              empty={
                dirQuery.isPending ? (
                  <span />
                ) : (
                  <Empty
                    description={
                      submittedParams.keyword
                        ? '没有匹配的项目'
                        : canUpload
                          ? '空文件夹，拖拽文件到此处即可上传'
                          : '空文件夹'
                    }
                  />
                )
              }
            />
          ) : dirQuery.isLoading ? (
            <PageLoading inline />
          ) : !data && dirQuery.isError ? (
            <Empty description="文件列表加载失败" style={{ padding: 48 }} />
          ) : (
            <>
              {list.length === 0 ? (
                <Empty
                  description={
                    submittedParams.keyword
                      ? '没有匹配的项目'
                      : canUpload
                        ? '空文件夹，拖拽文件到此处即可上传'
                        : '空文件夹'
                  }
                  style={{ padding: 48 }}
                />
              ) : (
                <div className="file-grid drive-grid">
                  {list.map((node) => (
                    <DriveNodeCard
                      key={node.id}
                      node={node}
                      selected={selectedIds.includes(node.id)}
                      onSelect={(id, checked) =>
                        setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)))
                      }
                      onOpen={openNode}
                      onContextMenu={(n, point) => setCtx({ node: n, point })}
                    />
                  ))}
                </div>
              )}
              {/* 网格视图与列表视图同源分页：共用 ListPagination，形态与表格分页一致 */}
              {(data?.total ?? 0) > pageSize && <ListPagination pagination={buildPagination(data?.total ?? 0)} />}
            </>
          )}
        </div>

        {dragging && canUpload && <div className="drive-browser__drop-hint">释放以上传到当前目录</div>}

        {ctx && (
          <CursorContextDropdown
            point={ctx.point}
            contextKey={ctx.node.id}
            onClose={() => setCtx(null)}
            render={
              <Dropdown.Menu>
                {nodeActions(ctx.node).map((a) => (
                  <Dropdown.Item
                    key={a.key}
                    type={a.danger ? 'danger' : undefined}
                    onClick={() => {
                      void a.onClick?.();
                      setCtx(null);
                    }}
                  >
                    {a.label}
                  </Dropdown.Item>
                ))}
              </Dropdown.Menu>
            }
          />
        )}

        <FilePreviewLayer preview={preview} watermark={watermark} />

        {/* onSubmit 接回车提交，与确定按钮走同一条校验 → 保存 → 关闭链路 */}
        <EditFormModal
          modal={nameModal}
          title={nameModal.isEdit ? '重命名' : '新建文件夹'}
          width={460}
          formProps={{ onSubmit: () => void nameModal.modalProps.onOk() }}
        >
          <Form.Input
            field="name"
            label="名称"
            autoFocus
            maxLength={255}
            rules={[
              { required: true, message: '名称不能为空' },
              { pattern: /^[^\\/:*?"<>|]+$/, message: '名称不能包含 \\ / : * ? " < > |' },
            ]}
          />
        </EditFormModal>

        <DriveFolderPicker
          visible={!!picker}
          title={picker?.mode === 'copy' ? '复制到' : '移动到'}
          okText={picker?.mode === 'copy' ? '复制' : '移动'}
          defaultSpaceId={spaceId}
          disabledNodeIds={picker?.nodes.filter((n) => n.type === 'folder').map((n) => n.id) ?? []}
          loading={move.isPending || copy.isPending}
          onCancel={() => setPicker(null)}
          onOk={(target) => void handlePickerOk(target)}
        />
      </div>
    </FilePreviewSplit>
  );
}
