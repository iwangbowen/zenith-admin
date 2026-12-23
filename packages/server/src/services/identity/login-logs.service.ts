import { buildListResult } from '../../lib/list-query';
import { asc, desc, eq, and, or, gte, lt, lte, count, sql, inArray, type SQL } from 'drizzle-orm';
import { buildWhere, dateRangeConditions, withPagination, keywordCondition } from '../../lib/where-helpers';
import { db } from '../../db';
import { loginLogs } from '../../db/schema';
import { getTenantScopeId, tenantCondition } from '../../lib/tenant';
import { currentUser } from '../../lib/context';
import { TtlCache } from '../../lib/ttl-cache';
import type { JwtPayload } from '../../middleware/auth';
import { formatDateTime, resolveStatsWindow } from '../../lib/datetime';
import { getNicknameMap, findUsernamesByNickname } from '../../lib/user-nicknames';
import { displayClientLabel } from '../../lib/request-helpers';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { LoginLog, loginLogContract } from '@zenith/shared/identity';
import { localDate, localTime } from '../../lib/datetime-sql';
import { deleteLogRows } from '../platform/log-cleanup';

export type LoginLogListFilter = Omit<QueryOutputOf<typeof loginLogContract.list>, 'page' | 'pageSize'>;

/** 列表与导出共用的筛选条件：关键字同时匹配用户名与昵称（昵称先反查出用户名集合），并附加租户可见性 */
export async function buildLoginLogsWhere(q: LoginLogListFilter): Promise<SQL | undefined> {
  let usernameCondition: SQL | undefined;
  if (q.username) {
    const byNickname = await findUsernamesByNickname(q.username);
    const usernameLike = keywordCondition(q.username, [loginLogs.username]);
    usernameCondition =
      byNickname.length > 0 ? or(usernameLike, inArray(loginLogs.username, byNickname)) : usernameLike;
  }
  return buildWhere(
    q.userId ? eq(loginLogs.userId, q.userId) : undefined,
    usernameCondition,
    q.eventType ? eq(loginLogs.eventType, q.eventType) : undefined,
    q.status ? eq(loginLogs.status, q.status) : undefined,
    q.authProtocol ? eq(loginLogs.authProtocol, q.authProtocol) : undefined,
    ...dateRangeConditions(loginLogs.createdAt, q.startTime, q.endTime),
    tenantCondition(loginLogs, currentUser()),
  );
}

export async function listLoginLogs(q: QueryOutputOf<typeof loginLogContract.list>) {
  const { page, pageSize } = q;
  const finalWhere = await buildLoginLogsWhere(q);
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(loginLogs, finalWhere),
    rows: async () => {
      const rows = await withPagination(
        db
          .select()
          .from(loginLogs)
          .where(finalWhere)
          .orderBy(
            ...(q.sortBy
              ? [q.sortOrder === 'asc' ? asc(loginLogs[q.sortBy]) : desc(loginLogs[q.sortBy]), desc(loginLogs.id)]
              : [desc(loginLogs.createdAt), desc(loginLogs.id)]),
          )
          .$dynamic(),
        page,
        pageSize,
      );
      const nicknameMap = await getNicknameMap(rows.map((r) => r.username));
      return rows.map((r) => ({
        ...r,
        authProtocol: r.authProtocol as LoginLog['authProtocol'],
        nickname: nicknameMap.get(r.username) ?? null,
        browser: displayClientLabel(r.browser),
        os: displayClientLabel(r.os),
        createdAt: formatDateTime(r.createdAt),
      }));
    },
  });
}

/**
 * 登录统计面板一次要跑 ~20 条全时间窗聚合（保留期内的 login_logs 全表扫描）：
 * 60s 进程内缓存（单飞 + 过期先用旧值后台刷新），按可见租户范围 × 天数分键；面板刷新 / 多管理员同时打开不再重复扫表。
 */
const STATS_CACHE_TTL_MS = 60_000;
const loginStatsCache = new TtlCache<string, Awaited<ReturnType<typeof computeLoginLogStats>>>(STATS_CACHE_TTL_MS);

export async function loginLogStats(daysRaw?: number) {
  const user = currentUser();
  const { days } = resolveStatsWindow(daysRaw);
  return loginStatsCache.get(`${String(getTenantScopeId(user))}:${days}`, () => computeLoginLogStats(user, daysRaw));
}

async function computeLoginLogStats(user: JwtPayload, daysRaw?: number) {
  const { startDate, startDateLabel, prevStartDate } = resolveStatsWindow(daysRaw);
  const tc = tenantCondition(loginLogs, user);
  const baseWhere = buildWhere(gte(loginLogs.createdAt, startDate), eq(loginLogs.eventType, 'login'), tc);
  const prevWhere = buildWhere(
    gte(loginLogs.createdAt, prevStartDate),
    lt(loginLogs.createdAt, startDate),
    eq(loginLogs.eventType, 'login'),
    tc,
  );

  const summarySelect = {
    total: count(),
    successCount: sql<number>`(count(case when ${loginLogs.status} = 'success' then 1 end))::integer`,
    failCount: sql<number>`(count(case when ${loginLogs.status} = 'fail' then 1 end))::integer`,
  };

  const loginDay = localDate(loginLogs.createdAt);
  // 历史版本曾把无法识别的浏览器 / OS 写成 'Unknown'，与新数据（null）统一归为「未知」后再分组，避免同一含义拆成多个扇区
  const browserLabel = sql<string>`case when lower(btrim(coalesce(${loginLogs.browser}, ''))) in ('', 'unknown') then '未知' else btrim(${loginLogs.browser}) end`;
  const osLabel = sql<string>`case when lower(btrim(coalesce(${loginLogs.os}, ''))) in ('', 'unknown') then '未知' else btrim(${loginLogs.os}) end`;
  const [
    summaryRows,
    prevSummaryRows,
    dailyStats,
    userStats,
    ipStats,
    ipFailStats,
    browserStats,
    osStats,
    hourlyRaw,
    failReasonStats,
    locationStats,
    dowHourRaw,
    resolutionStats,
    gpuStats,
  ] = await Promise.all([
    db.select(summarySelect).from(loginLogs).where(baseWhere),
    db.select(summarySelect).from(loginLogs).where(prevWhere),
    db
      .select({
        date: loginDay,
        count: count(),
        successCount: sql<number>`(count(case when ${loginLogs.status} = 'success' then 1 end))::integer`,
        failCount: sql<number>`(count(case when ${loginLogs.status} = 'fail' then 1 end))::integer`,
      })
      .from(loginLogs)
      .where(baseWhere)
      .groupBy(loginDay)
      .orderBy(loginDay),
    db
      .select({ username: loginLogs.username, cnt: count() })
      .from(loginLogs)
      .where(baseWhere)
      .groupBy(loginLogs.username)
      .orderBy(desc(count()))
      .limit(10),
    db
      .select({ ip: loginLogs.ip, cnt: count() })
      .from(loginLogs)
      .where(and(baseWhere, sql`${loginLogs.ip} is not null`))
      .groupBy(loginLogs.ip)
      .orderBy(desc(count()))
      .limit(10),
    db
      .select({ ip: loginLogs.ip, cnt: count() })
      .from(loginLogs)
      .where(and(baseWhere, eq(loginLogs.status, 'fail'), sql`${loginLogs.ip} is not null`))
      .groupBy(loginLogs.ip)
      .orderBy(desc(count()))
      .limit(10),
    db
      .select({ browser: browserLabel, cnt: count() })
      .from(loginLogs)
      .where(baseWhere)
      .groupBy(browserLabel)
      .orderBy(desc(count()))
      .limit(10),
    db
      .select({ os: osLabel, cnt: count() })
      .from(loginLogs)
      .where(baseWhere)
      .groupBy(osLabel)
      .orderBy(desc(count()))
      .limit(10),
    db
      .select({
        hour: sql<number>`(extract(hour from ${localTime(loginLogs.createdAt)}))::integer`,
        cnt: count(),
      })
      .from(loginLogs)
      .where(baseWhere)
      .groupBy(sql`extract(hour from ${localTime(loginLogs.createdAt)})`)
      .orderBy(sql`extract(hour from ${localTime(loginLogs.createdAt)})`),
    db
      .select({ message: loginLogs.message, cnt: count() })
      .from(loginLogs)
      .where(and(baseWhere, eq(loginLogs.status, 'fail'), sql`${loginLogs.message} is not null`))
      .groupBy(loginLogs.message)
      .orderBy(desc(count()))
      .limit(8),
    db
      .select({ location: loginLogs.location, cnt: count() })
      .from(loginLogs)
      .where(and(baseWhere, sql`${loginLogs.location} is not null`))
      .groupBy(loginLogs.location)
      .orderBy(desc(count()))
      .limit(10),
    db
      .select({
        dow: sql<number>`(extract(isodow from ${localTime(loginLogs.createdAt)}))::integer`,
        hour: sql<number>`(extract(hour from ${localTime(loginLogs.createdAt)}))::integer`,
        cnt: count(),
      })
      .from(loginLogs)
      .where(baseWhere)
      .groupBy(
        sql`extract(isodow from ${localTime(loginLogs.createdAt)})`,
        sql`extract(hour from ${localTime(loginLogs.createdAt)})`,
      ),
    db
      .select({
        resolution: sql<string>`(${loginLogs.screenWidth} || '×' || ${loginLogs.screenHeight})`,
        cnt: count(),
      })
      .from(loginLogs)
      .where(and(baseWhere, sql`${loginLogs.screenWidth} is not null`, sql`${loginLogs.screenHeight} is not null`))
      .groupBy(loginLogs.screenWidth, loginLogs.screenHeight)
      .orderBy(desc(count()))
      .limit(8),
    db
      .select({ gpu: loginLogs.gpu, cnt: count() })
      .from(loginLogs)
      .where(and(baseWhere, sql`${loginLogs.gpu} is not null`))
      .groupBy(loginLogs.gpu)
      .orderBy(desc(count()))
      .limit(8),
  ]);

  const s = summaryRows[0] ?? { total: 0, successCount: 0, failCount: 0 };
  const ps = prevSummaryRows[0] ?? { total: 0, successCount: 0, failCount: 0 };
  const hourlyMap = new Map(hourlyRaw.map((r) => [r.hour, r.cnt]));
  const dowHourMap = new Map(dowHourRaw.map((r) => [`${r.dow}-${r.hour}`, r.cnt]));
  const nicknameMap = await getNicknameMap(userStats.map((r) => r.username));

  return {
    summary: {
      total: s.total,
      successCount: Number(s.successCount),
      failCount: Number(s.failCount),
    },
    prevSummary: {
      total: ps.total,
      successCount: Number(ps.successCount),
      failCount: Number(ps.failCount),
    },
    dailyStats: dailyStats.map((r) => ({
      date: r.date || startDateLabel,
      count: r.count,
      successCount: Number(r.successCount),
      failCount: Number(r.failCount),
    })),
    userStats: userStats.map((r) => ({
      username: r.username,
      nickname: nicknameMap.get(r.username) ?? null,
      count: r.cnt,
    })),
    ipStats: ipStats.map((r) => ({ ip: r.ip ?? '未知', count: r.cnt })),
    ipFailStats: ipFailStats.map((r) => ({ ip: r.ip ?? '未知', count: r.cnt })),
    browserStats: browserStats.map((r) => ({ browser: displayClientLabel(r.browser), count: r.cnt })),
    osStats: osStats.map((r) => ({ os: displayClientLabel(r.os), count: r.cnt })),
    hourlyStats: Array.from({ length: 24 }, (_, h) => ({ hour: h, count: hourlyMap.get(h) ?? 0 })),
    failReasonStats: failReasonStats.map((r) => ({ message: r.message ?? '未知原因', count: r.cnt })),
    locationStats: locationStats.map((r) => ({ location: r.location ?? '未知', count: r.cnt })),
    // 展平为 7×24 完整矩阵，前端热力图无需再补零
    dowHourStats: Array.from({ length: 7 }, (_, d) =>
      Array.from({ length: 24 }, (_, h) => ({ dow: d + 1, hour: h, count: dowHourMap.get(`${d + 1}-${h}`) ?? 0 })),
    ).flat(),
    resolutionStats: resolutionStats.map((r) => ({ resolution: r.resolution, count: r.cnt })),
    gpuStats: gpuStats.map((r) => ({ gpu: r.gpu ?? '未知', count: r.cnt })),
  };
}

function buildCleanLoginLogsWhere(days: number) {
  return buildWhere(
    days === 0 ? undefined : lte(loginLogs.createdAt, new Date(Date.now() - days * 86_400_000)),
    tenantCondition(loginLogs, currentUser()),
  );
}

function mapLoginLogForAudit(row: typeof loginLogs.$inferSelect) {
  return {
    id: row.id,
    username: row.username,
    eventType: row.eventType,
    ip: row.ip,
    status: row.status,
    message: row.message,
    createdAt: formatDateTime(row.createdAt),
  };
}

export async function getCleanLoginLogsBeforeAudit(days: number) {
  const where = buildCleanLoginLogsWhere(days);
  const [total, sample] = await Promise.all([
    db.$count(loginLogs, where),
    db.select().from(loginLogs).where(where).orderBy(desc(loginLogs.createdAt)).limit(20),
  ]);
  return { days, total, sample: sample.map(mapLoginLogForAudit) };
}

/**
 * 手动清除当前租户视角内的登录日志；days=0 不限制时间，分批删除避免载入全部主键。
 */
export async function cleanLoginLogs(days: number) {
  const deleted = await deleteLogRows(loginLogs, buildCleanLoginLogsWhere(days));
  loginStatsCache.clear();
  return deleted;
}
