import { and, asc, eq, gte, isNotNull, sql, desc, inArray } from 'drizzle-orm';
import { type PgColumn } from 'drizzle-orm/pg-core';
import { db } from '../../db';
import { buildListResult } from '../../lib/list-query';
import { userEvents, analyticsSessions, analyticsUserProfiles } from '../../db/schema';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { AnalyticsEventSource, AnalyticsDeviceType, AnalyticsEnvironment } from '@zenith/shared/analytics';
import { ANALYTICS_RAGE_CLICK_EVENT, ANALYTICS_PATH_EXIT_PAGE, analyticsContract } from '@zenith/shared/analytics';
import { exactTenantCondition, tenantScope } from '../../lib/tenant';
import { requireRow } from '../../lib/db-assert';
import { buildWhere, withPagination, keywordCondition } from '../../lib/where-helpers';
import { formatNullableDateTime, formatDateTime } from '../../lib/datetime';
import { clampDays, clampLimit, startOfDaysAgo } from '../../lib/analytics-helpers';
import { analyticsEventScope, analyticsSessionScope, analyticsEventScopeFilters } from './analytics-scope';
import { uniqueVisitors, uniqueEventSessions } from './ingest';

const HEATMAP_EVENT_TYPES = ['area_click', 'feature_use'] as const;
const HEATMAP_BINS = 50;
const HEATMAP_BIN_SIZE = 100 / HEATMAP_BINS;
const HEATMAP_TOP_ELEMENT_LIMIT = 10;
const HEATMAP_RAGE_CLICK_LIMIT = 10;

export interface HeatmapQuery {
  pagePath: string;
  componentArea?: string;
  days?: number;
  deviceType?: AnalyticsDeviceType;
  source?: AnalyticsEventSource;
  siteId?: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
}

export async function getHeatmapData(q: HeatmapQuery) {
  const days = clampDays(q.days, 30);
  const start = startOfDaysAgo(days);
  // 页面级基础条件：设备/来源筛选同时作用于点击落点与挫败点击。
  // 落点坐标是视口百分比，桌面与移动端混算会让分布失真，因此设备筛选是正确性需求而非装饰。
  const pageConditions = [eq(userEvents.pagePath, q.pagePath), gte(userEvents.createdAt, start)];
  if (q.deviceType) pageConditions.push(eq(userEvents.deviceType, q.deviceType));
  if (q.source) pageConditions.push(eq(userEvents.source, q.source));

  // componentArea 为空 = 全页模式：聚合该页所有带坐标的点击（含 autocapture 视口坐标）
  const clickConditions = [
    ...pageConditions,
    inArray(userEvents.eventType, [...HEATMAP_EVENT_TYPES]),
    isNotNull(userEvents.clickX),
    isNotNull(userEvents.clickY),
  ];
  if (q.componentArea) clickConditions.push(eq(userEvents.componentArea, q.componentArea));
  const clickWhere = buildWhere(...clickConditions, ...analyticsEventScopeFilters(q), analyticsEventScope());

  // 元素排行不依赖坐标（与「功能使用」统计同口径）：无坐标的点击也计入榜单，
  // avgX/avgY 仅对有坐标的行取平均（FILTER），全部无坐标时为 null
  const elementConditions = [
    ...pageConditions,
    inArray(userEvents.eventType, [...HEATMAP_EVENT_TYPES]),
    isNotNull(userEvents.elementKey),
  ];
  if (q.componentArea) elementConditions.push(eq(userEvents.componentArea, q.componentArea));
  const elementWhere = buildWhere(...elementConditions, ...analyticsEventScopeFilters(q), analyticsEventScope());

  const binX = sql<number>`LEAST(FLOOR(${userEvents.clickX} / ${HEATMAP_BIN_SIZE}), ${HEATMAP_BINS - 1})::int`;
  const binY = sql<number>`LEAST(FLOOR(${userEvents.clickY} / ${HEATMAP_BIN_SIZE}), ${HEATMAP_BINS - 1})::int`;
  // 分组内出现最多的取值；MODE 对 NULL 的处理依版本而异，显式 FILTER 保证只统计非空行
  const dominant = (col: PgColumn) =>
    sql<string | null>`MODE() WITHIN GROUP (ORDER BY ${col}) FILTER (WHERE ${col} IS NOT NULL)`;
  const dominantLabel = dominant(userEvents.elementLabel);

  const [binRows, totalRows, elementRows, rageRows] = await Promise.all([
    // 分箱在 SQL 侧完成，避免取前 N 行再内存分箱在数据量大时静默丢点。
    // GROUP BY 用序号引用 select 列：drizzle 在 select 与 groupBy 中渲染的列限定不一致，
    // 重复表达式会被 PG 判为「未出现在 GROUP BY 中」（42803）
    db
      .select({
        cx: binX,
        cy: binY,
        value: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        topLabel: dominantLabel,
        topElementKey: dominant(userEvents.elementKey),
        topArea: dominant(userEvents.componentArea),
      })
      .from(userEvents)
      .where(clickWhere)
      .groupBy(sql`1, 2`),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        uniqueSessions: uniqueEventSessions,
      })
      .from(userEvents)
      .where(clickWhere),
    db
      .select({
        elementKey: userEvents.elementKey,
        elementLabel: dominantLabel,
        componentArea: sql<string | null>`MAX(${userEvents.componentArea})`,
        count: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        avgX: sql<number | null>`ROUND(AVG(${userEvents.clickX}) FILTER (WHERE ${userEvents.clickX} IS NOT NULL)::numeric, 1)::float8`,
        avgY: sql<number | null>`ROUND(AVG(${userEvents.clickY}) FILTER (WHERE ${userEvents.clickY} IS NOT NULL)::numeric, 1)::float8`,
      })
      .from(userEvents)
      .where(elementWhere)
      .groupBy(userEvents.elementKey)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(HEATMAP_TOP_ELEMENT_LIMIT),
    // 挫败点击事件不带坐标与区域，只按页面 + 设备/来源筛选
    db
      .select({
        elementKey: userEvents.elementKey,
        elementLabel: dominantLabel,
        count: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        lastAt: sql<Date | null>`MAX(${userEvents.createdAt})`,
      })
      .from(userEvents)
      .where(
        buildWhere(
          and(...pageConditions, eq(userEvents.eventType, 'custom'), eq(userEvents.eventName, ANALYTICS_RAGE_CLICK_EVENT)),
          analyticsEventScope(),
        ),
      )
      .groupBy(userEvents.elementKey)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(HEATMAP_RAGE_CLICK_LIMIT),
  ]);

  // rage click 事件不带坐标，无法直接落到分箱；按主元素 key 关联，把榜单与落点图对上
  const rageElementKeys = new Set(rageRows.map((r) => r.elementKey).filter((key): key is string => !!key));

  const points = binRows.map((r) => {
    const value = Number(r.value);
    const binUsers = Number(r.uniqueUsers);
    return {
      x: Number(r.cx) * HEATMAP_BIN_SIZE + HEATMAP_BIN_SIZE / 2,
      y: Number(r.cy) * HEATMAP_BIN_SIZE + HEATMAP_BIN_SIZE / 2,
      value,
      topLabel: r.topLabel,
      topElementKey: r.topElementKey,
      topArea: r.topArea,
      uniqueUsers: binUsers,
      repeatRate: binUsers > 0 ? Math.round((value / binUsers) * 10) / 10 : 0,
      rage: !!r.topElementKey && rageElementKeys.has(r.topElementKey),
    };
  });

  const total = Number(totalRows[0]?.total ?? 0);
  const uniqueUsers = Number(totalRows[0]?.uniqueUsers ?? 0);
  const uniqueSessions = Number(totalRows[0]?.uniqueSessions ?? 0);

  return {
    pagePath: q.pagePath,
    componentArea: q.componentArea ?? '',
    points,
    total,
    uniqueUsers,
    uniqueSessions,
    avgClicksPerUser: uniqueUsers > 0 ? Math.round((total / uniqueUsers) * 10) / 10 : 0,
    topElements: elementRows.map((r) => ({
      elementKey: r.elementKey ?? '',
      elementLabel: r.elementLabel,
      componentArea: r.componentArea,
      count: Number(r.count),
      uniqueUsers: Number(r.uniqueUsers),
      avgX: r.avgX == null ? null : Number(r.avgX),
      avgY: r.avgY == null ? null : Number(r.avgY),
    })),
    rageClicks: rageRows.map((r) => ({
      elementKey: r.elementKey,
      elementLabel: r.elementLabel,
      count: Number(r.count),
      uniqueUsers: Number(r.uniqueUsers),
      lastAt: formatNullableDateTime(r.lastAt),
    })),
  };
}

export async function getHeatmapPageList(q: QueryOutputOf<typeof analyticsContract.heatmapPages>) {
  const days = clampDays(q.days, 30);
  const start = startOfDaysAgo(days);
  const where = buildWhere(
    and(inArray(userEvents.eventType, [...HEATMAP_EVENT_TYPES]), isNotNull(userEvents.clickX), isNotNull(userEvents.pagePath), gte(userEvents.createdAt, start)),
    analyticsEventScope(),
  );
  const rows = await db
    .select({ pagePath: userEvents.pagePath, pageTitle: sql<string | null>`MAX(${userEvents.pageTitle})`, componentArea: userEvents.componentArea })
    .from(userEvents)
    .where(where)
    .groupBy(userEvents.pagePath, userEvents.componentArea)
    .orderBy(userEvents.pagePath);

  const pageMap = new Map<string, { pagePath: string; pageTitle: string | null; areas: Set<string> }>();
  for (const r of rows) {
    if (!pageMap.has(r.pagePath)) pageMap.set(r.pagePath, { pagePath: r.pagePath, pageTitle: r.pageTitle, areas: new Set() });
    if (r.componentArea) pageMap.get(r.pagePath)!.areas.add(r.componentArea);
  }
  return { pages: Array.from(pageMap.values()).map((p) => ({ pagePath: p.pagePath, pageTitle: p.pageTitle, areas: Array.from(p.areas) })) };
}

export async function getUserStats(q: QueryOutputOf<typeof analyticsContract.userStats>) {
  const days = clampDays(q.days, 30);
  const { page, pageSize } = q;
  const start = startOfDaysAgo(days);
  const where = buildWhere(gte(userEvents.createdAt, start), isNotNull(userEvents.distinctId), ...analyticsEventScopeFilters(q), analyticsEventScope());
  // 聚合指标单点定义：select 投影与 ORDER BY 共用同一表达式，分页在排序后截取
  const userStatsMetrics = {
    totalEvents: sql<number>`COUNT(*)::integer`,
    pageViews: sql<number>`SUM(CASE WHEN ${userEvents.eventType} = 'page_view' THEN 1 ELSE 0 END)::integer`,
    uniquePages: sql<number>`COUNT(DISTINCT ${userEvents.pagePath}) FILTER (WHERE ${userEvents.eventType} = 'page_view')::int`,
    featureUses: sql<number>`SUM(CASE WHEN ${userEvents.eventType} = 'feature_use' THEN 1 ELSE 0 END)::integer`,
    totalDwellMs: sql<number | null>`SUM(CASE WHEN ${userEvents.eventType} = 'page_leave' THEN ${userEvents.durationMs} ELSE NULL END)::bigint`,
    lastActiveAt: sql<Date | null>`MAX(${userEvents.createdAt})`,
  };
  const userStatsOrder = q.sortBy
    ? sql`${userStatsMetrics[q.sortBy]} ${q.sortOrder === 'asc' ? sql`ASC` : sql`DESC`} NULLS LAST`
    : sql`COUNT(*) DESC`;

  return buildListResult({
    page,
    pageSize,
    count: () => db
      .select({
        total: sql<number>`COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.distinctId}))::int`,
      })
      .from(userEvents)
      .where(where)
      .then((r) => Number(r[0]?.total ?? 0)),
    rows: () => withPagination(
      db
        .select({
          tenantId: userEvents.tenantId,
          distinctId: userEvents.distinctId,
          userId: sql<number | null>`COALESCE(MAX(${analyticsUserProfiles.userId}), MAX(${userEvents.userId}))`,
          memberId: sql<number | null>`COALESCE(MAX(${analyticsUserProfiles.memberId}), MAX(${userEvents.memberId}))`,
          username: sql<string | null>`COALESCE(MAX(${analyticsUserProfiles.displayName}), MAX(${userEvents.username}))`,
          ...userStatsMetrics,
        })
        .from(userEvents)
        .leftJoin(analyticsUserProfiles, sql`${analyticsUserProfiles.tenantId} IS NOT DISTINCT FROM ${userEvents.tenantId}
          AND ${analyticsUserProfiles.distinctId} = ${userEvents.distinctId}`)
        .where(where)
        .groupBy(userEvents.tenantId, userEvents.distinctId)
        .orderBy(userStatsOrder, userEvents.tenantId, userEvents.distinctId).$dynamic(),
      page,
      pageSize,
    ),
    map: (r) => ({
      tenantId: r.tenantId,
      distinctId: r.distinctId!,
      memberId: r.memberId,
      userId: r.userId,
      username: r.username,
      totalEvents: Number(r.totalEvents),
      pageViews: Number(r.pageViews),
      uniquePages: Number(r.uniquePages),
      featureUses: Number(r.featureUses),
      totalDwellMs: r.totalDwellMs == null ? null : Number(r.totalDwellMs),
      lastActiveAt: formatNullableDateTime(r.lastActiveAt),
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// 会话列表
// ════════════════════════════════════════════════════════════════════════════

export async function listSessions(q: QueryOutputOf<typeof analyticsContract.sessions>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    keywordCondition(q.username, [analyticsSessions.username]),
    q.deviceType ? eq(analyticsSessions.deviceType, q.deviceType) : undefined,
    analyticsSessionScope(),
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(analyticsSessions, where),
    rows: () => withPagination(db
      .select()
      .from(analyticsSessions)
      .where(where)
      .orderBy(...(q.sortBy
        ? [sql`${q.sortOrder === 'asc' ? asc(analyticsSessions[q.sortBy]) : desc(analyticsSessions[q.sortBy])} nulls last`, desc(analyticsSessions.id)]
        : [desc(analyticsSessions.startedAt), desc(analyticsSessions.id)])).$dynamic(), page, pageSize),
    map: (r) => ({
      id: r.id,
      sessionId: r.sessionId,
      userId: r.userId,
      username: r.username,
      startedAt: formatDateTime(r.startedAt),
      endedAt: formatDateTime(r.endedAt),
      durationMs: r.durationMs,
      pageCount: r.pageCount,
      eventCount: r.eventCount,
      entryPage: r.entryPage,
      exitPage: r.exitPage,
      referrer: r.referrer,
      browser: r.browser,
      os: r.os,
      deviceType: r.deviceType,
      region: r.region,
      isBounce: r.isBounce,
      memberId: r.memberId,
      source: r.source,
      appId: r.appId,
      environment: r.environment,
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// 漏斗 / 留存分析见 analytics-conversion.service.ts（有序转化漏斗 + 双口径留存）
// ════════════════════════════════════════════════════════════════════════════
// 路径分析（页面跳转 Sankey）
// ════════════════════════════════════════════════════════════════════════════

const PATH_LINK_LIMIT_DEFAULT = 30;

/**
 * 路径分析：聚合会话内**全部相邻跳转**（页面级节点）。
 *
 * 不做会话步序锚定 —— 后台 SPA 一个会话常有几十次跳转，按「会话第 N 步」截断会让
 * 除开头几步之外的所有跳转永远不可见。
 *
 * 代价是跳转图天然带环（`/ ⇄ /profile` 互跳），而桑基布局无法表达回边，
 * 因此这里用 DFS 挑出一组反馈弧标记 `cyclic`：图只渲染非回边，明细表仍是完整数据。
 */
export async function getPathAnalysis(input: { days?: number; limit?: number; startPage?: string; siteId?: number; appId?: string; environment?: AnalyticsEnvironment }) {
  const days = clampDays(input.days, 30);
  const limit = clampLimit(input.limit, PATH_LINK_LIMIT_DEFAULT, 100);
  const start = startOfDaysAgo(days);
  // sessionId 为空的事件无法还原会话内顺序，纳入会把不相关访问串成假路径
  const where = buildWhere(
    and(eq(userEvents.eventType, 'page_view'), gte(userEvents.createdAt, start), isNotNull(userEvents.sessionId)),
    ...analyticsEventScopeFilters(input),
    analyticsEventScope(),
  )!;

  const requiresFullGraph = Boolean(input.startPage);
  const rows = (await db.execute(sql`
    WITH seq AS (
      SELECT ${userEvents.tenantId} AS tenant_id, ${userEvents.sessionId} AS session_id,
             ${userEvents.pagePath} AS page_path,
             ROW_NUMBER() OVER (PARTITION BY ${userEvents.tenantId}, ${userEvents.sessionId} ORDER BY ${userEvents.createdAt}, ${userEvents.id}) AS rn,
             LAG(${userEvents.pagePath}) OVER (PARTITION BY ${userEvents.tenantId}, ${userEvents.sessionId} ORDER BY ${userEvents.createdAt}, ${userEvents.id}) AS prev_page
      FROM ${userEvents}
      WHERE ${where}
    ),
    cleaned AS (
      -- 折叠连续重复页面（刷新、局部跳转），否则会产生自环
      SELECT tenant_id, session_id, page_path, rn
      FROM seq
      WHERE prev_page IS NULL OR prev_page <> page_path
    ),
    pairs AS (
      SELECT page_path AS source,
             LEAD(page_path) OVER (PARTITION BY tenant_id, session_id ORDER BY rn) AS next_page
      FROM cleaned
    ), edges AS (
      -- 保留会话退出边。总数覆盖所有边，结果只传回可视化需要的上限。
      SELECT source, COALESCE(next_page, ${ANALYTICS_PATH_EXIT_PAGE}) AS target, COUNT(*)::int AS value
      FROM pairs GROUP BY 1, 2
    )
    SELECT source, target, value, ${requiresFullGraph ? sql`0` : sql`sum(value) OVER ()`} AS total
    FROM edges
    ORDER BY value DESC, source, target
    ${requiresFullGraph ? sql`` : sql`LIMIT ${limit}`}
  `)) as unknown as Array<{ source: string; target: string; value: number; total: string | number }>;

  const allLinks = rows.map((r) => ({ source: r.source, target: r.target, value: Number(r.value) }));
  const scoped = input.startPage ? reachableFrom(allLinks, input.startPage) : allLinks;
  // The page filter defines the visible subgraph; keep the summary card on the same scope.
  const totalTransitions = requiresFullGraph ? scoped.reduce((sum, l) => sum + l.value, 0) : Number(rows[0]?.total ?? 0);
  const kept = scoped.slice(0, limit);
  const cyclicSet = findFeedbackArcs(kept);

  const nodeAcc = new Map<string, { id: string; out: number; in: number }>();
  const touch = (id: string) => {
    let node = nodeAcc.get(id);
    if (!node) {
      node = { id, out: 0, in: 0 };
      nodeAcc.set(id, node);
    }
    return node;
  };
  const links = kept.map((l) => {
    touch(l.source).out += l.value;
    touch(l.target).in += l.value;
    return { ...l, cyclic: cyclicSet.has(linkKey(l)) };
  });

  const nodes = [...nodeAcc.values()]
    // 节点体量取进出流量的较大值：入口没有入流、退出没有出流，取和会让两端偏小
    .map((n) => ({ id: n.id, label: n.id, value: Math.max(n.out, n.in) }))
    .sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));

  return {
    nodes,
    links,
    totalTransitions,
    cyclicValue: links.filter((l) => l.cyclic).reduce((sum, l) => sum + l.value, 0),
  };
}

interface RawPathLink { source: string; target: string; value: number }

function linkKey(l: RawPathLink): string {
  return `${l.source}\u0000${l.target}`;
}

/** 从起点页出发按前向边可达的子图（含起点自身的出边） */
function reachableFrom(links: readonly RawPathLink[], startPage: string): RawPathLink[] {
  const outgoing = new Map<string, RawPathLink[]>();
  for (const l of links) {
    const bucket = outgoing.get(l.source);
    if (bucket) bucket.push(l);
    else outgoing.set(l.source, [l]);
  }
  const seen = new Set<string>([startPage]);
  const queue = [startPage];
  const picked: RawPathLink[] = [];
  for (let index = 0; index < queue.length; index++) {
    for (const l of outgoing.get(queue[index]) ?? []) {
      picked.push(l);
      if (!seen.has(l.target)) {
        seen.add(l.target);
        queue.push(l.target);
      }
    }
  }
  return picked;
}

/**
 * 挑一组反馈弧（回边），移除后剩余图必然无环。
 *
 * 用 Eades–Lin–Smyth 贪心：反复摘掉汇点（排到队尾）与源点（排到队头），
 * 都没有时取「出流 − 入流」最大的节点排到队头；最后按该线性序，凡是从后指向前的边即回边。
 *
 * 不用朴素 DFS：像 /analytics/behavior 这种进出都很重的枢纽页会被 DFS 最先访问，
 * 于是所有回指它的边统统变成回边（实测 55 次跳转里被判掉 13 次，近四分之一流量凭空消失）。
 * 贪心序会把枢纽排在中间，两侧的边各自成为前向边。
 */
function findFeedbackArcs(links: readonly RawPathLink[]): Set<string> {
  const remaining = new Set<string>();
  for (const l of links) {
    remaining.add(l.source);
    remaining.add(l.target);
  }

  const outW = new Map<string, number>();
  const inW = new Map<string, number>();
  const recompute = () => {
    outW.clear();
    inW.clear();
    for (const id of remaining) {
      outW.set(id, 0);
      inW.set(id, 0);
    }
    for (const l of links) {
      if (!remaining.has(l.source) || !remaining.has(l.target)) continue;
      outW.set(l.source, (outW.get(l.source) ?? 0) + l.value);
      inW.set(l.target, (inW.get(l.target) ?? 0) + l.value);
    }
  };

  const head: string[] = [];
  const tail: string[] = [];
  while (remaining.size > 0) {
    recompute();
    const sinks = [...remaining].filter((id) => (outW.get(id) ?? 0) === 0);
    if (sinks.length > 0) {
      for (const id of sinks) {
        tail.unshift(id);
        remaining.delete(id);
      }
      continue;
    }
    const sources = [...remaining].filter((id) => (inW.get(id) ?? 0) === 0);
    if (sources.length > 0) {
      for (const id of sources) {
        head.push(id);
        remaining.delete(id);
      }
      continue;
    }
    let best = '';
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const id of remaining) {
      const score = (outW.get(id) ?? 0) - (inW.get(id) ?? 0);
      if (score > bestScore) {
        bestScore = score;
        best = id;
      }
    }
    head.push(best);
    remaining.delete(best);
  }

  const order = new Map([...head, ...tail].map((id, index) => [id, index]));
  const back = new Set<string>();
  for (const l of links) {
    if ((order.get(l.source) ?? 0) >= (order.get(l.target) ?? 0)) back.add(linkKey(l));
  }
  return back;
}

// ════════════════════════════════════════════════════════════════════════════
// 用户行为时间线
// ════════════════════════════════════════════════════════════════════════════

export async function getUserTimeline(input: QueryOutputOf<typeof analyticsContract.userTimeline>) {
  const limit = clampLimit(input.limit, 100, 500);
  const where = buildWhere(
    eq(userEvents.distinctId, input.distinctId),
    exactTenantCondition(userEvents.tenantId, input.tenantId ?? null),
    tenantScope(userEvents),
  );

  const [rows, summary, profiles] = await Promise.all([
    db
      .select({
        id: userEvents.id,
        eventType: userEvents.eventType,
        eventName: userEvents.eventName,
        pagePath: userEvents.pagePath,
        pageTitle: userEvents.pageTitle,
        elementLabel: userEvents.elementLabel,
        componentArea: userEvents.componentArea,
        durationMs: userEvents.durationMs,
        sessionId: userEvents.sessionId,
        properties: userEvents.properties,
        createdAt: userEvents.createdAt,
        userId: userEvents.userId,
        memberId: userEvents.memberId,
        username: userEvents.username,
      })
      .from(userEvents)
      .where(where)
      .orderBy(desc(userEvents.createdAt), desc(userEvents.id))
      .limit(limit),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        first: sql<Date | null>`MIN(${userEvents.createdAt})`,
        last: sql<Date | null>`MAX(${userEvents.createdAt})`,
      })
      .from(userEvents)
      .where(where),
    db.select({
      userId: analyticsUserProfiles.userId,
      memberId: analyticsUserProfiles.memberId,
      username: analyticsUserProfiles.displayName,
      firstSeenAt: analyticsUserProfiles.firstSeenAt,
      lastSeenAt: analyticsUserProfiles.lastSeenAt,
    }).from(analyticsUserProfiles).where(buildWhere(
      eq(analyticsUserProfiles.distinctId, input.distinctId),
      exactTenantCondition(analyticsUserProfiles.tenantId, input.tenantId ?? null),
      tenantScope(analyticsUserProfiles),
    )).limit(1),
  ]);

  const profile = profiles[0];
  return {
    distinctId: input.distinctId,
    userId: profile?.userId ?? rows[0]?.userId ?? null,
    memberId: profile?.memberId ?? rows[0]?.memberId ?? null,
    username: profile?.username ?? rows[0]?.username ?? null,
    totalEvents: Number(summary[0]?.total ?? 0),
    firstSeenAt: formatNullableDateTime(profile?.firstSeenAt ?? summary[0]?.first ?? null),
    lastSeenAt: formatNullableDateTime(profile?.lastSeenAt ?? summary[0]?.last ?? null),
    items: rows.map((r) => ({
      id: r.id,
      eventType: r.eventType,
      eventName: r.eventName,
      pagePath: r.pagePath,
      pageTitle: r.pageTitle,
      elementLabel: r.elementLabel,
      componentArea: r.componentArea,
      durationMs: r.durationMs,
      sessionId: r.sessionId,
      properties: null,
      createdAt: formatDateTime(r.createdAt),
    })),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 会话时间轴（单会话事件序列回放）
// ════════════════════════════════════════════════════════════════════════════

export async function getSessionTimeline(id: number, limitRaw?: number) {
  const limit = clampLimit(limitRaw, 300, 1000);
  const [session] = await db
    .select()
    .from(analyticsSessions)
    .where(buildWhere(eq(analyticsSessions.id, id), tenantScope(analyticsSessions)))
    .limit(1);
  requireRow(session, '会话不存在');
  const { sessionId } = session;

  const rows = await db
    .select({
      id: userEvents.id,
      eventType: userEvents.eventType,
      eventName: userEvents.eventName,
      pagePath: userEvents.pagePath,
      pageTitle: userEvents.pageTitle,
      elementLabel: userEvents.elementLabel,
      componentArea: userEvents.componentArea,
      durationMs: userEvents.durationMs,
      properties: userEvents.properties,
      createdAt: userEvents.createdAt,
    })
    .from(userEvents)
    .where(buildWhere(eq(userEvents.sessionId, sessionId), exactTenantCondition(userEvents.tenantId, session.tenantId), tenantScope(userEvents)))
    .orderBy(userEvents.createdAt, userEvents.id)
    .limit(limit);

  return {
    sessionId,
    username: session?.username ?? null,
    userId: session?.userId ?? null,
    startedAt: session ? formatDateTime(session.startedAt) : null,
    durationMs: session?.durationMs ?? null,
    entryPage: session?.entryPage ?? null,
    deviceType: session?.deviceType ?? null,
    browser: session?.browser ?? null,
    os: session?.os ?? null,
    items: rows.map((r) => ({
      id: r.id,
      eventType: r.eventType,
      eventName: r.eventName,
      pagePath: r.pagePath,
      pageTitle: r.pageTitle,
      elementLabel: r.elementLabel,
      componentArea: r.componentArea,
      durationMs: r.durationMs,
      properties: null,
      createdAt: formatDateTime(r.createdAt),
    })),
  };
}
