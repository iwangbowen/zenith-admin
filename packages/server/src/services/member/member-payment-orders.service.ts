import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import {
  MEMBER_RENEWAL_BIZ_TYPE,
  MEMBER_VIP_PURCHASE_BIZ_TYPE,
  MEMBER_WALLET_RECHARGE_BIZ_TYPE,
  type MemberPaymentOrder,
  type memberSelfContract,
} from '@zenith/shared/member';
import { db } from '../../db';
import { memberVipRenewals, memberWalletTransactions, paymentOrders, paymentRefunds } from '../../db/schema';
import { formatDateTime, formatNullableDateTime } from '../../lib/datetime';
import { currentMember } from '../../lib/member-context';
import { buildListResult } from '../../lib/list-query';
import { exactTenantCondition } from '../../lib/tenant';
import { withPagination } from '../../lib/where-helpers';

export function listMyMemberPaymentOrders(q: QueryOutputOf<typeof memberSelfContract.paymentOrders>) {
  const { memberId, tenantId } = currentMember();
  const where = and(
    eq(paymentOrders.bizId, String(memberId)),
    exactTenantCondition(paymentOrders.tenantId, tenantId ?? null),
    inArray(paymentOrders.bizType, [
      MEMBER_WALLET_RECHARGE_BIZ_TYPE,
      MEMBER_RENEWAL_BIZ_TYPE,
      MEMBER_VIP_PURCHASE_BIZ_TYPE,
    ]),
  );
  const { page, pageSize } = q;
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(paymentOrders, where),
    rows: () =>
      withPagination(
        db
          .select({
            orderNo: paymentOrders.orderNo,
            bizType: paymentOrders.bizType,
            amount: paymentOrders.amount,
            paidAmount: paymentOrders.paidAmount,
            status: paymentOrders.status,
            createdAt: paymentOrders.createdAt,
            paidAt: paymentOrders.paidAt,
            vipGranted: memberVipRenewals.id,
            vipRevoked: memberVipRenewals.revokedAt,
            walletCredited: sql<boolean>`exists (select 1 from ${memberWalletTransactions} where
        ${memberWalletTransactions.memberId} = ${memberId} and ${memberWalletTransactions.bizType} = ${MEMBER_WALLET_RECHARGE_BIZ_TYPE}
        and ${memberWalletTransactions.bizId} = ${paymentOrders.orderNo})`,
            walletRefunded: sql<boolean>`(select coalesce(sum(-${memberWalletTransactions.amount}), 0)
        from ${memberWalletTransactions} where ${memberWalletTransactions.memberId} = ${memberId}
        and ${memberWalletTransactions.bizType} = 'member_recharge_refund'
        and ${memberWalletTransactions.paymentIntentNo} = ${paymentOrders.orderNo})
        >= coalesce(${paymentOrders.originalAmount}, ${paymentOrders.amount})`,
            refundAmount: sql<number>`(select coalesce(sum(${paymentRefunds.refundAmount}), 0)::int from ${paymentRefunds}
        where ${paymentRefunds.orderId} = ${paymentOrders.id} and ${paymentRefunds.status} = 'success')`,
          })
          .from(paymentOrders)
          .leftJoin(
            memberVipRenewals,
            and(eq(memberVipRenewals.orderNo, paymentOrders.orderNo), eq(memberVipRenewals.memberId, memberId)),
          )
          .where(where)
          .orderBy(desc(paymentOrders.id))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (row): MemberPaymentOrder => ({
      orderNo: row.orderNo,
      type: row.bizType === MEMBER_WALLET_RECHARGE_BIZ_TYPE ? 'recharge' : 'vip',
      amount: row.amount,
      paidAmount: row.paidAmount,
      refundAmount: row.refundAmount,
      status: row.status,
      fulfillmentStatus:
        row.vipRevoked || (row.status === 'refunded' && row.walletRefunded)
          ? 'revoked'
          : row.status === 'refunded'
            ? 'pending'
            : row.vipGranted || row.walletCredited
              ? 'completed'
              : row.paidAt
                ? 'pending'
                : 'not_applicable',
      createdAt: formatDateTime(row.createdAt),
      paidAt: formatNullableDateTime(row.paidAt),
    }),
  });
}
