import { sortMockRows } from '../utils/resource';
import type {
  AzureContainerAccessLevel,
  FileBucketAccessInfo,
  FileStorageConfig,
  FolderEntry,
  ManagedFile,
  ManagedFileAudit,
  StorageBrowseResult,
  UpdateFileBucketAccess,
} from '@zenith/shared/platform';
import { fillPath } from '@zenith/shared/core';
import {
  FILE_BUCKET_ACCESS_SUPPORT,
  fileAuditContract,
  fileContract,
  fileStorageConfigContract,
  getFileBucketAccessChangeError,
  parseUploadCorsTarget,
} from '@zenith/shared/platform';
import { mock } from '@/mocks/utils/contract';
import { removeByIds, requireItem } from '@/mocks/utils/crud';
import { badRequest, notFound, nextIdFrom } from '@/mocks/utils/handlers';
import { includesKeyword, matchesFilter, withinDateRange } from '@/mocks/utils/filter';
import {
  abortMockUploadSession,
  completeMockUploadSession,
  initMockUploadSession,
  mockUploadSessionStatus,
  receiveMockUploadChunk,
} from '@/mocks/utils/upload-sessions';
import { mockFileStorageConfigs, STORAGE_SECRET_FIELDS, type MockFileStorageConfig } from '@/mocks/data/system';
import { mockDateTime } from '@/mocks/utils/date';
import { mockResource } from '@/mocks/utils/resource';
import { getMockSettings } from '@/mocks/data/settings';
import { hashFileSha256 } from '@/utils/file-hash';

function mockUuidV7() {
  const timeHex = Date.now().toString(16).padStart(12, '0').slice(-12);
  const rand = () =>
    Math.floor(Math.random() * 0xffff)
      .toString(16)
      .padStart(4, '0');
  return `${timeHex.slice(0, 8)}-${timeHex.slice(8, 12)}-7${rand().slice(1)}-${(8 + Math.floor(Math.random() * 4)).toString(16) + rand().slice(1)}-${rand()}${rand()}${rand()}`;
}

/** 稳定代理路径由契约派生（与服务端 mapManagedFile 的 url 字段一致） */
const contentUrlOf = (id: string) => fillPath(fileContract.content.fullPath, { id });

/** 种子文件；url 按 id 派生，不手写路径 */
const seedManagedFiles: Omit<ManagedFile, 'url'>[] = [
  {
    id: '018f6f8a-0001-7000-8000-000000000001',
    storageConfigId: 1,
    storageName: '本地磁盘',
    provider: 'local',
    originalName: 'demo-avatar.png',
    objectKey: 'uploads/2026/01/demo-avatar.png',
    size: 102400,
    mimeType: 'image/png',
    extension: 'png',
    visibility: 'public',
    directUrl: 'https://avatars.githubusercontent.com/u/583231',
    uploaderName: 'Admin',
    createdAt: '2026-01-10 10:00:00',
    updatedAt: '2026-01-10 10:00:00',
  },
  {
    id: '018f6f8a-0002-7000-8000-000000000002',
    storageConfigId: 1,
    storageName: '本地磁盘',
    provider: 'local',
    originalName: 'report-2026.pdf',
    objectKey: 'uploads/2026/01/report-2026.pdf',
    size: 512000,
    mimeType: 'application/pdf',
    extension: 'pdf',
    visibility: 'public',
    uploaderName: 'Admin',
    createdAt: '2026-01-15 14:30:00',
    updatedAt: '2026-01-15 14:30:00',
  },
  {
    id: '018f6f8a-0003-7000-8000-000000000003',
    storageConfigId: 1,
    storageName: '本地磁盘',
    provider: 'local',
    originalName: 'intro.mp4',
    objectKey: 'uploads/2026/02/intro.mp4',
    size: 10240000,
    mimeType: 'video/mp4',
    extension: 'mp4',
    visibility: 'public',
    uploaderName: 'Admin',
    createdAt: '2026-02-05 09:00:00',
    updatedAt: '2026-02-05 09:00:00',
  },
  {
    id: '018f6f8a-0004-7000-8000-000000000004',
    storageConfigId: 1,
    storageName: '本地磁盘',
    provider: 'local',
    originalName: 'banner.jpg',
    objectKey: 'uploads/2026/02/banner.jpg',
    size: 204800,
    mimeType: 'image/jpeg',
    extension: 'jpg',
    visibility: 'public',
    directUrl: 'https://picsum.photos/800/300',
    uploaderName: 'Admin',
    createdAt: '2026-02-10 11:00:00',
    updatedAt: '2026-02-10 11:00:00',
  },
  {
    id: '018f6f8a-0005-7000-8000-000000000005',
    storageConfigId: 1,
    storageName: '本地磁盘',
    provider: 'local',
    originalName: 'data-export.xlsx',
    objectKey: 'uploads/2026/03/data-export.xlsx',
    size: 81920,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx',
    visibility: 'public',
    uploaderName: 'Admin',
    createdAt: '2026-03-01 08:00:00',
    updatedAt: '2026-03-01 08:00:00',
  },
  {
    id: '018f6f8a-0006-7000-8000-000000000006',
    storageConfigId: 1,
    storageName: '本地磁盘',
    provider: 'local',
    originalName: 'logo.png',
    objectKey: 'uploads/logo.png',
    size: 30720,
    mimeType: 'image/png',
    extension: 'png',
    visibility: 'public',
    directUrl: 'https://avatars.githubusercontent.com/u/9919',
    uploaderName: 'Admin',
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  },
];

export const mockManagedFiles: ManagedFile[] = seedManagedFiles.map((f) => ({ ...f, url: contentUrlOf(f.id) }));

function auditFileOf(file: ManagedFile): ManagedFileAudit {
  return { ...file, tenantId: null, tenantName: null, sourceModule: null, sourceRef: null };
}

/** 把浏览器 File 登记为托管文件（demo 模式的 url 用占位图站，仅供渲染） */
async function registerUploadedFile(file: File): Promise<ManagedFile> {
  const config = mockFileStorageConfigs.find((item) => item.isDefault);
  const id = mockUuidV7();
  const uploaded: ManagedFile = {
    id,
    storageConfigId: config?.id ?? 1,
    storageName: config?.name ?? '本地磁盘',
    provider: config?.provider ?? 'local',
    originalName: file.name,
    objectKey: `uploads/${id}-${file.name}`,
    size: file.size,
    mimeType: file.type || 'application/octet-stream',
    extension: file.name.split('.').pop() ?? '',
    visibility: 'public',
    contentHash: await hashFileSha256(file),
    url: `https://via.placeholder.com/200?text=${encodeURIComponent(file.name)}`,
    uploaderName: 'Admin',
    createdAt: mockDateTime(),
    updatedAt: mockDateTime(),
  };
  mockManagedFiles.push(uploaded);
  return uploaded;
}

const mockFileUploadChunks = new Map<string, Map<number, Blob>>();

function buildBrowseResult(storageConfigId: number, path: string): StorageBrowseResult {
  const config = mockFileStorageConfigs.find((c) => c.id === storageConfigId);
  const basePath = (config?.basePath ?? '').replace(/^\/+|\/+$/g, '');
  const currentPath = path.replace(/^\/+|\/+$/g, '');
  const fullPrefix = [basePath, currentPath].filter(Boolean).join('/');
  const prefixWithSlash = fullPrefix ? `${fullPrefix}/` : '';

  const folderSet = new Set<string>();
  const levelFiles: ManagedFile[] = [];

  for (const file of mockManagedFiles) {
    if (file.storageConfigId !== storageConfigId) continue;
    let relKey = file.objectKey;
    if (prefixWithSlash) {
      if (!relKey.startsWith(prefixWithSlash)) continue;
      relKey = relKey.slice(prefixWithSlash.length);
    }
    const slashIdx = relKey.indexOf('/');
    if (slashIdx === -1) {
      levelFiles.push(file);
    } else {
      const folderName = relKey.slice(0, slashIdx);
      if (folderName) folderSet.add(folderName);
    }
  }

  const folders: FolderEntry[] = [...folderSet].sort().map((name) => ({
    name,
    path: currentPath ? `${currentPath}/${name}` : name,
  }));

  return {
    mode: 'registered' as const,
    folders,
    files: levelFiles.map((file) => ({
      key: file.objectKey,
      name: file.originalName,
      size: file.size,
      lastModified: file.createdAt,
      etag: null,
      registered: true,
      canDelete: false,
      file,
    })),
    currentPath,
    basePath,
    nextCursor: null,
    hasMore: false,
  };
}

/** 模拟后端：列表/详情一律不返回密钥字段 */
function stripStorageSecrets(config: MockFileStorageConfig): FileStorageConfig {
  const clone: MockFileStorageConfig = { ...config };
  for (const field of STORAGE_SECRET_FIELDS) delete clone[field];
  return clone;
}

const mockAzureContainerAccess = new Map<number, AzureContainerAccessLevel>();
const mockDraftBucketAccess = new Map<string, FileBucketAccessInfo>();

function bucketAccessInfo(
  config: Pick<
    FileStorageConfig,
    | 'bucketAcl'
    | 'bucketBlockPublicAccess'
    | 'bucketPolicyPublic'
    | 'bucketPublicStatus'
    | 'bucketAccountBlockPublicAccess'
  >,
): FileBucketAccessInfo {
  const effectivePublic =
    config.bucketAccountBlockPublicAccess !== true &&
    (config.bucketPublicStatus ??
      ((config.bucketAcl === 'public-read' ||
        config.bucketAcl === 'public-read-write' ||
        config.bucketPolicyPublic === true) &&
        config.bucketBlockPublicAccess !== true));
  return {
    bucketAcl: config.bucketAcl ?? null,
    blockPublicAccess: config.bucketBlockPublicAccess ?? null,
    policyPublic: config.bucketPolicyPublic ?? null,
    publicStatus: config.bucketPublicStatus ?? null,
    accountBlockPublicAccess: config.bucketAccountBlockPublicAccess ?? null,
    effectivePublic,
    checkedAt: mockDateTime(),
  };
}

function mockBucketAccessChangeError(
  provider: FileStorageConfig['provider'],
  info: FileBucketAccessInfo,
  changes: UpdateFileBucketAccess,
) {
  const error = getFileBucketAccessChangeError(provider, changes);
  if (error) return error;
  const acl = changes.azurePublicAccess ?? changes.acl;
  if (
    acl &&
    acl !== 'private' &&
    (info.accountBlockPublicAccess || (changes.blockPublicAccess ?? info.blockPublicAccess))
  )
    return '已开启阻止公共访问';
}

function updateMockBucketAccess(info: FileBucketAccessInfo, changes: UpdateFileBucketAccess): FileBucketAccessInfo {
  const acl =
    changes.azurePublicAccess === undefined
      ? changes.acl
      : changes.azurePublicAccess === 'private'
        ? 'private'
        : 'public-read';
  return {
    ...bucketAccessInfo({
      bucketAcl: acl ?? info.bucketAcl,
      bucketBlockPublicAccess: changes.blockPublicAccess ?? info.blockPublicAccess,
      bucketPolicyPublic: info.policyPublic,
      bucketPublicStatus: acl && info.publicStatus != null ? acl !== 'private' : info.publicStatus,
      bucketAccountBlockPublicAccess: info.accountBlockPublicAccess,
    }),
    azurePublicAccess: changes.azurePublicAccess ?? info.azurePublicAccess,
  };
}

function getMockDraftBucketAccess(config: { provider: FileStorageConfig['provider'] }) {
  const target = parseUploadCorsTarget(config);
  if (!target.success) return null;
  const key = JSON.stringify(target.data);
  const info = mockDraftBucketAccess.get(key) ?? {
    ...bucketAccessInfo({
      bucketAcl: 'private',
      bucketBlockPublicAccess: FILE_BUCKET_ACCESS_SUPPORT[config.provider]?.setBlockPublicAccess ? false : null,
    }),
    azurePublicAccess: config.provider === 'azure' ? ('private' as const) : undefined,
  };
  return { key, info };
}

export const filesHandlers = [
  ...mockResource(fileContract, {
    store: mockManagedFiles,
    notFound: '文件不存在',
    exclude: ['list', 'removeBatch'],
  }),
  mock(fileContract.list, ({ query, ok, paginate }) => {
    const { keyword, provider, fileType, startTime, endTime, sortBy, sortOrder } = query;
    const rows = mockManagedFiles.filter((file) => {
      const mime = file.mimeType ?? '';
      const matchesType =
        !fileType ||
        (fileType === 'document'
          ? /^(text\/|application\/pdf)|msword|wordprocessingml|spreadsheetml|presentationml|powerpoint|excel/.test(
              mime,
            )
          : mime.startsWith(`${fileType}/`));
      return (
        file.visibility !== 'restricted' &&
        matchesType &&
        matchesFilter(file.provider, provider) &&
        withinDateRange(file.createdAt, startTime, endTime) &&
        includesKeyword(keyword, file.originalName, file.objectKey, file.storageName, { caseInsensitive: true })
      );
    });
    const direction = sortOrder === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const cmp =
        sortBy === 'size'
          ? a.size - b.size
          : sortBy === 'name'
            ? a.originalName.localeCompare(b.originalName)
            : a.createdAt.localeCompare(b.createdAt);
      return cmp * direction || b.id.localeCompare(a.id);
    });
    return ok(paginate(rows));
  }),

  mock(fileAuditContract.list, ({ query, ok, paginate }) => {
    const { keyword, provider, fileType, visibility, startTime, endTime, sortBy, sortOrder } = query;
    const rows = mockManagedFiles.filter((file) => {
      const mime = file.mimeType ?? '';
      const matchesType =
        !fileType ||
        (fileType === 'document'
          ? /^(text\/|application\/pdf)|msword|wordprocessingml|spreadsheetml|presentationml|powerpoint|excel/.test(
              mime,
            )
          : mime.startsWith(`${fileType}/`));
      return (
        matchesFilter(file.visibility, visibility) &&
        matchesType &&
        matchesFilter(file.provider, provider) &&
        withinDateRange(file.createdAt, startTime, endTime) &&
        includesKeyword(keyword, file.originalName, file.objectKey, file.storageName, { caseInsensitive: true })
      );
    });
    const direction = sortOrder === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const cmp =
        sortBy === 'size'
          ? a.size - b.size
          : sortBy === 'name'
            ? a.originalName.localeCompare(b.originalName)
            : a.createdAt.localeCompare(b.createdAt);
      return cmp * direction || b.id.localeCompare(a.id);
    });
    return ok(paginate(rows.map(auditFileOf)));
  }),
  mock(fileAuditContract.detail, ({ params, ok }) =>
    ok(auditFileOf(requireItem(mockManagedFiles, params.id, '文件不存在'))),
  ),
  mock(fileAuditContract.content, ({ params }) => {
    const file = requireItem(mockManagedFiles, params.id, '文件不存在');
    return new Response(file.directUrl ?? '', {
      headers: { 'Content-Type': file.mimeType ?? 'text/plain', 'Cache-Control': 'private, no-store' },
    });
  }),
  mock(
    fileAuditContract.batchDownload,
    () =>
      new Response(new Uint8Array(), {
        headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="files.zip"' },
      }),
  ),

  // 按存储配置浏览文件目录（必须放在 detail 之前）
  mock(fileContract.browse, ({ query, ok }) => ok(buildBrowseResult(query.storageConfigId, query.path ?? ''))),
  // Demo 模式没有真实 provider，真实对象浏览直接复用已登记文件
  mock(fileContract.browseStorage, ({ query, ok }) => ok(buildBrowseResult(query.storageConfigId, query.path ?? ''))),

  // 上传文件（demo 模式支持多文件）
  mock(fileContract.quickUpload, ({ body, ok }) => {
    const policy = body.duplicatePolicy ?? getMockSettings('files').uploadDuplicatePolicy;
    const storageConfigId = body.storageConfigId ?? mockFileStorageConfigs.find((item) => item.isDefault)?.id;
    const existing =
      policy === 'skip'
        ? mockManagedFiles.find(
            (file) =>
              file.storageConfigId === storageConfigId &&
              file.visibility === 'public' &&
              file.size === body.fileSize &&
              file.originalName === body.fileName &&
              file.contentHash === body.contentHash.toLowerCase(),
          )
        : undefined;
    return ok(existing ?? null);
  }),

  mock(fileContract.upload, async ({ body, ok }) => {
    const files = body.getAll('file').filter((f): f is File => f instanceof File);
    const uploadedFiles = await Promise.all(files.map(registerUploadedFile));
    return ok(uploadedFiles, `成功上传 ${uploadedFiles.length} 个文件`);
  }),

  mock(fileContract.uploadOne, async ({ body, ok }) => {
    const file = body.get('file');
    if (!(file instanceof File)) return badRequest('请选择要上传的文件');
    return ok(await registerUploadedFile(file), '上传成功');
  }),

  // 分片上传：初始化（分片大小与服务端同一套裁定逻辑）
  mock(fileContract.uploadInit, ({ body, ok }) => {
    const session = initMockUploadSession(body, {});
    if (session) mockFileUploadChunks.set(session.uploadId, new Map());
    return session ? ok(session) : badRequest('文件过大：超过分片上传上限');
  }),

  // 分片上传：上传单个分片
  mock(fileContract.uploadChunk, ({ body, ok }) => {
    const uploadId = String(body.get('uploadId') ?? '');
    const index = Number(body.get('index'));
    const chunk = body.get('chunk');
    const parts = mockFileUploadChunks.get(uploadId);
    if (!parts) return notFound('上传会话不存在');
    if (!(chunk instanceof Blob) || !Number.isInteger(index) || index < 0) return badRequest('分片参数不完整');
    const result = receiveMockUploadChunk(uploadId, index);
    if (result) parts.set(index, chunk);
    return result ? ok(result) : notFound('上传会话不存在');
  }),

  // 分片上传：完成合并
  mock(fileContract.uploadComplete, async ({ body, ok }) => {
    const session = completeMockUploadSession(body.uploadId);
    if (!session) return notFound('上传会话不存在');
    const parts = mockFileUploadChunks.get(body.uploadId);
    mockFileUploadChunks.delete(body.uploadId);
    if (!parts || parts.size !== session.totalChunks) return badRequest('分片不完整');
    const chunks = [...parts.entries()].sort(([a], [b]) => a - b).map(([, chunk]) => chunk);
    const uploaded = await registerUploadedFile(new File(chunks, session.fileName, { type: session.mimeType }));
    return ok(uploaded, '上传成功');
  }),

  // 分片上传：查询进度（断点续传）
  mock(fileContract.uploadStatus, ({ params, ok }) => {
    const status = mockUploadSessionStatus(params.uploadId);
    return status ? ok(status) : notFound('上传会话不存在');
  }),

  // 分片上传：中止
  mock(fileContract.uploadAbort, ({ params, ok }) => {
    abortMockUploadSession(params.uploadId);
    mockFileUploadChunks.delete(params.uploadId);
    return ok(null, '已中止');
  }),

  // 文件统计（必须放在 detail 之前，防止 "stats" 被当成文件 ID）
  mock(fileContract.stats, ({ ok }) => {
    const total = mockManagedFiles.length;
    const totalSize = mockManagedFiles.reduce((s, f) => s + (f.size ?? 0), 0);
    const imgExts = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp']);
    const videoExts = new Set(['mp4', 'avi', 'mov', 'mkv', 'webm']);
    const audioExts = new Set(['mp3', 'wav', 'ogg', 'flac', 'aac']);
    const docExts = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md']);
    const counts = { image: 0, video: 0, audio: 0, document: 0, other: 0 };
    const sizes = { image: 0, video: 0, audio: 0, document: 0, other: 0 };
    for (const f of mockManagedFiles) {
      const ext = (f.extension ?? '').toLowerCase();
      let cat: keyof typeof counts = 'other';
      if (imgExts.has(ext)) cat = 'image';
      else if (videoExts.has(ext)) cat = 'video';
      else if (audioExts.has(ext)) cat = 'audio';
      else if (docExts.has(ext)) cat = 'document';
      counts[cat]++;
      sizes[cat] += f.size ?? 0;
    }
    const typeLabels: Record<string, string> = {
      image: '图片',
      video: '视频',
      audio: '音频',
      document: '文档',
      other: '其他',
    };
    const typeStats = Object.entries(counts).map(([type, count]) => ({
      type,
      label: typeLabels[type] ?? type,
      count,
      size: sizes[type as keyof typeof sizes],
    }));
    return ok({
      summary: {
        totalFiles: total,
        totalSize,
        imageCount: counts.image,
        docCount: counts.document,
        videoCount: counts.video,
        audioCount: counts.audio,
        todayCount: 2,
        thisMonthCount: total,
      },
      typeStats,
      providerStats: [{ provider: 'local', count: total, size: totalSize }],
      monthlyStats: [
        { month: '2026-01', count: 3 },
        { month: '2026-02', count: total - 3 },
      ],
      uploaderStats: [{ username: 'Admin', count: total, size: totalSize }],
      sizeRangeStats: [
        { range: '< 1MB', count: total - 1 },
        { range: '1-10MB', count: 1 },
        { range: '> 10MB', count: 0 },
      ],
    });
  }),

  // 解析文件访问直链（必须放在 detail 之前）
  mock(fileContract.accessUrl, ({ params, ok }) => {
    const file = requireItem(mockManagedFiles, params.id, '文件不存在');
    return ok({ url: file.directUrl ?? file.url, strategy: file.directUrl ? 'public' : 'proxy', expiresAt: null });
  }),

  // 批量删除文件（静态 /batch 必须早于动态 /{id}）
  mock(fileContract.removeBatch, ({ body, ok }) => {
    let count = 0;
    for (const id of body.ids) {
      const index = mockManagedFiles.findIndex((f) => f.id === id);
      if (index !== -1) {
        mockManagedFiles.splice(index, 1);
        count++;
      }
    }
    return ok(null, `已删除 ${count} 个文件`);
  }),

  // ─── 文件存储配置 ───────────────────────────────────────────────────────────

  // 存储配置列表（支持服务端分页）
  mock(fileStorageConfigContract.list, ({ query, ok, paginate }) => {
    const filtered = mockFileStorageConfigs.filter((c) => {
      if (query.status && c.status !== query.status) return false;
      return true;
    });
    const page = paginate(sortMockRows(filtered, query));
    return ok({ ...page, list: page.list.map(stripStorageSecrets) });
  }),

  // 获取默认存储配置（必须在 detail 之前注册，防止 "default" 被当成数字 ID）
  mock(fileStorageConfigContract.defaultConfig, ({ ok }) => {
    const config = mockFileStorageConfigs.find((c) => c.isDefault) ?? null;
    return ok(config ? stripStorageSecrets(config) : null);
  }),

  // 测试存储配置连接（新增表单）
  mock(fileStorageConfigContract.test, ({ ok }) => ok(null, '存储连接测试通过')),
  mock(fileStorageConfigContract.probeOssUploadCors, ({ ok }) =>
    ok({ status: 'unverified', message: '演示模式无法探测真实 OSS Bucket 的 CORS。' }),
  ),
  mock(fileStorageConfigContract.configureOssUploadCors, () => badRequest('演示模式无法修改真实 OSS Bucket 的 CORS。')),
  mock(fileStorageConfigContract.probeUploadCors, ({ ok }) =>
    ok({ status: 'unverified', message: '演示模式无法探测真实云存储的 CORS。' }),
  ),
  mock(fileStorageConfigContract.configureUploadCors, () => badRequest('演示模式无法修改真实云存储的 CORS。')),
  mock(fileStorageConfigContract.readUploadCorsRules, () => badRequest('演示模式无法读取真实云存储的 CORS。')),
  mock(fileStorageConfigContract.updateUploadCorsOrigins, () => badRequest('演示模式无法修改真实云存储的 CORS。')),

  // 测试已保存存储配置连接（必须在 detail 之前）
  mock(fileStorageConfigContract.testExisting, ({ params, ok }) => {
    requireItem(mockFileStorageConfigs, params.id, '存储配置不存在');
    return ok(null, '存储连接测试通过');
  }),

  mock(fileStorageConfigContract.probeDraftBucketAccess, ({ body, ok }) => {
    const draft = getMockDraftBucketAccess(body);
    return draft ? ok({ ...draft.info, checkedAt: mockDateTime() }) : badRequest('当前存储类型不支持 Bucket 权限探测');
  }),

  mock(fileStorageConfigContract.updateDraftBucketAccess, ({ body, ok }) => {
    const draft = getMockDraftBucketAccess(body.config);
    if (!draft) return badRequest('当前存储类型不支持修改 Bucket 权限');
    const error = mockBucketAccessChangeError(body.config.provider, draft.info, body.changes);
    if (error) return badRequest(error);
    const updated = updateMockBucketAccess(draft.info, body.changes);
    mockDraftBucketAccess.set(draft.key, updated);
    return ok(updated, 'Bucket 权限已更新');
  }),

  mock(fileStorageConfigContract.probeBucketAccess, ({ params, ok }) => {
    const config = requireItem(mockFileStorageConfigs, params.id, '存储配置不存在');
    const info = bucketAccessInfo(config);
    config.bucketAccessCheckedAt = info.checkedAt;
    config.bucketAccessError = null;
    return ok({
      ...info,
      azurePublicAccess:
        config.provider === 'azure'
          ? (mockAzureContainerAccess.get(config.id) ?? (config.bucketAcl === 'public-read' ? 'blob' : 'private'))
          : undefined,
    });
  }),

  mock(fileStorageConfigContract.updateBucketAccess, ({ params, body, ok }) => {
    const config = requireItem(mockFileStorageConfigs, params.id, '存储配置不存在');
    const info = bucketAccessInfo(config);
    const error = mockBucketAccessChangeError(config.provider, info, body);
    if (error) return badRequest(error);
    const updated = updateMockBucketAccess(
      { ...info, azurePublicAccess: mockAzureContainerAccess.get(config.id) },
      body,
    );
    if (config.provider === 'azure') {
      updated.azurePublicAccess = body.azurePublicAccess ?? (body.acl === 'private' ? 'private' : 'blob');
      mockAzureContainerAccess.set(config.id, updated.azurePublicAccess);
    }
    config.bucketAcl = updated.bucketAcl;
    config.bucketBlockPublicAccess = updated.blockPublicAccess;
    config.bucketPublicStatus = updated.publicStatus;
    config.bucketAccessCheckedAt = updated.checkedAt;
    config.bucketAccessError = null;
    return ok(updated, 'Bucket 权限已更新');
  }),

  mock(fileStorageConfigContract.detail, ({ params, ok }) => {
    const config = requireItem(mockFileStorageConfigs, params.id, '存储配置不存在');
    return ok(stripStorageSecrets(config));
  }),

  // 新增存储配置：body 即 CreateFileStorageConfigInput（已校验、已补默认值）
  mock(fileStorageConfigContract.create, ({ body, ok }) => {
    const now = mockDateTime();
    const newConfig: MockFileStorageConfig = {
      ...body,
      id: nextIdFrom(mockFileStorageConfigs),
      publicBaseUrl: body.publicBaseUrl || null,
      createdAt: now,
      updatedAt: now,
    };
    mockFileStorageConfigs.push(newConfig);
    return ok(stripStorageSecrets(newConfig), '新增成功');
  }),

  mock(fileStorageConfigContract.update, ({ params, body, ok }) => {
    const config = requireItem(mockFileStorageConfigs, params.id, '存储配置不存在');
    // 密钥留空表示不修改，删除空密钥字段后再合并（write-only）
    const patch: Partial<MockFileStorageConfig> = { ...body, publicBaseUrl: body.publicBaseUrl || null };
    for (const field of STORAGE_SECRET_FIELDS) {
      if (!patch[field]) delete patch[field];
    }
    Object.assign(config, patch, { updatedAt: mockDateTime() });
    return ok(stripStorageSecrets(config), '更新成功');
  }),

  mock(fileStorageConfigContract.remove, ({ params, ok }) => {
    requireItem(mockFileStorageConfigs, params.id, '存储配置不存在');
    removeByIds(mockFileStorageConfigs, [params.id]);
    return ok(null, '删除成功');
  }),

  mock(fileStorageConfigContract.setDefault, ({ params, ok }) => {
    const target = requireItem(mockFileStorageConfigs, params.id, '存储配置不存在');
    mockFileStorageConfigs.forEach((c) => {
      c.isDefault = c.id === params.id;
    });
    return ok(stripStorageSecrets(target), '默认文件服务已更新');
  }),
];
