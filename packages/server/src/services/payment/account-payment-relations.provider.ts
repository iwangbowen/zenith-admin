import { and, desc, eq, exists, lt, notInArray, or } from 'drizzle-orm';
import { entityRelationRecordFilters, type EntityRelationPage } from '@zenith/shared/platform';
import { relationFilterWhere } from '../platform/relations/filters';
import { formatDateTime } from '../../lib/datetime';
import { MEMBER_RENEWAL_BIZ_TYPE } from '@zenith/shared/member';
import { memberVipRenewals, memberWalletTransactions, paymentOrders } from '../../db/schema';
import { hasPermission, runWithCurrentUser } from '../../lib/context';
import { exactTenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { buildOrdersWhere } from './payment.service';
import { WALLET_RECHARGE_BIZ_TYPE } from '../member/member-wallet.service';
import type { RelationProvider, VisibleEntityAnchor } from '../platform/relations/types';
import { decodeRelationCursor } from '../platform/relations/cursor';
import { relationPage as page } from '../platform/relations/page';

type RelationInput = Parameters<RelationProvider['list']>[1];
const MEMBER_PAYMENT_BIZ_TYPES = [WALLET_RECHARGE_BIZ_TYPE, MEMBER_RENEWAL_BIZ_TYPE];
const emptyPage = (): EntityRelationPage => ({ items: [], nextCursor: null, hasMore: false });

function parseId(key: string): number | null {
  if (!/^[1-9]\d*$/.test(key)) return null;
  const id = Number(key);
  return Number.isSafeInteger(id) && id <= 2_147_483_647 ? id : null;
}

async function listPayments(
  anchor: VisibleEntityAnchor,
  { cursor, limit, access, filters }: RelationInput,
): Promise<EntityRelationPage> {
  return runWithCurrentUser(access.user, async () => {
    if (!(await hasPermission('payment:order:list'))) return emptyPage();
    const id = parseId(anchor.ref.key);
    if (id == null) return emptyPage();
    const beforeId = decodeRelationCursor(cursor);
    // 后台用户与会员即使整数 ID 相同也是不同身份：会员关系要求存在携带支付意向编号的
    // 已结清业务记录，缺少该证据的挂起订单不计入。
    const ownership =
      anchor.ref.type === 'identity.user'
        ? and(eq(paymentOrders.userId, id), notInArray(paymentOrders.bizType, MEMBER_PAYMENT_BIZ_TYPES))
        : or(
            and(
              eq(paymentOrders.bizType, WALLET_RECHARGE_BIZ_TYPE),
              exists(
                access.db
                  .select({ id: memberWalletTransactions.id })
                  .from(memberWalletTransactions)
                  .where(
                    and(
                      eq(memberWalletTransactions.memberId, id),
                      eq(memberWalletTransactions.type, 'recharge'),
                      eq(memberWalletTransactions.bizType, WALLET_RECHARGE_BIZ_TYPE),
                      eq(memberWalletTransactions.paymentIntentNo, paymentOrders.orderNo),
                    ),
                  )
                  .limit(1),
              ),
            ),
            and(
              eq(paymentOrders.bizType, MEMBER_RENEWAL_BIZ_TYPE),
              exists(
                access.db
                  .select({ id: memberVipRenewals.id })
                  .from(memberVipRenewals)
                  .where(and(eq(memberVipRenewals.memberId, id), eq(memberVipRenewals.orderNo, paymentOrders.orderNo)))
                  .limit(1),
              ),
            ),
          );
    const rows = await access.db
      .select({
        id: paymentOrders.id,
        orderNo: paymentOrders.orderNo,
        subject: paymentOrders.subject,
        status: paymentOrders.status,
        createdAt: paymentOrders.createdAt,
      })
      .from(paymentOrders)
      .where(
        buildWhere(
          ownership,
          exactTenantCondition(paymentOrders.tenantId, anchor.tenantId),
          await buildOrdersWhere({}, access.db),
          relationFilterWhere(filters, {
            keyword: [paymentOrders.subject, paymentOrders.orderNo],
            status: paymentOrders.status,
            occurredAt: paymentOrders.createdAt,
          }),
          beforeId ? lt(paymentOrders.id, beforeId) : undefined,
        ),
      )
      .orderBy(desc(paymentOrders.id))
      .limit(limit + 1);
    return page(rows, limit, (order) => ({
      ref: { type: 'payment.order', key: String(order.id) },
      relationKey: `${anchor.ref.type}.payment-orders`,
      title: (order.subject || order.orderNo).slice(0, 160),
      subtitle: order.orderNo,
      status: order.status,
      occurredAt: formatDateTime(order.createdAt),
      capabilities: { view: true, open: true },
    }));
  });
}

function paymentsProvider(sourceType: 'identity.user' | 'member.member'): RelationProvider {
  const key = `${sourceType}.payment-orders`;
  return {
    sourceType,
    key,
    permissions: ['payment:order:list'],
    descriptor: {
      key,
      labelKey: `relation.${key}`,
      targetTypes: ['payment.order'],
      kind: 'derived',
      cardinality: 'many',
      filters: entityRelationRecordFilters('payment.order'),
      capabilities: { view: true, open: true },
    },
    list: listPayments,
  };
}

export const identityUserPaymentsProvider = paymentsProvider('identity.user');
export const memberPaymentsProvider = paymentsProvider('member.member');
