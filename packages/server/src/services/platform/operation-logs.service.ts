import { asc, count, desc, and, or, gte, lt, lte, sql, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import { operationLogContract } from '@zenith/shared/platform';
import { buildWhere, dateRangeConditions, keywordCondition, withPagination } from '../../lib/where-helpers';
import { db } from '../../db';
import { operationLogs } from '../../db/schema';
import { getTenantScopeId, tenantCondition } from '../../lib/tenant';
import { currentUser } from '../../lib/context';
import { TtlCache } from '../../lib/ttl-cache';
import type { JwtPayload } from '../../middleware/auth';
import { formatDateTime, resolveStatsWindow } from '../../lib/datetime';
import { getNicknameMap, findUsernamesByNickname } from '../../lib/user-nicknames';
import { buildListResult } from '../../lib/list-query';
import { requireRow } from '../../lib/db-assert';
import { localDate, localTime } from '../../lib/datetime-sql';
import { deleteLogRows } from './log-cleanup';

export type OperationLogsListFilter = Omit<QueryOutputOf<typeof operationLogContract.list>, 'page' | 'pageSize'>;

export async function buildOperationLogsWhere(q: OperationLogsListFilter) {
  const user = currentUser();
  const username = q.username;
  const usernameCondition = username
    ? await (async () => {
        // 关键字同时匹配用户名与昵称（昵称先反查出用户名集合）
        const byNickname = await findUsernamesByNickname(username);
        const usernameLike = keywordCondition(username, [operationLogs.username]);
        return byNickname.length > 0 ? or(usernameLike, inArray(operationLogs.username, byNickname)) : usernameLike;
      })()
    : undefined;
  return buildWhere(
    q.userId ? eq(operationLogs.userId, q.userId) : undefined,
    usernameCondition,
    keywordCondition(q.module, [operationLogs.module]),
    keywordCondition(q.description, [operationLogs.description]),
    q.method ? eq(operationLogs.method, q.method) : undefined,
    keywordCondition(q.path, [operationLogs.path]),
    keywordCondition(q.ip, [operationLogs.ip]),
    keywordCondition(
      q.content,
      [operationLogs.beforeData, operationLogs.afterData, operationLogs.requestBody],
      'ilike',
    ),
    q.status === 'success'
      ? and(gte(operationLogs.responseCode, 200), lte(operationLogs.responseCode, 399))
      : undefined,
    q.status === 'fail' ? gte(operationLogs.responseCode, 400) : undefined,
    q.impersonated === true ? isNotNull(operationLogs.impersonatorId) : undefined,
    q.impersonated === false ? isNull(operationLogs.impersonatorId) : undefined,
    ...dateRangeConditions(operationLogs.createdAt, q.startTime, q.endTime),
    q.minDurationMs != null ? gte(operationLogs.durationMs, q.minDurationMs) : undefined,
    q.maxDurationMs != null ? lte(operationLogs.durationMs, q.maxDurationMs) : undefined,
    tenantCondition(operationLogs, user),
  );
}

export async function listOperationLogs(q: QueryOutputOf<typeof operationLogContract.list>) {
  const { page, pageSize } = q;
  const finalWhere = await buildOperationLogsWhere(q);
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(operationLogs, finalWhere),
    rows: async () => {
      const rows = await withPagination(
        db
          .select()
          .from(operationLogs)
          .where(finalWhere)
          .orderBy(
            ...(q.sortBy
              ? [
                  q.sortOrder === 'asc' ? asc(operationLogs[q.sortBy]) : desc(operationLogs[q.sortBy]),
                  desc(operationLogs.id),
                ]
              : [desc(operationLogs.createdAt), desc(operationLogs.id)]),
          )
          .$dynamic(),
        page,
        pageSize,
      );
      const nicknameMap = await getNicknameMap(rows.map((r) => r.username));
      return rows.map((r) => ({
        ...r,
        nickname: r.username ? (nicknameMap.get(r.username) ?? null) : null,
        createdAt: formatDateTime(r.createdAt),
      }));
    },
  });
}

export async function getOperationLog(id: number) {
  const [row] = await db
    .select()
    .from(operationLogs)
    .where(and(eq(operationLogs.id, id), tenantCondition(operationLogs, currentUser())))
    .limit(1);
  requireRow(row, '操作日志不存在');
  const nicknameMap = await getNicknameMap(row.username ? [row.username] : []);
  return {
    ...row,
    nickname: row.username ? (nicknameMap.get(row.username) ?? null) : null,
    createdAt: formatDateTime(row.createdAt),
  };
}

/**
 * 操作统计面板一次要跑 ~20 条全时间窗聚合（保留期内的 operation_logs 全表扫描）：
 * 60s 进程内缓存（单飞 + 过期先用旧值后台刷新），按可见租户范围 × 天数分键；面板刷新 / 多管理员同时打开不再重复扫表。
 */
const STATS_CACHE_TTL_MS = 60_000;
const operationStatsCache = new TtlCache<string, Awaited<ReturnType<typeof computeOperationLogStats>>>(
  STATS_CACHE_TTL_MS,
);

export async function operationLogStats(daysRaw?: number) {
  const user = currentUser();
  const { days } = resolveStatsWindow(daysRaw);
  return operationStatsCache.get(`${String(getTenantScopeId(user))}:${days}`, () =>
    computeOperationLogStats(user, daysRaw),
  );
}

async function computeOperationLogStats(user: JwtPayload, daysRaw?: number) {
  const { startDate, startDateLabel, prevStartDate } = resolveStatsWindow(daysRaw);
  const tc = tenantCondition(operationLogs, user);
  const baseWhere = buildWhere(gte(operationLogs.createdAt, startDate), tc);
  const prevWhere = buildWhere(gte(operationLogs.createdAt, prevStartDate), lt(operationLogs.createdAt, startDate), tc);
  const moduleCount = count();
  const userCount = count();
  const methodCount = count();
  const hourlyCount = count();
  const moduleTimingCount = count();
  const summarySelect = {
    total: count(),
    successCount: sql<number>`(count(case when ${operationLogs.responseCode} >= 200 and ${operationLogs.responseCode} < 400 then 1 end))::integer`,
    failCount: sql<number>`(count(case when ${operationLogs.responseCode} >= 400 then 1 end))::integer`,
    avgDurationMs: sql<number | null>`round(avg(${operationLogs.durationMs}))::float`,
    uniqueUsers: sql<number>`(count(distinct ${operationLogs.userId}))::integer`,
  };
  const [
    summaryRows,
    prevSummaryRows,
    percentileRows,
    moduleStats,
    moduleTimingStats,
    dailyStats,
    userStats,
    methodStats,
    hourlyStats,
    statusClassStats,
    durationHistogramRaw,
    slowPaths,
    failModuleStats,
    userModuleFlows,
  ] = await Promise.all([
    db.select(summarySelect).from(operationLogs).where(baseWhere),
    db.select(summarySelect).from(operationLogs).where(prevWhere),
    db
      .select({
        p50: sql<number | null>`(percentile_cont(0.5) within group (order by ${operationLogs.durationMs}))::float`,
        p95: sql<number | null>`(percentile_cont(0.95) within group (order by ${operationLogs.durationMs}))::float`,
        p99: sql<number | null>`(percentile_cont(0.99) within group (order by ${operationLogs.durationMs}))::float`,
      })
      .from(operationLogs)
      .where(and(baseWhere, sql`${operationLogs.durationMs} is not null`)),
    db
      .select({ module: operationLogs.module, count: moduleCount })
      .from(operationLogs)
      .where(baseWhere)
      .groupBy(operationLogs.module)
      .orderBy(desc(moduleCount))
      .limit(20),
    db
      .select({
        module: operationLogs.module,
        avgMs: sql<number>`round(avg(${operationLogs.durationMs}))::integer`,
        maxMs: sql<number>`max(${operationLogs.durationMs})::integer`,
        count: moduleTimingCount,
      })
      .from(operationLogs)
      .where(and(baseWhere, sql`${operationLogs.durationMs} is not null`))
      .groupBy(operationLogs.module)
      .orderBy(desc(sql<number>`round(avg(${operationLogs.durationMs}))`))
      .limit(15),
    db
      .select({
        date: localDate(operationLogs.createdAt),
        count: count(),
        successCount: sql<number>`(count(case when ${operationLogs.responseCode} >= 200 and ${operationLogs.responseCode} < 400 then 1 end))::integer`,
        failCount: sql<number>`(count(case when ${operationLogs.responseCode} >= 400 then 1 end))::integer`,
        avgMs: sql<number | null>`round(avg(${operationLogs.durationMs}))::float`,
      })
      .from(operationLogs)
      .where(baseWhere)
      .groupBy(localDate(operationLogs.createdAt))
      .orderBy(localDate(operationLogs.createdAt)),
    db
      .select({ username: operationLogs.username, count: userCount })
      .from(operationLogs)
      .where(baseWhere)
      .groupBy(operationLogs.username)
      .orderBy(desc(userCount))
      .limit(10),
    db
      .select({ method: operationLogs.method, count: methodCount })
      .from(operationLogs)
      .where(baseWhere)
      .groupBy(operationLogs.method)
      .orderBy(desc(methodCount)),
    db
      .select({
        hour: sql<number>`(extract(hour from ${localTime(operationLogs.createdAt)}))::integer`,
        count: hourlyCount,
      })
      .from(operationLogs)
      .where(baseWhere)
      .groupBy(sql`extract(hour from ${localTime(operationLogs.createdAt)})`)
      .orderBy(sql`extract(hour from ${localTime(operationLogs.createdAt)})`),
    db
      .select({
        statusClass: sql<string>`(floor(${operationLogs.responseCode} / 100)::text || 'xx')`,
        cnt: count(),
      })
      .from(operationLogs)
      .where(and(baseWhere, sql`${operationLogs.responseCode} is not null`))
      .groupBy(sql`floor(${operationLogs.responseCode} / 100)`)
      .orderBy(sql`floor(${operationLogs.responseCode} / 100)`),
    db
      .select({
        bucket: sql<string>`case
        when ${operationLogs.durationMs} < 100 then '<100ms'
        when ${operationLogs.durationMs} < 500 then '100-500ms'
        when ${operationLogs.durationMs} < 1000 then '0.5-1s'
        when ${operationLogs.durationMs} < 3000 then '1-3s'
        else '>3s' end`,
        cnt: count(),
        bucketOrder: sql<number>`min(case
        when ${operationLogs.durationMs} < 100 then 0
        when ${operationLogs.durationMs} < 500 then 1
        when ${operationLogs.durationMs} < 1000 then 2
        when ${operationLogs.durationMs} < 3000 then 3
        else 4 end)`,
      })
      .from(operationLogs)
      .where(and(baseWhere, sql`${operationLogs.durationMs} is not null`)).groupBy(sql`case
        when ${operationLogs.durationMs} < 100 then '<100ms'
        when ${operationLogs.durationMs} < 500 then '100-500ms'
        when ${operationLogs.durationMs} < 1000 then '0.5-1s'
        when ${operationLogs.durationMs} < 3000 then '1-3s'
        else '>3s' end`),
    db
      .select({
        path: operationLogs.path,
        avgMs: sql<number>`round(avg(${operationLogs.durationMs}))::integer`,
        maxMs: sql<number>`max(${operationLogs.durationMs})::integer`,
        cnt: count(),
      })
      .from(operationLogs)
      .where(and(baseWhere, sql`${operationLogs.durationMs} is not null`))
      .groupBy(operationLogs.path)
      .orderBy(desc(sql<number>`round(avg(${operationLogs.durationMs}))`))
      .limit(10),
    db
      .select({ module: operationLogs.module, cnt: count() })
      .from(operationLogs)
      .where(and(baseWhere, gte(operationLogs.responseCode, 400)))
      .groupBy(operationLogs.module)
      .orderBy(desc(count()))
      .limit(10),
    db
      .select({ username: operationLogs.username, module: operationLogs.module, cnt: count() })
      .from(operationLogs)
      .where(and(baseWhere, sql`${operationLogs.username} is not null`, sql`${operationLogs.module} is not null`))
      .groupBy(operationLogs.username, operationLogs.module)
      .orderBy(desc(count()))
      .limit(40),
  ]);
  const s = summaryRows[0] ?? { total: 0, successCount: 0, failCount: 0, avgDurationMs: null, uniqueUsers: 0 };
  const ps = prevSummaryRows[0] ?? { total: 0, successCount: 0, failCount: 0, avgDurationMs: null, uniqueUsers: 0 };
  const pct = percentileRows[0] ?? { p50: null, p95: null, p99: null };
  const hourlyMap = new Map(hourlyStats.map((r) => [r.hour, r.count]));
  const nicknameMap = await getNicknameMap([
    ...userStats.map((r) => r.username),
    ...userModuleFlows.map((r) => r.username),
  ]);
  const nicknameOf = (username: string | null) => (username ? (nicknameMap.get(username) ?? null) : null);
  return {
    summary: {
      total: s.total,
      successCount: Number(s.successCount),
      failCount: Number(s.failCount),
      avgDurationMs: s.avgDurationMs == null ? null : Math.round(Number(s.avgDurationMs)),
      uniqueUsers: Number(s.uniqueUsers),
      p50DurationMs: pct.p50 == null ? null : Math.round(Number(pct.p50)),
      p95DurationMs: pct.p95 == null ? null : Math.round(Number(pct.p95)),
      p99DurationMs: pct.p99 == null ? null : Math.round(Number(pct.p99)),
    },
    prevSummary: {
      total: ps.total,
      successCount: Number(ps.successCount),
      failCount: Number(ps.failCount),
      avgDurationMs: ps.avgDurationMs == null ? null : Math.round(Number(ps.avgDurationMs)),
      uniqueUsers: Number(ps.uniqueUsers),
    },
    moduleStats: moduleStats.map((r) => ({ module: r.module ?? '未知模块', count: r.count })),
    moduleTimingStats: moduleTimingStats.map((r) => ({
      module: r.module ?? '未知模块',
      avgMs: Number(r.avgMs) || 0,
      maxMs: Number(r.maxMs) || 0,
      count: r.count,
    })),
    dailyStats: dailyStats.map((r) => ({
      date: r.date || startDateLabel,
      count: r.count,
      successCount: Number(r.successCount),
      failCount: Number(r.failCount),
      avgMs: r.avgMs == null ? null : Math.round(Number(r.avgMs)),
    })),
    userStats: userStats.map((r) => ({
      username: r.username ?? '未知用户',
      nickname: nicknameOf(r.username),
      count: r.count,
    })),
    methodStats: methodStats.map((r) => ({ method: r.method, count: r.count })),
    hourlyStats: Array.from({ length: 24 }, (_, h) => ({ hour: h, count: hourlyMap.get(h) ?? 0 })),
    statusClassStats: statusClassStats.map((r) => ({ statusClass: r.statusClass, count: r.cnt })),
    durationHistogram: [...durationHistogramRaw]
      .sort((a, b) => Number(a.bucketOrder) - Number(b.bucketOrder))
      .map((r) => ({ bucket: r.bucket, count: r.cnt })),
    slowPaths: slowPaths.map((r) => ({
      path: r.path,
      avgMs: Number(r.avgMs) || 0,
      maxMs: Number(r.maxMs) || 0,
      count: r.cnt,
    })),
    failModuleStats: failModuleStats.map((r) => ({ module: r.module ?? '未知模块', count: r.cnt })),
    userModuleFlows: userModuleFlows.map((r) => ({
      username: r.username ?? '未知用户',
      nickname: nicknameOf(r.username),
      module: r.module ?? '未知模块',
      count: r.cnt,
    })),
  };
}

function buildCleanOperationLogsWhere(days: number) {
  return buildWhere(
    days === 0 ? undefined : lte(operationLogs.createdAt, new Date(Date.now() - days * 86_400_000)),
    tenantCondition(operationLogs, currentUser()),
  );
}

function mapOperationLogForAudit(row: typeof operationLogs.$inferSelect) {
  return {
    id: row.id,
    username: row.username,
    module: row.module,
    description: row.description,
    method: row.method,
    path: row.path,
    responseCode: row.responseCode,
    durationMs: row.durationMs,
    ip: row.ip,
    createdAt: formatDateTime(row.createdAt),
  };
}

export async function getCleanOperationLogsBeforeAudit(days: number) {
  const where = buildCleanOperationLogsWhere(days);
  const [total, sample] = await Promise.all([
    db.$count(operationLogs, where),
    db.select().from(operationLogs).where(where).orderBy(desc(operationLogs.createdAt)).limit(20),
  ]);
  return { days, total, sample: sample.map(mapOperationLogForAudit) };
}

/**
 * 手动清除当前租户视角内的操作日志；days=0 不限制时间，分批删除避免载入全部主键。
 */
export async function cleanOperationLogs(days: number) {
  const deleted = await deleteLogRows(operationLogs, buildCleanOperationLogsWhere(days));
  operationStatsCache.clear();
  return deleted;
}
