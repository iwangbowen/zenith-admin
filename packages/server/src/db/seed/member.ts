import { memberLevels, memberTags, coupons, checkinRules, checkinSettings, checkinMilestones } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_MEMBER_LEVELS, SEED_MEMBER_TAGS, SEED_COUPONS, SEED_CHECKIN_MILESTONES } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedMemberConfigs(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ── 会员等级 ──────────────────────────────────────────────────
  await db
    .insert(memberLevels)
    .overridingSystemValue()
    .values(
      SEED_MEMBER_LEVELS.map(({ id, name, level, growthThreshold, discount, benefits, sort, status }) => ({
        id,
        name,
        level,
        growthThreshold,
        discount,
        benefits,
        sort,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('member_levels_id_seq', GREATEST((SELECT MAX(id) FROM member_levels), 1))`);
  logger.info('  ✔ Member levels seeded (onConflictDoNothing)');

  // ── 优惠券模板 ────────────────────────────────────────────────
  await db
    .insert(coupons)
    .overridingSystemValue()
    .values(
      SEED_COUPONS.map(
        ({
          id,
          name,
          type,
          faceValue,
          threshold,
          maxDiscount,
          totalQuantity,
          perLimit,
          validType,
          validDays,
          exchangePoints,
          status,
          description,
        }) => ({
          id,
          name,
          type,
          faceValue,
          threshold,
          maxDiscount,
          totalQuantity,
          perLimit,
          validType,
          validDays,
          exchangePoints: exchangePoints ?? 0,
          status,
          description,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('coupons_id_seq', GREATEST((SELECT MAX(id) FROM coupons), 1))`);
  logger.info('  ✔ Coupons seeded (onConflictDoNothing)');

  // ── 会员标签 ──────────────────────────────────────────────────
  await db
    .insert(memberTags)
    .overridingSystemValue()
    .values(
      SEED_MEMBER_TAGS.map(({ id, name, color, description, sort, status }) => ({
        id,
        name,
        color,
        description,
        sort,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('member_tags_id_seq', GREATEST((SELECT MAX(id) FROM member_tags), 1))`);
  logger.info('  ✔ Member tags seeded (onConflictDoNothing)');

  // ── 签到规则 ──────────────────────────────────────────────────
  await db
    .insert(checkinRules)
    .values([
      { dayNumber: 1, points: 10, experience: 5, remark: '第1天签到' },
      { dayNumber: 2, points: 10, experience: 5, remark: '第2天签到' },
      { dayNumber: 3, points: 15, experience: 8, remark: '第3天签到' },
      { dayNumber: 4, points: 15, experience: 8, remark: '第4天签到' },
      { dayNumber: 5, points: 20, experience: 10, remark: '第5天签到' },
      { dayNumber: 6, points: 20, experience: 10, remark: '第6天签到' },
      { dayNumber: 7, points: 50, experience: 30, remark: '连续7天签到（周奖励）' },
    ])
    .onConflictDoNothing();
  logger.info('  ✔ Checkin rules seeded (onConflictDoNothing)');

  // ── 签到设置（单行，id 固定为 1）────────────────────────────────
  await db
    .insert(checkinSettings)
    .overridingSystemValue()
    .values({ id: 1, makeupEnabled: true, makeupCostPoints: 20, makeupMaxDays: 7 })
    .onConflictDoNothing();
  logger.info('  ✔ Checkin settings seeded (onConflictDoNothing)');

  // ── 签到里程碑（数据来源：@zenith/shared SEED_CHECKIN_MILESTONES）──
  await db
    .insert(checkinMilestones)
    .overridingSystemValue()
    .values(
      SEED_CHECKIN_MILESTONES.map(
        ({ id, title, cumulativeDays, rewardType, rewardPoints, couponId, enabled, remark }) => ({
          id,
          title,
          cumulativeDays,
          rewardType,
          rewardPoints,
          couponId,
          enabled,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('checkin_milestones_id_seq', GREATEST((SELECT MAX(id) FROM checkin_milestones), 1))`,
  );
  logger.info('  ✔ Checkin milestones seeded (onConflictDoNothing)');
}
