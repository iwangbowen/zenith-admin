import { HTTPException } from 'hono/http-exception';
import { DB_ADMIN_IMPORT_MAX_ROWS, type DbAdminRow } from '@zenith/shared/ops';

/** 从 PostgreSQL / Drizzle 包装错误中取最内层错误消息，供行级错误与任务失败文案使用。 */
export function pgErrorMessage(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    const cause = (current as { cause?: unknown } | null | undefined)?.cause;
    if (!cause || cause === current) break;
    current = cause;
  }
  if (current instanceof Error) return current.message;
  if (error instanceof Error) return error.message;
  return 'PostgreSQL 拒绝了写入';
}

export function assertImportRows(rows: readonly DbAdminRow[]): void {
  if (rows.length === 0) throw new HTTPException(400, { message: '没有可导入的数据' });
  if (rows.length > DB_ADMIN_IMPORT_MAX_ROWS) {
    throw new HTTPException(400, { message: `单次导入最多 ${DB_ADMIN_IMPORT_MAX_ROWS} 行` });
  }
}
