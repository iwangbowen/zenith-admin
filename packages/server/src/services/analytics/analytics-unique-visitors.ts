import { sql, type SQL } from 'drizzle-orm';
import { userEvents } from '../../db/schema';
import { localDate } from '../../lib/datetime-sql';

/**
 * 范围内 UV 的标量子查询。
 *
 * 与 PV / 事件数写在同一个 Aggregate 里时，PostgreSQL 会为
 * `COUNT(DISTINCT (tenant_id, distinct_id))` 选择排序聚合；拆成 DISTINCT 子查询后
 * 可以使用 HashAggregate。tenant_id 参与去重，保留平台视角跨租户 distinctId 不合并的语义。
 */
export function rangeUniqueVisitorsSql(where: SQL): SQL<number> {
  return sql<number>`(
    SELECT COUNT(*)::int
    FROM (
      SELECT DISTINCT ${userEvents.tenantId}, ${userEvents.distinctId}
      FROM ${userEvents}
      WHERE ${where} AND ${userEvents.distinctId} IS NOT NULL
    ) AS uv_rows
  )`;
}

/**
 * 按业务日聚合的 UV：先按「日 + tenant + distinct」去重，再按日计数。
 * 外层只做小结果集聚合，避免与 PV / 事件数共用排序聚合。
 */
export function dailyUniqueVisitorsSql(where: SQL): SQL {
  return sql`
    SELECT day, COUNT(*)::int AS uv
    FROM (
      SELECT ${localDate(userEvents.createdAt)} AS day,
             ${userEvents.tenantId} AS tenant_id,
             ${userEvents.distinctId} AS distinct_id
      FROM ${userEvents}
      WHERE ${where} AND ${userEvents.distinctId} IS NOT NULL
      GROUP BY 1, 2, 3
    ) AS uv_rows
    GROUP BY day
  `;
}
