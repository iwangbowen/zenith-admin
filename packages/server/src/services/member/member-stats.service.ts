/**
 * 会员数据看板统计服务（只读聚合）。
 * 概览卡片 + 图表（注册趋势 / 等级分布 / 积分收支 / 签到人数）。
 */
import { percentOf } from '@zenith/shared/core';
import { MEMBER_COUPON_STATUSES, MEMBER_COUPON_STATUS_LABELS } from '@zenith/shared/member';
import { count, sql, and, gte, gt, lt, eq, isNull, or } from 'drizzle-orm';
import { db } from '../../db';
import {
  members,
  memberLevels,
  memberPointAccounts,
  memberWallets,
  memberPointTransactions,
  memberCheckins,
  memberCoupons,
  memberWalletTransactions,
  notificationDispatches,
  notificationOutbox,
  retentionPolicies,
} from '../../db/schema';
import { buildDateAxis, formatDate, startOfDayAgo, startOfMonth, startOfToday } from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';

const DAY_MS = 86_400_000;

async function getActivation7d(now: Date) {
  const start = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const latestEligibleRegistration = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const [row] = await db.execute<{ eligible: number; activated: number; checkedIn: number; exchanged: number }>(sql`
    WITH cohort AS (
      SELECT ${members.id} AS id, ${members.createdAt} AS registered_at,
        ${members.createdAt} + interval '168 hours' AS deadline
      FROM ${members}
      WHERE ${members.deletedAt} IS NULL
        AND ${members.registerSource} IN ('web', 'h5', 'app')
        AND ${members.createdAt} >= ${start}::timestamptz
        AND ${members.createdAt} <= ${latestEligibleRegistration}::timestamptz
    ), activation AS (
      SELECT EXISTS (SELECT 1 FROM ${memberCheckins}
        WHERE ${memberCheckins.memberId} = cohort.id AND ${memberCheckins.isMakeup} = false
          AND ${memberCheckins.createdAt} >= cohort.registered_at AND ${memberCheckins.createdAt} < cohort.deadline
      ) AS checked_in,
        EXISTS (SELECT 1 FROM ${memberPointTransactions}
        WHERE ${memberPointTransactions.memberId} = cohort.id
          AND ${memberPointTransactions.type} = 'redeem' AND ${memberPointTransactions.bizType} = 'coupon_exchange'
          AND ${memberPointTransactions.createdAt} >= cohort.registered_at AND ${memberPointTransactions.createdAt} < cohort.deadline
      ) AS exchanged
      FROM cohort
    )
    SELECT count(*)::int AS eligible,
      (count(*) FILTER (WHERE checked_in OR exchanged))::int AS activated,
      (count(*) FILTER (WHERE checked_in))::int AS "checkedIn",
      (count(*) FILTER (WHERE exchanged))::int AS exchanged
    FROM activation
  `);
  return row;
}

async function getExpiryReminderCouponRedemption(now: Date) {
  // Keep the entire 30-day expiry window and an additional 30 days of advance reminders.
  const expiryStart = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const evidenceStart = new Date(now.getTime() - 60 * DAY_MS).toISOString();
  const [row] = await db.execute<{ retained: boolean; reminded: number; redeemed: number }>(sql`
    WITH retention AS (
      SELECT NOT EXISTS (SELECT 1 FROM ${retentionPolicies}
        WHERE ${retentionPolicies.policyKey} IN ('notification_outbox', 'notification_dispatches')
          AND ${retentionPolicies.enabled} AND ${retentionPolicies.retentionDays} BETWEEN 1 AND 59
      ) AS retained
    ), first_reminder AS (
      SELECT ${memberCoupons.id} AS id, ${memberCoupons.usedAt} AS used_at, ${memberCoupons.expireAt} AS expire_at,
        min(${notificationDispatches.createdAt}) AS sent_at
      FROM ${notificationDispatches}
      INNER JOIN ${notificationOutbox} ON ${notificationOutbox.id} = ${notificationDispatches.outboxId}
        AND ${notificationOutbox.eventKey} = 'member.lifecycle.expiring'
        AND ${notificationOutbox.tenantId} IS NOT DISTINCT FROM ${notificationDispatches.tenantId}
      CROSS JOIN LATERAL jsonb_array_elements(CASE
        WHEN jsonb_typeof(${notificationOutbox.vars}->'couponIds') = 'array' THEN ${notificationOutbox.vars}->'couponIds'
        ELSE '[]'::jsonb END) AS coupon_ref(value)
      INNER JOIN ${memberCoupons} ON ${memberCoupons.id} = CASE
        WHEN jsonb_typeof(coupon_ref.value) = 'number' AND (coupon_ref.value #>> '{}') ~ '^[1-9][0-9]{0,9}$'
        THEN (coupon_ref.value #>> '{}')::bigint END
        AND ${memberCoupons.memberId} = ${notificationDispatches.recipientId}
      INNER JOIN ${members} ON ${members.id} = ${memberCoupons.memberId}
        AND ${members.tenantId} IS NOT DISTINCT FROM ${notificationDispatches.tenantId}
      WHERE (SELECT retained FROM retention)
        AND ${notificationDispatches.eventKey} = 'member.lifecycle.expiring'
        AND ${notificationDispatches.recipientType} = 'member' AND ${notificationDispatches.decision} = 'sent'
        AND ${notificationDispatches.createdAt} >= ${evidenceStart}::timestamptz
        AND ${notificationDispatches.createdAt} < ${memberCoupons.expireAt}
        AND ${memberCoupons.expireAt} >= ${expiryStart}::timestamptz AND ${memberCoupons.expireAt} <= ${now.toISOString()}::timestamptz
        AND (${memberCoupons.usedAt} IS NULL OR ${memberCoupons.usedAt} > ${notificationDispatches.createdAt})
      GROUP BY ${memberCoupons.id}
    )
    SELECT (SELECT retained FROM retention) AS retained, count(*)::int AS reminded,
      (count(*) FILTER (WHERE used_at > sent_at AND used_at < expire_at))::int AS redeemed
    FROM first_reminder
  `);
  return row.retained ? { reminded: row.reminded, redeemed: row.redeemed } : null;
}

export async function getMemberStats() {
  const todayStart = startOfToday();
  const todayEnd = startOfDayAgo(-1);
  const monthStart = startOfMonth(todayStart);
  const days30Ago = startOfDayAgo(29);
  const todayStr = formatDate(todayStart);
  const now = new Date();

  // 统计口径统一排除软删除会员；积分/余额为当前负债，随会员删除移出统计
  const notDeleted = isNull(members.deletedAt);
  const [
    totalMembers,
    todayNewMembers,
    monthNewMembers,
    activeMembers30d,
    pointSumRow,
    walletSumRow,
    todayCheckinRows,
    availableCouponRows,
    activation7d,
    expiryReminderCouponRedemption,
  ] = await Promise.all([
    db.$count(members, notDeleted),
    db.$count(members, and(notDeleted, gte(members.createdAt, todayStart), lt(members.createdAt, todayEnd))),
    db.$count(members, and(notDeleted, gte(members.createdAt, monthStart))),
    db.$count(members, and(notDeleted, gte(members.lastLoginAt, days30Ago), lt(members.lastLoginAt, todayEnd))),
    db
      .select({ v: sql<number>`coalesce(sum(${memberPointAccounts.balance}), 0)::int` })
      .from(memberPointAccounts)
      .innerJoin(members, eq(members.id, memberPointAccounts.memberId))
      .where(notDeleted),
    db
      .select({ v: sql<number>`coalesce(sum(${memberWallets.balance}), 0)::int` })
      .from(memberWallets)
      .innerJoin(members, eq(members.id, memberWallets.memberId))
      .where(notDeleted),
    db
      .select({ v: count() })
      .from(memberCheckins)
      .innerJoin(members, eq(members.id, memberCheckins.memberId))
      .where(and(eq(memberCheckins.checkinDate, todayStr), notDeleted)),
    db
      .select({ v: count() })
      .from(memberCoupons)
      .innerJoin(members, eq(members.id, memberCoupons.memberId))
      .where(
        and(
          eq(memberCoupons.status, 'unused'),
          or(isNull(memberCoupons.expireAt), gt(memberCoupons.expireAt, now)),
          notDeleted,
        ),
      ),
    getActivation7d(now),
    getExpiryReminderCouponRedemption(now),
  ]);

  const todayCheckins = todayCheckinRows[0]?.v ?? 0;
  const availableCoupons = availableCouponRows[0]?.v ?? 0;

  const totalPoints = pointSumRow[0]?.v ?? 0;
  const totalWalletBalance = walletSumRow[0]?.v ?? 0;
  const todayCheckinRate = percentOf(todayCheckins, totalMembers) ?? 0;

  return {
    totalMembers,
    todayNewMembers,
    monthNewMembers,
    activeMembers30d,
    totalPoints,
    totalWalletBalance,
    todayCheckins,
    todayCheckinRate,
    availableCoupons,
    activation7d,
    expiryReminderCouponRedemption,
  };
}

export async function getMemberCharts() {
  const days30Ago = startOfDayAgo(29);
  const days7Ago = startOfDayAgo(6);
  const active7 = days7Ago;
  const active30 = days30Ago;
  const active90 = startOfDayAgo(89);

  const [
    registerRows,
    levelRows,
    pointRows,
    checkinRows,
    activityRows,
    rechargeRows,
    walletRows,
    sourceRows,
    couponRows,
  ] = await Promise.all([
    db
      .select({
        date: localDate(members.createdAt),
        count: count(),
      })
      .from(members)
      .where(and(isNull(members.deletedAt), gte(members.createdAt, days30Ago)))
      .groupBy(localDate(members.createdAt))
      .orderBy(localDate(members.createdAt)),
    db
      .select({
        levelId: members.levelId,
        name: memberLevels.name,
        count: count(),
      })
      .from(members)
      .leftJoin(memberLevels, eq(memberLevels.id, members.levelId))
      .where(isNull(members.deletedAt))
      .groupBy(members.levelId, memberLevels.name),
    db
      .select({
        date: localDate(memberPointTransactions.createdAt),
        earned: sql<number>`coalesce(sum(case when ${memberPointTransactions.amount} > 0 then ${memberPointTransactions.amount} else 0 end), 0)::int`,
        spent: sql<number>`coalesce(sum(case when ${memberPointTransactions.amount} < 0 then -${memberPointTransactions.amount} else 0 end), 0)::int`,
      })
      .from(memberPointTransactions)
      .where(gte(memberPointTransactions.createdAt, days30Ago))
      .groupBy(localDate(memberPointTransactions.createdAt))
      .orderBy(localDate(memberPointTransactions.createdAt)),
    db
      .select({
        date: memberCheckins.checkinDate,
        count: count(),
      })
      .from(memberCheckins)
      .where(gte(memberCheckins.checkinDate, formatDate(days7Ago)))
      .groupBy(memberCheckins.checkinDate)
      .orderBy(memberCheckins.checkinDate),
    // 活跃分层（按最后登录时间分桶，RFM 中的 Recency）
    // 注：select 投影中的参数无列类型上下文，需显式转 timestamptz
    db
      .select({
        segment: sql<string>`case
        when ${members.lastLoginAt} >= ${active7.toISOString()}::timestamptz then '7天活跃'
        when ${members.lastLoginAt} >= ${active30.toISOString()}::timestamptz then '30天活跃'
        when ${members.lastLoginAt} >= ${active90.toISOString()}::timestamptz then '90天活跃'
        when ${members.lastLoginAt} is not null then '沉睡'
        else '从未登录' end`,
        count: count(),
      })
      .from(members)
      .where(isNull(members.deletedAt))
      .groupBy(sql`1`),
    // 充值能力分层（累计充值金额分档，RFM 中的 Monetary；单位分）
    db
      .select({
        segment: sql<string>`case
        when ${memberWallets.totalRecharge} = 0 then '未充值'
        when ${memberWallets.totalRecharge} < 10000 then '100元以下'
        when ${memberWallets.totalRecharge} < 50000 then '100-500元'
        else '500元以上' end`,
        count: count(),
      })
      .from(memberWallets)
      .innerJoin(members, eq(members.id, memberWallets.memberId))
      .where(isNull(members.deletedAt))
      .groupBy(sql`1`),
    // 近30天钱包收支（单位分）
    db
      .select({
        date: localDate(memberWalletTransactions.createdAt),
        income: sql<number>`coalesce(sum(case when ${memberWalletTransactions.amount} > 0 then ${memberWalletTransactions.amount} else 0 end), 0)::int`,
        expense: sql<number>`coalesce(sum(case when ${memberWalletTransactions.amount} < 0 then -${memberWalletTransactions.amount} else 0 end), 0)::int`,
      })
      .from(memberWalletTransactions)
      .where(gte(memberWalletTransactions.createdAt, days30Ago))
      .groupBy(localDate(memberWalletTransactions.createdAt))
      .orderBy(localDate(memberWalletTransactions.createdAt)),
    db
      .select({ source: members.registerSource, count: count() })
      .from(members)
      .where(isNull(members.deletedAt))
      .groupBy(members.registerSource),
    db.select({ status: memberCoupons.status, count: count() }).from(memberCoupons).groupBy(memberCoupons.status),
  ]);

  const axis30 = buildDateAxis(days30Ago, 30);
  const axis7 = buildDateAxis(days7Ago, 7);

  const registerMap = new Map(registerRows.map((r) => [r.date, r.count]));
  const registerTrend = axis30.map((date) => ({ date, count: registerMap.get(date) ?? 0 }));

  const pointMap = new Map(pointRows.map((r) => [r.date, { earned: r.earned, spent: r.spent }]));
  const pointTrend = axis30.map((date) => ({
    date,
    earned: pointMap.get(date)?.earned ?? 0,
    spent: pointMap.get(date)?.spent ?? 0,
  }));

  const checkinMap = new Map(checkinRows.map((r) => [r.date, r.count]));
  const checkinTrend = axis7.map((date) => ({ date, count: checkinMap.get(date) ?? 0 }));

  const levelDistribution = levelRows.map((r) => ({ name: r.name ?? '无等级', value: r.count }));

  // 固定展示顺序（SQL group 结果无序）
  const ACTIVITY_ORDER = ['7天活跃', '30天活跃', '90天活跃', '沉睡', '从未登录'];
  const activityMap = new Map(activityRows.map((r) => [r.segment, r.count]));
  const activitySegments = ACTIVITY_ORDER.map((name) => ({ name, value: activityMap.get(name) ?? 0 })).filter(
    (s) => s.value > 0,
  );

  const RECHARGE_ORDER = ['未充值', '100元以下', '100-500元', '500元以上'];
  const rechargeMap = new Map(rechargeRows.map((r) => [r.segment, r.count]));
  const rechargeSegments = RECHARGE_ORDER.map((name) => ({ name, value: rechargeMap.get(name) ?? 0 }));

  const walletMap = new Map(walletRows.map((r) => [r.date, { income: r.income, expense: r.expense }]));
  const walletTrend = axis30.map((date) => ({
    date,
    income: walletMap.get(date)?.income ?? 0,
    expense: walletMap.get(date)?.expense ?? 0,
  }));

  const SOURCE_LABELS: Record<string, string> = {
    web: '网页注册',
    admin: '后台创建',
    invite: '邀请注册',
    mp: '公众号',
    app: 'App',
    import: '批量导入',
  };
  const sourceDistribution = sourceRows
    .map((r) => ({ name: SOURCE_LABELS[r.source] ?? r.source, value: r.count }))
    .sort((a, b) => b.value - a.value);

  const couponMap = new Map<string, number>(couponRows.map((r) => [r.status, r.count]));
  const couponStatusDistribution = MEMBER_COUPON_STATUSES.filter(
    (status) => status === 'unused' || status === 'used' || status === 'expired' || couponMap.has(status),
  ).map((status) => ({ name: MEMBER_COUPON_STATUS_LABELS[status], value: couponMap.get(status) ?? 0 }));

  return {
    registerTrend,
    levelDistribution,
    pointTrend,
    checkinTrend,
    activitySegments,
    rechargeSegments,
    walletTrend,
    sourceDistribution,
    couponStatusDistribution,
  };
}
