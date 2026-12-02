/**
 * 会员数据例行维护（系统周期任务 member-housekeeping 调用）。
 *
 * - 券过期：复用 coupons.service 的 expireCoupons()，修正统计口径
 * - 积分过期：按已发放批次的期效扣减剩余积分并记流水
 * - grantBirthdayGifts()：生日当天自动发放积分/优惠券（system_configs 控制，按年幂等防重发）
 *
 * 会员登录日志的保留由 `data-retention` 任务按 `member_login_logs` 策略统一清理。
 */
import dayjs from 'dayjs';
import { and, eq, gt, gte, inArray, isNull, like, lte } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { coupons, memberCoupons, memberPointBatches, memberPointTransactions, members } from '../../db/schema';
import { getSettings } from '../../lib/settings';
import logger from '../../lib/logger';
import { earnPoints, expireMemberPointBatches } from './member-points.service';
import { expireCoupons, grantCouponInTx } from './coupons.service';
import { createMemberNotification } from './member-notifications.service';
import { closeSettledMemberAccounts } from './member-deactivation.service';

/** 未使用且已过实际过期时间的券批量置为 expired，返回处理数量 */
export async function expireMemberCoupons(): Promise<number> {
  return expireCoupons();
}

export async function expirePointBatches(): Promise<{ expired: number; skipped: number }> {
  const now = new Date();
  const rows = await db
    .selectDistinct({ memberId: memberPointBatches.memberId })
    .from(memberPointBatches)
    .innerJoin(members, eq(members.id, memberPointBatches.memberId))
    .where(and(
      gt(memberPointBatches.remaining, 0),
      lte(memberPointBatches.expiresAt, now),
      isNull(members.deletedAt),
    ));

  let expired = 0;
  let skipped = 0;
  for (const row of rows) {
    try {
      expired += await expireMemberPointBatches(row.memberId, now);
    } catch (err) {
      skipped += 1;
      logger.warn(`[MemberHousekeeping] 积分过期跳过 memberId=${row.memberId}: ${(err as Error).message}`);
    }
  }
  return { expired, skipped };
}

/**
 * 生日礼自动发放：生日为今天（MM-DD 匹配）的启用会员，
 * 发放 `member_birthday_points` 积分与/或 `member_birthday_coupon_id` 优惠券。
 * 幂等：积分以流水 (bizType='birthday', bizId=年份) 查重；券以 member_coupons 同标记查重，每年最多一次。
 */
export async function grantBirthdayGifts(): Promise<{ points: number; coupons: number; skipped: number }> {
  const { birthdayPoints: giftPoints, birthdayCouponId } = await getSettings('member');
  const giftCouponId = birthdayCouponId ?? 0;
  if (giftPoints <= 0 && giftCouponId <= 0) return { points: 0, coupons: 0, skipped: 0 };

  const monthDay = dayjs().format('MM-DD');
  const year = String(dayjs().year());
  // birthday 存储为 YYYY-MM-DD，按后 5 位匹配今天
  const birthdayMembers = await db
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.status, 'active'), isNull(members.deletedAt), isNull(members.deactivationRequestedAt), like(members.birthday, `%-${monthDay}`)));
  if (birthdayMembers.length === 0) return { points: 0, coupons: 0, skipped: 0 };

  // 批量预取今年已发放的会员集合，避免循环内逐会员两次存在性查询（N+1）
  const memberIds = birthdayMembers.map((m) => m.id);
  const [pointGrantedRows, couponGrantedRows] = await Promise.all([
    giftPoints > 0
      ? db.select({ memberId: memberPointTransactions.memberId }).from(memberPointTransactions)
        .where(and(
          eq(memberPointTransactions.bizType, 'birthday'),
          eq(memberPointTransactions.bizId, year),
          inArray(memberPointTransactions.memberId, memberIds),
        ))
      : Promise.resolve([]),
    giftCouponId > 0
      ? db.select({ memberId: memberCoupons.memberId }).from(memberCoupons)
        .where(and(
          eq(memberCoupons.sourceType, 'birthday'),
          eq(memberCoupons.sourceId, year),
          inArray(memberCoupons.memberId, memberIds),
        ))
      : Promise.resolve([]),
  ]);
  const pointGranted = new Set(pointGrantedRows.map((r) => r.memberId));
  const couponGranted = new Set(couponGrantedRows.map((r) => r.memberId));

  let pointsGranted = 0;
  let couponsGranted = 0;
  let skipped = 0;
  for (const m of birthdayMembers) {
    try {
      if (giftPoints > 0 && !pointGranted.has(m.id)) {
        await earnPoints(m.id, giftPoints, { bizType: 'birthday', bizId: year, remark: `${year} 年生日礼积分` });
        await createMemberNotification({
          memberId: m.id,
          type: 'birthday',
          title: '生日快乐 🎂',
          content: `生日礼 ${giftPoints} 积分已到账，祝你生日快乐！`,
          bizId: year,
        });
        pointsGranted += 1;
      }
      if (giftCouponId > 0 && !couponGranted.has(m.id)) {
        await db.transaction((tx) => grantCouponInTx(tx, giftCouponId, m.id, { bizType: 'birthday', bizId: year }));
        await createMemberNotification({
          memberId: m.id,
          type: 'birthday_coupon',
          title: '生日礼券已到账 🎁',
          content: '你的生日专属优惠券已发放，请到「我的卡券」查看。',
          bizId: year,
        });
        couponsGranted += 1;
      }
    } catch (err) {
      // 库存不足/限领等业务异常跳过该会员，不阻断整体发放
      skipped += 1;
      const msg = err instanceof HTTPException ? err.message : (err as Error).message;
      logger.warn(`[MemberHousekeeping] 生日礼发放跳过 memberId=${m.id}: ${msg}`);
    }
  }
  return { points: pointsGranted, coupons: couponsGranted, skipped };
}

/**
 * 券到期提醒：扫描 7 天内到期的未使用券，为持有会员发站内通知。
 * 以 (memberId, type='coupon_expiring', bizId=券记录ID) 防重，每张券只提醒一次。
 */
export async function notifyExpiringCoupons(): Promise<number> {
  const now = new Date();
  const soon = new Date(Date.now() + 7 * 86_400_000);
  const rows = await db
    .select({ id: memberCoupons.id, memberId: memberCoupons.memberId, expireAt: memberCoupons.expireAt, couponName: coupons.name })
    .from(memberCoupons)
    .innerJoin(coupons, eq(coupons.id, memberCoupons.couponId))
    .innerJoin(members, eq(members.id, memberCoupons.memberId))
    .where(and(
      eq(memberCoupons.status, 'unused'),
      gte(memberCoupons.expireAt, now),
      lte(memberCoupons.expireAt, soon),
      isNull(members.deletedAt),
    ));

  let notified = 0;
  for (const row of rows) {
    const expireDate = dayjs(row.expireAt).format('MM月DD日');
    const created = await createMemberNotification({
      memberId: row.memberId,
      type: 'coupon_expiring',
      title: '优惠券即将过期',
      content: `你的「${row.couponName}」将于 ${expireDate} 过期，记得及时使用。`,
      bizId: String(row.id),
    });
    if (created) notified += 1;
  }
  return notified;
}

/** 每日例行维护入口（券过期 → 积分不活跃过期 → 生日礼发放 → 券到期提醒 → 登录日志清理）*/
export async function runMemberHousekeeping(): Promise<string> {
  const coupons_ = await expireMemberCoupons();
  const points = await expirePointBatches();
  const closed = await closeSettledMemberAccounts();
  const birthday = await grantBirthdayGifts();
  const expiring = await notifyExpiringCoupons();
  return `券过期 ${coupons_} 张；积分过期 ${points.expired} 批（跳过 ${points.skipped} 户）；注销完成 ${closed} 户；生日礼积分 ${birthday.points} 人/发券 ${birthday.coupons} 人（跳过 ${birthday.skipped}）；到期提醒 ${expiring} 条`;
}
