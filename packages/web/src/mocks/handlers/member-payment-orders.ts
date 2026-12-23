import { memberSelfContract } from '@zenith/shared/member';
import { mock } from '@/mocks/utils/contract';
import { mockMemberCoupons, mockMembers } from '@/mocks/data/members';
import { mockPaymentOrders, mockPaymentRefunds } from '@/mocks/data/payment';
import { mockDateTime } from '../utils/date';

export const memberPaymentOrderHandlers = [
  mock(memberSelfContract.paymentOrders, ({ ok, paginate }) => {
    const orders = mockPaymentOrders
      .filter(
        (order) =>
          order.bizId === String(mockMembers[0].id) &&
          ['member_recharge', 'member_renewal', 'member_vip_purchase'].includes(order.bizType),
      )
      .toReversed();
    return ok(
      paginate(
        orders.map((order) => ({
          orderNo: order.orderNo,
          type: order.bizType === 'member_recharge' ? ('recharge' as const) : ('vip' as const),
          amount: order.amount,
          paidAmount: order.paidAmount ?? null,
          status: order.status,
          refundAmount: mockPaymentRefunds
            .filter((refund) => refund.orderNo === order.orderNo && refund.status === 'success')
            .reduce((total, refund) => total + refund.refundAmount, 0),
          fulfillmentStatus:
            order.status === 'refunded'
              ? ('revoked' as const)
              : order.paidAt
                ? ('completed' as const)
                : ('not_applicable' as const),
          createdAt: order.createdAt,
          paidAt: order.paidAt ?? null,
        })),
      ),
    );
  }),
  mock(memberSelfContract.rechargeQuote, ({ query, ok }) =>
    ok(
      mockMemberCoupons.flatMap((item) => {
        const coupon = item.coupon;
        if (!coupon || item.status !== 'unused' || (item.expireAt && item.expireAt <= mockDateTime())) return [];
        const raw =
          coupon.type === 'amount'
            ? coupon.faceValue
            : Math.min(coupon.maxDiscount ?? Infinity, Math.floor((query.amount * (100 - coupon.faceValue)) / 100));
        const reason = query.amount < coupon.threshold ? '未达到用券门槛' : raw <= 0 ? '当前金额无优惠' : null;
        return [{ id: item.id, name: coupon.name, discount: reason ? 0 : Math.min(raw, query.amount - 1), reason }];
      }),
    ),
  ),
];
