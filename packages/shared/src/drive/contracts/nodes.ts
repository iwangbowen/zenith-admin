import * as z from 'zod';
import {
  dateRangeQuery,
  idParam,
  idQuery,
  keywordQuery,
  paginated,
  paginationQuery,
  queryBool,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, fileField, multipart, op } from '../../core/contract';
import {
  fileAccessUrlSchema,
  uploadChunkResultSchema,
  uploadSessionInitSchema,
  uploadSessionStatusSchema,
} from '../../platform/contracts';
import {
  DRIVE_ACTIVITY_ACTIONS,
  DRIVE_NODE_ACCESS_PURPOSES,
  DRIVE_NODE_SORT_FIELDS,
  DRIVE_NODE_TYPES,
  DRIVE_ROLES,
  DRIVE_SORT_ORDERS,
  DRIVE_SPACE_TYPES,
  DRIVE_SUBJECT_TYPES,
  DRIVE_UPLOAD_CONFLICT_POLICIES,
} from '../constants';
import {
  copyDriveNodesSchema,
  createDriveFolderSchema,
  ensureDriveDirectoriesSchema,
  createDriveNodeCommentSchema,
  createDriveShareLinkSchema,
  driveNodeIdsSchema,
  driveUploadCompleteSchema,
  driveUploadInitSchema,
  driveUploadPrecheckSchema,
  lockDriveNodeSchema,
  moveDriveNodesSchema,
  renameDriveNodeSchema,
  saveDriveNodePermissionsSchema,
  sendDriveNodeToChatSchema,
  setDriveNodeInheritSchema,
  setDriveNodeTagsSchema,
} from '../validation';
import { driveShareLinkSchema } from './share-links';
import { driveSpaceSchema } from './spaces';
import { driveTagSchema } from './tags';

const driveRoleSchema = z.enum(DRIVE_ROLES);

// ─── 节点 ────────────────────────────────────────────────────────────────────

export const driveBreadcrumbSchema = z
  .object({
    id: z.int(),
    name: z.string(),
  })
  .meta({ id: 'DriveBreadcrumb' });

export type DriveBreadcrumb = z.infer<typeof driveBreadcrumbSchema>;

export const driveNodeSchema = z
  .object({
    id: z.int(),
    spaceId: z.int(),
    parentId: z.int().nullable(),
    ancestorIds: z.array(z.int()),
    depth: z.int(),
    type: z.enum(DRIVE_NODE_TYPES),
    name: z.string().meta({ example: '需求说明.md' }),
    extension: z.string().nullable(),
    mimeType: z.string().nullable(),
    fileId: z.string().nullable().meta({ description: '当前版本对应的托管文件 ID；folder 为 null' }),
    size: z.int(),
    contentHash: z.string().nullable(),
    currentVersion: z.int(),
    inheritPermissions: z.boolean(),
    lockedBy: z.int().nullable(),
    lockedByName: z.string().nullable(),
    lockedAt: z.string().nullable(),
    lockExpiresAt: z.string().nullable(),
    thumbnailUrl: z.string().nullable().meta({ description: '缩略图鉴权地址；无缩略图为 null' }),
    url: z.string().nullable().meta({ description: '文件内容鉴权地址（节点 content 接口）；folder 为 null' }),
    deletedAt: z.string().nullable(),
    deletedBy: z.int().nullable(),
    deletedByName: z.string().nullable(),
    isStarred: z.boolean().optional(),
    myRole: driveRoleSchema.nullable().optional().meta({ description: '当前用户对该节点的有效角色' }),
    tags: z.array(driveTagSchema).optional(),
    createdBy: z.int().nullable(),
    createdByName: z.string().nullable(),
    updatedBy: z.int().nullable(),
    updatedByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'DriveNode' });

export type DriveNode = z.infer<typeof driveNodeSchema>;

export const driveNodeListResultSchema = paginated(driveNodeSchema)
  .extend({
    space: driveSpaceSchema.pick({
      id: true,
      name: true,
      type: true,
      quotaBytes: true,
      usedBytes: true,
      allowExternalShare: true,
    }),
    parent: driveNodeSchema.nullable().meta({ description: '当前目录；根级为 null' }),
    breadcrumbs: z.array(driveBreadcrumbSchema),
    myRole: driveRoleSchema.nullable().meta({ description: '当前用户在当前目录的有效角色' }),
  })
  .meta({ id: 'DriveNodeListResult' });

export type DriveNodeListResult = z.infer<typeof driveNodeListResultSchema>;

export const driveNodeDetailSchema = driveNodeSchema
  .extend({
    spaceName: z.string(),
    spaceType: z.enum(DRIVE_SPACE_TYPES),
    breadcrumbs: z.array(driveBreadcrumbSchema),
    versionCount: z.int(),
    shareLinkCount: z.int(),
    childCount: z.int().meta({ description: '文件夹：直接子项数；文件：0' }),
    /** 自身或祖先处于法律保留：不可删除 / 彻底删除 / 删版本 / 跨空间移动 */
    legalHold: z.boolean(),
    /** 所在空间已归档：只读 */
    spaceArchived: z.boolean(),
  })
  .meta({ id: 'DriveNodeDetail' });

export type DriveNodeDetail = z.infer<typeof driveNodeDetailSchema>;

export const driveRecycleItemSchema = driveNodeSchema
  .extend({ spaceName: z.string() })
  .meta({ id: 'DriveRecycleItem' });

export type DriveRecycleItem = z.infer<typeof driveRecycleItemSchema>;

export const driveStarredItemSchema = driveNodeSchema
  .extend({ spaceName: z.string() })
  .meta({ id: 'DriveStarredItem' });

export type DriveStarredItem = z.infer<typeof driveStarredItemSchema>;

export const driveRecentItemSchema = driveNodeSchema
  .extend({
    spaceName: z.string(),
    lastAccessAt: z.string(),
    lastAction: z.enum(DRIVE_ACTIVITY_ACTIONS),
  })
  .meta({ id: 'DriveRecentItem' });

export type DriveRecentItem = z.infer<typeof driveRecentItemSchema>;

export const driveSharedItemSchema = driveNodeSchema
  .extend({
    spaceName: z.string(),
    grantedVia: z
      .enum(DRIVE_SUBJECT_TYPES)
      .meta({ description: '授权来源：直接授权给我 / 我所在部门 / 角色 / 用户组' }),
    grantedRole: driveRoleSchema,
  })
  .meta({ id: 'DriveSharedItem' });

export type DriveSharedItem = z.infer<typeof driveSharedItemSchema>;

export const driveSearchItemSchema = driveNodeSchema
  .extend({
    spaceName: z.string(),
    snippet: z.string().nullable().meta({ description: '全文命中片段（仅正文命中时）' }),
  })
  .meta({ id: 'DriveSearchItem' });

export type DriveSearchItem = z.infer<typeof driveSearchItemSchema>;

/** 复制：小于阈值同步完成；否则返回任务 */
export const driveCopyResultSchema = z
  .object({
    mode: z.enum(['sync', 'task']),
    taskId: z.int().nullable(),
    copied: z.int(),
  })
  .meta({ id: 'DriveCopyResult' });

export type DriveCopyResult = z.infer<typeof driveCopyResultSchema>;

/** 批量打包：小于阈值同步返回 zip；否则返回任务 */
export const driveBatchDownloadResultSchema = z
  .object({
    mode: z.enum(['sync', 'task']),
    taskId: z.int().nullable(),
  })
  .meta({ id: 'DriveBatchDownloadResult' });

export type DriveBatchDownloadResult = z.infer<typeof driveBatchDownloadResultSchema>;

// ─── 授权 ────────────────────────────────────────────────────────────────────

export const driveNodePermissionSchema = z
  .object({
    id: z.int(),
    nodeId: z.int(),
    subjectType: z.enum(DRIVE_SUBJECT_TYPES),
    subjectId: z.int(),
    subjectName: z.string().nullable(),
    role: driveRoleSchema,
    expireAt: z.string().nullable(),
    createdBy: z.int().nullable(),
    createdByName: z.string().nullable(),
    createdAt: z.string(),
    inheritedFrom: driveBreadcrumbSchema.nullable().meta({ description: '继承来源节点（直接授权为 null）' }),
  })
  .meta({ id: 'DriveNodePermission' });

export type DriveNodePermission = z.infer<typeof driveNodePermissionSchema>;

export const driveNodePermissionsResultSchema = z
  .object({
    nodeId: z.int(),
    inheritPermissions: z.boolean(),
    spaceRole: driveRoleSchema.nullable().meta({ description: '空间层给当前用户的角色' }),
    effectiveRole: driveRoleSchema.nullable().meta({ description: '当前用户的有效角色' }),
    direct: z.array(driveNodePermissionSchema),
    inherited: z.array(driveNodePermissionSchema),
  })
  .meta({ id: 'DriveNodePermissionsResult' });

export type DriveNodePermissionsResult = z.infer<typeof driveNodePermissionsResultSchema>;

// ─── 版本 / 上传 ─────────────────────────────────────────────────────────────

export const driveFileVersionSchema = z
  .object({
    id: z.int(),
    nodeId: z.int(),
    version: z.int(),
    fileId: z.string(),
    size: z.int(),
    contentHash: z.string().nullable(),
    comment: z.string().nullable(),
    authorId: z.int().nullable(),
    authorName: z.string().nullable(),
    isCurrent: z.boolean(),
    url: z.string().meta({ description: '该版本内容的鉴权地址' }),
    createdAt: z.string(),
  })
  .meta({ id: 'DriveFileVersion' });

export type DriveFileVersion = z.infer<typeof driveFileVersionSchema>;

export const driveUploadPrecheckResultSchema = z
  .object({
    conflict: z.boolean().meta({ description: '同目录是否存在同名未删除节点' }),
    existingNodeId: z.int().nullable(),
    quotaOk: z.boolean(),
    quotaRemaining: z.int().nullable().meta({ description: '剩余配额（字节）；不限为 null' }),
    instant: z.boolean().meta({ description: '是否可秒传（内容哈希已存在）' }),
    node: driveNodeSchema
      .nullable()
      .meta({ description: '已按秒传直接创建的节点（instant 且 conflictPolicy 可解决时）' }),
  })
  .meta({ id: 'DriveUploadPrecheck' });

export type DriveUploadPrecheck = z.infer<typeof driveUploadPrecheckResultSchema>;

// ─── 动态 / 评论 ─────────────────────────────────────────────────────────────

export const driveActivitySchema = z
  .object({
    id: z.int(),
    spaceId: z.int(),
    spaceName: z.string().nullable().optional(),
    nodeId: z.int().nullable(),
    nodeName: z.string(),
    nodeType: z.enum(DRIVE_NODE_TYPES),
    action: z.enum(DRIVE_ACTIVITY_ACTIONS),
    actorId: z.int().nullable(),
    actorName: z.string().nullable(),
    shareId: z.int().nullable(),
    detail: z.record(z.string(), z.unknown()).nullable(),
    clientIp: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'DriveActivity' });

export type DriveActivity = z.infer<typeof driveActivitySchema>;

export const driveNodeCommentSchema = z
  .object({
    id: z.int(),
    nodeId: z.int(),
    parentId: z.int().nullable(),
    content: z.string(),
    mentionUserIds: z.array(z.int()).optional(),
    authorId: z.int().nullable(),
    authorName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'DriveNodeComment' });

export type DriveNodeComment = z.infer<typeof driveNodeCommentSchema>;

export const drivePresenceUserSchema = z
  .object({
    userId: z.int(),
    name: z.string(),
    avatar: z.string().nullable(),
    lastSeenAt: z.string(),
  })
  .meta({ id: 'DrivePresenceUser' });

export type DrivePresenceUser = z.infer<typeof drivePresenceUserSchema>;

// ─── 入参 ────────────────────────────────────────────────────────────────────

const optionalSpaceId = z.coerce.number().int().positive().optional();

export const driveNodeListQuery = paginationQuery.extend({
  spaceId: optionalSpaceId.meta({ description: '空间 ID；与 parentId 二选一（parentId 缺省 = 空间根级）' }),
  parentId: idQuery('目录节点 ID'),
  keyword: keywordQuery(),
  tagId: idQuery(),
  type: queryEnum(DRIVE_NODE_TYPES),
  sortBy: queryEnum(DRIVE_NODE_SORT_FIELDS),
  order: queryEnum(DRIVE_SORT_ORDERS),
});

/** 个人视图（与我共享 / 收藏 / 最近）分页参数 */
export const driveNodeViewQuery = paginationQuery.extend({
  keyword: keywordQuery(),
  type: queryEnum(DRIVE_NODE_TYPES),
});

export const driveRecycleQuery = driveNodeViewQuery.extend({
  spaceId: optionalSpaceId,
});

export const driveNodeSearchQuery = paginationQuery.extend({
  keyword: z.string().min(1).meta({ description: '检索关键词', example: '需求' }),
  spaceId: optionalSpaceId,
  type: queryEnum(DRIVE_NODE_TYPES),
  extension: z.string().max(32).optional(),
  tagId: idQuery(),
  createdBy: z.coerce.number().int().positive().optional(),
  fullText: queryBool('是否同时检索文本正文'),
  ...dateRangeQuery('更新时间'),
});

export const driveEmptyRecycleQuery = z.object({
  spaceId: optionalSpaceId.meta({ description: '只清空该空间的回收站；缺省为全部' }),
});

export const driveNodeContentQuery = z.object({
  download: queryBool('以附件方式下载'),
  version: z.coerce.number().int().positive().optional().meta({ description: '读取指定历史版本' }),
});

export const driveNodeAccessUrlQuery = z.object({
  purpose: queryEnum(DRIVE_NODE_ACCESS_PURPOSES).default('download'),
});

export const driveNodeVersionParams = idParam.extend({
  version: z.coerce.number().int().positive().meta({ description: '版本号', example: 2 }),
});

export const driveNodeCommentParams = idParam.extend({
  commentId: z.coerce.number().int().positive().meta({ description: '评论 ID', example: 1 }),
});

export const driveUploadIdParam = z.object({
  uploadId: z.string().min(8).meta({ description: '分片上传会话 ID', example: 'c2a8…' }),
});

/** 简单上传（单请求，上限为运行时设置 files.chunkThresholdMb）的表单字段 */
const driveUploadBody = multipart(
  z.object({
    file: fileField(),
    spaceId: z.string(),
    parentId: z.string().optional(),
    conflictPolicy: z.enum(DRIVE_UPLOAD_CONFLICT_POLICIES).optional(),
  }),
);

const driveUploadChunkBody = multipart(
  z.object({
    uploadId: z.string(),
    index: z.string().meta({ description: '分片序号（从 0 计）' }),
    chunk: fileField('分片内容'),
  }),
);

const driveUploadVersionBody = multipart(
  z.object({
    file: fileField(),
    comment: z.string().optional(),
  }),
);

// ─── 契约 ────────────────────────────────────────────────────────────────────

/**
 * 网盘节点：静态路径（列表 / 个人视图 / 回收站 / 批量 / 上传）与单节点 `/{id}/...`
 * 共用一个契约；服务端按静态路径先于动态路径的顺序分两个路由器挂载。
 */
export const driveNodeContract = defineContract(
  '/api/drive/nodes',
  {
    ensureDirectories: op.post('/folders/ensure', {
      command: {
        type: 'drive.drive.nodes.ensure-directories',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'drive:node:upload' },
      body: ensureDriveDirectoriesSchema,
      response: z.array(z.object({ path: z.string(), nodeId: z.int() })),
      summary: '创建或复用上传目录树',
    }),
    list: op.get('/', {
      access: { permission: 'drive:node:list' },
      query: driveNodeListQuery,
      response: driveNodeListResultSchema,
      summary: '目录内容（parentId 缺省 = 空间根级）',
    }),
    search: op.get('/search', {
      access: { permission: 'drive:node:list' },
      query: driveNodeSearchQuery,
      response: paginated(driveSearchItemSchema),
      summary: '搜索（名称，可选正文全文）',
    }),
    sharedWithMe: op.get('/shared-with-me', {
      access: { permission: 'drive:node:list' },
      query: driveNodeViewQuery,
      response: paginated(driveSharedItemSchema),
      summary: '与我共享',
    }),
    starred: op.get('/starred', {
      access: { permission: 'drive:node:list' },
      query: driveNodeViewQuery,
      response: paginated(driveStarredItemSchema),
      summary: '我的收藏',
    }),
    recent: op.get('/recent', {
      access: { permission: 'drive:node:list' },
      query: driveNodeViewQuery,
      response: paginated(driveRecentItemSchema),
      summary: '最近访问',
    }),
    recycle: op.get('/recycle', {
      access: { permission: 'drive:recycle:list' },
      query: driveRecycleQuery,
      response: paginated(driveRecycleItemSchema),
      summary: '回收站',
    }),
    restore: op.post('/recycle/restore', {
      access: { permission: 'drive:recycle:restore' },
      audit: '还原网盘文件',
      body: driveNodeIdsSchema,
      summary: '从回收站还原',
    }),
    purge: op.post('/recycle/purge', {
      access: { permission: 'drive:recycle:purge' },
      audit: '彻底删除网盘文件',
      body: driveNodeIdsSchema,
      summary: '彻底删除',
    }),
    emptyRecycle: op.delete('/recycle', {
      access: { permission: 'drive:recycle:purge' },
      audit: '清空网盘回收站',
      query: driveEmptyRecycleQuery,
      summary: '清空回收站（可按空间）',
    }),
    createFolder: op.post('/folder', {
      command: {
        type: 'drive.drive.nodes.create-folder',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'drive:node:edit' },
      audit: '新建网盘文件夹',
      body: createDriveFolderSchema,
      response: driveNodeSchema,
      summary: '新建文件夹',
    }),
    move: op.post('/move', {
      command: { type: 'drive.drive.nodes.move', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:edit' },
      audit: '移动网盘文件',
      body: moveDriveNodesSchema,
      summary: '移动到目标目录（同空间）',
    }),
    copy: op.post('/copy', {
      access: { permission: 'drive:node:edit' },
      audit: '复制网盘文件',
      body: copyDriveNodesSchema,
      response: driveCopyResultSchema,
      summary: '复制到目标目录（大目录树转任务中心）',
    }),
    removeBatch: op.delete('/batch', {
      access: { permission: 'drive:node:delete' },
      audit: '删除网盘文件',
      body: driveNodeIdsSchema,
      summary: '删除到回收站',
    }),
    batchDownload: op.post('/batch-download', {
      access: { permission: 'drive:node:download' },
      audit: '打包下载网盘文件',
      body: driveNodeIdsSchema,
      response: driveBatchDownloadResultSchema,
      kind: 'file',
      summary: '打包下载（小批量同步 zip，大批量返回任务）',
      description:
        '文件数 / 总大小低于阈值时直接返回 zip 流；超过阈值转任务中心并以 JSON 信封返回 DriveBatchDownloadResult',
      command: { type: 'drive.nodes.batch.download.post', execution: 'sync', idempotency: 'natural' },
    }),
    precheck: op.post('/precheck', {
      command: { type: 'drive.drive.nodes.precheck', execution: 'sync', idempotency: 'natural' },
      access: { permission: 'drive:node:upload' },
      body: driveUploadPrecheckSchema,
      response: driveUploadPrecheckResultSchema,
      summary: '上传预检（冲突 / 配额 / 秒传）',
    }),
    upload: op.post('/upload', {
      access: { permission: 'drive:node:upload' },
      audit: { description: '上传网盘文件', recordBody: false },
      body: driveUploadBody,
      response: driveNodeSchema,
      summary: '简单上传（单请求；超过分片阈值 files.chunkThresholdMb 需改用分片）',
      command: { type: 'drive.nodes.upload.post', execution: 'sync', idempotency: 'natural' },
    }),
    uploadInit: op.post('/upload/init', {
      access: { permission: 'drive:node:upload' },
      audit: '初始化网盘分片上传',
      body: driveUploadInitSchema,
      response: uploadSessionInitSchema,
      summary: '初始化分片上传',
      command: { type: 'drive.nodes.upload.init.post', execution: 'sync', idempotency: 'natural' },
    }),
    uploadChunk: op.post('/upload/chunk', {
      access: { permission: 'drive:node:upload' },
      body: driveUploadChunkBody,
      response: uploadChunkResultSchema,
      summary: '上传单个分片',
      command: { type: 'drive.nodes.upload.chunk.post', execution: 'sync', idempotency: 'natural' },
    }),
    uploadComplete: op.post('/upload/complete', {
      access: { permission: 'drive:node:upload' },
      audit: '完成网盘分片上传',
      body: driveUploadCompleteSchema,
      response: driveNodeSchema,
      summary: '完成分片上传并落地为节点',
      command: { type: 'drive.nodes.upload.complete.post', execution: 'sync', idempotency: 'natural' },
    }),
    uploadStatus: op.get('/upload/{uploadId}/status', {
      access: { permission: 'drive:node:upload' },
      params: driveUploadIdParam,
      response: uploadSessionStatusSchema,
      summary: '分片上传进度',
    }),
    uploadAbort: op.delete('/upload/{uploadId}', {
      access: { permission: 'drive:node:upload' },
      params: driveUploadIdParam,
      summary: '中止分片上传',
      command: { type: 'drive.nodes.upload.uploadId.delete', execution: 'sync', idempotency: 'natural' },
    }),
    detail: op.get('/{id}', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      response: driveNodeDetailSchema,
      summary: '节点详情',
    }),
    rename: op.put('/{id}/rename', {
      command: { type: 'drive.drive.nodes.rename', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:edit' },
      audit: '重命名网盘文件',
      params: idParam,
      body: renameDriveNodeSchema,
      response: driveNodeSchema,
      summary: '重命名',
    }),
    content: op.get('/{id}/content', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      query: driveNodeContentQuery,
      kind: 'file',
      summary: '文件内容（预览需 viewer；?download=1 需 downloader）',
    }),
    thumbnail: op.get('/{id}/thumbnail', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      kind: 'file',
      summary: '缩略图',
    }),
    accessUrl: op.get('/{id}/access-url', {
      access: { permission: 'drive:node:download' },
      params: idParam,
      query: driveNodeAccessUrlQuery,
      response: fileAccessUrlSchema,
      summary: '解析访问直链（presigned / public；proxy 回落到鉴权地址）',
    }),
    versions: op.get('/{id}/versions', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      response: z.array(driveFileVersionSchema),
      summary: '版本列表',
    }),
    uploadVersion: op.post('/{id}/versions', {
      access: { permission: 'drive:node:upload' },
      audit: { description: '上传网盘文件新版本', recordBody: false },
      params: idParam,
      body: driveUploadVersionBody,
      response: driveNodeSchema,
      summary: '上传新版本（单请求；超过分片阈值用分片 init 传 nodeId）',
    }),
    versionContent: op.get('/{id}/versions/{version}/content', {
      access: { permission: 'drive:node:download' },
      params: driveNodeVersionParams,
      kind: 'file',
      summary: '历史版本内容',
    }),
    restoreVersion: op.post('/{id}/versions/{version}/restore', {
      access: { permission: 'drive:node:edit' },
      audit: '回滚网盘文件版本',
      params: driveNodeVersionParams,
      response: driveNodeSchema,
      summary: '回滚到历史版本（生成新版本）',
    }),
    removeVersion: op.delete('/{id}/versions/{version}', {
      access: { permission: 'drive:node:delete' },
      audit: '删除网盘文件历史版本',
      params: driveNodeVersionParams,
      summary: '删除历史版本',
    }),
    permissions: op.get('/{id}/permissions', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      response: driveNodePermissionsResultSchema,
      summary: '节点授权（直接 + 继承）',
    }),
    savePermissions: op.put('/{id}/permissions', {
      command: {
        type: 'drive.drive.nodes.save-permissions',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'drive:node:grant' },
      audit: '保存网盘节点授权',
      params: idParam,
      body: saveDriveNodePermissionsSchema,
      response: driveNodePermissionsResultSchema,
      summary: '全量保存节点直接授权（需 manager）',
    }),
    setInherit: op.put('/{id}/inherit', {
      command: {
        type: 'drive.drive.nodes.set-inherit',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'drive:node:grant' },
      audit: '变更网盘节点继承',
      params: idParam,
      body: setDriveNodeInheritSchema,
      response: driveNodePermissionsResultSchema,
      summary: '断开 / 恢复继承（需 manager）',
    }),
    activities: op.get('/{id}/activities', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      query: paginationQuery,
      response: paginated(driveActivitySchema),
      summary: '节点动态',
    }),
    comments: op.get('/{id}/comments', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      response: z.array(driveNodeCommentSchema),
      summary: '评论列表',
    }),
    createComment: op.post('/{id}/comments', {
      command: {
        type: 'drive.drive.nodes.create-comment',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'drive:node:list' },
      params: idParam,
      body: createDriveNodeCommentSchema,
      response: driveNodeCommentSchema,
      summary: '发表评论',
    }),
    removeComment: op.delete('/{id}/comments/{commentId}', {
      command: {
        type: 'drive.drive.nodes.remove-comment',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'drive:node:list' },
      params: driveNodeCommentParams,
      summary: '删除评论（作者或 manager）',
    }),
    star: op.post('/{id}/star', {
      command: { type: 'drive.drive.nodes.star', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:list' },
      params: idParam,
      summary: '收藏',
    }),
    unstar: op.delete('/{id}/star', {
      command: { type: 'drive.drive.nodes.unstar', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:list' },
      params: idParam,
      summary: '取消收藏',
    }),
    setTags: op.put('/{id}/tags', {
      command: { type: 'drive.drive.nodes.set-tags', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'drive:node:edit' },
      params: idParam,
      body: setDriveNodeTagsSchema,
      response: driveNodeSchema,
      summary: '设置节点标签',
    }),
    lock: op.post('/{id}/lock', {
      access: { permission: 'drive:node:edit' },
      audit: '锁定网盘文件',
      params: idParam,
      body: lockDriveNodeSchema,
      response: driveNodeSchema,
      summary: '签出锁定',
      command: { type: 'drive.nodes.id.lock.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    unlock: op.delete('/{id}/lock', {
      access: { permission: 'drive:node:edit' },
      audit: '解锁网盘文件',
      params: idParam,
      response: driveNodeSchema,
      summary: '解除锁定',
      command: { type: 'drive.nodes.id.lock.delete', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    shareLinks: op.get('/{id}/share-links', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      response: z.array(driveShareLinkSchema),
      summary: '节点外链（manager 见全部，其他人见自己创建的）',
    }),
    createShareLink: op.post('/{id}/share-links', {
      access: { permission: 'drive:link:create' },
      audit: { description: '创建网盘外链', recordBody: false },
      params: idParam,
      body: createDriveShareLinkSchema,
      response: driveShareLinkSchema,
      summary: '创建外链（需 editor + drive:link:create）',
      command: { type: 'drive.nodes.id.share.links.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    presence: op.get('/{id}/presence', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      response: z.array(drivePresenceUserSchema),
      summary: '正在查看该节点的用户（心跳 60 秒内）',
    }),
    heartbeat: op.post('/{id}/presence', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      response: z.array(drivePresenceUserSchema),
      summary: '上报我正在查看该节点，并返回当前在线用户',
      command: { type: 'drive.nodes.id.presence.post', execution: 'sync', idempotency: 'natural' },
    }),
    leavePresence: op.delete('/{id}/presence', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      summary: '离开该节点（立即从在线列表移除）',
      command: { type: 'drive.nodes.id.presence.delete', execution: 'sync', idempotency: 'natural' },
    }),
    sendToChat: op.post('/{id}/send-to-chat', {
      access: { permission: 'drive:node:list' },
      params: idParam,
      body: sendDriveNodeToChatSchema,
      response: z.object({ sent: z.int() }),
      summary: '以卡片消息把文件 / 文件夹链接发送到聊天会话（需 viewer；收件人仍按网盘 ACL 访问）',
      command: { type: 'drive.nodes.id.send.to.chat.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { auditModule: '企业网盘', tags: ['企业网盘-文件'] },
);
