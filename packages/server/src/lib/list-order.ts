import { asc, desc, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

/** Apply a requested sort before the list's default ordering, keeping nulls last. */
export function listOrderBy(
  column: PgColumn | undefined,
  direction: 'asc' | 'desc' | undefined,
  fallback: (SQL | PgColumn)[],
): (SQL | PgColumn)[] {
  if (!column) return fallback;
  return [sql`${direction === 'asc' ? asc(column) : desc(column)} nulls last`, ...fallback];
}
