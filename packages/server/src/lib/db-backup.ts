import { promises as fs } from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { adminPgClient, db } from '../db';
import { dbBackups, managedFiles, fileStorageConfigs } from '../db/schema';
import { config } from '../config';
import { uploadFileByConfig, extractBucketName, resolveObjectAcl } from './file-storage';
import logger from './logger';
import { formatFileTimestamp } from './datetime';
import { buildPgDumpLaunch, parseDatabaseUrl, runPgDumpToGzip } from './pg-client';

const BACKUP_DIR = path.resolve(process.cwd(), 'storage/backups');

async function ensureBackupDir() {
  await fs.mkdir(BACKUP_DIR, { recursive: true });
}

async function getDefaultStorageConfig() {
  const [cfg] = await db.select().from(fileStorageConfigs).where(eq(fileStorageConfigs.isDefault, true)).limit(1);
  return cfg || null;
}

/** 上传备份文件到默认存储并登记 managed_files，返回 fileId（无默认存储时返回 null） */
async function uploadBackupToStorage(
  filePath: string,
  filename: string,
  mimeType: string,
  backupId: number,
): Promise<string | null> {
  const storageCfg = await getDefaultStorageConfig();
  if (!storageCfg) return null;
  const fileBuffer = await fs.readFile(filePath);
  const file = new File([fileBuffer], filename, { type: mimeType });
  const uploaded = await uploadFileByConfig(storageCfg, file);
  const [managedFile] = await db
    .insert(managedFiles)
    .values({
      storageConfigId: storageCfg.id,
      storageName: storageCfg.name,
      provider: storageCfg.provider,
      originalName: filename,
      objectKey: uploaded.objectKey,
      bucketName: extractBucketName(storageCfg),
      size: uploaded.size,
      mimeType: uploaded.mimeType,
      extension: uploaded.extension,
      objectAcl: resolveObjectAcl(storageCfg),
      // 备份产物是整库数据，必须显式声明 restricted：列默认值 public 会让它在「无需登录」的
      // /files/{id}/content 上按 id 就能整份下载。restricted 后只能经数据库管理的下载路由读取。
      // gcState 显式 live：文件行还在、记录也在，GC 不得回收（回收只针对 orphan / deleting）。
      visibility: 'restricted',
      gcState: 'live',
      sourceModule: 'db-backup',
      sourceRef: String(backupId),
    })
    .returning();
  return managedFile.id;
}

/** 备份任务统一执行器：置 running → 生成备份文件 → 上传登记 → 置 success/failed 并记录耗时 */
export async function runBackupJob(
  backupId: number,
  label: string,
  produce: () => Promise<{ filename: string; filePath: string; mimeType: string }>,
): Promise<void> {
  const startedAt = new Date();
  const [claimed] = await db
    .update(dbBackups)
    .set({ status: 'running', startedAt })
    .where(and(eq(dbBackups.id, backupId), eq(dbBackups.status, 'pending')))
    .returning({ id: dbBackups.id });
  if (!claimed) return;

  try {
    await ensureBackupDir();
    const { filename, filePath, mimeType } = await produce();
    const stat = await fs.stat(filePath);
    const fileId = await uploadBackupToStorage(filePath, filename, mimeType, backupId);

    const completedAt = new Date();
    const [completed] = await db
      .update(dbBackups)
      .set({
        status: 'success',
        fileId,
        fileSize: stat.size,
        completedAt,
        durationMs: completedAt.getTime() - startedAt.getTime(),
      })
      .where(and(eq(dbBackups.id, backupId), eq(dbBackups.status, 'running'), eq(dbBackups.startedAt, startedAt)))
      .returning({ id: dbBackups.id });

    // 人工结案 / 删除已撤销记录的产物所有权，迟到上传的文件交回现有 GC。
    if (!completed) {
      if (fileId)
        await db
          .update(managedFiles)
          .set({ gcState: 'orphan', orphanedAt: completedAt })
          .where(eq(managedFiles.id, fileId));
      logger.warn(`${label}结果未接纳：备份记录已结束或删除`);
      return;
    }

    logger.info(`${label}完成: ${filename} (${stat.size} bytes)`);
  } catch (err: unknown) {
    const completedAt = new Date();
    await db
      .update(dbBackups)
      .set({
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : String(err),
        completedAt,
        durationMs: completedAt.getTime() - startedAt.getTime(),
      })
      .where(and(eq(dbBackups.id, backupId), eq(dbBackups.status, 'running'), eq(dbBackups.startedAt, startedAt)));
    logger.error(`${label}失败`, err);
    throw err;
  }
}

export async function createPgDumpBackup(backupId: number): Promise<void> {
  await runBackupJob(backupId, 'pg_dump 备份', async () => {
    const timestamp = formatFileTimestamp();
    const filename = `pgdump-${timestamp}.sql.gz`;
    const filePath = path.join(BACKUP_DIR, filename);

    // 不经 shell：按 pg_dump 退出码判定成败，凭据经环境变量注入，gzip 由 Node 完成
    const launch = buildPgDumpLaunch(
      config.pgDumpPath ?? 'pg_dump',
      parseDatabaseUrl(config.adminDatabaseUrl ?? config.databaseUrl),
    );
    await runPgDumpToGzip(launch, filePath);
    return { filename, filePath, mimeType: 'application/gzip' };
  });
}

export async function createDrizzleExportBackup(backupId: number, tables?: string): Promise<void> {
  await runBackupJob(backupId, 'Drizzle 逻辑导出', async () => {
    const timestamp = formatFileTimestamp();
    const filename = `drizzle-export-${timestamp}.json`;
    const filePath = path.join(BACKUP_DIR, filename);

    const tableList = tables ? tables.split(',').map((t) => t.trim()) : null;

    const allTables = (await adminPgClient.unsafe(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    )) as Array<{ table_name: string }>;

    const exportData: Record<string, unknown[]> = {};
    for (const row of allTables) {
      const tableName = row.table_name;
      if (tableList && !tableList.includes(tableName)) continue;
      if (tableName === 'drizzle_migrations' || tableName === '__drizzle_migrations') continue;
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tableName)) continue;
      const data = await adminPgClient.unsafe(`SELECT * FROM "${tableName}"`);
      exportData[tableName] = [...(data as Array<Record<string, unknown>>)];
    }

    const content = JSON.stringify(exportData, null, 2);
    await fs.writeFile(filePath, content, 'utf-8');
    return { filename, filePath, mimeType: 'application/json' };
  });
}
