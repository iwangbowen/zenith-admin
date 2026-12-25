import * as z from 'zod';
import { auditFieldsSchema, idParam, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  DB_ADMIN_COLUMN_DIFF_ISSUES,
  DB_ADMIN_ORDER_DIRECTIONS,
  DB_ADMIN_SQL_EXPORT_MODES,
  DB_ADMIN_TABLE_DRIFT_STATUSES,
  DB_ADMIN_TABLE_KINDS,
  DB_BACKUP_STATUSES,
  DB_BACKUP_TYPES,
} from '../constants';
import {
  createDbBackupSchema,
  createDbQueryFavoriteSchema,
  dbAdminBatchMutateSchema,
  dbAdminCancelQuerySchema,
  dbAdminDeleteRowSchema,
  dbAdminExplainBodySchema,
  dbAdminExportQueryBodySchema,
  dbAdminImportRowsSchema,
  dbAdminInsertRowSchema,
  dbAdminMaintenanceActionSchema,
  dbAdminQueryBodySchema,
  dbAdminUpdateRowSchema,
  updateDbQueryFavoriteSchema,
} from '../validation';
import {
  dbAdminImportPreviewResultSchema,
  dbAdminImportPreviewSchema,
  dbAdminImportTaskResultSchema,
  dbAdminImportTaskSchema,
} from '../db-admin-import';
import { DB_ADMIN_CSV_MODES } from '../db-admin-csv';

// ─── 实体：表 / 结构 ─────────────────────────────────────────────────────────

/** 任意列组成的数据行（列名 → 值，值类型由表结构决定） */
export const dbAdminRowSchema = z.record(z.string(), z.unknown()).meta({ description: '数据行：列名 → 值' });

export type DbAdminRow = z.infer<typeof dbAdminRowSchema>;

export const dbAdminTableItemSchema = z
  .object({
    schema: z.string(),
    name: z.string(),
    kind: z.enum(DB_ADMIN_TABLE_KINDS),
    rowEstimate: z.number(),
    sizeBytes: z.number(),
    sizeText: z.string(),
    comment: z.string().nullable(),
  })
  .meta({ id: 'DbAdminTableItem' });

export type DbAdminTableItem = z.infer<typeof dbAdminTableItemSchema>;

export const dbAdminOverviewTopTableSchema = z
  .object({
    schema: z.string(),
    name: z.string(),
    sizeBytes: z.number(),
    sizeText: z.string(),
    rowEstimate: z.number(),
  })
  .meta({ id: 'DbAdminOverviewTopTable' });

export type DbAdminOverviewTopTable = z.infer<typeof dbAdminOverviewTopTableSchema>;

export const dbAdminOverviewSchema = z
  .object({
    version: z.string(),
    databaseName: z.string(),
    databaseSize: z.number(),
    databaseSizeText: z.string(),
    schemaCount: z.number(),
    tableCount: z.number(),
    viewCount: z.number(),
    indexCount: z.number(),
    totalRowEstimate: z.number(),
    activeConnections: z.number(),
    maxConnections: z.number(),
    startedAt: z.string().nullable(),
    uptimeSeconds: z.number(),
    topTables: z.array(dbAdminOverviewTopTableSchema),
  })
  .meta({ id: 'DbAdminOverview' });

export type DbAdminOverview = z.infer<typeof dbAdminOverviewSchema>;

export const dbAdminColumnSchema = z
  .object({
    name: z.string(),
    dataType: z.string(),
    isNullable: z.boolean(),
    defaultValue: z.string().nullable(),
    identity: z.enum(['always', 'by_default']).nullable(),
    generated: z.boolean(),
    isPrimaryKey: z.boolean(),
    comment: z.string().nullable(),
    maxLength: z.number().nullable(),
    enumValues: z.array(z.string()).nullable().meta({ description: 'PG 枚举列的取值列表（非枚举列为 null）' }),
  })
  .meta({ id: 'DbAdminColumn' });

export type DbAdminColumn = z.infer<typeof dbAdminColumnSchema>;

export const dbAdminIndexSchema = z
  .object({
    name: z.string(),
    columns: z.array(z.string()),
    isUnique: z.boolean(),
    isPrimary: z.boolean(),
    definition: z.string(),
  })
  .meta({ id: 'DbAdminIndex' });

export type DbAdminIndex = z.infer<typeof dbAdminIndexSchema>;

export const dbAdminForeignKeySchema = z
  .object({
    name: z.string(),
    columns: z.array(z.string()),
    referencedSchema: z.string(),
    referencedTable: z.string(),
    referencedColumns: z.array(z.string()),
    onUpdate: z.string(),
    onDelete: z.string(),
  })
  .meta({ id: 'DbAdminForeignKey' });

export type DbAdminForeignKey = z.infer<typeof dbAdminForeignKeySchema>;

export const dbAdminTableStructureSchema = z
  .object({
    columns: z.array(dbAdminColumnSchema),
    indexes: z.array(dbAdminIndexSchema),
    foreignKeys: z.array(dbAdminForeignKeySchema),
    primaryKey: z.array(z.string()),
  })
  .meta({ id: 'DbAdminTableStructure' });

export type DbAdminTableStructure = z.infer<typeof dbAdminTableStructureSchema>;

export const dbAdminTableRowsSchema = z
  .object({
    list: z.array(dbAdminRowSchema),
    rowVersions: z.array(z.string().nullable()).meta({ description: '与 list 对齐的短期行版本，用于检测删除冲突' }),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
  })
  .meta({ id: 'DbAdminTableRows' });

export type DbAdminTableRows = z.infer<typeof dbAdminTableRowsSchema>;

export const dbAdminBrowseRowsSchema = dbAdminTableRowsSchema
  .extend({
    total: z.number().nullable(),
    hasMore: z.boolean(),
    nextCursor: z.string().nullable(),
    truncatedCells: z.array(z.object({ row: z.int().nonnegative(), column: z.string() })),
  })
  .meta({ id: 'DbAdminBrowseRows' });

export type DbAdminBrowseRows = z.infer<typeof dbAdminBrowseRowsSchema>;

// ─── 实体：SQL 控制台 ────────────────────────────────────────────────────────

export const dbAdminQueryResultColumnSchema = z
  .object({
    name: z.string(),
    dataType: z.string(),
  })
  .meta({ id: 'DbAdminQueryResultColumn' });

export type DbAdminQueryResultColumn = z.infer<typeof dbAdminQueryResultColumnSchema>;

export const dbAdminQueryResultSchema = z
  .object({
    columns: z.array(dbAdminQueryResultColumnSchema),
    rows: z.array(dbAdminRowSchema),
    rowCount: z.number(),
    durationMs: z.number(),
    truncated: z.boolean(),
    paginated: z
      .boolean()
      .meta({ description: '是否服务端分页（单条 SELECT / WITH 自动启用）；false 时为整段执行 + 5000 行硬截断' }),
    total: z.number().nullable().meta({ description: '分页时的总行数；非分页为 null' }),
    page: z.number().nullable(),
    pageSize: z.number().nullable(),
  })
  .meta({ id: 'DbAdminQueryResult' });

export type DbAdminQueryResult = z.infer<typeof dbAdminQueryResultSchema>;

export const dbAdminImportResultSchema = z.object({ inserted: z.number() }).meta({ id: 'DbAdminImportResult' });

export type DbAdminImportResult = z.infer<typeof dbAdminImportResultSchema>;

export const dbAdminBatchMutateResultSchema = z
  .object({
    inserted: z.number(),
    updated: z.number(),
    deleted: z.number(),
  })
  .meta({ id: 'DbAdminBatchMutateResult' });

export type DbAdminBatchMutateResult = z.infer<typeof dbAdminBatchMutateResultSchema>;

const dbAdminMutationConflictSchema = z.object({
  operation: z.enum(['update', 'delete']),
  pk: dbAdminRowSchema,
  reason: z.enum(['missing', 'changed']),
  fields: z.array(
    z.object({
      column: z.string(),
      current: z.string().nullable(),
      truncated: z.boolean(),
    }),
  ),
});

export type DbAdminMutationConflict = z.infer<typeof dbAdminMutationConflictSchema>;

export const dbAdminBatchPreviewSchema = z
  .object({
    sql: z.string(),
    warnings: z.array(z.string()),
    conflicts: z.array(dbAdminMutationConflictSchema),
  })
  .meta({ id: 'DbAdminBatchPreview' });

export const dbAdminExplainResultSchema = z
  .object({
    plan: z.unknown().meta({ description: 'EXPLAIN (FORMAT JSON) 计划树' }),
    durationMs: z.number(),
    analyzed: z.boolean(),
  })
  .meta({ id: 'DbAdminExplainResult' });

export type DbAdminExplainResult = z.infer<typeof dbAdminExplainResultSchema>;

export const dbAdminQueryHistoryItemSchema = z
  .object({
    id: z.int(),
    sqlText: z.string(),
    durationMs: z.number(),
    rowCount: z.number(),
    success: z.boolean(),
    errorMessage: z.string().nullable(),
    executedAt: z.string(),
  })
  .meta({ id: 'DbAdminQueryHistoryItem' });

export type DbAdminQueryHistoryItem = z.infer<typeof dbAdminQueryHistoryItemSchema>;

export const dbQueryFavoriteSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    sql: z.string(),
    description: z.string().nullable(),
    tags: z.array(z.string()),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'DbQueryFavorite' });

export type DbQueryFavorite = z.infer<typeof dbQueryFavoriteSchema>;

// ─── 实体：ER 图 ─────────────────────────────────────────────────────────────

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

// ─── 入参 ────────────────────────────────────────────────────────────────────

export const dbAdminTableParam = z.object({
  schema: z.string().meta({ description: 'schema 名', example: 'public' }),
  name: z.string().meta({ description: '表 / 视图名', example: 'users' }),
});

export const dbAdminTableRowsQuery = paginationQuery.extend({
  orderBy: z.string().optional(),
  orderDir: queryEnum(DB_ADMIN_ORDER_DIRECTIONS),
  filters: z.string().optional().meta({
    description:
      'JSON 对象的字符串形式。键为列名，值为 op|value 或 ILIKE 关键字。各列条件按 AND 组合，between 的值为日期端点数组的 JSON。',
  }),
  search: z.string().optional().meta({ description: '全列模糊搜索关键字' }),
  where: z
    .string()
    .max(2000)
    .optional()
    .meta({ description: '原生 WHERE 片段（需 system:db-admin:query 权限，可跨表子查询）' }),
});

const dbAdminBrowseColumnSchema = z.string().min(1).max(63);

export const dbAdminBrowseRuleSchema = z
  .object({
    column: dbAdminBrowseColumnSchema,
    op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'between', 'isnull', 'notnull', 'in']),
    values: z.array(z.string().max(2000)).max(50),
  })
  .refine(
    ({ op, values }) => {
      if (op === 'isnull' || op === 'notnull') return values.length === 0;
      if (op === 'between') return values.length === 2;
      if (op === 'in') return values.length > 0;
      return values.length === 1;
    },
    { message: '筛选值数量与运算符不匹配', path: ['values'] },
  );

export const dbAdminBrowseSortSchema = z.object({
  column: dbAdminBrowseColumnSchema,
  dir: z.enum(DB_ADMIN_ORDER_DIRECTIONS),
});

export const dbAdminBrowseCriteriaSchema = z.object({
  filters: z.array(dbAdminBrowseRuleSchema).max(50).optional(),
  join: z.enum(['and', 'or']).optional(),
  sort: z
    .array(dbAdminBrowseSortSchema)
    .max(10)
    .refine((rules) => new Set(rules.map(({ column }) => column)).size === rules.length, '同一列只能排序一次')
    .optional(),
  search: z.string().max(500).optional(),
  where: z.string().max(2000).optional(),
});

export type DbAdminBrowseRule = z.infer<typeof dbAdminBrowseRuleSchema>;
export type DbAdminBrowseSort = z.infer<typeof dbAdminBrowseSortSchema>;
export type DbAdminBrowseCriteria = z.infer<typeof dbAdminBrowseCriteriaSchema>;

const dbAdminExportCsvBodySchema = dbAdminBrowseCriteriaSchema.extend({
  mode: z.enum(DB_ADMIN_CSV_MODES).default('excel').meta({
    description:
      'excel=Excel 安全 CSV（默认，办公防公式）；reimport=可回导 PostgreSQL CSV（区分 NULL / 空串并保留原始文本）',
  }),
});

export const dbAdminBrowsePageSchema = dbAdminBrowseCriteriaSchema.extend({
  page: z.int().positive().default(1),
  pageSize: z.int().positive().max(200).default(20),
  mode: z.enum(['page', 'scroll']).default('page'),
  cursor: z.string().min(1).max(8192).optional(),
});

const dbAdminCellInputSchema = z.object({
  pk: dbAdminRowSchema,
  column: dbAdminBrowseColumnSchema,
  version: z.string().min(1).max(128).optional(),
});

export const dbAdminExportSqlQuery = z.object({
  mode: z
    .enum(DB_ADMIN_SQL_EXPORT_MODES)
    .default('full')
    .meta({ description: 'ddl=仅结构 data=仅数据 full=结构 + 数据' }),
});

export const dbAdminBackendPidParam = z.object({
  pid: z.coerce.number().int().meta({ description: '数据库后端进程 PID', example: 12345 }),
});

export const dbBackupSortFields = ['fileSize', 'durationMs', 'createdAt'] as const;

export const dbBackupListQuery = paginationQuery.extend({
  sortBy: z.enum(dbBackupSortFields).optional().meta({ description: '排序字段，默认按创建时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  status: queryEnum(DB_BACKUP_STATUSES),
  type: queryEnum(DB_BACKUP_TYPES),
});

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const dbAdminContract = defineContract(
  '/api/db-admin',
  {
    tables: op.get('/tables', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: z.array(dbAdminTableItemSchema),
      summary: '表列表',
    }),
    overview: op.get('/overview', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: dbAdminOverviewSchema,
      summary: '数据库总览',
    }),
    tableStructure: op.get('/tables/{schema}/{name}/structure', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      params: dbAdminTableParam,
      response: dbAdminTableStructureSchema,
      summary: '表结构',
    }),
    tableRows: op.get('/tables/{schema}/{name}/rows', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      params: dbAdminTableParam,
      query: dbAdminTableRowsQuery,
      response: dbAdminTableRowsSchema,
      summary: '表数据',
    }),
    tableBrowse: op.post('/tables/{schema}/{name}/browse', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      params: dbAdminTableParam,
      body: dbAdminBrowsePageSchema,
      response: dbAdminBrowseRowsSchema,
      summary: '按结构化条件浏览表数据',
      command: { type: 'db.admin.tables.schema.name.browse.post', execution: 'sync', idempotency: 'natural' },
    }),
    countTableBrowse: op.post('/tables/{schema}/{name}/browse-count', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      params: dbAdminTableParam,
      body: dbAdminBrowseCriteriaSchema,
      response: z.object({ total: z.number() }),
      summary: '精确统计当前表筛选结果',
      command: { type: 'db.admin.tables.schema.name.browse.count.post', execution: 'sync', idempotency: 'natural' },
    }),
    getTableCell: op.post('/tables/{schema}/{name}/cell', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      params: dbAdminTableParam,
      body: dbAdminCellInputSchema,
      response: z.object({ value: z.unknown() }),
      summary: '读取完整单元格值',
      command: { type: 'db.admin.tables.schema.name.cell.post', execution: 'sync', idempotency: 'natural' },
    }),
    exportBrowseCsv: op.post('/tables/{schema}/{name}/browse-export.csv', {
      access: { permission: 'system:db-admin:export', platformOnly: 'multi-tenant' },
      audit: { description: '导出表筛选结果', recordBody: false },
      params: dbAdminTableParam,
      body: dbAdminExportCsvBodySchema,
      kind: 'csv',
      summary: '导出全部筛选结果 CSV（Excel 安全 / 可回导）',
      command: { type: 'db.admin.tables.schema.name.browse.export.csv.post', execution: 'sync', idempotency: 'natural' },
    }),
    tableBrowseSql: op.post('/tables/{schema}/{name}/browse-sql', {
      access: { permission: 'system:db-admin:query', platformOnly: 'multi-tenant' },
      audit: { description: '生成表数据查询语句', recordBody: false, recordResponseBody: false },
      params: dbAdminTableParam,
      body: dbAdminBrowseCriteriaSchema,
      response: z.object({ sql: z.string() }),
      summary: '从表数据筛选生成查询语句',
      command: { type: 'db.admin.tables.schema.name.browse.sql.post', execution: 'sync', idempotency: 'natural' },
    }),
    insertRow: op.post('/tables/{schema}/{name}/rows', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: { description: '插入表数据行', recordBody: false, recordResponseBody: false },
      params: dbAdminTableParam,
      body: dbAdminInsertRowSchema,
      response: dbAdminRowSchema,
      summary: '插入行',
      command: { type: 'db.admin.tables.schema.name.rows.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    updateRow: op.patch('/tables/{schema}/{name}/rows', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: { description: '更新表数据行', recordBody: false, recordResponseBody: false },
      params: dbAdminTableParam,
      body: dbAdminUpdateRowSchema,
      response: dbAdminRowSchema,
      summary: '更新行',
      command: { type: 'db.admin.tables.schema.name.rows.patch', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    deleteRow: op.delete('/tables/{schema}/{name}/rows', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: { description: '删除表数据行', recordBody: false, recordResponseBody: false },
      params: dbAdminTableParam,
      body: dbAdminDeleteRowSchema,
      summary: '删除行',
      command: { type: 'db.admin.tables.schema.name.rows.delete', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    batchMutate: op.post('/tables/{schema}/{name}/batch-mutate', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: { description: '批量变更表数据行', recordBody: false, recordResponseBody: false },
      params: dbAdminTableParam,
      body: dbAdminBatchMutateSchema,
      response: dbAdminBatchMutateResultSchema,
      summary: '批量变更行（事务：插入 / 更新 / 删除）',
      command: { type: 'db.admin.tables.schema.name.batch.mutate.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    previewBatchMutate: op.post('/tables/{schema}/{name}/batch-preview', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: { description: '预览数据库变更', recordBody: false, recordResponseBody: false },
      params: dbAdminTableParam,
      body: dbAdminBatchMutateSchema.extend({ inspectConflicts: z.boolean().optional() }),
      response: dbAdminBatchPreviewSchema,
      summary: '预览批量变更 SQL',
      command: { type: 'db.admin.tables.schema.name.batch.preview.post', execution: 'sync', idempotency: 'natural' },
    }),
    importRows: op.post('/tables/{schema}/{name}/import', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: { description: '批量导入表数据', recordBody: false },
      params: dbAdminTableParam,
      body: dbAdminImportRowsSchema,
      response: dbAdminImportResultSchema,
      summary: '批量导入数据（CSV / JSON）',
      command: { type: 'db.admin.tables.schema.name.import.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    previewImportRows: op.post('/tables/{schema}/{name}/import-preview', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      params: dbAdminTableParam,
      body: dbAdminImportPreviewSchema,
      response: dbAdminImportPreviewResultSchema,
      summary: '预检表数据导入',
      command: { type: 'db.admin.tables.schema.name.import.preview.post', execution: 'sync', idempotency: 'natural' },
    }),
    submitImportRows: op.post('/tables/{schema}/{name}/import-task', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: { description: '提交表数据导入任务', recordBody: false },
      params: dbAdminTableParam,
      body: dbAdminImportTaskSchema,
      response: dbAdminImportTaskResultSchema,
      summary: '提交表数据导入任务',
      command: { type: 'db.admin.tables.schema.name.import.task.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    truncateTable: op.post('/tables/{schema}/{name}/truncate', {
      access: { permission: 'system:db-admin:write', platformOnly: 'multi-tenant' },
      audit: '截断表 TRUNCATE',
      params: dbAdminTableParam,
      summary: '截断表（TRUNCATE）',
      command: { type: 'db.admin.tables.schema.name.truncate.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    exportTableSql: op.get('/tables/{schema}/{name}/export.sql', {
      access: { permission: 'system:db-admin:export', platformOnly: 'multi-tenant' },
      audit: '导出表 SQL',
      params: dbAdminTableParam,
      query: dbAdminExportSqlQuery,
      kind: 'file',
      summary: '导出表 SQL（DDL / INSERT / 完整）',
    }),
    exportTableCsv: op.get('/tables/{schema}/{name}/export.csv', {
      access: { permission: 'system:db-admin:export', platformOnly: 'multi-tenant' },
      audit: '导出表数据 CSV',
      params: dbAdminTableParam,
      kind: 'csv',
      summary: '导出表数据 CSV',
    }),
    runMaintenance: op.post('/tables/{schema}/{name}/maintenance', {
      access: { permission: 'system:db-admin:maintain', platformOnly: 'multi-tenant' },
      audit: '执行表维护',
      params: dbAdminTableParam,
      body: dbAdminMaintenanceActionSchema,
      summary: '执行表维护（VACUUM / ANALYZE / REINDEX）',
      command: { type: 'db.admin.tables.schema.name.maintenance.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    refreshMatview: op.post('/tables/{schema}/{name}/refresh', {
      access: { permission: 'system:db-admin:maintain', platformOnly: 'multi-tenant' },
      audit: '刷新物化视图',
      params: dbAdminTableParam,
      summary: '刷新物化视图',
      command: { type: 'db.admin.tables.schema.name.refresh.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    query: op.post('/query', {
      access: { permission: 'system:db-admin:query', platformOnly: 'multi-tenant' },
      audit: '执行 SQL 查询',
      body: dbAdminQueryBodySchema,
      response: dbAdminQueryResultSchema,
      summary: '执行只读 SQL',
      command: { type: 'db.admin.query.post', execution: 'sync', idempotency: 'natural' },
    }),
    cancelQuery: op.post('/query/cancel', {
      access: { permission: 'system:db-admin:query', platformOnly: 'multi-tenant' },
      audit: '取消正在执行的 SQL 查询',
      body: dbAdminCancelQuerySchema,
      response: dbAdminOpResultSchema,
      summary: '取消正在执行的查询',
      command: { type: 'db.admin.query.cancel.post', execution: 'sync', idempotency: 'natural' },
    }),
    exportQueryCsv: op.post('/query/export.csv', {
      access: { permission: 'system:db-admin:export', platformOnly: 'multi-tenant' },
      audit: '导出 SQL 结果 CSV',
      body: dbAdminExportQueryBodySchema,
      kind: 'csv',
      summary: '导出 SQL 结果 CSV',
      command: { type: 'db.admin.query.export.csv.post', execution: 'sync', idempotency: 'natural' },
    }),
    exportQueryJson: op.post('/query/export.json', {
      access: { permission: 'system:db-admin:export', platformOnly: 'multi-tenant' },
      audit: '导出 SQL 结果 JSON',
      body: dbAdminExportQueryBodySchema,
      kind: 'file',
      summary: '导出 SQL 结果 JSON',
      command: { type: 'db.admin.query.export.json.post', execution: 'sync', idempotency: 'natural' },
    }),
    explain: op.post('/explain', {
      access: { permission: 'system:db-admin:query', platformOnly: 'multi-tenant' },
      audit: 'EXPLAIN SQL',
      body: dbAdminExplainBodySchema,
      response: dbAdminExplainResultSchema,
      summary: 'EXPLAIN 查询计划',
      command: { type: 'db.admin.explain.post', execution: 'sync', idempotency: 'natural' },
    }),
    history: op.get('/query/history', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      query: paginationQuery,
      response: paginated(dbAdminQueryHistoryItemSchema),
      summary: '查询历史',
    }),
    removeHistory: op.delete('/query/history/{id}', {
      access: { permission: 'system:db-admin:workspace', platformOnly: 'multi-tenant' },
      audit: '删除查询历史',
      params: idParam,
      summary: '删除一条查询历史',
      command: { type: 'db.admin.query.history.id.delete', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    clearHistory: op.delete('/query/history', {
      access: { permission: 'system:db-admin:workspace', platformOnly: 'multi-tenant' },
      audit: '清空查询历史',
      summary: '清空查询历史',
      command: { type: 'db.admin.query.history.delete', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    erDiagram: op.get('/er-diagram', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: z.array(dbAdminErDiagramFkSchema),
      summary: 'ER 图（所有外键关系）',
    }),
    erSchema: op.get('/er-schema', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: dbAdminErSchemaSchema,
      summary: 'ER 图完整模式（表 + 列 + 外键）',
    }),
    favorites: op.get('/query-favorites', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: z.array(dbQueryFavoriteSchema),
      summary: '获取 SQL 收藏夹列表',
    }),
    createFavorite: op.post('/query-favorites', {
      access: { permission: 'system:db-admin:workspace', platformOnly: 'multi-tenant' },
      audit: '新增 SQL 收藏',
      body: createDbQueryFavoriteSchema,
      response: dbQueryFavoriteSchema,
      summary: '新增 SQL 收藏',
      command: { type: 'db.admin.query.favorites.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    updateFavorite: op.put('/query-favorites/{id}', {
      access: { permission: 'system:db-admin:workspace', platformOnly: 'multi-tenant' },
      audit: '更新 SQL 收藏',
      params: idParam,
      body: updateDbQueryFavoriteSchema,
      response: dbQueryFavoriteSchema,
      summary: '更新 SQL 收藏',
      command: { type: 'db.admin.query.favorites.id.put', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    removeFavorite: op.delete('/query-favorites/{id}', {
      access: { permission: 'system:db-admin:workspace', platformOnly: 'multi-tenant' },
      audit: '删除 SQL 收藏',
      params: idParam,
      summary: '删除 SQL 收藏',
      command: { type: 'db.admin.query.favorites.id.delete', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    activity: op.get('/activity', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: z.array(dbAdminActivityConnectionSchema),
      summary: '活动连接列表',
    }),
    cancelBackend: op.post('/activity/{pid}/cancel', {
      access: { permission: 'system:db-admin:maintain', platformOnly: 'multi-tenant' },
      audit: '取消数据库查询',
      params: dbAdminBackendPidParam,
      response: dbAdminOpResultSchema,
      summary: '取消查询',
      command: { type: 'db.admin.activity.pid.cancel.post', execution: 'sync', idempotency: 'natural' },
    }),
    terminateBackend: op.post('/activity/{pid}/terminate', {
      access: { permission: 'system:db-admin:maintain', platformOnly: 'multi-tenant' },
      audit: '终止数据库连接',
      params: dbAdminBackendPidParam,
      response: dbAdminOpResultSchema,
      summary: '终止连接',
      command: { type: 'db.admin.activity.pid.terminate.post', execution: 'sync', idempotency: 'natural' },
    }),
    maintenanceTables: op.get('/maintenance/tables', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: z.array(dbAdminTableMaintenanceSchema),
      summary: '表维护统计',
    }),
    indexHealth: op.get('/index-health', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: dbAdminIndexHealthSchema,
      summary: '索引健康',
    }),
    objects: op.get('/objects', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: dbAdminObjectsSchema,
      summary: '数据库对象（序列 / 函数 / 触发器 / 枚举 / 扩展）',
    }),
    schemaDrift: op.get('/schema-drift', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      response: dbAdminSchemaDriftSchema,
      summary: 'Drizzle Schema 漂移对照',
    }),
    terminalAvailability: op.get('/terminal-availability', {
      access: { permission: 'system:db-admin:terminal', platformOnly: 'multi-tenant' },
      response: dbAdminTerminalAvailabilitySchema,
      summary: '数据库终端（psql）可用性',
    }),
    backups: op.get('/backups', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      query: dbBackupListQuery,
      response: paginated(dbBackupSchema),
      summary: '数据库备份列表',
    }),
    downloadBackup: op.get('/backups/{id}/download', {
      access: { permission: 'system:db-admin:view', platformOnly: 'multi-tenant' },
      params: idParam,
      kind: 'file',
      summary: '下载数据库备份文件',
    }),
    createBackup: op.post('/backups', {
      access: { permission: 'system:db-admin:maintain', platformOnly: 'multi-tenant' },
      audit: '创建数据库备份',
      body: createDbBackupSchema,
      response: dbBackupCreatedSchema,
      summary: '创建数据库备份',
      command: { type: 'db.admin.backups.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    removeBackup: op.delete('/backups/{id}', {
      access: { permission: 'system:db-admin:maintain', platformOnly: 'multi-tenant' },
      audit: '删除数据库备份',
      params: idParam,
      summary: '删除数据库备份记录',
      command: { type: 'db.admin.backups.id.delete', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
    markBackupFailed: op.post('/backups/{id}/mark-failed', {
      access: { permission: 'system:db-admin:maintain', platformOnly: 'multi-tenant' },
      audit: '标记卡死数据库备份为失败',
      params: idParam,
      response: dbBackupSchema,
      summary: '人工结束卡死备份记录',
      command: { type: 'db.admin.backups.id.mark.failed.post', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
    }),
  },
  { auditModule: '数据库管理', tags: ['DbAdmin'] },
);
