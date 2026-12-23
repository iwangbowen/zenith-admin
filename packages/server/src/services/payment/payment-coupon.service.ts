/**
 * 支付立减（会员券）Service。
 *
 * 生命周期与支付订单严格对齐，防双花/防丢券：
 * 下单锁券（unused→reserved）后仅绑定的支付单能够核销或释放。
 * 支付事件经共享领域事件账本交接。
 * 券规则：amount 满减券按面值立减；percent 折扣券按折扣计算并受 maxDiscount 封顶；
 * 实付至少 1 分（渠道不支持 0 元单）。
 */
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { requireRow } from '../../lib/db-assert';
import type { DbTransaction } from '../../db/types';
import { memberCoupons, paymentOrders } from '../../db/schema';

export interface CouponLockResult {
  memberCouponId: number;
  /** 立减金额（分） */
  discount: number;
  couponName: string;
}

/** 计算券的立减金额（订单金额为优惠前原价） */
export function calcDiscount(
  coupon: { type: string; faceValue: number; maxDiscount: number | null },
  orderAmount: number,
): number {
  let discount: number;
  if (coupon.type === 'amount') {
    discount = coupon.faceValue;
  } else {
    // percent：faceValue=90 表示 9 折，立减 10%
    discount = Math.floor((orderAmount * (100 - coupon.faceValue)) / 100);
    if (coupon.maxDiscount != null) discount = Math.min(discount, coupon.maxDiscount);
  }
  // 实付至少 1 分
  return Math.max(0, Math.min(discount, orderAmount - 1));
}

/**
 * 下单锁券：校验归属、状态和固化条款后，将券原子占用至本次支付单。
 */
export async function lockCouponForPayment(
  memberCouponId: number,
  expectedMemberId: number,
  orderAmount: number,
  orderNo: string,
  executor: DbTransaction,
): Promise<CouponLockResult> {
  const row = await executor.query.memberCoupons.findFirst({
    where: eq(memberCoupons.id, memberCouponId),
  });
  if (!row || row.memberId !== expectedMemberId) throw new HTTPException(404, { message: '优惠券不存在' });
  if (row.status !== 'unused') throw new HTTPException(400, { message: '优惠券不可用（已使用/已冻结/已过期）' });
  const now = new Date();
  if (row.validFrom && row.validFrom > now) throw new HTTPException(400, { message: '优惠券尚未生效' });
  if (row.expireAt && row.expireAt <= now) throw new HTTPException(400, { message: '优惠券已过期' });
  const coupon = row.terms;
  if (orderAmount < coupon.threshold) {
    throw new HTTPException(400, { message: `未达到用券门槛（满 ${(coupon.threshold / 100).toFixed(2)} 元可用）` });
  }
  const discount = calcDiscount(coupon, orderAmount);
  if (discount <= 0) throw new HTTPException(400, { message: '该券对当前金额无优惠' });

  const [maybeLocked] = await executor
    .update(memberCoupons)
    .set({ status: 'reserved', reservedOrderNo: orderNo })
    .where(
      and(
        eq(memberCoupons.id, memberCouponId),
        eq(memberCoupons.status, 'unused'),
        or(isNull(memberCoupons.expireAt), gt(memberCoupons.expireAt, now)),
      ),
    )
    .returning({ id: memberCoupons.id });
  requireRow(maybeLocked, '优惠券已被其他订单占用，请刷新后重试', 400);
  return { memberCouponId, discount, couponName: coupon.name };
}

export async function releaseCouponForPaymentWithin(
  tx: DbTransaction,
  memberCouponId: number,
  orderNo: string,
): Promise<void> {
  await tx
    .update(memberCoupons)
    .set({
      status: sql`case when ${memberCoupons.expireAt} is not null and ${memberCoupons.expireAt} <= now() then 'expired'::member_coupon_status else 'unused'::member_coupon_status end`,
      reservedOrderNo: null,
    })
    .where(
      and(
        eq(memberCoupons.id, memberCouponId),
        eq(memberCoupons.reservedOrderNo, orderNo),
        eq(memberCoupons.status, 'reserved'),
      ),
    );
}

/** 支付成功核销并保留支付单号，事件重放不重复核销。 */
export async function redeemCouponForPaymentWithin(
  tx: DbTransaction,
  memberCouponId: number,
  orderNo: string,
): Promise<void> {
  await tx
    .update(memberCoupons)
    .set({ status: 'used', reservedOrderNo: null, usedAt: new Date(), bizType: 'payment', bizId: orderNo })
    .where(
      and(
        eq(memberCoupons.id, memberCouponId),
        eq(memberCoupons.reservedOrderNo, orderNo),
        eq(memberCoupons.status, 'reserved'),
      ),
    );
}

/** Apply the authoritative order's coupon effect in the settlement transaction. */
export async function settlePaymentCouponWithin(
  tx: DbTransaction,
  event: { type: string; orderNo: string },
): Promise<void> {
  if (!['payment.succeeded', 'payment.closed', 'payment.failed'].includes(event.type)) return;
  const [order] = await tx
    .select({ status: paymentOrders.status, memberCouponId: paymentOrders.memberCouponId })
    .from(paymentOrders)
    .where(eq(paymentOrders.orderNo, event.orderNo))
    .limit(1);
  const couponId = order?.memberCouponId;
  if (couponId == null) return;
  if (event.type === 'payment.succeeded') await redeemCouponForPaymentWithin(tx, couponId, event.orderNo);
  else if (order.status === 'closed' || order.status === 'failed')
    await releaseCouponForPaymentWithin(tx, couponId, event.orderNo);
}

/** Reissue only the coupon consumed by a fully refunded payment and keep its original term. */
export async function restoreFullyRefundedPaymentCouponWithin(tx: DbTransaction, orderNo: string): Promise<void> {
  const [order] = await tx
    .select({ memberCouponId: paymentOrders.memberCouponId })
    .from(paymentOrders)
    .where(and(eq(paymentOrders.orderNo, orderNo), eq(paymentOrders.status, 'refunded')))
    .limit(1);
  if (order?.memberCouponId == null) return;
  await tx
    .update(memberCoupons)
    .set({
      status: sql`case when ${memberCoupons.expireAt} is not null and ${memberCoupons.expireAt} <= now() then 'expired'::member_coupon_status else 'unused'::member_coupon_status end`,
      usedAt: null,
      bizType: null,
      bizId: null,
    })
    .where(
      and(
        eq(memberCoupons.id, order.memberCouponId),
        eq(memberCoupons.status, 'used'),
        eq(memberCoupons.bizType, 'payment'),
        eq(memberCoupons.bizId, orderNo),
      ),
    );
}
