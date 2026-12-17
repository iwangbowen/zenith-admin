/**
 * 行版本号专用 key（例如 PostgreSQL xmin 等乐观锁版本）。
 * 使用 unique symbol 挂在普通 row 对象上，避免与数据库中的同名列冲突。
 */
export const DATA_GRID_ROW_VERSION: unique symbol = Symbol('DATA_GRID_ROW_VERSION');

interface VersionedRow {
  [DATA_GRID_ROW_VERSION]?: unknown;
}

/** 从原始行对象提取版本号（支持 string / number / bigint，空值忽略） */
export function rowVersionOf(row: Record<string, unknown> | null | undefined): string | undefined {
  if (!row) return undefined;
  const raw = (row as VersionedRow)[DATA_GRID_ROW_VERSION];
  if (typeof raw === 'string') return raw.length > 0 ? raw : undefined;
  if (typeof raw === 'number' || typeof raw === 'bigint') return String(raw);
  return undefined;
}
