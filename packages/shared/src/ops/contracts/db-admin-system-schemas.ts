import * as z from 'zod';
import { auditFieldsSchema } from '../../core/api-schemas';
import {
  DB_ADMIN_COLUMN_DIFF_ISSUES,
  DB_ADMIN_TABLE_DRIFT_STATUSES,
  DB_BACKUP_STATUSES,
  DB_BACKUP_TYPES,
} from '../constants';

// ─── 数据库运维实体：ER 图 / 巡检指标 / 备份 ────────────────────────────────

export const dbAdminErDiagramFkSchema = z
  .object({
    schema: z.string(),
    table: z.string(),
    columns: z.array(z.string()),
    referencedSchema: z.string(),
    referencedTable: z.string(),
    referencedColumns: z.array(z.string()),
  })
  .meta({ id: 'DbAdminErDiagramFk' });

export type DbAdminErDiagramFk = z.infer<typeof dbAdminErDiagramFkSchema>;

export const dbAdminErColumnSchema = z
  .object({
    name: z.string(),
    dataType: z.string(),
    isPrimaryKey: z.boolean(),
  })
  .meta({ id: 'DbAdminErColumn' });

export type DbAdminErColumn = z.infer<typeof dbAdminErColumnSchema>;

export const dbAdminErTableSchema = z
  .object({
    schema: z.string(),
    name: z.string(),
    columns: z.array(dbAdminErColumnSchema),
  })
  .meta({ id: 'DbAdminErTable' });

export type DbAdminErTable = z.infer<typeof dbAdminErTableSchema>;

export const dbAdminErSchemaSchema = z
  .object({
    tables: z.array(dbAdminErTableSchema),
    foreignKeys: z.array(dbAdminErDiagramFkSchema),
  })
  .meta({ id: 'DbAdminErSchema' });

export type DbAdminErSchema = z.infer<typeof dbAdminErSchemaSchema>;

// ─── 实体：运维监控 / 对象浏览 / Schema 漂移 ──────────────────────────────────

export const dbAdminActivityConnectionSchema = z
  .object({
    pid: z.int(),
    username: z.string().nullable(),
    applicationName: z.string().nullable(),
    clientAddr: z.string().nullable(),
    database: z.string().nullable(),
    state: z.string().nullable(),
    waitEventType: z.string().nullable(),
    waitEvent: z.string().nullable(),
    backendType: z.string().nullable(),
    query: z.string().nullable(),
    querySeconds: z.number().nullable(),
    xactSeconds: z.number().nullable(),
    backendSeconds: z.number().nullable(),
    queryStart: z.string().nullable(),
    backendStart: z.string().nullable(),
    blockedBy: z.array(z.int()),
    isCurrent: z.boolean().meta({ description: '是否为当前请求自身的连接' }),
  })
  .meta({ id: 'DbAdminActivityConnection' });

export type DbAdminActivityConnection = z.infer<typeof dbAdminActivityConnectionSchema>;

export const dbAdminTableMaintenanceSchema = z
  .object({
    schema: z.string(),
    name: z.string(),
    liveTuples: z.number(),
    deadTuples: z.number(),
    deadRatio: z.number(),
    sizeBytes: z.number(),
    sizeText: z.string(),
    lastVacuum: z.string().nullable(),
    lastAutovacuum: z.string().nullable(),
    lastAnalyze: z.string().nullable(),
    lastAutoanalyze: z.string().nullable(),
    vacuumCount: z.number(),
    autovacuumCount: z.number(),
    analyzeCount: z.number(),
    autoanalyzeCount: z.number(),
  })
  .meta({ id: 'DbAdminTableMaintenance' });

export type DbAdminTableMaintenance = z.infer<typeof dbAdminTableMaintenanceSchema>;

export const dbAdminIndexInfoSchema = z
  .object({
    schema: z.string(),
    table: z.string(),
    index: z.string(),
    scans: z.number(),
    sizeBytes: z.number(),
    sizeText: z.string(),
    isUnique: z.boolean(),
    isPrimary: z.boolean(),
    columns: z.array(z.string()),
    definition: z.string(),
    partitions: z.number().meta({ description: '归并进本行的叶子分区索引数；普通索引为 1' }),
  })
  .meta({ id: 'DbAdminIndexInfo' });

export type DbAdminIndexInfo = z.infer<typeof dbAdminIndexInfoSchema>;

export const dbAdminIndexHealthSchema = z
  .object({
    unused: z.array(dbAdminIndexInfoSchema),
    duplicate: z.array(
      z.object({
        schema: z.string(),
        table: z.string(),
        columns: z.array(z.string()),
        shape: z.string().meta({ description: '判重依据：去掉 UNIQUE / 索引名 / 表名后的定义正文' }),
        indexes: z.array(dbAdminIndexInfoSchema),
      }),
    ),
    totalIndexes: z.number(),
    totalIndexBytes: z.number(),
  })
  .meta({ id: 'DbAdminIndexHealth' });

export type DbAdminIndexHealth = z.infer<typeof dbAdminIndexHealthSchema>;

export const dbAdminObjectsSchema = z
  .object({
    sequences: z.array(
      z.object({
        schema: z.string(),
        name: z.string(),
        dataType: z.string(),
        startValue: z.string(),
        incrementBy: z.string(),
        lastValue: z.string().nullable(),
      }),
    ),
    functions: z.array(
      z.object({
        schema: z.string(),
        name: z.string(),
        kind: z.string(),
        language: z.string(),
        args: z.string(),
        result: z.string(),
        definition: z.string().nullable(),
      }),
    ),
    triggers: z.array(
      z.object({
        schema: z.string(),
        table: z.string(),
        name: z.string(),
        enabled: z.boolean(),
        definition: z.string(),
      }),
    ),
    enums: z.array(
      z.object({
        schema: z.string(),
        name: z.string(),
        values: z.array(z.string()),
      }),
    ),
    extensions: z.array(
      z.object({
        name: z.string(),
        version: z.string(),
        schema: z.string(),
        comment: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'DbAdminObjects' });

export type DbAdminObjects = z.infer<typeof dbAdminObjectsSchema>;

export const dbAdminColumnDiffSchema = z
  .object({
    column: z.string(),
    issue: z.enum(DB_ADMIN_COLUMN_DIFF_ISSUES),
    expected: z.string().nullable(),
    actual: z.string().nullable(),
  })
  .meta({ id: 'DbAdminColumnDiff' });

export type DbAdminColumnDiff = z.infer<typeof dbAdminColumnDiffSchema>;

export const dbAdminTableDriftSchema = z
  .object({
    schema: z.string(),
    table: z.string(),
    status: z.enum(DB_ADMIN_TABLE_DRIFT_STATUSES),
    columns: z.array(dbAdminColumnDiffSchema),
  })
  .meta({ id: 'DbAdminTableDrift' });

export type DbAdminTableDrift = z.infer<typeof dbAdminTableDriftSchema>;

export const dbAdminSchemaDriftSchema = z
  .object({
    inSync: z.boolean(),
    expectedTables: z.number(),
    actualTables: z.number(),
    drifts: z.array(dbAdminTableDriftSchema),
  })
  .meta({ id: 'DbAdminSchemaDrift' });

export type DbAdminSchemaDrift = z.infer<typeof dbAdminSchemaDriftSchema>;

export const dbAdminOpResultSchema = z.object({ ok: z.boolean() }).meta({ id: 'DbAdminOpResult' });

export type DbAdminOpResult = z.infer<typeof dbAdminOpResultSchema>;

export const dbAdminTerminalAvailabilitySchema = z
  .object({
    available: z.boolean(),
    version: z.string().nullable(),
    reason: z.string().nullable(),
  })
  .meta({ id: 'DbAdminTerminalAvailability' });

export type DbAdminTerminalAvailability = z.infer<typeof dbAdminTerminalAvailabilitySchema>;

// ─── 实体：数据库备份 ────────────────────────────────────────────────────────

export const dbBackupSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    type: z.enum(DB_BACKUP_TYPES),
    fileId: z.uuid().nullable().meta({ description: '备份产物的托管文件 ID；未完成或已清理为 null' }),
    fileSize: z.int().nullable(),
    status: z.enum(DB_BACKUP_STATUSES),
    tables: z.string().nullable().meta({ description: '备份包含的表清单（逗号分隔），全库备份为 null' }),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    durationMs: z.int().nullable(),
    errorMessage: z.string().nullable(),
    ...auditFieldsSchema,
    createdByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'DbBackup' });

export type DbBackup = z.infer<typeof dbBackupSchema>;

/** 创建备份的即时回执；任务在后台执行，进度经列表轮询 */
export const dbBackupCreatedSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    status: z.literal('pending'),
  })
  .meta({ id: 'DbBackupCreated' });

export type DbBackupCreated = z.infer<typeof dbBackupCreatedSchema>;
