import PageLoading from '@/components/PageLoading';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FileDetailModal } from '@/components/FileDetailModal';
import { UploadQueuePanel, type UploadQueueItem } from '@/components/UploadQueuePanel';
import { Button, Checkbox, Dropdown, List, Pagination, Radio, RadioGroup, Space, SplitButtonGroup, Tabs, TabPane, Toast, Typography } from '@douyinfe/semi-ui';
import { ChevronDown, Plus, FolderDown, LayoutGrid, List as ListIcon, RefreshCw, X } from 'lucide-react';
import type { FileUploadDuplicatePolicy, ManagedFile } from '@zenith/shared/platform';
import { FILE_STORAGE_PROVIDERS, FILE_STORAGE_PROVIDER_OPTIONS, FILE_TYPE_FILTERS, FILE_TYPE_FILTER_OPTIONS, FILE_UPLOAD_DUPLICATE_POLICY_OPTIONS, fileContract } from '@zenith/shared/platform';
import { enumValueOf } from '@zenith/shared/core';
import type { ColumnProps, TableProps } from '@douyinfe/semi-ui/lib/es/table';
import { formatDateTimeRangeForApi } from '@/utils/date';
import { downloadBlob } from '@/utils/download';
import { fetchManagedFileBlob, getFileFullUrl, canPreviewFile, resolveFileMimeType, isGalleryImageFile } from '@/utils/file-utils';
import { buildManagedFileActions } from '@/utils/managed-file-actions';
import { chunkedUpload, CHUNKED_UPLOAD_CANCELLED } from '@/utils/chunked-upload';
import { FilePreviewLayer } from '@/components/FilePreviewLayer';
import FilePreviewModal from '@/components/FilePreviewModal';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { useFilePreview, type PreviewableFile } from '@/hooks/useFilePreview';
import FileStatsPanel from './FileStatsPanel';
import { FileGridCard } from './components/FileGridCard';
import { FileNameCell } from '@/components/FileNameCell';
import { usePermission } from '@/hooks/usePermission';
import { dateTimeColumn, renderEllipsis } from '@/utils/table-columns';
import { usePreferences } from '@/hooks/usePreferences';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { useDefaultFileStorageConfig } from '@/hooks/queries/file-storage-configs';
import { fileKeys, invalidateAfterFilesAdded, useChunkUploadThreshold, useDeleteFiles, useDirectUploadFile, useFileDetail, useFileList, useUploadFile } from '@/hooks/queries/files';
import type { FileListParams } from '@/hooks/queries/files';
import { useListSearch } from '@/hooks/useListSearch';
import { BatchDeleteButton } from '@/components/toolbar-controls';
import { confirmAndDelete, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { copyTextWithToast } from '@/utils/clipboard';
import './FilesPage.css';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { urlOf } from '@/lib/contract-query';
import { request } from '@/utils/request';
import { formatBytes } from '@zenith/shared/core';
import { DateRangeFilter, FilterSelect, KeywordInput } from '@/components/search-filters';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { listDirectUploadResumeCandidates, type DirectUploadResumeCandidate } from '@/utils/direct-multipart-upload';
import { findReusableUpload } from '@/utils/managed-file-upload';
import { hashFileSha256 } from '@/utils/file-hash';
import { useMySettings } from '@/hooks/queries/settings-projections';
const { Text } = Typography;

interface UploadItem { uid: string; name: string; size: number; progress: number; status: 'pending' | 'hashing' | 'uploading' | 'success' | 'skipped' | 'error' | 'cancelled'; errorMsg?: string }

const UPLOAD_ACTIVE_STATUSES: ReadonlyArray<UploadItem['status']> = ['pending', 'hashing', 'uploading'];
const isUploadFinished = (item: UploadItem) => !UPLOAD_ACTIVE_STATUSES.includes(item.status);

const FILE_LIST_PAGE_SIZE = 20;
const FILE_GRID_PAGE_SIZE = 60;
const FILE_LIST_PAGE_SIZE_OPTIONS = [20, 50, 100];
const FILE_GRID_PAGE_SIZE_OPTIONS = [60, 120, 240];

async function uploadSingleFile(
  file: File,
  uid: string,
  signal: AbortSignal,
  chunkThreshold: number,
  uploadMode: 'server-proxy' | 'browser-direct',
  directUpload: (file: File, onProgress: (percent: number) => void, signal: AbortSignal, contentHash?: string) => Promise<unknown>,
  setItems: React.Dispatch<React.SetStateAction<UploadItem[]>>,
  uploadFile: (formData: FormData, onProgress: (percent: number) => void, signal: AbortSignal) => Promise<unknown>,
  skipDuplicates?: { storageConfigId: number; uploads: Map<string, Promise<boolean>> },
) {
  const updateItem = (updater: (item: UploadItem) => UploadItem) =>
    setItems(prev => prev.map(item => item.uid === uid ? updater(item) : item));
  const onProgress = (percent: number) => updateItem(item => ({ ...item, progress: percent }));
  const upload = async (contentHash?: string) => {
    signal.throwIfAborted();
    updateItem(item => ({ ...item, status: 'uploading' }));
    if (uploadMode === 'browser-direct') {
      try {
        await directUpload(file, onProgress, signal, contentHash);
        return;
      } catch (error) {
        if (signal.aborted) throw error;
        onProgress(0);
      }
    }
    // 超过运行时设置的阈值走分片上传 + 断点续传
    if (file.size > chunkThreshold) {
      await chunkedUpload(file, { signal, onProgress });
      return;
    }
    const formData = new FormData();
    formData.append('file', file);
    await uploadFile(formData, onProgress, signal);
  };
  try {
    let status: 'success' | 'skipped' = 'success';
    if (skipDuplicates) {
      updateItem(item => ({ ...item, status: 'hashing' }));
      const contentHash = await hashFileSha256(file, signal);
      const key = JSON.stringify([file.name, contentHash]);
      const previous = skipDuplicates.uploads.get(key);
      const task = (async () => {
        const alreadyUploaded = await previous;
        signal.throwIfAborted();
        if (alreadyUploaded || await findReusableUpload(file, contentHash, {
          duplicatePolicy: 'skip', storageConfigId: skipDuplicates.storageConfigId, signal,
        })) {
          return 'skipped' as const;
        }
        await upload(contentHash);
        return 'success' as const;
      })();
      skipDuplicates.uploads.set(key, task.then(() => true, () => false));
      status = await task;
    } else await upload();
    updateItem(item => ({ ...item, progress: 100, status }));
  } catch (error) {
    updateItem(item => signal.aborted
      ? { ...item, status: 'cancelled' }
      : { ...item, status: 'error', errorMsg: error instanceof Error ? error.message : '上传失败' });
  }
}

/** 加载图片并返回其分辨率，失败时返回 null；优先用 directUrl 直挂（免 blob fetch/CORS） */
async function loadImageResolution(file: { url: string; directUrl?: string | null }): Promise<{ width: number; height: number } | null> {
  try {
    let src: string;
    const external = file.directUrl ?? (/^https?:\/\//.test(file.url) ? file.url : null);
    if (external) {
      src = external;
    } else {
      const blob = await fetchManagedFileBlob(file.url);
      src = URL.createObjectURL(blob);
    }
    return await new Promise((resolve) => {
      const img = new Image();
      const cleanup = () => { if (!external) URL.revokeObjectURL(src); };
      img.onload = () => { cleanup(); resolve({ width: img.naturalWidth, height: img.naturalHeight }); };
      img.onerror = () => { cleanup(); resolve(null); };
      img.src = src;
    });
  } catch {
    return null;
  }
}

export default function FilesPage() {
  const [activeTab, setActiveTab] = useUrlTabState(['list', 'stats'] as const, 'list');
  const queryClient = useQueryClient();
  const { hasPermission } = usePermission();
  const { preferences, setPreferences, canEditPreference } = usePreferences();
  interface SearchParams {
    keyword: string;
    provider?: string;
    fileType?: string;
    timeRange: [Date, Date] | null;
  }

  const defaultSearchParams: SearchParams = { keyword: '', provider: undefined, fileType: undefined, timeRange: null };
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** 区分"页面内点击切换"与"偏好面板外部修改"，防止双重请求 */
  const isInternalToggleRef = useRef(false);
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const [resumeCandidates, setResumeCandidates] = useState<DirectUploadResumeCandidate[]>([]);
  const uploadControllersRef = useRef(new Map<string, AbortController>());
  /** 本批上传的完成提示只发一次（面板常驻不再靠关闭弹窗去重） */
  const uploadNotifiedRef = useRef(false);
  const {
    bind, bindKeyword, submittedParams, page, pageSize, setPage, setPageSize, resetPage, buildPagination,
    handleSearch, handleReset, applySearch,
  } = useListSearch<SearchParams>({
    defaults: defaultSearchParams,
    listKey: fileKeys.lists,
    pageSize: (preferences.filesViewMode ?? 'list') === 'grid' ? FILE_GRID_PAGE_SIZE : FILE_LIST_PAGE_SIZE,
    pageSizeOpts: FILE_LIST_PAGE_SIZE_OPTIONS,
  });
  // 全局搜索深链：?keyword= 消费即焚，落到文件列表筛选
  useListDeepLink(['keyword'], (picked) => applySearch({ ...defaultSearchParams, keyword: picked.keyword ?? '' }));
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [batchDownloadLoading, setBatchDownloadLoading] = useState(false);
  const [detailFile, setDetailFile] = useState<ManagedFile | null>(null);
  const [imageResolution, setImageResolution] = useState<{ width: number; height: number } | null>(null);
  const [sidebarPreviewFile, setSidebarPreviewFile] = useState<{ id: string; url: string; name: string; mimeType: string } | null>(null);

  const viewMode = preferences.filesViewMode ?? 'list';
  const previewMode = preferences.filesPreviewMode ?? 'sidebar';
  const defaultConfigQuery = useDefaultFileStorageConfig();
  const defaultConfig = defaultConfigQuery.data ?? null;
  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    provider: enumValueOf(FILE_STORAGE_PROVIDERS, submittedParams.provider),
    fileType: enumValueOf(FILE_TYPE_FILTERS, submittedParams.fileType),
    ...formatDateTimeRangeForApi(submittedParams.timeRange),
  });

  const [fileSort, setFileSort] = useState<Pick<FileListParams, 'sortBy' | 'sortOrder'>>({});
  const listQuery = useFileList({ page, pageSize, ...filterQuery, ...fileSort });
  const handleTableChange: TableProps<ManagedFile>['onChange'] = ({ extra, sorter }) => {
    if (extra?.changeType !== 'sorter' || !sorter) return;
    const { dataIndex, sortOrder } = sorter;
    if (dataIndex !== 'size' && dataIndex !== 'createdAt' && dataIndex !== 'originalName') return;
    const order = sortOrder === 'ascend' ? 'asc' : sortOrder === 'descend' ? 'desc' : undefined;
    setFileSort(order ? { sortBy: dataIndex === 'originalName' ? 'name' : dataIndex, sortOrder: order } : {});
    resetPage();
  };
  const columnSortOrder = (field: NonNullable<FileListParams['sortBy']>) => {
    if (fileSort.sortBy !== field) return false;
    return fileSort.sortOrder === 'asc' ? 'ascend' : 'descend';
  };
  const data = listQuery.data ?? null;
  const preview = useFilePreview(() => data?.list ?? []);
  const uploadFileMutation = useUploadFile({ allowDirect: false });
  const directUploadMutation = useDirectUploadFile();
  const chunkThreshold = useChunkUploadThreshold();
  const defaultStorageConfig = defaultConfig;
  const duplicatePolicyQuery = useMySettings();
  const defaultDuplicatePolicy = duplicatePolicyQuery.data?.files.uploadDuplicatePolicy;
  const batchPolicy = useRef<FileUploadDuplicatePolicy | undefined>(undefined);
  const uploadActive = uploadItems.some((item) => !isUploadFinished(item));
  const deleteMutation = useDeleteFiles();
  const batchDeleteMutation = useDeleteFiles();
  const detailQuery = useFileDetail(detailFile?.id, !!detailFile);
  const displayedDetailFile = detailQuery.data ?? detailFile;
  const detailFileLoading = detailQuery.isFetching;

  useEffect(() => {
    if (import.meta.env.VITE_DEMO_MODE === 'true' || defaultStorageConfig?.uploadMode !== 'browser-direct' || !defaultStorageConfig.id) {
      setResumeCandidates([]);
      return;
    }
    let active = true;
    void listDirectUploadResumeCandidates(defaultStorageConfig.id)
      .then((candidates) => { if (active) setResumeCandidates(candidates); })
      .catch(() => { if (active) setResumeCandidates([]); });
    return () => { active = false; };
  }, [defaultStorageConfig?.id, defaultStorageConfig?.uploadMode]);

  const toggleViewMode = (mode: 'list' | 'grid') => {
    if (!canEditPreference('filesViewMode')) return;
    isInternalToggleRef.current = true;
    setPreferences({ filesViewMode: mode });
    const newPageSize = mode === 'grid' ? FILE_GRID_PAGE_SIZE : FILE_LIST_PAGE_SIZE;
    setPage(1);
    setPageSize(newPageSize);
    void queryClient.invalidateQueries({ queryKey: fileKeys.lists });
  };

  /** 侧边栏模式仅接管原本走 FilePreviewModal 的非媒体文件；图片/音频/视频与外部打开保持原逻辑 */
  const handleFilePreview = async (file: PreviewableFile) => {
    if (previewMode === 'sidebar') {
      const resolvedMime = resolveFileMimeType(file.mimeType, file.originalName);
      const sidebarPreviewable = !!resolvedMime
        && canPreviewFile(file.mimeType, file.originalName)
        && !isGalleryImageFile(file.mimeType, file.originalName)
        && !resolvedMime.startsWith('audio/')
        && !resolvedMime.startsWith('video/');
      if (sidebarPreviewable) {
        setSidebarPreviewFile({
          id: file.id,
          url: file.url,
          name: file.originalName,
          mimeType: resolvedMime,
        });
        return;
      }
    }
    await preview.handlePreview(file);
  };

  const handlePreviewModeChange = (mode: 'sidebar' | 'modal') => {
    if (!canEditPreference('filesPreviewMode')) return;
    setPreferences({ filesPreviewMode: mode });
    if (mode === 'modal') setSidebarPreviewFile(null);
    else preview.closeFilePreview();
  };

  useEffect(() => {
    if (previewMode !== 'sidebar') setSidebarPreviewFile(null);
  }, [previewMode]);

  const handleGridSelect = (id: string, checked: boolean) => {
    setSelectedRowKeys((prev) =>
      checked ? [...prev, id] : prev.filter((k) => k !== id),
    );
  };

  const handleGridSelectAll = (checked: boolean) => {
    const currentPageIds = (data?.list ?? []).map((f) => f.id);
    if (checked) {
      setSelectedRowKeys((prev) => {
        const next = [...prev];
        for (const id of currentPageIds) {
          if (!next.includes(id)) next.push(id);
        }
        return next;
      });
    } else {
      setSelectedRowKeys((prev) => prev.filter((k) => !currentPageIds.includes(k)));
    }
  };

  const handleOpenDetail = (file: ManagedFile) => {
    setDetailFile(file);
    setImageResolution(null);
  };

  // 偏好面板修改视图模式时同步 pageSize 并重新拉取数据
  useEffect(() => {
    if (isInternalToggleRef.current) {
      isInternalToggleRef.current = false;
      return;
    }
    const newPageSize = viewMode === 'grid' ? FILE_GRID_PAGE_SIZE : FILE_LIST_PAGE_SIZE;
    setPage(1);
    setPageSize(newPageSize);
    void queryClient.invalidateQueries({ queryKey: fileKeys.lists });
  }, [viewMode, setPage, setPageSize, queryClient]);

  useEffect(() => {
    const file = detailQuery.data;
    if (file?.mimeType?.startsWith('image/')) {
      void loadImageResolution(file).then((r) => { if (r) setImageResolution(r); });
    }
  }, [detailQuery.data]);

  useEffect(() => {
    if (uploadItems.length > 0 && uploadItems.every(isUploadFinished) && !uploadNotifiedRef.current) {
      uploadNotifiedRef.current = true;
      const successCount = uploadItems.filter(item => item.status === 'success').length;
      const skippedCount = uploadItems.filter(item => item.status === 'skipped').length;
      if (skippedCount > 0) {
        const message = `跳过 ${skippedCount} 个重复文件`;
        if (successCount > 0) Toast.success(`成功上传 ${successCount} 个文件，${message}`);
        else Toast.info(message);
      } else if (successCount > 0) {
        Toast.success(successCount > 1 ? `成功上传 ${successCount} 个文件` : '文件上传成功');
      }
      if (successCount > 0) {
        setPage(1);
        invalidateAfterFilesAdded(queryClient);
      }
    }
  }, [uploadItems, queryClient, setPage]);

  const queueItems: UploadQueueItem[] = useMemo(() => uploadItems.map((item) => ({
    id: item.uid,
    name: item.name,
    size: item.size,
    status: item.status,
    percent: item.progress,
    error: item.errorMsg,
  })), [uploadItems]);

  const handlePickFile = (policy = defaultDuplicatePolicy) => {
    if (uploadActive) return;
    batchPolicy.current = policy;
    fileInputRef.current?.click();
  };

  const handleUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    const policy = batchPolicy.current ?? defaultDuplicatePolicy;
    batchPolicy.current = undefined;
    if (files.length === 0 || !defaultStorageConfig || uploadActive) return;
    const skipDuplicates = policy === 'skip' ? { storageConfigId: defaultStorageConfig.id, uploads: new Map<string, Promise<boolean>>() } : undefined;
    setResumeCandidates((candidates) => candidates.filter((candidate) =>
      !files.some((file) => file.name === candidate.fileName
        && file.size === candidate.fileSize
        && file.lastModified === candidate.lastModified)));
    const items: UploadItem[] = files.map((f, i) => ({ uid: `${f.name}-${Date.now()}-${i}`, name: f.name, size: f.size, progress: 0, status: 'pending' as const }));
    uploadControllersRef.current.clear();
    uploadNotifiedRef.current = false;
    setUploadItems(items);
    for (const [i, file] of files.entries()) {
      const controller = new AbortController();
      uploadControllersRef.current.set(items[i].uid, controller);
      void uploadSingleFile(
        file,
        items[i].uid,
        controller.signal,
        chunkThreshold,
        defaultStorageConfig.uploadMode,
        (file, onProgress, signal, contentHash) => directUploadMutation.mutateAsync({ file, contentHash, onProgress, signal, storageConfigId: defaultStorageConfig.id, abortOnFailure: true }),
        setUploadItems,
        (formData, onProgress, signal) => uploadFileMutation.mutateAsync({ formData, onProgress, signal }),
        skipDuplicates,
      );
    }
  };

  /** 用户显式取消：带原因中止，分片上传据此通知服务端释放会话，不再续传 */
  const handleCancelUpload = (uid: string) => {
    uploadControllersRef.current.get(uid)?.abort(CHUNKED_UPLOAD_CANCELLED);
  };

  const handleDelete = async (file: ManagedFile) => {
    await deleteMutation.mutateAsync([file.id]);
    Toast.success('文件已删除');
  };

  const handleBatchDelete = () => {
    confirmAndDelete({
      title: `确认删除选中的 ${selectedRowKeys.length} 个文件？`,
      content: '删除后将同步尝试删除实际存储对象，无法恢复。',
      run: () => batchDeleteMutation.mutateAsync(selectedRowKeys),
      successMessage: '批量删除成功',
      onDeleted: () => setSelectedRowKeys([]),
    });
  };

  const handleBatchDownload = async () => {
    if (selectedRowKeys.length === 0) return;
    setBatchDownloadLoading(true);
    try {
      const blob = await request.getBlob(urlOf(fileContract.batchDownload), { method: 'POST', body: JSON.stringify({ ids: selectedRowKeys }) });
      if (!blob) return;
      downloadBlob(blob, `files_${Date.now()}.zip`);
      Toast.success(`已打包 ${selectedRowKeys.length} 个文件`);
    } catch {
      Toast.error('批量下载失败');
    } finally {
      setBatchDownloadLoading(false);
    }
  };

  const handleCopyUrl = async (file: ManagedFile) => {
    await copyTextWithToast(file.directUrl ?? getFileFullUrl(file.url), { success: '链接已复制', error: '复制失败，请手动复制' });
  };

  const columns: ColumnProps<ManagedFile>[] = [
    {
      title: '文件名',
      dataIndex: 'originalName',
      minWidth: 220,
      sorter: true,
      sortOrder: columnSortOrder('name'),
      ellipsis: { showTitle: false },
      render: (name: string, record: ManagedFile) => {
        // 与操作列“预览”一致：仅可预览类型渲染为可点击
        const previewable = canPreviewFile(record.mimeType, name);
        return (
          <FileNameCell name={name} mimeType={record.mimeType} onClick={previewable ? () => void handleFilePreview(record) : undefined} />
        );
      },
    },
    {
      title: '来源服务',
      dataIndex: 'storageName',
      width: 120,
      ellipsis: true,
      render: (_: string, record: ManagedFile) => renderEllipsis(record.storageName),
    },
    {
      title: 'MIME 类型',
      dataIndex: 'mimeType',
      width: 160,
      ellipsis: true,
      render: renderEllipsis,
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 110,
      sorter: true,
      sortOrder: columnSortOrder('size'),
      align: 'right' as const,
      render: (size: number) => formatBytes(size),
    },
    dateTimeColumn('上传时间', 'createdAt', { sorter: true, sortOrder: columnSortOrder('createdAt') }),
    {
      title: '上传人',
      dataIndex: 'uploaderName',
      width: 100,
      ellipsis: true,
      render: renderEllipsis,
    },
    createOperationColumn<ManagedFile>({
      width: 180,
      desktopInlineKeys: ['preview', 'download'],
      actions: (record) => buildManagedFileActions(record, {
        preview: { ...preview, handlePreview: handleFilePreview },
        onDetail: (file) => { void handleOpenDetail(file); },
        onCopyUrl: handleCopyUrl,
        onDelete: handleDelete,
        canDelete: hasPermission('system:file:delete'),
      }),
    }),
  ];

  const sidebarPreviewVisible = previewMode === 'sidebar' && !!sidebarPreviewFile;
  const sidebarPreviewPane = sidebarPreviewFile ? (
    <div className="files-preview-pane">
      <FilePreviewModal
        key={sidebarPreviewFile.id}
        fileUrl={sidebarPreviewFile.url}
        fileName={sidebarPreviewFile.name}
        mimeType={sidebarPreviewFile.mimeType}
        visible
        onClose={() => setSidebarPreviewFile(null)}
        presentation="sidebar"
      />
    </div>
  ) : null;

  return (
    <div className="page-container page-tabs-page page-container--stretch">
      <Tabs
        collapsible="auto"
        type="line"
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as typeof activeTab)}
        className="tabs-fill-height"
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        contentStyle={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
      >
        <TabPane tab="文件列表" itemKey="list" style={{ height: '100%' }}>
      <MasterDetailLayout
        master={sidebarPreviewPane}
        detail={(
          <div className="files-list-pane">
      <ListSearchToolbar
        keyword={(
          <KeywordInput
            placeholder="搜索文件名 / 对象键 / 文件服务"
            {...bindKeyword('keyword')}
            style={{ width: 'min(280px, 100%)' }}
          />
        )}
        filters={(
          <>
            <FilterSelect
              placeholder="全部存储类型"
              items={FILE_STORAGE_PROVIDER_OPTIONS}
              {...bind('provider')}
              width={140}
            />
            <FilterSelect
              placeholder="全部文件类型"
              items={FILE_TYPE_FILTER_OPTIONS}
              {...bind('fileType')}
              width={140}
            />
            <DateRangeFilter
              type="dateTimeRange"
              {...bind('timeRange')}
            />
          </>
        )}
        onSearch={handleSearch}
        onReset={handleReset}
        create={hasPermission('system:file:upload') && (
          <SplitButtonGroup>
            <Button type="primary" icon={<Plus size={14} />} loading={uploadActive} disabled={!defaultConfig}
              onClick={() => handlePickFile()}>
              上传文件
            </Button>
            <Dropdown trigger="click" position="bottomRight" clickToHide render={(
              <Dropdown.Menu>
                {FILE_UPLOAD_DUPLICATE_POLICY_OPTIONS.map(({ value, label }) => (
                  <Dropdown.Item key={value} onClick={() => handlePickFile(value)}>
                    {value === defaultDuplicatePolicy ? `${label}（默认）` : label}
                  </Dropdown.Item>
                ))}
              </Dropdown.Menu>
            )}>
              <Button type="primary" icon={<ChevronDown size={14} />} aria-label="本批重复文件处理" disabled={!defaultConfig || uploadActive} />
            </Dropdown>
          </SplitButtonGroup>
        )}
        actions={selectedRowKeys.length > 0 ? (
          <>
            <Button type="tertiary" theme="light" icon={<FolderDown size={14} />} loading={batchDownloadLoading} onClick={handleBatchDownload}>
              批量下载 ({selectedRowKeys.length})
            </Button>
            {hasPermission('system:file:delete') && (
              <BatchDeleteButton count={selectedRowKeys.length} loading={batchDeleteMutation.isPending} onClick={handleBatchDelete} />
            )}
            <Button type="tertiary" theme="light" icon={<X size={12} />} onClick={() => setSelectedRowKeys([])}>
              取消选择
            </Button>
          </>
        ) : null}
        filterTitle="文件筛选"
        actionTitle="文件操作"
      />
      {/* 隐藏的文件选择器放在工具栏之外：桌面 / 移动端菜单会各渲染一份 actions，ref 只能指向唯一实例 */}
      <input ref={fileInputRef} type="file" hidden multiple onChange={handleUpload} />

      <div className="files-default-tip" style={{ padding: '8px 0' }}>
        <Space>
          <Text strong>默认文件服务：</Text>
          {defaultConfig ? (
            <Text>{defaultConfig.name}</Text>
          ) : (
            <Text type="danger">未配置默认文件服务，请先前往"文件配置"设置。</Text>
          )}
        </Space>
        <Space wrap>
          {canEditPreference('filesPreviewMode') && (
            <RadioGroup
              type="button"
              buttonSize="small"
              aria-label="文件预览方式"
              value={previewMode}
              onChange={(e) => handlePreviewModeChange(e.target.value as 'sidebar' | 'modal')}
            >
              <Radio value="sidebar">侧边栏预览</Radio>
              <Radio value="modal">弹窗预览</Radio>
            </RadioGroup>
          )}
          {canEditPreference('filesViewMode') && <Space spacing={0}>
            <Button
              size="small"
              theme={viewMode === 'list' ? 'solid' : 'light'}
              type={viewMode === 'list' ? 'primary' : 'tertiary'}
              icon={<ListIcon size={14} />}
              style={{ borderRadius: '4px 0 0 4px' }}
              onClick={() => toggleViewMode('list')}
            />
            <Button
              size="small"
              theme={viewMode === 'grid' ? 'solid' : 'light'}
              type={viewMode === 'grid' ? 'primary' : 'tertiary'}
              icon={<LayoutGrid size={14} />}
              style={{ borderRadius: '0 4px 4px 0' }}
              onClick={() => toggleViewMode('grid')}
            />
          </Space>}
        </Space>
      </div>

      {resumeCandidates.length > 0 && (
        <div className="files-resume-prompt" role="status">
          <Text ellipsis={{ showTooltip: true }}>
            待续传：
            {resumeCandidates.slice(0, 2).map((candidate) =>
              `${candidate.fileName}（${candidate.receivedParts}/${candidate.totalParts} 片）`).join('、')}
            {resumeCandidates.length > 2 ? ` 等 ${resumeCandidates.length} 个文件` : ''}
          </Text>
          <Button size="small" type="tertiary" theme="light" icon={<RefreshCw size={14} />} disabled={uploadActive} onClick={() => handlePickFile()}>
            选择文件续传
          </Button>
        </div>
      )}

      <UploadQueuePanel items={queueItems} onCancel={handleCancelUpload} onClear={() => setUploadItems([])} />

      <FilePreviewLayer preview={preview} />

      <FileDetailModal
        visible={!!detailFile}
        file={displayedDetailFile}
        loading={detailFileLoading}
        resolveUrl={(file) => file.directUrl ?? getFileFullUrl(file.url)}
        onCopyUrl={(file) => void handleCopyUrl(file)}
        onClose={() => { setDetailFile(null); setImageResolution(null); }}
        extraRows={imageResolution ? [{ key: '分辨率', value: `${imageResolution.width} × ${imageResolution.height} px` }] : []}
      />

      {listQuery.isLoading ? <PageLoading inline /> : viewMode === 'list' ? (
        <ConfigurableTable<ManagedFile>
          columns={columns}
          onChange={handleTableChange}
          empty="暂无文件记录"
          {...listTableProps(listQuery, {
            pagination: buildPagination,
            rowSelection: hasPermission('system:file:delete') ? {
              selectedRowKeys,
              onChange: (keys) => setSelectedRowKeys((keys ?? []).map(String)),
            } : undefined,
          })}
        />
      ) : (
        <>
          {hasPermission('system:file:delete') && (data?.list ?? []).length > 0 && (() => {
            const currentPageIds = (data?.list ?? []).map((f) => f.id);
            const selectedOnPage = currentPageIds.filter((id) => selectedRowKeys.includes(id));
            const allSelected = selectedOnPage.length === currentPageIds.length;
            const someSelected = selectedOnPage.length > 0 && !allSelected;
            return (
              <div className="files-grid-select-bar" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected}
                  onChange={() => handleGridSelectAll(!allSelected)}
                >
                  <span style={{ fontSize: 14, color: 'var(--semi-color-text-0)' }}>
                    全选当前页
                    {selectedOnPage.length > 0 && (
                      <span style={{ marginLeft: 4, color: 'var(--semi-color-text-2)', fontWeight: 400 }}>
                        ({selectedOnPage.length}/{currentPageIds.length})
                      </span>
                    )}
                  </span>
                </Checkbox>
                {selectedRowKeys.length > 0 && (
                  <Button
                    size="small"
                    theme="light"
                    type="tertiary"
                    icon={<X size={12} />}
                    onClick={() => setSelectedRowKeys([])}
                  >
                    已选 {selectedRowKeys.length} 项，取消选择
                  </Button>
                )}
              </div>
            );
          })()}
          <List
            grid={{
              gutter: [6, 8],
              xs: 8,
              sm: 6,
              md: 4,
              lg: 3,
              xl: 2,
              xxl: 2,
            }}
            dataSource={data?.list ?? []}
            loading={listQuery.isFetching}
            split={false}
            emptyContent={<div className="files-grid-empty">暂无文件记录</div>}
            renderItem={(file) => (
              <List.Item key={file.id} style={{ padding: 0, height: '100%' }}>
                <FileGridCard
                  file={file}
                  selected={selectedRowKeys.includes(file.id)}
                  canSelect={hasPermission('system:file:delete')}
                  onSelect={handleGridSelect}
                  onPreview={handleFilePreview}
                  onDownload={preview.handleDownload}
                  onDelete={handleDelete}
                  onDetail={handleOpenDetail}
                  onCopyUrl={handleCopyUrl}
                  canDelete={hasPermission('system:file:delete')}
                  previewLoading={preview.previewLoadingId === file.id}
                />
              </List.Item>
            )}
          />
          {(data?.total ?? 0) > 0 && (
            <div className="files-grid-pagination">
              <Pagination
                currentPage={page}
                pageSize={pageSize}
                total={data?.total ?? 0}
                onPageChange={(p) => { setPage(p); }}
                onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
                showSizeChanger
                showTotal
                pageSizeOpts={FILE_GRID_PAGE_SIZE_OPTIONS}
              />
            </div>
          )}
        </>
      )}
          </div>
        )}
        side="right"
        sideSwitchable={false}
        collapsible={false}
        collapsed={!sidebarPreviewVisible}
        showDetail={!sidebarPreviewVisible}
        onMasterBack={() => setSidebarPreviewFile(null)}
        masterBackLabel="返回文件列表"
        defaultSize={520}
        minSize={420}
        maxSize={960}
        persistKey="files-preview"
        style={{ height: '100%' }}
      />
        </TabPane>
        <TabPane tab="统计分析" itemKey="stats" style={{ height: '100%', overflow: 'auto', paddingBottom: 12 }}>
          <FileStatsPanel />
        </TabPane>
      </Tabs>
    </div>
  );
}
