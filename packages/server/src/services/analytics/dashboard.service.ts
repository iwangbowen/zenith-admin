import { count, and, gte, lt, eq, desc } from 'drizzle-orm';
import type { DashboardCharts, DashboardStats } from '@zenith/shared/analytics';
import { db } from '../../db';
import { users, loginLogs, operationLogs } from '../../db/schema';
import { isSuperAdmin } from '../../lib/permissions';
import { getActiveAdminUserCount } from './reports';
import { getTenantScopeId, tenantCondition } from '../../lib/tenant';
import { TtlCache } from '../../lib/ttl-cache';
import { HTTPException } from 'hono/http-exception';
import type { JwtPayload } from '../../middleware/auth';
import { currentUser } from '../../lib/context';
import { formatDate, startOfDayAgo, startOfToday } from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';

type DashboardScope = ReturnType<typeof getTenantScopeId>;

function createDashboardCaches(dayStart: number) {
  const options = { staleWhileRevalidate: false, jitter: 0 };
  return {
    dayStart,
    stats: new TtlCache<DashboardScope, DashboardStats>(10_000, options),
    charts: new TtlCache<DashboardScope, DashboardCharts>(30_000, options),
  };
}

let dashboardCaches: ReturnType<typeof createDashboardCaches> | undefined;

function cachesForDay(today: Date) {
  const dayStart = today.getTime();
  // The date window and the in-flight query both belong to this business day.
  if (dashboardCaches?.dayStart !== dayStart) dashboardCaches = createDashboardCaches(dayStart);
  return dashboardCaches;
}

function ensureSuperAdmin(user: JwtPayload) {
  if (!isSuperAdmin(user)) throw new HTTPException(403, { message: '无权限' });
}

export async function getDashboardStats() {
  const user = currentUser();
  ensureSuperAdmin(user);
  const todayStart = startOfToday();
  return cachesForDay(todayStart).stats.get(getTenantScopeId(user), () => loadDashboardStats(user, todayStart));
}

async function loadDashboardStats(user: JwtPayload, todayStart: Date): Promise<DashboardStats> {
  const todayEnd = new Date(todayStart);
  todayEnd.setDate(todayEnd.getDate() + 1);

  const utc = tenantCondition(users, user);
  const ltc = tenantCondition(loginLogs, user);
  const otc = tenantCondition(operationLogs, user);

  const todayLoginWhere = ltc
    ? and(
        gte(loginLogs.createdAt, todayStart),
        lt(loginLogs.createdAt, todayEnd),
        eq(loginLogs.eventType, 'login'),
        ltc,
      )
    : and(gte(loginLogs.createdAt, todayStart), lt(loginLogs.createdAt, todayEnd), eq(loginLogs.eventType, 'login'));
  const todayOpWhere = otc
    ? and(gte(operationLogs.createdAt, todayStart), lt(operationLogs.createdAt, todayEnd), otc)
    : and(gte(operationLogs.createdAt, todayStart), lt(operationLogs.createdAt, todayEnd));

  const [totalUsers, todayLogins, todayOperations, onlineUsers] = await Promise.all([
    db.$count(users, utc),
    db.$count(loginLogs, todayLoginWhere),
    db.$count(operationLogs, todayOpWhere),
    // 在线口径与行为分析实时看板一致：近 5 分钟有活动的登录用户数
    getActiveAdminUserCount(),
  ]);
  return { totalUsers, onlineUsers, todayLogins, todayOperations };
}

export async function getDashboardCharts() {
  const user = currentUser();
  ensureSuperAdmin(user);
  const todayStart = startOfToday();
  return cachesForDay(todayStart).charts.get(getTenantScopeId(user), () => loadDashboardCharts(user, todayStart));
}

async function loadDashboardCharts(user: JwtPayload, todayStart: Date): Promise<DashboardCharts> {
  const sevenDaysAgo = startOfDayAgo(6);
  const tomorrowStart = new Date(todayStart);
  tomorrowStart.setDate(tomorrowStart.getDate() + 1);

  const ltc = tenantCondition(loginLogs, user);
  const otc = tenantCondition(operationLogs, user);

  const loginRangeWhere = ltc
    ? and(gte(loginLogs.createdAt, sevenDaysAgo), eq(loginLogs.eventType, 'login'), ltc)
    : and(gte(loginLogs.createdAt, sevenDaysAgo), eq(loginLogs.eventType, 'login'));
  const operationRangeWhere = otc
    ? and(gte(operationLogs.createdAt, sevenDaysAgo), lt(operationLogs.createdAt, tomorrowStart), otc)
    : and(gte(operationLogs.createdAt, sevenDaysAgo), lt(operationLogs.createdAt, tomorrowStart));

  const loginTrendCount = count();
  const operationTypeCount = count();
  const loginDay = localDate(loginLogs.createdAt);
  const operationDay = localDate(operationLogs.createdAt);
  const [loginTrendRows, operationDistributionRows] = await Promise.all([
    db
      .select({
        date: loginDay,
        status: loginLogs.status,
        count: loginTrendCount,
      })
      .from(loginLogs)
      .where(loginRangeWhere)
      .groupBy(loginDay, loginLogs.status)
      .orderBy(loginDay),
    // 按天返回全部模块：首页日期条切换时在本地切片，避免每天单独请求一次
    db
      .select({ date: operationDay, module: operationLogs.module, count: operationTypeCount })
      .from(operationLogs)
      .where(operationRangeWhere)
      .groupBy(operationDay, operationLogs.module)
      .orderBy(operationDay, desc(operationTypeCount)),
  ]);

  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(sevenDaysAgo);
    d.setDate(d.getDate() + i);
    dates.push(formatDate(d));
  }

  const trendMap: Record<string, { successCount: number; failCount: number }> = {};
  for (const row of loginTrendRows) {
    if (!trendMap[row.date]) trendMap[row.date] = { successCount: 0, failCount: 0 };
    if (row.status === 'success') trendMap[row.date].successCount = row.count;
    else trendMap[row.date].failCount = row.count;
  }
  const loginTrend = dates.map((date) => ({
    date,
    successCount: trendMap[date]?.successCount ?? 0,
    failCount: trendMap[date]?.failCount ?? 0,
  }));

  return {
    loginTrend,
    operationDistribution: operationDistributionRows.map((r) => ({
      date: r.date,
      module: r.module ?? '未知',
      count: r.count,
    })),
  };
}
