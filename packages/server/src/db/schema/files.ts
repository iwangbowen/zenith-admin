import {
  pgTable,
  varchar,
  pgEnum,
  integer,
  bigint,
  boolean,
  unique,
  text,
  smallint,
  uuid as pgUuid,
  index,
  jsonb,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { uuidV7 as uuidv7 } from '@zenith/shared/core';
import { timestampColumns, idColumn, statusColumn, remarkColumn, timestamptz } from './common';
import { auditColumns, tenantIdColumn } from './core';

export const fileStorageProviderEnum = pgEnum('file_storage_provider', [
  'local',
  'oss',
  's3',
  'cos',
  'obs',
  'kodo',
  'bos',
  'azure',
  'sftp',
]);

/** 对象读写权限（canned ACL）；default = 继承 Bucket（上传时不发送 ACL 参数） */
export const fileObjectAclEnum = pgEnum('file_object_acl', ['default', 'private', 'public-read', 'public-read-write']);

/** 文件下载方式：公开直链的公共性来源在配置中显式声明 */
export const fileAccessStrategyEnum = pgEnum('file_access_strategy', [
  'proxy',
  'presigned',
  'public-object',
  'public-bucket',
  'public-domain',
]);

/** Bucket / Container 级读写权限探测结果 */
export const fileBucketAclEnum = pgEnum('file_bucket_acl', ['private', 'public-read', 'public-read-write']);

/** 文件上传方式：服务端中转 / 浏览器直传 */
export const fileUploadModeEnum = pgEnum('file_upload_mode', ['server-proxy', 'browser-direct']);

/**
 * 托管文件可见性：public=持有文件 ID 即可经 `fileContract.content` 读取（附件、头像等）；
 * restricted=仅归属模块（如企业网盘）经自身鉴权接口读取，通用内容接口一律 404。
 */
export const fileVisibilityEnum = pgEnum('file_visibility', ['public', 'restricted']);
export const fileGcStateEnum = pgEnum('file_gc_state', ['live', 'orphan', 'deleting']);
/** 文件来源：普通上传 / 从存储浏览登记；仅登记来源允许在存储浏览中直接删除 */
export const managedFileOriginEnum = pgEnum('managed_file_origin', ['upload', 'storage-register']);
export const azureCloudEnum = pgEnum('azure_cloud', ['public', 'china', 'us-government']);

// ─── 文件存储配置表 ──────────────────────────────────────────────────────────
export const fileStorageConfigs = pgTable('file_storage_configs', {
  id: idColumn(),
  name: varchar({ length: 64 }).notNull(),
  provider: fileStorageProviderEnum().notNull().default('local'),
  status: statusColumn(),
  isDefault: boolean().notNull().default(false),
  basePath: varchar({ length: 256 }),
  // 上传对象的读写权限，仅 oss/s3/cos/obs/bos 生效
  objectAcl: fileObjectAclEnum().notNull().default('default'),
  /** 文件下载方式；上传链路由 uploadMode 单独控制 */
  accessStrategy: fileAccessStrategyEnum().notNull().default('proxy'),
  /** 文件上传方式 */
  uploadMode: fileUploadModeEnum().notNull().default('server-proxy'),
  /** 最近一次探测的 Bucket / Container 级读写权限 */
  bucketAcl: fileBucketAclEnum(),
  /** 最近一次探测的阻止公共访问状态；null = provider 无此能力或尚未探测 */
  bucketBlockPublicAccess: boolean(),
  /** 最近一次探测的 Bucket Policy 是否允许匿名公共访问 */
  bucketPolicyPublic: boolean(),
  /** provider 返回的 Bucket 综合公共访问状态（目前 OBS 提供该接口） */
  bucketPublicStatus: boolean(),
  /** 账号级阻止公共访问状态（目前 OSS 支持探测） */
  bucketAccountBlockPublicAccess: boolean(),
  bucketAccessCheckedAt: timestamptz(),
  bucketAccessError: text(),
  // 自定义访问域名（CDN/加速域名），public 策略优先使用
  publicBaseUrl: varchar({ length: 512 }),
  // 临时签名有效期（秒）
  presignedExpirySeconds: integer().notNull().default(1800),
  localRootPath: varchar({ length: 512 }),
  ossRegion: varchar({ length: 64 }),
  ossEndpoint: varchar({ length: 128 }),
  ossBucket: varchar({ length: 128 }),
  ossAccessKeyId: varchar({ length: 128 }),
  ossAccessKeySecret: varchar({ length: 256 }),
  // S3 兼容存储（AWS S3 / MinIO / Cloudflare R2 等）
  s3Region: varchar({ length: 64 }),
  s3Endpoint: varchar({ length: 256 }),
  s3Bucket: varchar({ length: 128 }),
  s3AccessKeyId: varchar({ length: 128 }),
  s3SecretAccessKey: varchar({ length: 256 }),
  s3ForcePathStyle: boolean().default(false),
  /** AWS 账号 ID；用于 S3 Control 账号级公共访问探测（可选） */
  s3AccountId: varchar({ length: 32 }),
  // 腾讯云 COS
  cosRegion: varchar({ length: 64 }),
  cosBucket: varchar({ length: 128 }),
  cosSecretId: varchar({ length: 128 }),
  cosSecretKey: varchar({ length: 256 }),
  // 华为云 OBS
  obsEndpoint: varchar({ length: 256 }),
  obsBucket: varchar({ length: 128 }),
  obsAccessKeyId: varchar({ length: 128 }),
  obsSecretAccessKey: varchar({ length: 256 }),
  // 七牛云 Kodo
  kodoAccessKey: varchar({ length: 128 }),
  kodoSecretKey: varchar({ length: 256 }),
  kodoBucket: varchar({ length: 128 }),
  kodoRegion: varchar({ length: 64 }),
  kodoEndpoint: varchar({ length: 256 }),
  // 百度云 BOS
  bosEndpoint: varchar({ length: 256 }),
  bosBucket: varchar({ length: 128 }),
  bosAccessKeyId: varchar({ length: 128 }),
  bosSecretAccessKey: varchar({ length: 256 }),
  // Azure Blob Storage
  azureAccountName: varchar({ length: 128 }),
  azureAccountKey: varchar({ length: 256 }),
  azureContainerName: varchar({ length: 128 }),
  azureEndpoint: varchar({ length: 256 }),
  /** Azure 管理面凭据（可选，仅用于账号级 allowBlobPublicAccess 探测） */
  azureTenantId: varchar({ length: 64 }),
  azureClientId: varchar({ length: 64 }),
  azureClientSecret: varchar({ length: 256 }),
  azureSubscriptionId: varchar({ length: 64 }),
  azureResourceGroup: varchar({ length: 128 }),
  azureCloud: azureCloudEnum().default('public'),
  // SFTP
  sftpHost: varchar({ length: 256 }),
  sftpPort: integer().default(22),
  sftpUsername: varchar({ length: 128 }),
  sftpPassword: varchar({ length: 256 }),
  sftpPrivateKey: text(),
  sftpRootPath: varchar({ length: 512 }),
  sftpBaseUrl: varchar({ length: 512 }),
  remark: remarkColumn(),
  ...auditColumns(),
  ...timestampColumns(),
});

export type FileStorageConfigRow = typeof fileStorageConfigs.$inferSelect;

export type NewFileStorageConfig = typeof fileStorageConfigs.$inferInsert;

// ─── 文件记录表 ──────────────────────────────────────────────────────────────
export const managedFiles = pgTable(
  'managed_files',
  {
    id: pgUuid()
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    storageConfigId: integer()
      .notNull()
      .references(() => fileStorageConfigs.id, { onDelete: 'restrict' }),
    storageName: varchar({ length: 64 }).notNull(),
    provider: fileStorageProviderEnum().notNull(),
    originalName: varchar({ length: 256 }).notNull(),
    objectKey: varchar({ length: 512 }).notNull(),
    bucketName: varchar({ length: 256 }),
    size: bigint({ mode: 'number' }).notNull().default(0),
    mimeType: varchar({ length: 128 }),
    extension: varchar({ length: 32 }),
    // 上传时实际发送的对象 ACL 快照；null = 继承 Bucket（公开性未知）
    objectAcl: fileObjectAclEnum(),
    /** 上传时快照：该对象当时是否可公共读取（由 accessStrategy 与 Bucket 探测结果决定） */
    publicAccess: boolean().notNull().default(false),
    /** 上传时使用的下载方式快照，便于后续排查 */
    accessStrategy: fileAccessStrategyEnum(),
    visibility: fileVisibilityEnum().notNull().default('public'),
    /** 文件来源；存储浏览登记的记录可在该入口删除，普通上传/业务文件仍走各自归属 */
    origin: managedFileOriginEnum().notNull().default('upload'),
    /** 业务来源模块 / 对象标识，供受控文件审计展示与追溯；平台级与普通上传可为空 */
    sourceModule: varchar({ length: 64 }),
    sourceRef: varchar({ length: 128 }),
    /** 内容 SHA-256（hex）；由归属模块按需写入，用于秒传 / 去重，null = 未计算 */
    contentHash: varchar({ length: 64 }),
    /**
     * 归属模块（网盘版本 / 渲染产物等）对该对象的引用计数，事务内随引用增删 ±1。
     * 通用文件中心上传的 public 文件不计数（由文件管理显式删除）。
     */
    refCount: integer().notNull().default(0),
    gcState: fileGcStateEnum().notNull().default('live'),
    /** 引用计数归零的时间；非 null = 待 GC（超过宽限期由 files-gc 任务删除对象与记录，期间可被重新引用复活） */
    orphanedAt: timestamptz(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('managed_files_tenant_idx').on(t.tenantId),
    index('managed_files_content_hash_idx').on(t.tenantId, t.contentHash),
    index('managed_files_orphaned_idx')
      .on(t.orphanedAt)
      .where(sql`${t.orphanedAt} is not null`),
    // 存储配置内按对象键前缀浏览目录（browseStorageFiles 的 LIKE 'prefix/%'）；
    // 库排序规则为 en_US.utf8，普通 btree 无法服务 LIKE 前缀，须用 varchar_pattern_ops
    index('managed_files_storage_object_key_idx').on(t.storageConfigId, t.objectKey.op('varchar_pattern_ops')),
    index('managed_files_audit_scope_idx').on(t.tenantId, t.visibility, t.createdAt),
  ],
);

export type ManagedFileRow = typeof managedFiles.$inferSelect;

export type NewManagedFile = typeof managedFiles.$inferInsert;

/** 受控文件访问日志：只追加，不做外键级联，便于文件被业务清理后仍保留访问留痕 */
export const managedFileAccessLogs = pgTable(
  'managed_file_access_logs',
  {
    id: idColumn(),
    fileId: pgUuid().notNull(),
    fileTenantId: integer(),
    fileVisibility: fileVisibilityEnum().notNull(),
    actorUserId: integer(),
    actorTenantId: integer(),
    action: varchar({ length: 32 }).notNull(),
    result: varchar({ length: 16 }).notNull().default('success'),
    ip: varchar({ length: 64 }),
    userAgent: varchar({ length: 512 }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('managed_file_access_logs_file_idx').on(t.fileId, t.createdAt),
    index('managed_file_access_logs_tenant_idx').on(t.fileTenantId, t.createdAt),
  ],
);

export type ManagedFileAccessLogRow = typeof managedFileAccessLogs.$inferSelect;
export type NewManagedFileAccessLog = typeof managedFileAccessLogs.$inferInsert;

// ─── 分片上传会话表 ──────────────────────────────────────────────────────────
/** completing = 已抢占合并权、正在合并（并发 complete 互斥）；合并可重试失败时回到 uploading */
export const uploadSessionStatusEnum = pgEnum('upload_session_status', [
  'uploading',
  'completing',
  'completed',
  'aborted',
]);

export const uploadSessions = pgTable(
  'upload_sessions',
  {
    id: idColumn(),
    uploadId: varchar({ length: 64 }).notNull().unique('upload_sessions_upload_id_unique'),
    fileName: varchar({ length: 256 }).notNull(),
    fileSize: bigint({ mode: 'number' }).notNull(),
    mimeType: varchar({ length: 128 }),
    chunkSize: integer().notNull(),
    totalChunks: integer().notNull(),
    storageConfigId: integer()
      .notNull()
      .references(() => fileStorageConfigs.id, { onDelete: 'cascade' }),
    provider: fileStorageProviderEnum().notNull(),
    objectKey: varchar({ length: 512 }).notNull(),
    bucketName: varchar({ length: 256 }),
    // 云原生 multipart 的 uploadId；local/sftp 及回退暂存为 null
    multipartUploadId: varchar({ length: 512 }),
    // 初始化时实际发送的对象 ACL 快照，完成上传时拷贝到 managed_files
    objectAcl: fileObjectAclEnum(),
    /** 初始化时快照的公共可读性，完成上传时拷贝到 managed_files */
    publicAccess: boolean().notNull().default(false),
    accessStrategy: fileAccessStrategyEnum(),
    uploadMode: fileUploadModeEnum().notNull().default('server-proxy'),
    /**
     * 业务归属模块。null = 通用文件中心会话；非空 = 业务上传会话，完成时必须经所属模块的
     * `completeBusinessUpload` 校验绑定后落库，通用直传完成接口一律拒绝。
     */
    module: varchar({ length: 64 }),
    /** 上传会话的最终可见性；完成上传时原样写入 managed_files，业务调用点不再单独传 */
    visibility: fileVisibilityEnum().notNull().default('public'),
    /** 客户端声明的内容 SHA-256（hex），完成时与实际内容比对 */
    expectedHash: varchar({ length: 64 }),
    /** 完成后由服务端计算 SHA-256 并写入 contentHash（制品 / 固件等需要可信摘要的模块） */
    computeHash: boolean().notNull().default(false),
    /** 分片合并时跳过 MIME / 魔数白名单校验（任意二进制制品） */
    skipTypeCheck: boolean().notNull().default(false),
    status: uploadSessionStatusEnum().notNull().default('uploading'),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('upload_sessions_tenant_idx').on(t.tenantId),
    index('upload_sessions_created_at_idx').on(t.createdAt),
    index('upload_sessions_status_idx').on(t.status),
    index('upload_sessions_module_status_idx').on(t.module, t.status),
  ],
);

export type UploadSessionRow = typeof uploadSessions.$inferSelect;

export type NewUploadSession = typeof uploadSessions.$inferInsert;

/** 已上传分片记录；index 从 0 计，etag 供云原生 multipart 使用，唯一约束保证并发幂等 */
export const uploadChunks = pgTable(
  'upload_chunks',
  {
    id: idColumn(),
    uploadSessionId: integer()
      .notNull()
      .references(() => uploadSessions.id, { onDelete: 'cascade' }),
    index: integer().notNull(),
    size: integer().notNull(),
    etag: varchar({ length: 256 }),
    createdAt: timestamptz().defaultNow().notNull(),
    tenantId: tenantIdColumn(),
  },
  (t) => [unique('uniq_upload_chunk').on(t.uploadSessionId, t.index)],
);

export type UploadChunkRow = typeof uploadChunks.$inferSelect;

export type NewUploadChunk = typeof uploadChunks.$inferInsert;

/**
 * 分片上传会话与归属模块业务上下文的通用绑定（App 发布制品、IoT 固件等）：
 * init 时记录 module + payload，complete 时按 payload 落业务行。跟随会话级联删除，不会留下孤儿绑定。
 * 企业网盘因需要 FK 级联到空间 / 节点，仍使用自己的 drive_upload_bindings。
 */
export const uploadSessionBindings = pgTable(
  'upload_session_bindings',
  {
    id: idColumn(),
    uploadId: varchar({ length: 64 })
      .notNull()
      .references(() => uploadSessions.uploadId, { onDelete: 'cascade' })
      .unique('upload_session_bindings_upload_id_unique'),
    /** 归属模块标识，如 app-release-artifact / iot-firmware；complete 时校验与调用方一致 */
    module: varchar({ length: 64 }).notNull(),
    /** 模块自定义上下文（目标 id、枚举等小对象），由模块的 Zod schema 在读取时校验 */
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('upload_session_bindings_module_idx').on(t.module)],
);

export type UploadSessionBindingRow = typeof uploadSessionBindings.$inferSelect;

// ─── 业务文件关联表（通用，多态关联）─────────────────────────────────────────
export const businessTypeEnum = pgEnum('business_type', ['announcement', 'wiki_doc']);

export const businessFiles = pgTable(
  'business_files',
  {
    id: idColumn(),
    businessType: businessTypeEnum().notNull(),
    businessId: integer().notNull(),
    fileId: pgUuid()
      .notNull()
      .references(() => managedFiles.id, { onDelete: 'cascade' }),
    name: varchar({ length: 256 }),
    category: varchar({ length: 64 }),
    sortOrder: smallint().default(0),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('business_files_tenant_idx').on(t.tenantId),
    unique('uniq_business_file').on(t.businessType, t.businessId, t.fileId),
  ],
);

export type BusinessFileRow = typeof businessFiles.$inferSelect;

export type NewBusinessFile = typeof businessFiles.$inferInsert;
