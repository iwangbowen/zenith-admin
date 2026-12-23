import * as z from 'zod';

/** db-admin 表数据导入任务类型（任务中心）。 */
export const DB_ADMIN_IMPORT_TASK_TYPE = 'db-admin-import';

/** 单次导入 / 预检允许的最大行数，与既有同步导入保持一致。 */
export const DB_ADMIN_IMPORT_MAX_ROWS = 100000;

/** 单次预检返回的错误明细上限；超过时 errors 截断并置 truncated = true。 */
export const DB_ADMIN_IMPORT_MAX_PREVIEW_ERRORS = 200;

const dbAdminImportRowSchema = z.record(z.string(), z.unknown());

/** 导入预检入参：待写入的行，列名为表真实列名，值按列类型解释。 */
export const dbAdminImportPreviewSchema = z
  .object({
    rows: z.array(dbAdminImportRowSchema).max(DB_ADMIN_IMPORT_MAX_ROWS).meta({
      description: '待导入的数据行（列名 → 值）；单次最多 100000 行',
    }),
  })
  .meta({ id: 'DbAdminImportPreview', description: '表数据导入预检入参；预检只读，不会写入任何数据' });

export type DbAdminImportPreviewInput = z.infer<typeof dbAdminImportPreviewSchema>;

export const dbAdminImportErrorSchema = z
  .object({
    row: z.int().min(1).meta({ description: '源行号（从 1 开始，对应请求 rows 数组下标 + 1）' }),
    column: z.string().nullable().meta({ description: '出错列名；行级错误（如必填缺省、组合唯一键冲突）为 null' }),
    message: z.string(),
  })
  .meta({ id: 'DbAdminImportError' });

export type DbAdminImportError = z.infer<typeof dbAdminImportErrorSchema>;

/**
 * 导入预检结果。
 *
 * 预检使用目录中的真实列类型与当前唯一约束/数据做只读校验，覆盖必填、生成的列、
 * 缺省列与重复业务键；预检通过不代表提交一定成功——唯一约束竞态、外键、CHECK 约束
 * 以及触发器仍可能在真正写入时生效，任务会以实际提交事务结果为准。
 */
export const dbAdminImportPreviewResultSchema = z
  .object({
    total: z.int().nonnegative().meta({ description: '提交的总行数' }),
    valid: z.int().nonnegative().meta({ description: '没有预检错误的行数' }),
    errors: z.array(dbAdminImportErrorSchema).meta({
      description: `按源行号排列的错误明细（最多 ${DB_ADMIN_IMPORT_MAX_PREVIEW_ERRORS} 条，超出时 truncated 为 true）`,
    }),
    truncated: z.boolean().meta({ description: '错误明细是否因超过返回上限而被截断' }),
  })
  .meta({
    id: 'DbAdminImportPreviewResult',
    description: '导入预检结果；只读校验不会写入数据，约束仍可能在实际提交时生效',
  });

export type DbAdminImportPreviewResult = z.infer<typeof dbAdminImportPreviewResultSchema>;

/** 提交表数据导入任务的入参。 */
export const dbAdminImportTaskSchema = z
  .object({
    rows: z.array(dbAdminImportRowSchema).max(DB_ADMIN_IMPORT_MAX_ROWS).meta({
      description: '待导入的数据行（列名 → 值）；单次最多 100000 行',
    }),
    duplicateMode: z.enum(['error', 'skip']).meta({
      description: '重复业务键策略：error 整批事务、任一错误或重复则全部回滚；skip 跳过重复行并保留其余成功行',
    }),
  })
  .meta({ id: 'DbAdminImportTask', description: '提交表数据导入异步任务' });

export type DbAdminImportTaskInput = z.infer<typeof dbAdminImportTaskSchema>;

/** 提交表数据导入任务的响应：任务中心任务 ID。 */
export const dbAdminImportTaskResultSchema = z
  .object({
    taskId: z.int(),
  })
  .meta({ id: 'DbAdminImportTaskResult' });

export type DbAdminImportTaskResult = z.infer<typeof dbAdminImportTaskResultSchema>;
