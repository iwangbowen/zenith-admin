import { and, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { ANALYTICS_PATH_EXIT_PAGE, type AnalyticsEnvironment } from '@zenith/shared/analytics';
import { db } from '../../db';
import { userEvents } from '../../db/schema';
import { clampDays, clampLimit, startOfDaysAgo } from '../../lib/analytics-helpers';
import { buildWhere } from '../../lib/where-helpers';
import { analyticsEventScope, analyticsEventScopeFilters } from './analytics-scope';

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
