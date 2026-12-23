import { Readable } from 'node:stream';
import { asc, desc, eq, inArray, like, or, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { QueryOutputOf } from '@zenith/shared/core';
import { fileAuditContract, managedFileAuditSchema, type ManagedFileAudit } from '@zenith/shared/platform';
import { config } from '../../config';
import { db } from '../../db';
import { fileStorageConfigs, managedFileAccessLogs, managedFiles, tenants } from '../../db/schema';
import type { FileStorageConfigRow, ManagedFileRow } from '../../db/schema';
import { currentUser } from '../../lib/context';
import { requireRow } from '../../lib/db-assert';
import { pickEntity } from '../../lib/entity-map';
import { buildManagedFileProxyUrl, buildPublicFileUrl, readStoredFile } from '../../lib/file-storage';
import { buildListResult } from '../../lib/list-query';
import logger from '../../lib/logger';
import { getStorageConfigMap } from './files.service';
import { isPlatformAdmin, tenantCondition } from '../../lib/tenant';
import { resolveUserNames } from '../../lib/user-nicknames';
import { buildWhere, dateRangeConditions, keywordCondition } from '../../lib/where-helpers';
import { buildZipStream, toNodeReadable, type ZipEntrySource } from '../../lib/zip';

type AuditListQuery = QueryOutputOf<typeof fileAuditContract.list>;

export interface FileAuditRequestMeta {
  readonly ip?: string | null;
  readonly userAgent?: string | null;
}

type FileAuditAction = 'detail' | 'preview' | 'download' | 'batch-download';

/**
 * 受控文件审计范围：
 * - 多租户关闭：由 system:file:audit 权限控制全局可见
 * - 平台超管：未选租户视角时全局可见，选定租户时只看该租户
 * - 普通用户：只能看自己租户，未归属具体租户的账号不能审计受控文件
 * - 平台级文件（tenant_id IS NULL）只对平台超管可见
 */
function assertAuditScope() {
  const user = currentUser();
  if (config.multiTenantMode && !isPlatformAdmin(user) && user.tenantId == null) {
    throw new HTTPException(403, { message: '当前账号未归属租户，无法审计受控文件' });
  }
  return user;
}

function mapAuditFile(
  row: ManagedFileRow,
  storageConfig: FileStorageConfigRow | undefined,
  extra: { uploaderName?: string | null; tenantName?: string | null } = {},
): ManagedFileAudit {
  return pickEntity(managedFileAuditSchema, row, {
    url: buildManagedFileProxyUrl(row.id),
    directUrl: buildPublicFileUrl(row, storageConfig),
    uploaderName: extra.uploaderName ?? null,
    tenantName: row.tenantId == null ? null : (extra.tenantName ?? null),
  });
}

async function loadTenantNameMap(tenantIds: Array<number | null>) {
  const ids = [...new Set(tenantIds.filter((id): id is number => id != null))];
  if (ids.length === 0) return new Map<number, string>();
  const rows = await db.select({ id: tenants.id, name: tenants.name }).from(tenants).where(inArray(tenants.id, ids));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export async function logFileAuditAccess(file: ManagedFileRow, action: FileAuditAction, meta?: FileAuditRequestMeta) {
  if (file.visibility !== 'restricted') return;
  const actor = currentUser();
  try {
    await db.insert(managedFileAccessLogs).values({
      fileId: file.id,
      fileTenantId: file.tenantId,
      fileVisibility: file.visibility,
      actorUserId: actor.userId,
      actorTenantId: actor.tenantId,
      action,
      result: 'success',
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent?.slice(0, 512) ?? null,
    });
  } catch (error) {
    // 访问日志失败不能阻断管理员审计查看，但必须留下服务端告警
    logger.warn({ err: error, fileId: file.id, action }, '记录受控文件访问日志失败');
  }
}

export async function listAuditFiles(q: AuditListQuery) {
  const user = assertAuditScope();
  const fileTypeCondition: SQL | undefined =
    q.fileType === 'image'
      ? like(managedFiles.mimeType, 'image/%')
      : q.fileType === 'video'
        ? like(managedFiles.mimeType, 'video/%')
        : q.fileType === 'audio'
          ? like(managedFiles.mimeType, 'audio/%')
          : q.fileType === 'document'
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
  const where = buildWhere(
    keywordCondition(q.keyword, [managedFiles.originalName, managedFiles.objectKey, managedFiles.storageName]),
    q.provider ? eq(managedFiles.provider, q.provider) : undefined,
    fileTypeCondition,
    q.visibility ? eq(managedFiles.visibility, q.visibility) : undefined,
    q.tenantId ? eq(managedFiles.tenantId, q.tenantId) : undefined,
    ...dateRangeConditions(managedFiles.createdAt, q.startTime, q.endTime),
    tenantCondition(managedFiles, user),
  );
  const sortColumn =
    q.sortBy === 'size' ? managedFiles.size : q.sortBy === 'name' ? managedFiles.originalName : managedFiles.createdAt;
  const sortDirection = q.sortOrder === 'asc' ? asc : desc;
  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(managedFiles, where),
    rows: async () => {
      const [rows, configMap] = await Promise.all([
        db
          .select()
          .from(managedFiles)
          .where(where)
          .orderBy(sortDirection(sortColumn), desc(managedFiles.id))
          .limit(q.pageSize)
          .offset((q.page - 1) * q.pageSize),
        getStorageConfigMap(),
      ]);
      const [uploaderMap, tenantMap] = await Promise.all([
        resolveUserNames(rows.map((row) => row.createdBy)),
        loadTenantNameMap(rows.map((row) => row.tenantId)),
      ]);
      return rows.map((row) =>
        mapAuditFile(row, configMap.get(row.storageConfigId), {
          uploaderName: row.createdBy ? (uploaderMap.get(row.createdBy) ?? null) : null,
          tenantName: row.tenantId != null ? (tenantMap.get(row.tenantId) ?? null) : null,
        }),
      );
    },
  });
}

export async function getAuditFileDetail(id: string, meta?: FileAuditRequestMeta): Promise<ManagedFileAudit> {
  const user = assertAuditScope();
  const [row] = await db
    .select()
    .from(managedFiles)
    .where(buildWhere(eq(managedFiles.id, id), tenantCondition(managedFiles, user)))
    .limit(1);
  const file = requireRow(row, '文件不存在');
  const [storageConfig, uploaderMap, tenantMap] = await Promise.all([
    db
      .select()
      .from(fileStorageConfigs)
      .where(eq(fileStorageConfigs.id, file.storageConfigId))
      .then((rows) => rows[0]),
    resolveUserNames([file.createdBy]),
    loadTenantNameMap([file.tenantId]),
  ]);
  await logFileAuditAccess(file, 'detail', meta);
  return mapAuditFile(file, storageConfig, {
    uploaderName: file.createdBy ? (uploaderMap.get(file.createdBy) ?? null) : null,
    tenantName: file.tenantId != null ? (tenantMap.get(file.tenantId) ?? null) : null,
  });
}

export async function getAuditFileForRead(id: string) {
  const user = assertAuditScope();
  const [row] = await db
    .select()
    .from(managedFiles)
    .where(buildWhere(eq(managedFiles.id, id), tenantCondition(managedFiles, user)))
    .limit(1);
  const file = requireRow(row, '文件不存在');
  const [storageConfig] = await db
    .select()
    .from(fileStorageConfigs)
    .where(eq(fileStorageConfigs.id, file.storageConfigId))
    .limit(1);
  return {
    file,
    storageConfig: requireRow(storageConfig, '文件存储配置不存在'),
  };
}

export async function batchDownloadAuditFilesAsZip(
  ids: string[],
  meta?: FileAuditRequestMeta,
): Promise<{ stream: ReadableStream; filename: string }> {
  if (ids.length === 0) throw new HTTPException(400, { message: '请选择要下载的文件' });
  const user = assertAuditScope();
  const files = await db
    .select()
    .from(managedFiles)
    .where(buildWhere(inArray(managedFiles.id, ids), tenantCondition(managedFiles, user)));
  if (files.length !== new Set(ids).size) throw new HTTPException(404, { message: '部分文件不存在或无权访问' });

  const configIds = [...new Set(files.map((file) => file.storageConfigId))];
  const configs = await db.select().from(fileStorageConfigs).where(inArray(fileStorageConfigs.id, configIds));
  const configMap = new Map(configs.map((cfg) => [cfg.id, cfg]));
  const nameCount: Record<string, number> = {};
  const zipEntries: ZipEntrySource[] = files.flatMap((file) => {
    const storageConfig = configMap.get(file.storageConfigId);
    if (!storageConfig) return [];
    const count = nameCount[file.originalName] ?? 0;
    nameCount[file.originalName] = count + 1;
    const name = count === 0 ? file.originalName : deduplicateEntryName(file.originalName, count);
    return [
      {
        name,
        open: async () => toNodeReadable((await readStoredFile(file, storageConfig)).stream),
      },
    ];
  });
  const zipStream = await buildZipStream(zipEntries, { skipEntryErrors: true });
  await Promise.all(files.map((file) => logFileAuditAccess(file, 'batch-download', meta)));
  return { stream: Readable.toWeb(zipStream) as ReadableStream, filename: `files_${Date.now()}.zip` };
}

function deduplicateEntryName(name: string, count: number): string {
  const lastDot = name.lastIndexOf('.');
  if (lastDot === -1) return `${name}_${count}`;
  return `${name.slice(0, lastDot)}_${count}${name.slice(lastDot)}`;
}
