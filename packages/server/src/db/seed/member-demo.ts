import { memberPointBatches } from '../schema/member';
import {
  memberLevels,
  members,
  memberPointAccounts,
  memberPointTransactions,
  memberWallets,
  coupons,
  memberCoupons,
} from '../schema';
import { hashPassword } from '../../lib/password';
import { and, eq, isNull, sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import type { SeedContext } from './context';

export async function seedDemoMember(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ── 演示会员（手机号 13800138000 / 密码 123456）────────────────────────
  const existingDemoMember = await db
    .select({ id: members.id })
    .from(members)
    .where(eq(members.phone, '13800138000'))
    .limit(1);
  if (existingDemoMember.length === 0) {
    const memberPwd = await hashPassword('123456');
    const [normalLevel] = await db
      .select({ id: memberLevels.id })
      .from(memberLevels)
      .where(and(eq(memberLevels.level, 1), isNull(memberLevels.tenantId)))
      .limit(1);
    const [demoMember] = await db
      .insert(members)
      .values({
        phone: '13800138000',
        nickname: '演示会员',
        password: memberPwd,
        status: 'active',
        levelId: normalLevel?.id ?? null,
        growthValue: 0,
        registerSource: 'seed',
      })
      .returning({ id: members.id });
    // 初始化积分账户，使演示会员可以直接兑换第一张积分券。
    const welcomePoints = 200;
    await db.transaction(async (tx) => {
      await tx
        .insert(memberPointAccounts)
        .values({ memberId: demoMember.id, balance: welcomePoints, totalEarned: welcomePoints });
      const [grant] = await tx
        .insert(memberPointTransactions)
        .values({
          memberId: demoMember.id,
          type: 'earn',
          amount: welcomePoints,
          balanceAfter: welcomePoints,
          bizType: 'register',
          bizId: String(demoMember.id),
          remark: '注册赠送积分',
        })
        .returning({ id: memberPointTransactions.id });
      await tx
        .insert(memberPointBatches)
        .values({ memberId: demoMember.id, grantTransactionId: grant.id, remaining: welcomePoints });
    });
    await db.insert(memberWallets).values({ memberId: demoMember.id, balance: 0 });
    // 发放一张优惠券
    const [firstCoupon] = await db.select().from(coupons).limit(1);
    if (firstCoupon) {
      const expireAt = firstCoupon.validDays ? new Date(Date.now() + firstCoupon.validDays * 86_400_000) : null;
      const { name, type, faceValue, threshold, maxDiscount } = firstCoupon;
      await db.insert(memberCoupons).values({
        couponId: firstCoupon.id,
        memberId: demoMember.id,
        code: 'SEEDCOUPON0001',
        status: 'unused',
        expireAt,
        validFrom: firstCoupon.validType === 'fixed' ? firstCoupon.validStart : null,
        terms: { name, type, faceValue, threshold, maxDiscount },
      });
      await db
        .update(coupons)
        .set({ issuedQuantity: sql`${coupons.issuedQuantity} + 1` })
        .where(eq(coupons.id, firstCoupon.id));
    }
    logger.info('  ✔ Demo member seeded (13800138000 / 123456)');
  }
}
