import { FILE_OBJECT_ACL_SUPPORT, fileContract, managedFileSchema, type FileVisibility } from '@zenith/shared/platform';
import { openAsBlob } from 'node:fs';
import { Readable } from 'node:stream';
import type { BodyOf, QueryOutputOf } from '@zenith/shared/core';
import { buildListResult } from '../../lib/list-query';
import { requireRow } from '../../lib/db-assert';
import { managedFiles, fileStorageConfigs } from '../../db/schema';
import type { FileStorageConfigRow } from '../../db/schema';
import {
  buildManagedFileProxyUrl,
  buildPublicFileUrl,
  deleteStoredFile,
  extractBucketName,
  headStoredObject,
  readStoredFile,
  resolveFileAccessUrl,
  resolveObjectAcl,
  resolvePublicAccess,
  sha256OfStorageObject,
  uploadFileByConfig,
} from '../../lib/file-storage';
import { recordFileUploadMetric } from '../../lib/file-upload-metrics';
import { formatDateTime } from '../../lib/datetime';
import { getSettings } from '../../lib/settings';
import type { FilesSettings } from '@zenith/shared/settings';
import { blobUploadTypeSource, validateUploadType, type UploadTypeSource } from './upload-type';
import type { ManagedFileUploadOptions, ManagedFileUploadSource } from './file-upload-types';
export type { ManagedFileUploadOptions, ManagedFileUploadSource } from './file-upload-types';

export function mapManagedFile(row: typeof managedFiles.$inferSelect, config?: FileStorageConfigRow) {
  return pickEntity(managedFileSchema, row, {
    url: buildManagedFileProxyUrl(row.id),
    directUrl: buildPublicFileUrl(row, config),
  });
}

/** 归属模块上传时的附加属性：受控可见性与内容哈希 */
/**
 * 受控文件在无对象级 ACL 的 provider 上只能依赖 Bucket/Container 私有。
 * 未探测或非私有直接拒绝，避免公共 Bucket 下 restricted 文件被匿名读取。
 */
export function assertRestrictedStorageSafe(config: FileStorageConfigRow) {
  if (config.provider === 'local' || config.provider === 'sftp') return;
  if (FILE_OBJECT_ACL_SUPPORT[config.provider]) return;
  if (config.bucketAcl !== 'private') {
    throw new HTTPException(400, {
      message: `${config.provider} 不支持对象级 ACL，受控文件要求 Bucket/Container 为私有；请先在文件配置中探测并设为私有`,
    });
  }
}

// ─── 业务逻辑 ─────────────────────────────────────────────────────────────────
import { and, desc, asc, eq, inArray, isNull, like, or, gte, ne, sql, type SQL } from 'drizzle-orm';
import { buildWhere, dateRangeConditions, withPagination, keywordCondition, nullableEq } from '../../lib/where-helpers';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import { streamToExcel, formatDateTimeForExcel } from '../../lib/excel-export';
import { exactTenantCondition, tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../lib/context';
import { runAsUser } from '../../lib/audit-context';
import { attachmentDisposition } from '../../lib/content-disposition';
import { buildZipStream, toNodeReadable, type ZipEntrySource } from '../../lib/zip';
import { resolveUserNames } from '../../lib/user-nicknames';
import { pickEntity } from '../../lib/entity-map';
import { localDayStart, localFormat, localTrunc } from '../../lib/datetime-sql';

/** 全量存储配置 id→row 映射（配置表行数极少），供列表映射直链使用 */
export async function getStorageConfigMap(): Promise<Map<number, FileStorageConfigRow>> {
  const rows = await db.select().from(fileStorageConfigs);
  return new Map(rows.map((r) => [r.id, r]));
}

export async function getStoredFileForRead(id: string) {
  const [file] = await db.select().from(managedFiles).where(eq(managedFiles.id, id)).limit(1);
  // 受控文件只能经归属模块的鉴权接口读取；通用接口按「不存在」处理，不泄露其存在性
  const readableFile = requireRow(file, '文件不存在');
  if (readableFile.visibility === 'restricted') throw new HTTPException(404, { message: '文件不存在' });
  return withStorageConfig(readableFile);
}

/** 归属模块（网盘等）读取受控文件：跳过可见性检查，调用方自行完成鉴权 */
export async function getRestrictedFileForRead(id: string) {
  const [file] = await db
    .select()
    .from(managedFiles)
    .where(and(eq(managedFiles.id, id), ne(managedFiles.gcState, 'deleting')))
    .limit(1);
  return withStorageConfig(requireRow(file, '文件不存在'));
}

async function withStorageConfig(file: typeof managedFiles.$inferSelect) {
  const [storageConfig] = await db
    .select()
    .from(fileStorageConfigs)
    .where(eq(fileStorageConfigs.id, file.storageConfigId))
    .limit(1);
  requireRow(storageConfig, '文件存储配置不存在');
  return { file, storageConfig };
}

/** 按存储配置策略解析文件访问直链（presigned 每次签发新鲜 URL，调用方不得长期缓存） */
export async function getFileAccessUrl(id: string, purpose?: 'preview' | 'download') {
  const { file, storageConfig } = await getStoredFileForRead(id);
  return resolveAccessUrl(file, storageConfig, purpose);
}

async function resolveAccessUrl(
  file: typeof managedFiles.$inferSelect,
  storageConfig: typeof fileStorageConfigs.$inferSelect,
  purpose?: 'preview' | 'download',
) {
  const contentDisposition = purpose === 'download' ? attachmentDisposition(file.originalName) : undefined;
  const result = await resolveFileAccessUrl(file, storageConfig, { contentDisposition });
  return {
    url: result.url,
    strategy: result.strategy,
    expiresAt: result.expiresAt ? formatDateTime(result.expiresAt) : null,
  };
}

export async function readFileContent(id: string) {
  const { file, storageConfig } = await getStoredFileForRead(id);
  return readStoredFile(file, storageConfig);
}

export async function readGeneratedManagedFile(id: string, tenantId: number | null) {
  const tenantWhere = exactTenantCondition(managedFiles.tenantId, tenantId);
  const [file] = await db
    .select()
    .from(managedFiles)
    .where(and(eq(managedFiles.id, id), tenantWhere))
    .limit(1);
  requireRow(file, '生成文件不存在');
  const [storageConfig] = await db
    .select()
    .from(fileStorageConfigs)
    .where(eq(fileStorageConfigs.id, file.storageConfigId))
    .limit(1);
  requireRow(storageConfig, '文件存储配置不存在');
  return readStoredFile(file, storageConfig);
}

export async function listManagedFiles(
  query: QueryOutputOf<typeof fileContract.list> & { visibility?: FileVisibility },
) {
  const user = currentUser();
  const { page, pageSize } = query;
  const sortColumn =
    query.sortBy === 'size'
      ? managedFiles.size
      : query.sortBy === 'name'
        ? managedFiles.originalName
        : managedFiles.createdAt;
  const sortDirection = query.sortOrder === 'asc' ? asc : desc;
  const fileTypeCondition: SQL | undefined =
    query.fileType === 'image'
      ? like(managedFiles.mimeType, 'image/%')
      : query.fileType === 'video'
        ? like(managedFiles.mimeType, 'video/%')
        : query.fileType === 'audio'
          ? like(managedFiles.mimeType, 'audio/%')
          : query.fileType === 'document'
            ? or(
                like(managedFiles.mimeType, 'text/%'),
                like(managedFiles.mimeType, 'application/pdf%'),
                like(managedFiles.mimeType, '%msword%'),
                like(managedFiles.mimeType, '%wordprocessingml%'),
                like(managedFiles.mimeType, '%spreadsheetml%'),
                like(managedFiles.mimeType, '%presentationml%'),
                like(managedFiles.mimeType, '%powerpoint%'),
                like(managedFiles.mimeType, '%excel%'),
              )
            : undefined;
  const finalWhere = buildWhere(
    keywordCondition(query.keyword, [managedFiles.originalName, managedFiles.objectKey, managedFiles.storageName]),
    eq(managedFiles.visibility, query.visibility ?? 'public'),
    query.provider ? eq(managedFiles.provider, query.provider) : undefined,
    fileTypeCondition,
    ...dateRangeConditions(managedFiles.createdAt, query.startTime, query.endTime),
    tenantCondition(managedFiles, user),
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(managedFiles, finalWhere),
    rows: async () => {
      const [paginated, configMap] = await Promise.all([
        withPagination(
          db
            .select()
            .from(managedFiles)
            .where(finalWhere)
            .orderBy(sortDirection(sortColumn), desc(managedFiles.id))
            .$dynamic(),
          page,
          pageSize,
        ),
        getStorageConfigMap(),
      ]);
      const uploaderMap = await resolveUserNames(paginated.map((f) => f.createdBy));
      return paginated.map((f) => ({
        ...mapManagedFile(f, configMap.get(f.storageConfigId)),
        uploaderName: f.createdBy ? (uploaderMap.get(f.createdBy) ?? null) : null,
      }));
    },
  });
}

/** 校验上传大小是否超过系统设置上限（files.uploadMaxSizeMb，0 表示不限制）；调用方已持有设置时可传入，避免事务内重复读取 */
export async function assertUploadSizeAllowed(size: number, settings?: FilesSettings) {
  const { uploadMaxSizeMb } = settings ?? (await getSettings('files'));
  if (uploadMaxSizeMb > 0 && size > uploadMaxSizeMb * 1024 * 1024) {
    throw new HTTPException(400, { message: `文件大小超过上限（${uploadMaxSizeMb}MB）` });
  }
}

/**
 * 单请求上传的字节上限（files.chunkThresholdMb）：超过即应改走分片上传。
 * 归属模块的简单上传（网盘简单上传 / 新版本）用它校验，前端用同一设置决定走哪条路径，两端不会漂移。
 */
export async function simpleUploadLimitBytes(settings?: FilesSettings) {
  const { chunkThresholdMb } = settings ?? (await getSettings('files'));
  return chunkThresholdMb * 1024 * 1024;
}

/** 基于内容校验真实文件类型；CFB 需按目录读取文件，纯文本等无法识别时使用 fallbackMime。 */
export async function assertUploadTypeAllowed(
  source: UploadTypeSource,
  fallbackMime: string,
  settings?: FilesSettings,
) {
  const { uploadValidateType, uploadAllowedTypes } = settings ?? (await getSettings('files'));
  await validateUploadType(source, fallbackMime, { uploadValidateType, uploadAllowedTypes });
}

function normalizeUploadFile(value: unknown): File {
  const rawFile = Array.isArray(value) ? value[0] : value;
  if (!rawFile || typeof (rawFile as File).arrayBuffer !== 'function' || typeof (rawFile as File).name !== 'string') {
    throw new HTTPException(400, { message: '请选择要上传的文件' });
  }
  return rawFile as File;
}

export async function uploadManagedFileFromBody(fileValue: unknown, options: ManagedFileUploadOptions = {}) {
  return uploadManagedFile(normalizeUploadFile(fileValue), options);
}

/** 对同一租户和存储目标的同名对象逐一核对实际内容。 */
async function findReusableFileByHashInternal(input: BodyOf<typeof fileContract.quickUpload>) {
  const user = currentUser();
  const policy = input.duplicatePolicy ?? (await getSettings('files')).uploadDuplicatePolicy;
  if (policy !== 'skip') return null;
  const [config] = await db
    .select()
    .from(fileStorageConfigs)
    .where(
      and(
        input.storageConfigId === undefined
          ? eq(fileStorageConfigs.isDefault, true)
          : eq(fileStorageConfigs.id, input.storageConfigId),
        eq(fileStorageConfigs.status, 'enabled'),
      ),
    )
    .limit(1);
  if (!config) return null;
  const hash = input.contentHash.toLowerCase();
  const candidates = await db
    .select()
    .from(managedFiles)
    .where(
      buildWhere(
        eq(managedFiles.storageConfigId, config.id),
        eq(managedFiles.provider, config.provider),
        exactTenantCondition(managedFiles.tenantId, getCreateTenantId(user)),
        nullableEq(managedFiles.bucketName, extractBucketName(config)),
        eq(managedFiles.originalName, input.fileName),
        eq(managedFiles.size, input.fileSize),
        or(eq(managedFiles.contentHash, hash), isNull(managedFiles.contentHash)),
        eq(managedFiles.visibility, 'public'),
        eq(managedFiles.gcState, 'live'),
      ),
    )
    .orderBy(desc(managedFiles.createdAt));
  for (const file of candidates) {
    const head = await headStoredObject(config, file.objectKey).catch(() => null);
    if (!head || head.size !== input.fileSize) continue;
    const actualHash = await sha256OfStorageObject(config, file.objectKey).catch(() => null);
    if (actualHash === hash) return mapManagedFile(file, config);
  }
  return null;
}

export async function findReusableFileByHash(input: BodyOf<typeof fileContract.quickUpload>) {
  const file = await findReusableFileByHashInternal(input);
  recordFileUploadMetric(file ? 'quickUploadHits' : 'quickUploadMisses');
  return file;
}

export async function uploadManagedFile(file: File, options: ManagedFileUploadOptions = {}) {
  const user = currentUser();

  // 大小上限 + 基于 magic bytes 的真实类型校验
  await assertUploadSizeAllowed(file.size);
  if (!options.skipTypeCheck) {
    await assertUploadTypeAllowed(blobUploadTypeSource(file), file.type);
  }
  const [maybeDefaultConfig] = await db
    .select()
    .from(fileStorageConfigs)
    .where(and(eq(fileStorageConfigs.isDefault, true), eq(fileStorageConfigs.status, 'enabled')))
    .limit(1);
  const defaultConfig = requireRow(
    maybeDefaultConfig,
    '当前没有可用的默认文件服务，请先在文件配置中启用并设置默认服务',
    400,
  );
  if (options.visibility === 'restricted') assertRestrictedStorageSafe(defaultConfig);
  const uploadConfig =
    options.visibility === 'restricted'
      ? { ...defaultConfig, objectAcl: 'private' as const, accessStrategy: 'proxy' as const }
      : defaultConfig;
  const objectAcl = resolveObjectAcl(uploadConfig);
  const publicAccess = resolvePublicAccess(uploadConfig, objectAcl);
  const uploaded = await uploadFileByConfig(uploadConfig, file);
  const [created] = await db
    .insert(managedFiles)
    .values({
      storageConfigId: defaultConfig.id,
      storageName: defaultConfig.name,
      provider: defaultConfig.provider,
      originalName: file.name,
      objectKey: uploaded.objectKey,
      bucketName: uploaded.bucketName,
      size: uploaded.size,
      mimeType: uploaded.mimeType,
      extension: uploaded.extension,
      objectAcl,
      publicAccess,
      accessStrategy: uploadConfig.accessStrategy,
      visibility: options.visibility ?? 'public',
      gcState: options.visibility === 'restricted' ? 'orphan' : 'live',
      orphanedAt: options.visibility === 'restricted' ? new Date() : null,
      contentHash: options.contentHash ?? null,
      sourceModule: options.sourceModule ?? null,
      sourceRef: options.sourceRef ?? null,
      tenantId: options.tenantId !== undefined ? options.tenantId : getCreateTenantId(user),
    })
    .returning();
  return mapManagedFile(created, uploadConfig);
}

export async function saveGeneratedManagedFile(
  input: (
    | { buffer: Buffer | Uint8Array | ArrayBuffer | Blob; filePath?: never }
    | { filePath: string; buffer?: never }
  ) & {
    filename: string;
    mimeType: string;
    tenantId: number | null;
    createdBy: number;
    visibility?: FileVisibility;
  } & ManagedFileUploadSource,
) {
  const bytes = input.buffer instanceof ArrayBuffer ? new Uint8Array(input.buffer) : input.buffer;
  const blob = input.filePath
    ? await openAsBlob(input.filePath, { type: input.mimeType })
    : new Blob([bytes as BlobPart], { type: input.mimeType });
  const file = new File([blob], input.filename, { type: input.mimeType });
  const [maybeDefaultConfig] = await db
    .select()
    .from(fileStorageConfigs)
    .where(and(eq(fileStorageConfigs.isDefault, true), eq(fileStorageConfigs.status, 'enabled')))
    .limit(1);
  const defaultConfig = requireRow(
    maybeDefaultConfig,
    '当前没有可用的默认文件服务，请先在文件配置中启用并设置默认服务',
    400,
  );
  if (input.visibility === 'restricted') assertRestrictedStorageSafe(defaultConfig);
  const uploadConfig =
    input.visibility === 'restricted'
      ? { ...defaultConfig, objectAcl: 'private' as const, accessStrategy: 'proxy' as const }
      : defaultConfig;
  const objectAcl = resolveObjectAcl(uploadConfig);
  const publicAccess = resolvePublicAccess(uploadConfig, objectAcl);
  const uploaded = await uploadFileByConfig(uploadConfig, file);
  const [created] = await runAsUser(input.createdBy, () =>
    db
      .insert(managedFiles)
      .values({
        storageConfigId: defaultConfig.id,
        storageName: defaultConfig.name,
        provider: defaultConfig.provider,
        originalName: input.filename,
        objectKey: uploaded.objectKey,
        bucketName: uploaded.bucketName,
        size: uploaded.size,
        mimeType: uploaded.mimeType,
        extension: uploaded.extension,
        objectAcl,
        publicAccess,
        accessStrategy: uploadConfig.accessStrategy,
        visibility: input.visibility ?? 'public',
        gcState: input.visibility === 'restricted' ? 'orphan' : 'live',
        orphanedAt: input.visibility === 'restricted' ? new Date() : null,
        sourceModule: input.sourceModule ?? null,
        sourceRef: input.sourceRef ?? null,
        tenantId: input.tenantId,
      })
      .returning(),
  );
  return created;
}

export async function batchDeleteFiles(ids: string[]) {
  if (ids.length === 0) return 0;
  const user = currentUser();
  const tc = tenantCondition(managedFiles, user);
  const idCondition = inArray(managedFiles.id, ids);
  const where = buildWhere(idCondition, tc, eq(managedFiles.visibility, 'public'));
  const files = await claimManagedFileDeletion(where);
  for (const file of files) await removeClaimedManagedFile(file.id, file.tenantId);
  return files.length;
}

/** Claim before external I/O so a concurrent CMS revision cannot retain a deleting binary. */
async function claimManagedFileDeletion(where: SQL | undefined) {
  return db.transaction(async (tx) => {
    const files = await tx.select().from(managedFiles).where(where).orderBy(managedFiles.id).for('update');
    if (files.some((file) => file.refCount > 0))
      throw new HTTPException(409, { message: '文件仍被业务修订引用，不能删除' });
    if (files.length)
      await tx
        .update(managedFiles)
        .set({ gcState: 'deleting' })
        .where(
          inArray(
            managedFiles.id,
            files.map((file) => file.id),
          ),
        );
    return files;
  });
}

async function removeClaimedManagedFile(id: string, tenantId: number | null) {
  // The durable tombstone survives failure; retrying deletion remains safe. The row lock
  // also prevents a new FK reference appearing between storage deletion and row removal.
  await db.transaction(async (tx) => {
    const [file] = await tx
      .select()
      .from(managedFiles)
      .where(
        and(
          eq(managedFiles.id, id),
          exactTenantCondition(managedFiles.tenantId, tenantId),
          eq(managedFiles.gcState, 'deleting'),
          eq(managedFiles.refCount, 0),
        ),
      )
      .for('update')
      .limit(1);
    if (!file) return;
    const [storageConfig] = await tx
      .select()
      .from(fileStorageConfigs)
      .where(eq(fileStorageConfigs.id, file.storageConfigId))
      .limit(1);
    if (storageConfig) await deleteStoredFile(file, storageConfig);
    await tx
      .delete(managedFiles)
      .where(and(eq(managedFiles.id, id), exactTenantCondition(managedFiles.tenantId, tenantId)));
  });
}

export async function deleteManagedFile(id: string) {
  const user = currentUser();
  const tc = tenantCondition(managedFiles, user);
  const where = buildWhere(eq(managedFiles.id, id), tc, eq(managedFiles.visibility, 'public'));
  const [file] = await claimManagedFileDeletion(where);
  requireRow(file, '文件不存在');
  await removeClaimedManagedFile(file.id, file.tenantId);
}

export async function deleteGeneratedManagedFile(id: string, tenantId: number | null): Promise<void> {
  const tenantWhere = exactTenantCondition(managedFiles.tenantId, tenantId);
  const where = and(eq(managedFiles.id, id), tenantWhere);
  const [file] = await claimManagedFileDeletion(where);
  if (!file) return;
  await removeClaimedManagedFile(file.id, file.tenantId);
}

export async function getManagedFile(id: string) {
  const user = currentUser();
  const tc = tenantCondition(managedFiles, user);
  const where = buildWhere(eq(managedFiles.id, id), tc, eq(managedFiles.visibility, 'public'));
  const file = requireRow(
    await db.query.managedFiles.findFirst({
      where,
      with: { createdByUser: { columns: { nickname: true, username: true } } },
    }),
    '文件不存在',
  );
  const [config] = await db
    .select()
    .from(fileStorageConfigs)
    .where(eq(fileStorageConfigs.id, file.storageConfigId))
    .limit(1);
  return {
    ...mapManagedFile(file, config),
    uploaderName: file.createdByUser?.nickname || file.createdByUser?.username || null,
  };
}

export async function getManagedFileBeforeAudit(id: string) {
  const user = currentUser();
  const tc = tenantCondition(managedFiles, user);
  const where = buildWhere(eq(managedFiles.id, id), tc, eq(managedFiles.visibility, 'public'));
  const [file] = await db.select().from(managedFiles).where(where).limit(1);
  if (!file) return null;
  return mapManagedFile(file);
}

export async function getManagedFilesBeforeAudit(ids: string[]) {
  const user = currentUser();
  const tc = tenantCondition(managedFiles, user);
  const idCondition = inArray(managedFiles.id, ids);
  const where = buildWhere(idCondition, tc, eq(managedFiles.visibility, 'public'));
  const rows = await db.select().from(managedFiles).where(where);
  return rows.map((row) => mapManagedFile(row));
}

function deduplicateEntryName(name: string, count: number): string {
  const lastDot = name.lastIndexOf('.');
  if (lastDot === -1) return `${name}_${count}`;
  return `${name.slice(0, lastDot)}_${count}${name.slice(lastDot)}`;
}

export async function batchDownloadFilesAsZip(ids: string[]): Promise<{ stream: ReadableStream; filename: string }> {
  if (ids.length === 0) throw new HTTPException(400, { message: '请选择要下载的文件' });
  const user = currentUser();
  const tc = tenantCondition(managedFiles, user);
  const idCondition = inArray(managedFiles.id, ids);
  const where = buildWhere(idCondition, tc, eq(managedFiles.visibility, 'public'));
  const files = await db.select().from(managedFiles).where(where);
  if (files.length === 0) throw new HTTPException(400, { message: '未找到可下载的文件' });

  const configIds = [...new Set(files.map((f) => f.storageConfigId))];
  const configs = await db.select().from(fileStorageConfigs).where(inArray(fileStorageConfigs.id, configIds));
  const configMap = new Map(configs.map((c) => [c.id, c]));

  // 同名文件按出现顺序去重命名（zip 内同名会互相覆盖）
  const nameCount: Record<string, number> = {};
  const zipEntries: ZipEntrySource[] = files.flatMap((file) => {
    const config = configMap.get(file.storageConfigId);
    if (!config) return [];
    const count = nameCount[file.originalName] ?? 0;
    nameCount[file.originalName] = count + 1;
    return [
      {
        name: count === 0 ? file.originalName : deduplicateEntryName(file.originalName, count),
        open: async () => toNodeReadable((await readStoredFile(file, config)).stream),
      },
    ];
  });

  // 单个文件读取失败时跳过，不中断整体打包（其余条照常产出）
  const zipStream = await buildZipStream(zipEntries, { skipEntryErrors: true });
  const webStream = Readable.toWeb(zipStream) as ReadableStream;
  return { stream: webStream, filename: `files_${Date.now()}.zip` };
}

function normalizePath(value?: string | null): string {
  return (value ?? '').replace(/^\/+|\/+$/g, '');
}

/**
 * 按存储配置浏览某一层目录：直接子文件与直接子目录都由 SQL 就地聚合。
 * 不把该前缀下的**全部**后代行拉进内存再按 `/` 拆一层（根目录即整张配置的全表物化，随文件量线性恶化）；
 * 现在文件行只取「相对键不含 `/`」的直接子文件，目录名由 `split_part` 去重得出，行数与本层规模成正比。
 * 前缀范围扫描由 `(storage_config_id, object_key varchar_pattern_ops)` 索引承接。
 */
export async function browseStorageFiles(query: { storageConfigId: number; path?: string }, executor: DbExecutor = db) {
  const user = currentUser();
  const [storageConfig] = await executor
    .select()
    .from(fileStorageConfigs)
    .where(eq(fileStorageConfigs.id, query.storageConfigId))
    .limit(1);
  const basePath = normalizePath(storageConfig?.basePath);

  // Sanitize browsing path — reject traversal attempts
  const rawPath = normalizePath(query.path);
  if (rawPath.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw new HTTPException(400, { message: '路径不合法' });
  }

  // The full object-key prefix that scopes this browsing level
  const fullPrefix = [basePath, rawPath].filter(Boolean).join('/');
  const prefixWithSlash = fullPrefix ? `${fullPrefix}/` : '';

  const where = buildWhere(
    eq(managedFiles.storageConfigId, query.storageConfigId),
    keywordCondition(prefixWithSlash || undefined, [managedFiles.objectKey], 'like', 'prefix'),
    tenantCondition(managedFiles, user),
  );
  // 相对本层前缀的剩余键；长度在 PG 侧按字符计算，避免 JS UTF-16 长度与 PG 字符数不一致
  const relativeKey = sql`substr(${managedFiles.objectKey}, length(${prefixWithSlash}::text) + 1)`;
  const folderName = sql<string>`split_part(${relativeKey}, '/', 1)`;

  const [levelFileRows, folderRows] = await Promise.all([
    executor
      .select()
      .from(managedFiles)
      .where(and(where, sql`strpos(${relativeKey}, '/') = 0`))
      .orderBy(asc(managedFiles.objectKey)),
    executor
      .selectDistinct({ name: folderName })
      .from(managedFiles)
      .where(and(where, sql`strpos(${relativeKey}, '/') > 0`, sql`${folderName} <> ''`)),
  ]);

  const uploaderMap = await resolveUserNames(
    levelFileRows.map((f) => f.createdBy),
    executor,
  );

  const folders = folderRows
    .map((r) => r.name)
    .sort()
    .map((name) => ({
      name,
      path: rawPath ? `${rawPath}/${name}` : name,
    }));

  return {
    mode: 'registered' as const,
    folders,
    files: levelFileRows.map((f) => {
      const file = mapManagedFile(f, storageConfig);
      return {
        key: f.objectKey,
        name: f.originalName,
        size: f.size,
        lastModified: formatDateTime(f.createdAt),
        etag: null,
        registered: true,
        canDelete: f.origin === 'storage-register',
        file: {
          ...file,
          uploaderName: f.createdBy ? (uploaderMap.get(f.createdBy) ?? null) : null,
        },
      };
    }),
    currentPath: rawPath,
    basePath,
    nextCursor: null,
    hasMore: false,
  };
}

export async function exportManagedFiles(): Promise<{ stream: ReadableStream; filename: string }> {
  const user = currentUser();
  const rows = await db
    .select()
    .from(managedFiles)
    .where(tenantCondition(managedFiles, user))
    .orderBy(desc(managedFiles.createdAt));
  const stream = await streamToExcel(
    [
      { header: 'ID', key: 'id', width: 8 },
      { header: '文件名', key: 'originalName', width: 28 },
      { header: '类型', key: 'mimeType', width: 18 },
      { header: '大小(bytes)', key: 'size', width: 14 },
      { header: '存储方式', key: 'storageProvider', width: 12 },
      { header: '上传时间', key: 'createdAt', width: 22 },
    ],
    rows.map((r) => ({ ...r, createdAt: formatDateTimeForExcel(r.createdAt) })),
    '文件列表',
  );
  return { stream, filename: 'files.xlsx' };
}

export async function getFileStats() {
  const user = currentUser();
  const tc = tenantCondition(managedFiles, user);

  const [summary, allFiles, uploaderRows, monthlyRows] = await Promise.all([
    // 汇总卡片：总数、总大小、图片数、文档数
    db
      .select({
        totalFiles: sql<number>`CAST(COUNT(*) AS int)`,
        totalSize: sql<number>`CAST(COALESCE(SUM(${managedFiles.size}), 0) AS bigint)`,
        imageCount: sql<number>`CAST(COUNT(*) FILTER (WHERE ${managedFiles.mimeType} LIKE 'image/%') AS int)`,
        docCount: sql<number>`CAST(COUNT(*) FILTER (WHERE ${managedFiles.mimeType} LIKE 'text/%' OR ${managedFiles.mimeType} LIKE 'application/pdf%' OR ${managedFiles.mimeType} LIKE '%msword%' OR ${managedFiles.mimeType} LIKE '%wordprocessingml%' OR ${managedFiles.mimeType} LIKE '%spreadsheetml%' OR ${managedFiles.mimeType} LIKE '%presentationml%') AS int)`,
        videoCount: sql<number>`CAST(COUNT(*) FILTER (WHERE ${managedFiles.mimeType} LIKE 'video/%') AS int)`,
        audioCount: sql<number>`CAST(COUNT(*) FILTER (WHERE ${managedFiles.mimeType} LIKE 'audio/%') AS int)`,
        todayCount: sql<number>`CAST(COUNT(*) FILTER (WHERE ${managedFiles.createdAt} >= ${localDayStart(0)}) AS int)`,
        thisMonthCount: sql<number>`CAST(COUNT(*) FILTER (WHERE ${managedFiles.createdAt} >= ${localTrunc('month', sql`now()`)}) AS int)`,
      })
      .from(managedFiles)
      .where(tc),

    // 全量文件（用于按类型/provider/大小分区统计）
    db
      .select({ mimeType: managedFiles.mimeType, provider: managedFiles.provider, size: managedFiles.size })
      .from(managedFiles)
      .where(tc),

    // 上传人 Top 10
    db
      .select({
        userId: managedFiles.createdBy,
        count: sql<number>`CAST(COUNT(*) AS int)`,
        size: sql<number>`CAST(COALESCE(SUM(${managedFiles.size}), 0) AS bigint)`,
      })
      .from(managedFiles)
      .where(tc)
      .groupBy(managedFiles.createdBy)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(10),

    // 近 12 个月每月新增数量
    db
      .select({
        month: localFormat(managedFiles.createdAt, 'YYYY-MM'),
        count: sql<number>`CAST(COUNT(*) AS int)`,
      })
      .from(managedFiles)
      .where(buildWhere(gte(managedFiles.createdAt, sql`NOW() - INTERVAL '12 months'`), tc))
      .groupBy(localFormat(managedFiles.createdAt, 'YYYY-MM'))
      .orderBy(localFormat(managedFiles.createdAt, 'YYYY-MM')),
  ]);

  const typeMap: Record<string, { label: string; count: number; size: number }> = {
    image: { label: '图片', count: 0, size: 0 },
    video: { label: '视频', count: 0, size: 0 },
    audio: { label: '音频', count: 0, size: 0 },
    document: { label: '文档', count: 0, size: 0 },
    other: { label: '其他', count: 0, size: 0 },
  };
  for (const f of allFiles) {
    const m = f.mimeType ?? '';
    const s = f.size ?? 0;
    if (m.startsWith('image/')) {
      typeMap.image.count++;
      typeMap.image.size += s;
    } else if (m.startsWith('video/')) {
      typeMap.video.count++;
      typeMap.video.size += s;
    } else if (m.startsWith('audio/')) {
      typeMap.audio.count++;
      typeMap.audio.size += s;
    } else if (
      m.startsWith('text/') ||
      m.includes('pdf') ||
      m.includes('msword') ||
      m.includes('wordprocessingml') ||
      m.includes('spreadsheetml') ||
      m.includes('presentationml')
    ) {
      typeMap.document.count++;
      typeMap.document.size += s;
    } else {
      typeMap.other.count++;
      typeMap.other.size += s;
    }
  }

  const providerMap: Record<string, { count: number; size: number }> = {};
  for (const f of allFiles) {
    const p = f.provider;
    if (!providerMap[p]) providerMap[p] = { count: 0, size: 0 };
    providerMap[p].count++;
    providerMap[p].size += f.size ?? 0;
  }

  // 文件大小区间分布
  const sizeRanges = [
    { range: '<1MB', min: 0, max: 1024 * 1024 },
    { range: '1-10MB', min: 1024 * 1024, max: 10 * 1024 * 1024 },
    { range: '10-100MB', min: 10 * 1024 * 1024, max: 100 * 1024 * 1024 },
    { range: '>100MB', min: 100 * 1024 * 1024, max: Infinity },
  ];
  const sizeRangeMap: Record<string, number> = {};
  for (const r of sizeRanges) sizeRangeMap[r.range] = 0;
  for (const f of allFiles) {
    const s = f.size ?? 0;
    for (const r of sizeRanges) {
      if (s >= r.min && s < r.max) {
        sizeRangeMap[r.range]++;
        break;
      }
    }
  }

  const userMap = await resolveUserNames(uploaderRows.map((r) => r.userId));

  const s = summary[0] ?? {
    totalFiles: 0,
    totalSize: 0,
    imageCount: 0,
    docCount: 0,
    videoCount: 0,
    audioCount: 0,
    todayCount: 0,
    thisMonthCount: 0,
  };
  return {
    summary: {
      totalFiles: Number(s.totalFiles),
      totalSize: Number(s.totalSize),
      imageCount: Number(s.imageCount),
      docCount: Number(s.docCount),
      videoCount: Number(s.videoCount),
      audioCount: Number(s.audioCount),
      todayCount: Number(s.todayCount),
      thisMonthCount: Number(s.thisMonthCount),
    },
    typeStats: Object.entries(typeMap).map(([type, v]) => ({ type, label: v.label, count: v.count, size: v.size })),
    providerStats: Object.entries(providerMap)
      .map(([provider, v]) => ({ provider, count: v.count, size: v.size }))
      .sort((a, b) => b.count - a.count),
    monthlyStats: monthlyRows.map((r) => ({ month: r.month, count: Number(r.count) })),
    uploaderStats: uploaderRows.map((r) => ({
      username: userMap.get(r.userId ?? 0) ?? '未知',
      count: Number(r.count),
      size: Number(r.size),
    })),
    sizeRangeStats: sizeRanges.map((r) => ({ range: r.range, count: sizeRangeMap[r.range] })),
  };
}
