import { and, asc, eq, gte, lt, isNotNull, sql, desc } from 'drizzle-orm';
import { db } from '../../db';
import { buildListResult } from '../../lib/list-query';
import { userEvents, analyticsSessions, analyticsDailyRollup } from '../../db/schema';
import type { PaginationQuery, QueryOutputOf } from '@zenith/shared/core';
import type { AnalyticsEnvironment } from '@zenith/shared/analytics';
import {
  analyticsContract,
  ANALYTICS_DEVICE_TYPE_LABELS,
  ANALYTICS_ENVIRONMENT_LABELS,
} from '@zenith/shared/analytics';
import { tenantScope } from '../../lib/tenant';
import { buildWhere, dateRangeConditions, withPagination, keywordCondition } from '../../lib/where-helpers';
import { formatDateTime, formatDate, APP_TIME_ZONE, startOfDayAgo } from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';
import { clampDays, startOfDaysAgo } from '../../lib/analytics-helpers';
import { rollupTenantScope } from './analytics-rollup.service';
import { analyticsEventScope, analyticsEventScopeFilters } from './analytics-scope';
import { uniqueVisitors, uniqueEventSessions } from './ingest';

// ════════════════════════════════════════════════════════════════════════════
// 性能（Web Vitals）
// ════════════════════════════════════════════════════════════════════════════

export async function getPerfStats(q: QueryOutputOf<typeof analyticsContract.perfStats>) {
  const days = clampDays(q.days, 30);
  const start = startOfDaysAgo(days);
  const baseWhere = buildWhere(
    and(
      eq(userEvents.eventType, 'perf'),
      isNotNull(userEvents.metricName),
      isNotNull(userEvents.metricValue),
      gte(userEvents.createdAt, start),
    ),
    q.siteId ? eq(userEvents.siteId, q.siteId) : undefined,
    q.appId ? eq(userEvents.appId, q.appId) : undefined,
    q.environment ? eq(userEvents.environment, q.environment) : undefined,
    q.deviceType ? eq(userEvents.deviceType, q.deviceType) : undefined,
    q.pagePath ? eq(userEvents.pagePath, q.pagePath) : undefined,
    analyticsEventScope(),
  );
  const groupExpr =
    q.groupBy === 'route'
      ? sql<string>`COALESCE(${userEvents.pagePath}, '')`
      : q.groupBy === 'device'
        ? sql<string>`COALESCE(${userEvents.deviceType}::text, 'unknown')`
        : q.groupBy === 'app'
          ? sql<string>`${userEvents.appId}`
          : q.groupBy === 'environment'
            ? sql<string>`${userEvents.environment}`
            : sql<string>`COALESCE(${userEvents.sdkVersion}, 'unknown')`;

  const groupMetrics = {
    count: sql<number>`COUNT(*)::int`,
    p75: sql<
      number | null
    >`ROUND((PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
    p90: sql<
      number | null
    >`ROUND((PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
    p99: sql<
      number | null
    >`ROUND((PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
  };
  const groupOrder = q.sortOrder === 'asc' ? sql`ASC` : sql`DESC`;

  const [rows, groupRows, seriesRows] = await Promise.all([
    db
      .select({
        metricName: userEvents.metricName,
        count: sql<number>`COUNT(*)::int`,
        avg: sql<number | null>`ROUND(AVG(${userEvents.metricValue})::numeric, 2)`,
        p75: sql<
          number | null
        >`ROUND((PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
        p90: sql<
          number | null
        >`ROUND((PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
        p99: sql<
          number | null
        >`ROUND((PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
      })
      .from(userEvents)
      .where(baseWhere)
      .groupBy(userEvents.metricName),
    db
      .select({
        key: groupExpr,
        ...groupMetrics,
        avg: sql<number | null>`ROUND(AVG(${userEvents.metricValue})::numeric, 2)`,
      })
      .from(userEvents)
      .where(buildWhere(baseWhere, eq(userEvents.metricName, q.metric)))
      .groupBy(groupExpr)
      .orderBy(sql`${groupMetrics[q.sortBy ?? 'count']} ${groupOrder} NULLS LAST`, groupExpr)
      .limit(30),
    db
      .select({
        date: localDate(userEvents.createdAt),
        count: sql<number>`COUNT(*)::int`,
        p75: sql<
          number | null
        >`ROUND((PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
      })
      .from(userEvents)
      .where(buildWhere(baseWhere, eq(userEvents.metricName, q.metric)))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
  ]);

  const { perfRating } = await import('../../lib/analytics-helpers');
  const toNumber = (value: number | string | null) => (value == null ? null : Number(value));
  return {
    items: rows.map((r) => {
      const p75 = toNumber(r.p75);
      return {
        metricName: r.metricName ?? '',
        count: Number(r.count),
        avg: toNumber(r.avg),
        p75,
        p90: toNumber(r.p90),
        p99: toNumber(r.p99),
        rating: perfRating(r.metricName ?? '', p75 ?? 0),
      };
    }),
    metric: q.metric,
    groupBy: q.groupBy,
    groups: groupRows.map((r) => {
      const key = r.key ?? '';
      const p75 = toNumber(r.p75);
      return {
        key,
        label: perfGroupLabel(q.groupBy, key),
        count: Number(r.count),
        avg: toNumber(r.avg),
        p75,
        p90: toNumber(r.p90),
        p99: toNumber(r.p99),
        rating: perfRating(q.metric, p75 ?? 0),
      };
    }),
    series: seriesRows.map((r) => ({
      date: r.date,
      count: Number(r.count),
      p75: toNumber(r.p75),
    })),
  };
}

export function perfGroupLabel(
  groupBy: QueryOutputOf<typeof analyticsContract.perfStats>['groupBy'],
  key: string,
): string {
  if (groupBy === 'device')
    return ANALYTICS_DEVICE_TYPE_LABELS[key as keyof typeof ANALYTICS_DEVICE_TYPE_LABELS] ?? key;
  if (groupBy === 'environment')
    return ANALYTICS_ENVIRONMENT_LABELS[key as keyof typeof ANALYTICS_ENVIRONMENT_LABELS] ?? key;
  if (groupBy === 'route') return key || '/';
  if (groupBy === 'version') return key === 'unknown' ? '未知版本' : key;
  return key;
}

// ════════════════════════════════════════════════════════════════════════════
// 实时
// ════════════════════════════════════════════════════════════════════════════

export async function getRealtime(q: { siteId?: number; appId?: string; environment?: AnalyticsEnvironment } = {}) {
  const now = Date.now();
  const last5 = new Date(now - 5 * 60_000);
  const last30 = new Date(now - 30 * 60_000);
  const last1 = new Date(now - 60_000);

  const [active, pv30, ev1, topPages, recent, perMin] = await Promise.all([
    db
      .select({ n: uniqueVisitors })
      .from(userEvents)
      .where(buildWhere(gte(userEvents.createdAt, last5), ...analyticsEventScopeFilters(q), analyticsEventScope())),
    db.$count(
      userEvents,
      buildWhere(
        and(eq(userEvents.eventType, 'page_view'), gte(userEvents.createdAt, last30)),
        ...analyticsEventScopeFilters(q),
        analyticsEventScope(),
      ),
    ),
    db.$count(
      userEvents,
      buildWhere(gte(userEvents.createdAt, last1), ...analyticsEventScopeFilters(q), analyticsEventScope()),
    ),
    db
      .select({
        pagePath: userEvents.pagePath,
        pageTitle: sql<string | null>`MAX(${userEvents.pageTitle})`,
        active: uniqueEventSessions,
      })
      .from(userEvents)
      .where(
        buildWhere(
          and(eq(userEvents.eventType, 'page_view'), gte(userEvents.createdAt, last30)),
          analyticsEventScope(),
        ),
      )
      .groupBy(userEvents.pagePath)
      .orderBy(desc(uniqueEventSessions))
      .limit(8),
    db
      .select({
        eventType: userEvents.eventType,
        eventName: userEvents.eventName,
        pagePath: userEvents.pagePath,
        username: userEvents.username,
        createdAt: userEvents.createdAt,
      })
      .from(userEvents)
      .where(buildWhere(gte(userEvents.createdAt, last30), analyticsEventScope()))
      .orderBy(desc(userEvents.createdAt))
      .limit(20),
    db
      .select({
        minute: sql<string>`to_char(timezone(${APP_TIME_ZONE}, ${userEvents.createdAt}), 'HH24:MI')`,
        events: sql<number>`COUNT(*)::int`,
      })
      .from(userEvents)
      .where(buildWhere(gte(userEvents.createdAt, last30), analyticsEventScope()))
      .groupBy(sql`1`)
      .orderBy(sql`min(${userEvents.createdAt})`),
  ]);

  return {
    activeUsers: Number(active[0]?.n ?? 0),
    pageViewsLast30Min: pv30,
    eventsLastMinute: ev1,
    topPages: topPages.map((p) => ({ pagePath: p.pagePath, pageTitle: p.pageTitle, active: Number(p.active) })),
    recentEvents: recent.map((r) => ({
      eventType: r.eventType,
      eventName: r.eventName,
      pagePath: r.pagePath,
      username: r.username,
      createdAt: formatDateTime(r.createdAt),
    })),
    perMinute: perMin.map((m) => ({ minute: m.minute, events: Number(m.events) })),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 事件列表 / 详情 / 清理
// ════════════════════════════════════════════════════════════════════════════

/** 事件列表筛选：字段由契约派生，时间范围由路由 / 导出定义经 parseDateRangeStart / End 预解析为 Date */
export type EventListFilter = Omit<
  QueryOutputOf<typeof analyticsContract.events>,
  'page' | 'pageSize' | 'startTime' | 'endTime'
> & { startTime?: Date; endTime?: Date };

export type EventListQuery = EventListFilter & PaginationQuery;

function buildEventListWhere(q: EventListFilter) {
  return buildWhere(
    q.eventType ? eq(userEvents.eventType, q.eventType) : undefined,
    q.eventName ? eq(userEvents.eventName, q.eventName) : undefined,
    keywordCondition(q.username, [userEvents.username]),
    keywordCondition(q.pagePath, [userEvents.pagePath]),
    q.deviceType ? eq(userEvents.deviceType, q.deviceType) : undefined,
    ...dateRangeConditions(userEvents.createdAt, q.startTime, q.endTime),
    tenantScope(userEvents),
  );
}

export async function listAnalyticsEvents(q: EventListQuery) {
  const { page, pageSize } = q;
  const where = buildEventListWhere(q);

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(userEvents, where),
    rows: () =>
      withPagination(
        db
          .select({
            id: userEvents.id,
            userId: userEvents.userId,
            username: userEvents.username,
            eventType: userEvents.eventType,
            eventName: userEvents.eventName,
            pagePath: userEvents.pagePath,
            pageTitle: userEvents.pageTitle,
            elementKey: userEvents.elementKey,
            elementLabel: userEvents.elementLabel,
            componentArea: userEvents.componentArea,
            durationMs: userEvents.durationMs,
            browser: userEvents.browser,
            os: userEvents.os,
            deviceType: userEvents.deviceType,
            region: userEvents.region,
            sessionId: userEvents.sessionId,
            createdAt: userEvents.createdAt,
            memberId: userEvents.memberId,
            source: userEvents.source,
            appId: userEvents.appId,
            environment: userEvents.environment,
            isTest: userEvents.isTest,
            properties: userEvents.properties,
          })
          .from(userEvents)
          .where(where)
          .orderBy(
            ...(q.sortBy
              ? [
                  sql`${q.sortOrder === 'asc' ? asc(userEvents[q.sortBy]) : desc(userEvents[q.sortBy])} nulls last`,
                  desc(userEvents.id),
                ]
              : [desc(userEvents.createdAt), desc(userEvents.id)]),
          )
          .$dynamic(),
        page,
        pageSize,
      ),
    map: ({ properties, ...r }) => {
      // $api 事件行内摘要：免去逐条点开详情排查接口问题
      const props = (properties ?? null) as { url?: unknown; status?: unknown } | null;
      const isApi = r.eventType === 'api_request';
      return {
        ...r,
        createdAt: formatDateTime(r.createdAt),
        apiUrl: isApi && typeof props?.url === 'string' ? props.url.slice(0, 512) : null,
        apiStatus: isApi && typeof props?.status === 'number' ? props.status : null,
      };
    },
  });
}

export async function getEventDetail(id: number) {
  const where = buildWhere(eq(userEvents.id, id), tenantScope(userEvents));
  const [r] = await db.select().from(userEvents).where(where).limit(1);
  if (!r) return null;
  return {
    id: r.id,
    userId: r.userId,
    username: r.username,
    eventType: r.eventType,
    eventName: r.eventName,
    pagePath: r.pagePath,
    pageTitle: r.pageTitle,
    elementKey: r.elementKey,
    elementLabel: r.elementLabel,
    componentArea: r.componentArea,
    durationMs: r.durationMs,
    browser: r.browser,
    os: r.os,
    deviceType: r.deviceType,
    region: r.region,
    sessionId: r.sessionId,
    createdAt: formatDateTime(r.createdAt),
    distinctId: r.distinctId,
    anonymousId: r.anonymousId,
    scrollDepth: r.scrollDepth,
    properties: r.properties ?? null,
    referrer: r.referrer,
    utmSource: r.utmSource,
    utmMedium: r.utmMedium,
    utmCampaign: r.utmCampaign,
    browserVersion: r.browserVersion,
    osVersion: r.osVersion,
    screenW: r.screenW,
    screenH: r.screenH,
    language: r.language,
    userAgent: r.userAgent,
    ip: r.ip,
    country: r.country,
    city: r.city,
    metricName: r.metricName,
    metricValue: r.metricValue,
    memberId: r.memberId,
    source: r.source,
    appId: r.appId,
    environment: r.environment,
    isTest: r.isTest,
    sdkVersion: r.sdkVersion,
  };
}

export async function listEventsForExport(q: EventListFilter, max = 50_000) {
  const where = buildEventListWhere(q);
  const rows = await db
    .select({
      id: userEvents.id,
      username: userEvents.username,
      eventType: userEvents.eventType,
      eventName: userEvents.eventName,
      pagePath: userEvents.pagePath,
      pageTitle: userEvents.pageTitle,
      elementLabel: userEvents.elementLabel,
      componentArea: userEvents.componentArea,
      durationMs: userEvents.durationMs,
      browser: userEvents.browser,
      os: userEvents.os,
      deviceType: userEvents.deviceType,
      region: userEvents.region,
      createdAt: userEvents.createdAt,
      memberId: userEvents.memberId,
      source: userEvents.source,
      appId: userEvents.appId,
      environment: userEvents.environment,
    })
    .from(userEvents)
    .where(where)
    .orderBy(desc(userEvents.createdAt))
    .limit(max + 1);
  return rows.map((r) => ({ ...r, createdAt: formatDateTime(r.createdAt) }));
}

export async function countEventsForExport(q: EventListFilter): Promise<number> {
  return db.$count(userEvents, buildEventListWhere(q));
}

export async function cleanAnalyticsEvents(days: number): Promise<number> {
  const cutoff = days > 0 ? startOfDayAgo(days) : null;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('zenith:analytics-rollup'))`);
    const result = await tx
      .delete(userEvents)
      .where(
        buildWhere(
          cutoff ? lt(userEvents.createdAt, cutoff) : undefined,
          tenantScope(userEvents),
          sql`NOT COALESCE(${userEvents.properties} @> '{"cmsSchemaVersion":2,"trustedCms":true}'::jsonb, false)`,
        ),
      );
    await tx.delete(analyticsSessions).where(
      buildWhere(
        cutoff ? lt(analyticsSessions.endedAt, cutoff) : undefined,
        tenantScope(analyticsSessions),
        sql`NOT EXISTS (SELECT 1 FROM ${userEvents}
        WHERE ${userEvents.tenantId} IS NOT DISTINCT FROM ${analyticsSessions.tenantId}
        AND ${userEvents.sessionId} = ${analyticsSessions.sessionId})`,
      ),
    );
    await tx
      .delete(analyticsDailyRollup)
      .where(
        buildWhere(cutoff ? lt(analyticsDailyRollup.statDate, formatDate(cutoff)) : undefined, rollupTenantScope()),
      );
    return (result as unknown as { count: number }).count ?? 0;
  });
}
