import { and, gte, lt, sql, eq, inArray } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { buildWhere } from '../../lib/where-helpers';
import { db } from '../../db';
import { userEvents, analyticsSessions, analyticsDailyRollup } from '../../db/schema';
import type { DbExecutor } from '../../db/types';
import { clampDays } from '../../lib/analytics-helpers';
import {
  buildDateAxis,
  formatDate,
  formatNullableDateTime,
  parseDateRangeStart,
  startOfDayAgo,
} from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';
import { config } from '../../config';
import { currentUser } from '../../lib/context';
import { getTenantScopeId, optionalExactTenantCondition } from '../../lib/tenant';

interface RollupRow {
  tenantId: number;
  statDate: string;
  metric: string;
  dimType: string;
  dimValue: string;
  value: number;
}

const DAY_MS = 86_400_000;

// 参与每日预聚合的低基数维度（referrer/utmSource 基数不可控，留在 raw 查询路径）
const DIM_SOURCES = [
  { dimType: 'browser', col: userEvents.browser, metric: 'events', onlyPv: false },
  { dimType: 'os', col: userEvents.os, metric: 'events', onlyPv: false },
  { dimType: 'device', col: userEvents.deviceType, metric: 'events', onlyPv: false },
  { dimType: 'region', col: userEvents.region, metric: 'events', onlyPv: false },
  { dimType: 'page', col: userEvents.pagePath, metric: 'pv', onlyPv: true },
] as const;

/** getDimensionBreakdown 可走预聚合的维度集合。 */
export const ROLLUP_DIM_TYPES: ReadonlySet<string> = new Set(DIM_SOURCES.map((d) => d.dimType));

/**
 * 聚合断档自愈：启动时检测 rollup 最新 stat_date 距昨日的缺口，一次性补齐。
 * dev / 停机跨过每日 01:00 的定时重建会产生永久缺口，此钩子保证重启即恢复。
 * 缺口有界（最多回补 30 天），rebuildRollup 幂等（delete + insert 全量重算窗口）。
 */
export async function catchUpRollupGaps(): Promise<number> {
  const [latest] = await db
    .select({ maxDate: sql<string | null>`MAX(${analyticsDailyRollup.statDate})::text` })
    .from(analyticsDailyRollup);
  const todayStart = startOfDayAgo(0);
  const yesterday = formatDate(startOfDayAgo(1));
  const maxDate = latest?.maxDate ?? null;
  if (maxDate && maxDate >= yesterday) return 0;
  const gapDays = maxDate
    ? Math.min(
        Math.ceil((todayStart.getTime() - (parseDateRangeStart(maxDate)?.getTime() ?? todayStart.getTime())) / DAY_MS),
        30,
      )
    : 7;
  if (gapDays <= 0) return 0;
  return rebuildRollup(gapDays);
}

/**
 * rollup 表租户过滤：语义对齐 `tenantScope`，区别是 rollup 的 tenantId 非空，
 * NULL 租户以 0 哨兵存储（见表定义注释）。
 */
export function rollupTenantScope(): SQL | undefined {
  if (!config.multiTenantMode) return undefined;
  const tenantId = getTenantScopeId(currentUser());
  return tenantId === undefined ? undefined : eq(analyticsDailyRollup.tenantId, tenantId ?? 0);
}

export async function invalidateAnalyticsRollupDates(executor: DbExecutor, tenantId: number | null, dates: string[]) {
  if (!dates.length) return;
  await executor.execute(sql`select pg_advisory_xact_lock_shared(hashtext('zenith:analytics-rollup'))`);
  await executor
    .delete(analyticsDailyRollup)
    .where(and(eq(analyticsDailyRollup.tenantId, tenantId ?? 0), inArray(analyticsDailyRollup.statDate, dates)));
}

/** 重建最近 days 个完整自然日的每日聚合（overall 总量 + 低基数维度分布）。 */
export async function rebuildRollup(daysRaw: unknown, tenantId?: number | null): Promise<number> {
  const days = clampDays(daysRaw, 30, 730);
  const todayStart = startOfDayAgo(0);
  const start = startOfDayAgo(days);
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('zenith:analytics-rollup'))`);
      const eventTenant = optionalExactTenantCondition(userEvents.tenantId, tenantId);
      const sessionTenant = optionalExactTenantCondition(analyticsSessions.tenantId, tenantId);
      const eventDate = localDate(userEvents.createdAt);
      const sessionDate = localDate(analyticsSessions.startedAt);

      const eventRows = await tx
        .select({
          tenantId: sql<number>`COALESCE(${userEvents.tenantId}, 0)`,
          statDate: eventDate,
          pv: sql<number>`COUNT(*) FILTER (WHERE ${userEvents.eventType} = 'page_view')::int`,
          uv: sql<number>`COUNT(DISTINCT ${userEvents.distinctId})::int`,
          events: sql<number>`COUNT(*)::int`,
        })
        .from(userEvents)
        .where(
          and(
            gte(userEvents.createdAt, start),
            lt(userEvents.createdAt, todayStart),
            eq(userEvents.isTest, false),
            eventTenant,
          ),
        )
        .groupBy(sql`1, 2`);

      const sessionRows = await tx
        .select({
          tenantId: sql<number>`COALESCE(${analyticsSessions.tenantId}, 0)`,
          statDate: sessionDate,
          sessions: sql<number>`COUNT(*)::int`,
          bounce: sql<number>`COUNT(*) FILTER (WHERE ${analyticsSessions.isBounce})::int`,
          dwell: sql<number>`COALESCE(SUM(${analyticsSessions.durationMs}), 0)::bigint`,
        })
        .from(analyticsSessions)
        .where(
          and(
            gte(analyticsSessions.startedAt, start),
            lt(analyticsSessions.startedAt, todayStart),
            eq(analyticsSessions.isTest, false),
            sessionTenant,
          ),
        )
        .groupBy(sql`1, 2`);

      const upserts: RollupRow[] = [];
      const overall = (r: { tenantId: number; statDate: string }, metric: string, value: number) =>
        upserts.push({
          tenantId: Number(r.tenantId),
          statDate: r.statDate,
          metric,
          dimType: 'overall',
          dimValue: '',
          value,
        });

      for (const r of eventRows) {
        overall(r, 'pv', Number(r.pv));
        overall(r, 'uv', Number(r.uv));
        overall(r, 'events', Number(r.events));
      }
      for (const r of sessionRows) {
        overall(r, 'sessions', Number(r.sessions));
        overall(r, 'bounce_sessions', Number(r.bounce));
        overall(r, 'total_dwell_ms', Number(r.dwell));
      }

      // ── 维度聚合（NULL 维度值以 '' 哨兵存储，查询侧映射回「未知」）──────────────
      for (const dim of DIM_SOURCES) {
        const where = buildWhere(
          gte(userEvents.createdAt, start),
          lt(userEvents.createdAt, todayStart),
          dim.onlyPv ? eq(userEvents.eventType, 'page_view') : undefined,
          eq(userEvents.isTest, false),
          eventTenant,
        );
        const rows = await tx
          .select({
            tenantId: sql<number>`COALESCE(${userEvents.tenantId}, 0)`,
            statDate: eventDate,
            dimValue: sql<string>`COALESCE(${dim.col}::text, '')`,
            value: sql<number>`COUNT(*)::int`,
          })
          .from(userEvents)
          .where(where)
          .groupBy(sql`1, 2, 3`);
        for (const r of rows) {
          upserts.push({
            tenantId: Number(r.tenantId),
            statDate: r.statDate,
            metric: dim.metric,
            dimType: dim.dimType,
            dimValue: r.dimValue.slice(0, 256),
            value: Number(r.value),
          });
        }
      }

      await tx
        .delete(analyticsDailyRollup)
        .where(
          buildWhere(
            gte(analyticsDailyRollup.statDate, formatDate(start)),
            lt(analyticsDailyRollup.statDate, formatDate(todayStart)),
            tenantId === undefined ? undefined : eq(analyticsDailyRollup.tenantId, tenantId ?? 0),
          ),
        );
      // 整段替换后，原始数据已消失的指标/维度也会从聚合结果删除。
      const CHUNK = 500;
      for (let i = 0; i < upserts.length; i += CHUNK) {
        const chunk = upserts.slice(i, i + CHUNK);
        await tx.insert(analyticsDailyRollup).values(chunk);
      }

      return upserts.length;
    },
    { isolationLevel: 'repeatable read' },
  );
}

export interface RollupSummaryItem {
  statDate: string;
  pv: number;
  uv: number;
  sessions: number;
  events: number;
  bounceSessions: number;
  totalDwellMs: number;
}

/** 读取每日聚合（供数据管理「数据聚合」面板展示）。 */
export async function getRollupSummary(daysRaw: unknown) {
  const days = clampDays(daysRaw, 30, 730);
  const todayStart = startOfDayAgo(0);
  const start = startOfDayAgo(days);
  const startStr = formatDate(start);

  const rows = await db
    .select({
      statDate: analyticsDailyRollup.statDate,
      metric: analyticsDailyRollup.metric,
      value: sql<number>`SUM(${analyticsDailyRollup.value})`,
      updatedAt: sql<Date>`MAX(${analyticsDailyRollup.updatedAt})`,
    })
    .from(analyticsDailyRollup)
    .where(
      and(
        eq(analyticsDailyRollup.dimType, 'overall'),
        gte(analyticsDailyRollup.statDate, startStr),
        lt(analyticsDailyRollup.statDate, formatDate(todayStart)),
        rollupTenantScope(),
      ),
    )
    .groupBy(analyticsDailyRollup.statDate, analyticsDailyRollup.metric);

  const byDate = new Map<string, RollupSummaryItem>();
  let updatedAt: Date | null = null;
  for (const r of rows) {
    const updated = new Date(r.updatedAt);
    if (!updatedAt || updated > updatedAt) updatedAt = updated;
    const item = byDate.get(r.statDate) ?? {
      statDate: r.statDate,
      pv: 0,
      uv: 0,
      sessions: 0,
      events: 0,
      bounceSessions: 0,
      totalDwellMs: 0,
    };
    if (r.metric === 'pv') item.pv = Number(r.value);
    else if (r.metric === 'uv') item.uv = Number(r.value);
    else if (r.metric === 'sessions') item.sessions = Number(r.value);
    else if (r.metric === 'events') item.events = Number(r.value);
    else if (r.metric === 'bounce_sessions') item.bounceSessions = Number(r.value);
    else if (r.metric === 'total_dwell_ms') item.totalDwellMs = Number(r.value);
    byDate.set(r.statDate, item);
  }
  return {
    items: [...byDate.values()].sort((a, b) => b.statDate.localeCompare(a.statDate)),
    scope: !config.multiTenantMode
      ? ('platform' as const)
      : rollupTenantScope()
        ? ('tenant' as const)
        : ('all' as const),
    updatedAt: formatNullableDateTime(updatedAt),
    missingDates: buildDateAxis(start, days).filter((date) => !byDate.has(date)),
  };
}

/**
 * 清理不再被任何错误事件引用的错误分组。
 * 由 `error_events` 保留策略在删除后触发，避免分组表随事件裁剪产生孤儿行。
 */
export async function purgeOrphanErrorGroups(): Promise<number> {
  const res = await db.execute(sql`
    DELETE FROM error_groups
    WHERE NOT EXISTS (SELECT 1 FROM error_events ee WHERE ee.group_id = error_groups.id)
  `);
  return (res as unknown as { count?: number }).count ?? (Array.isArray(res) ? res.length : 0);
}
