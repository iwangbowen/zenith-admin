import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { DbTransaction } from '../../db/types';
import {
  lockCouponForPayment,
  redeemCouponForPaymentWithin,
  releaseCouponForPaymentWithin,
} from './payment-coupon.service';

function transaction(coupon?: Record<string, unknown>) {
  const statement = {
    set: vi.fn(() => statement),
    where: vi.fn((_condition: SQL) => statement),
    returning: vi.fn(async () => [{ id: 9 }]),
  };
  const tx = {
    update: vi.fn(() => statement),
    query: { memberCoupons: { findFirst: vi.fn(async () => coupon) } },
  } as unknown as DbTransaction;
  return { tx, statement };
}

describe('会员券支付占用', () => {
  it('使用发券快照计价并绑定本次订单', async () => {
    const { tx, statement } = transaction({
      memberId: 7,
      status: 'unused',
      terms: { name: '固定折扣', type: 'percent', faceValue: 90, threshold: 100, maxDiscount: 60 },
    });
    await expect(lockCouponForPayment(9, 7, 1000, 'PO-NEW', tx)).resolves.toEqual({
      memberCouponId: 9,
      discount: 60,
      couponName: '固定折扣',
    });
    expect(statement.set).toHaveBeenCalledWith({ status: 'reserved', reservedOrderNo: 'PO-NEW' });
  });

  it.each(['reserved', 'revoked'])('拒绝占用状态为 %s 的券', async (status) => {
    const { tx, statement } = transaction({ memberId: 7, status });
    await expect(lockCouponForPayment(9, 7, 1000, 'PO-NEW', tx)).rejects.toMatchObject({ status: 400 });
    expect(statement.set).not.toHaveBeenCalled();
  });

  it('核销和释放的 WHERE 均包含原订单号和支付占用状态', async () => {
    const { tx, statement } = transaction();
    await releaseCouponForPaymentWithin(tx, 9, 'PO-OLD');
    await redeemCouponForPaymentWithin(tx, 9, 'PO-CURRENT');
    const dialect = new PgDialect({ casing: 'snake_case' });
    for (const [index, orderNo] of ['PO-OLD', 'PO-CURRENT'].entries()) {
      const query = dialect.sqlToQuery(statement.where.mock.calls[index][0]);
      expect(query.sql).toContain('"reserved_order_no"');
      expect(query.params).toEqual([9, orderNo, 'reserved']);
    }
  });
});
