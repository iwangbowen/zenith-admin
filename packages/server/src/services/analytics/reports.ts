import { and, eq, gte, lt, lte, isNotNull, sql, countDistinct, inArray, type SQL } from 'drizzle-orm';
import { type PgColumn } from 'drizzle-orm/pg-core';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import {
  userEvents,
  analyticsSessions,
  analyticsDailyRollup,
  analyticsUserProfiles,
  analyticsSites,
} from '../../db/schema';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { AnalyticsEnvironment } from '@zenith/shared/analytics';
import { analyticsContract } from '@zenith/shared/analytics';
import { tenantScope } from '../../lib/tenant';
import { buildWhere, withPagination } from '../../lib/where-helpers';
import {
  formatDate,
  parseDateRangeStart,
  parseDateRangeEnd,
  startOfRecentDays,
  buildDateAxis,
} from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';
import { clampDays, startOfDaysAgo } from '../../lib/analytics-helpers';
import { rollupTenantScope } from './analytics-rollup.service';
import { config } from '../../config';
import {
  analyticsEventScope,
  analyticsSessionScope,
  analyticsEventScopeFilters,
  analyticsSessionScopeFilters,
} from './analytics-scope';
import { rangeUniqueVisitorsSql, dailyUniqueVisitorsSql } from './analytics-unique-visitors';
import { uniqueVisitors } from './ingest';

// ════════════════════════════════════════════════════════════════════════════
// 概览 / 趋势
// ════════════════════════════════════════════════════════════════════════════

function pctDelta(cur: number, prev: number): number | null {
  if (prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

export interface OverviewRangeInput {
  days?: unknown;
  startDate?: string;
  endDate?: string;
  siteId?: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
}

/** 概览和趋势共享同一组业务日及环比日。 */
function resolveRange(input: OverviewRangeInput) {
  const days = clampDays(input.days, 30);
  const today = formatDate(new Date());
  if (!!input.startDate !== !!input.endDate) throw new HTTPException(400, { message: '请选择完整的统计日期区间' });
  const dates =
    input.startDate && input.endDate
      ? dateAxisRange(input.startDate, input.endDate < today ? input.endDate : today)
      : dateAxis(days);
  if (dates.length === 0) throw new HTTPException(400, { message: '统计日期区间无效' });
  const previousStart = new Date(Date.parse(dates[0]) - dates.length * DAY_MS).toISOString().slice(0, 10);
  const prevDates = buildDateAxis(previousStart, dates.length);
  const start = parseDateRangeStart(dates[0])!;
  const last = dates.at(-1)!;
  const endExclusive = last === today ? new Date() : new Date(parseDateRangeEnd(last)!.getTime() + 1);
  return { start, endExclusive, prevStart: parseDateRangeStart(previousStart)!, dates, prevDates };
}

/**
 * 带站点 / 应用 / 环境范围的新用户：按该范围内首次事件时间判断，避免画像全局口径污染筛选结果。
 *
 * 1M 事件 / 90 天压测：全历史 `MIN(created_at)` 约 0.25–0.30s；改为“窗口扫描 + NOT EXISTS”
 * 会为每个用户增加一次历史探测，反而约 0.67s。因此保留全历史聚合；到 10M 级或
 * 单用户事件密度显著上升时再评估按范围维护首见时间表。
 */
async function countScopedNewUsers(start: Date, end: Date, scope: OverviewRangeInput): Promise<number> {
  const where = buildWhere(
    ...analyticsEventScopeFilters(scope),
    isNotNull(userEvents.distinctId),
    analyticsEventScope(),
  );
  const rows = (await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM (
      SELECT ${userEvents.tenantId} AS tenant_id, ${userEvents.distinctId} AS distinct_id, MIN(${userEvents.createdAt}) AS first_at
      FROM ${userEvents}
      WHERE ${where}
      GROUP BY 1, 2
    ) u
    WHERE u.first_at >= ${start.toISOString()}::timestamptz
      AND u.first_at < ${end.toISOString()}::timestamptz
  `)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

export async function getOverview(input: OverviewRangeInput) {
  const { start, endExclusive, prevStart } = resolveRange(input);
  const now = new Date();
  const scoped = Boolean(input.siteId || input.appId || input.environment);

  const evScope = (s: Date, e: Date) =>
    buildWhere(
      and(gte(userEvents.createdAt, s), lt(userEvents.createdAt, e)),
      ...analyticsEventScopeFilters(input),
      analyticsEventScope(),
    );
  const sessScope = (s: Date, e: Date) =>
    buildWhere(
      and(gte(analyticsSessions.startedAt, s), lt(analyticsSessions.startedAt, e)),
      ...analyticsSessionScopeFilters(input),
      analyticsSessionScope(),
    );

  const eventAgg = (s: Date, e: Date) => {
    const where = evScope(s, e);
    return db
      .select({
        pv: sql<number>`COUNT(*) FILTER (WHERE ${userEvents.eventType} = 'page_view')::int`,
        uv: rangeUniqueVisitorsSql(where!),
        events: sql<number>`COUNT(*)::int`,
      })
      .from(userEvents)
      .where(where);
  };

  const sessionAgg = (s: Date, e: Date) =>
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        bounce: sql<number>`COUNT(*) FILTER (WHERE ${analyticsSessions.isBounce})::int`,
        avgDuration: sql<number | null>`AVG(${analyticsSessions.durationMs})::int`,
        avgPages: sql<number | null>`AVG(${analyticsSessions.pageCount})::numeric(10,2)`,
      })
      .from(analyticsSessions)
      .where(sessScope(s, e));

  const [cur, prev, sessCur, sessPrevRows, newUsers, activeRow] = await Promise.all([
    eventAgg(start, endExclusive),
    eventAgg(prevStart, start),
    sessionAgg(start, endExclusive),
    sessionAgg(prevStart, start),
    scoped
      ? countScopedNewUsers(start, endExclusive, input)
      : db.$count(
          analyticsUserProfiles,
          buildWhere(
            gte(analyticsUserProfiles.firstSeenAt, start),
            lt(analyticsUserProfiles.firstSeenAt, endExclusive),
            eq(analyticsUserProfiles.isTest, false),
            tenantScope(analyticsUserProfiles),
          ),
        ),
    db
      .select({ n: uniqueVisitors })
      .from(userEvents)
      .where(
        buildWhere(
          gte(userEvents.createdAt, new Date(now.getTime() - 5 * 60_000)),
          ...analyticsEventScopeFilters(input),
          analyticsEventScope(),
        ),
      ),
  ]);

  const c = cur[0];
  const p = prev[0];
  const sc = sessCur[0];
  const bounceRate = sc.total > 0 ? Math.round((Number(sc.bounce) / Number(sc.total)) * 1000) / 10 : 0;

  // 上一周期跳出率
  const [sessPrev] = sessPrevRows;
  const prevBounce = Number(sessPrev.total) > 0 ? (Number(sessPrev.bounce) / Number(sessPrev.total)) * 100 : 0;

  return {
    pv: Number(c.pv),
    uv: Number(c.uv),
    sessions: Number(sc.total),
    events: Number(c.events),
    newUsers,
    avgSessionMs: Number(sc.avgDuration ?? 0),
    bounceRate,
    avgPagesPerSession: Number(sc.avgPages ?? 0),
    pvDelta: pctDelta(Number(c.pv), Number(p.pv)),
    uvDelta: pctDelta(Number(c.uv), Number(p.uv)),
    sessionsDelta: pctDelta(Number(sc.total), Number(sessPrev.total)),
    bounceRateDelta: Math.round((bounceRate - prevBounce) * 10) / 10,
    activeNow: Number(activeRow[0]?.n ?? 0),
  };
}

const DAY_MS = 86_400_000;

/**
 * 近 5 分钟活跃的登录管理员数（与实时看板 activeNow 同窗口，只数登录用户）。
 * 供首页 dashboard「当前在线」使用，替代 Redis 令牌会话计数
 * （令牌会话在重复登录/未登出时持续累积，数值与真实在线严重背离）。
 */
export async function getActiveAdminUserCount(): Promise<number> {
  const [row] = await db
    .select({ n: countDistinct(userEvents.userId) })
    .from(userEvents)
    .where(
      buildWhere(
        and(gte(userEvents.createdAt, new Date(Date.now() - 5 * 60_000)), isNotNull(userEvents.userId)),
        analyticsEventScope(),
      ),
    );
  return Number(row?.n ?? 0);
}

/** 分析范围下拉：站点列表 + 事件中实际出现的应用 ID（不需要数据分析明细权限）。 */
export async function getScopeOptions() {
  const [sites, appRows] = await Promise.all([
    db
      .select({ id: analyticsSites.id, name: analyticsSites.name, appId: analyticsSites.appId })
      .from(analyticsSites)
      .where(tenantScope(analyticsSites))
      .orderBy(analyticsSites.name)
      .limit(200),
    db
      .select({ appId: userEvents.appId })
      .from(userEvents)
      .where(analyticsEventScope())
      .groupBy(userEvents.appId)
      .orderBy(userEvents.appId)
      .limit(100),
  ]);
  return {
    sites,
    appIds: [...new Set([...sites.map((site) => site.appId), ...appRows.map((row) => row.appId)])].sort(),
  };
}

export function dateAxis(days: number): string[] {
  return buildDateAxis(startOfRecentDays(days), days);
}

const TREND_METRICS = ['pv', 'uv', 'sessions', 'events'] as const;
type TrendMetric = (typeof TREND_METRICS)[number];
type TrendPoint = Record<TrendMetric, number>;

/** 起止日期（含端点）展开为日期轴，超长自动截断。 */
function dateAxisRange(startDate: string, endDate: string, maxDays = 365): string[] {
  const start = parseDateRangeStart(startDate);
  const end = parseDateRangeStart(endDate);
  if (!start || !end || end < start) return [];
  const n = (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS + 1;
  if (n > maxDays) throw new HTTPException(400, { message: `统计日期最多 ${maxDays} 天` });
  return buildDateAxis(start, n);
}

/** 按日期轴取每日指标：历史完整日读预聚合，今天与缺失日期回退原始表。 */
async function trendPointsForDates(
  dates: string[],
  scope?: { siteId?: number; appId?: string; environment?: AnalyticsEnvironment },
): Promise<Map<string, TrendPoint>> {
  const byDay = new Map<string, TrendPoint>();
  if (dates.length === 0) return byDay;
  const today = formatDate(new Date());
  const endExclusive = dates.at(-1) === today ? new Date() : new Date(parseDateRangeEnd(dates.at(-1)!)!.getTime() + 1);
  const scoped = Boolean(scope?.siteId || scope?.appId || scope?.environment);

  const rollupScope = rollupTenantScope();
  // 平台合计可能包含不同租户的缺失日期，按原始事实计算完整结果；站点/应用/环境筛选无法走 overall 聚合。
  const rollupRows =
    scoped || (config.multiTenantMode && !rollupScope)
      ? []
      : await db
          .select({
            statDate: analyticsDailyRollup.statDate,
            metric: analyticsDailyRollup.metric,
            value: sql<number>`SUM(${analyticsDailyRollup.value})`,
          })
          .from(analyticsDailyRollup)
          .where(
            buildWhere(
              and(
                eq(analyticsDailyRollup.dimType, 'overall'),
                gte(analyticsDailyRollup.statDate, dates[0]),
                lte(analyticsDailyRollup.statDate, dates[dates.length - 1]),
                inArray(analyticsDailyRollup.metric, [...TREND_METRICS]),
              ),
              rollupScope,
            ),
          )
          .groupBy(analyticsDailyRollup.statDate, analyticsDailyRollup.metric);

  for (const r of rollupRows) {
    const item = byDay.get(r.statDate) ?? { pv: 0, uv: 0, sessions: 0, events: 0 };
    item[r.metric as TrendMetric] = Number(r.value);
    byDay.set(r.statDate, item);
  }

  const missing = dates.filter((d) => d === today || !byDay.has(d));
  if (missing.length > 0) {
    const rawStart = parseDateRangeStart(missing[0]) ?? new Date();
    const where = buildWhere(
      and(gte(userEvents.createdAt, rawStart), lt(userEvents.createdAt, endExclusive)),
      ...analyticsEventScopeFilters(scope ?? {}),
      analyticsEventScope(),
    );
    const missingSet = new Set(missing);
    // UV 单独做「日 + tenant + distinct」哈希聚合：与 PV/事件数混在一个 Aggregate 时
    // 会退化为排序聚合，30 天范围需要排序数十万字符串。tenant_id 保留在分组里，
    // 与 uniqueVisitors 的平台跨租户口径一致。
    const [rows, uvRows, sessions] = await Promise.all([
      db
        .select({
          day: localDate(userEvents.createdAt),
          pv: sql<number>`COUNT(*) FILTER (WHERE ${userEvents.eventType} = 'page_view')::int`,
          events: sql<number>`COUNT(*)::int`,
        })
        .from(userEvents)
        .where(where)
        .groupBy(sql`1`),
      db.execute(dailyUniqueVisitorsSql(where!)) as unknown as Promise<Array<{ day: string; uv: number }>>,
      db
        .select({ day: localDate(analyticsSessions.startedAt), n: sql<number>`COUNT(*)::int` })
        .from(analyticsSessions)
        .where(
          buildWhere(
            gte(analyticsSessions.startedAt, rawStart),
            lt(analyticsSessions.startedAt, endExclusive),
            ...analyticsSessionScopeFilters(scope ?? {}),
            analyticsSessionScope(),
          ),
        )
        .groupBy(sql`1`),
    ]);

    for (const r of rows) {
      if (!missingSet.has(r.day)) continue;
      byDay.set(r.day, { pv: Number(r.pv), uv: 0, sessions: 0, events: Number(r.events) });
    }
    for (const r of uvRows) {
      if (!missingSet.has(r.day)) continue;
      const item = byDay.get(r.day) ?? { pv: 0, uv: 0, sessions: 0, events: 0 };
      byDay.set(r.day, { ...item, uv: Number(r.uv) });
    }
    for (const r of sessions) {
      if (!missingSet.has(r.day)) continue;
      const item = byDay.get(r.day) ?? { pv: 0, uv: 0, sessions: 0, events: 0 };
      byDay.set(r.day, { ...item, sessions: Number(r.n) });
    }
  }
  return byDay;
}

function buildTrendSeries(dates: string[], byDay: Map<string, TrendPoint>) {
  const pick = (key: TrendMetric) => dates.map((d) => Number(byDay.get(d)?.[key] ?? 0));
  return [
    { key: 'pv', name: '浏览量(PV)', data: pick('pv') },
    { key: 'uv', name: '访客数(UV)', data: pick('uv') },
    { key: 'sessions', name: '会话数', data: pick('sessions') },
    { key: 'events', name: '事件数', data: pick('events') },
  ];
}

export interface TrendsInput {
  days?: unknown;
  startDate?: string;
  endDate?: string;
  compare?: boolean;
  siteId?: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
}

export async function getTrends(input: TrendsInput) {
  const { dates, prevDates } = resolveRange(input);

  const byDay = await trendPointsForDates(dates, input);
  const result: {
    dates: string[];
    series: ReturnType<typeof buildTrendSeries>;
    compare?: { dates: string[]; series: ReturnType<typeof buildTrendSeries> };
  } = { dates, series: buildTrendSeries(dates, byDay) };

  if (input.compare) {
    const prevByDay = await trendPointsForDates(prevDates, input);
    result.compare = { dates: prevDates, series: buildTrendSeries(prevDates, prevByDay) };
  }
  return result;
}

// ════════════════════════════════════════════════════════════════════════════
// 页面停留 / 功能使用 / 热力图 / 用户统计
// ════════════════════════════════════════════════════════════════════════════

/**
 * 分组总数：分页列表的 total 必须是**分组后的行数**，而不是 db.$count 的原始事件数。
 * 直接用事件数会让页码算多出十几倍，翻到后面全是空页。
 */
async function countGroups(groupExpr: SQL, where?: SQL): Promise<number> {
  const rows = (await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM (
      SELECT 1 FROM ${userEvents} ${where ? sql`WHERE ${where}` : sql``} GROUP BY ${groupExpr}
    ) g
  `)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

function countDistinctGroups(column: PgColumn, where?: SQL): Promise<number> {
  return countGroups(sql`${column}`, where);
}

export async function getPageStats(q: QueryOutputOf<typeof analyticsContract.pageStats>) {
  const days = clampDays(q.days, 30);
  const { page, pageSize } = q;
  const start = startOfDaysAgo(days);
  const where = buildWhere(
    and(eq(userEvents.eventType, 'page_leave'), isNotNull(userEvents.durationMs), gte(userEvents.createdAt, start)),
    analyticsEventScope(),
  );

  const pageStatsMetrics = {
    visits: sql<number>`COUNT(*)::integer`,
    avgMs: sql<number | null>`ROUND(AVG(${userEvents.durationMs}))::integer`,
    medianMs: sql<number | null>`(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${userEvents.durationMs}))::integer`,
    p90Ms: sql<number | null>`(PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY ${userEvents.durationMs}))::integer`,
  };
  const pageStatsOrder = q.sortBy
    ? sql`${pageStatsMetrics[q.sortBy]} ${q.sortOrder === 'asc' ? sql`ASC` : sql`DESC`} NULLS LAST`
    : sql`COUNT(*) DESC`;

  const [rows, totals, total] = await Promise.all([
    withPagination(
      db
        .select({
          pagePath: userEvents.pagePath,
          pageTitle: sql<string | null>`MAX(${userEvents.pageTitle})`,
          ...pageStatsMetrics,
        })
        .from(userEvents)
        .where(where)
        .groupBy(userEvents.pagePath)
        .orderBy(pageStatsOrder, userEvents.pagePath)
        .$dynamic(),
      page,
      pageSize,
    ),
    db
      .select({
        totalVisits: sql<number>`COUNT(*)::int`,
        avgDwellMs: sql<number | null>`ROUND(AVG(${userEvents.durationMs}))::int`,
      })
      .from(userEvents)
      .where(where),
    countDistinctGroups(userEvents.pagePath, where),
  ]);

  const list = rows.map((r) => ({
    pagePath: r.pagePath,
    pageTitle: r.pageTitle,
    visits: Number(r.visits),
    avgMs: r.avgMs == null ? null : Number(r.avgMs),
    medianMs: r.medianMs == null ? null : Number(r.medianMs),
    p90Ms: r.p90Ms == null ? null : Number(r.p90Ms),
  }));
  return {
    list,
    total,
    page,
    pageSize,
    totalVisits: Number(totals[0]?.totalVisits ?? 0),
    avgDwellMs: totals[0]?.avgDwellMs == null ? null : Number(totals[0].avgDwellMs),
  };
}

export async function getFeatureStats(q: QueryOutputOf<typeof analyticsContract.featureStats>) {
  const days = clampDays(q.days, 30);
  const { page, pageSize } = q;
  const start = startOfDaysAgo(days);
  const where = buildWhere(
    eq(userEvents.eventType, 'feature_use'),
    isNotNull(userEvents.elementKey),
    gte(userEvents.createdAt, start),
    q.pagePath ? eq(userEvents.pagePath, q.pagePath) : undefined,
    analyticsEventScope(),
  );

  const [rows, totalEvents, total] = await Promise.all([
    withPagination(
      db
        .select({
          pagePath: userEvents.pagePath,
          elementKey: sql<string>`MAX(${userEvents.elementKey})`,
          elementLabel: sql<string | null>`MAX(${userEvents.elementLabel})`,
          componentArea: sql<string | null>`MAX(${userEvents.componentArea})`,
          count: sql<number>`COUNT(*)::integer`,
        })
        .from(userEvents)
        .where(where)
        .groupBy(userEvents.pagePath, userEvents.elementKey)
        .orderBy(
          q.sortBy === 'count' && q.sortOrder === 'asc' ? sql`COUNT(*) ASC` : sql`COUNT(*) DESC`,
          userEvents.pagePath,
          userEvents.elementKey,
        )
        .$dynamic(),
      page,
      pageSize,
    ),
    db.$count(userEvents, where),
    countGroups(sql`${userEvents.pagePath}, ${userEvents.elementKey}`, where),
  ]);

  const list = rows.map((r) => ({
    pagePath: r.pagePath,
    elementKey: r.elementKey,
    elementLabel: r.elementLabel,
    componentArea: r.componentArea,
    count: Number(r.count),
  }));
  return { list, total, page, pageSize, totalEvents };
}
