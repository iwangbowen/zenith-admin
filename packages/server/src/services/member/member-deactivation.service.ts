import {
  MEMBER_RENEWAL_BIZ_TYPE,
  MEMBER_VIP_PURCHASE_BIZ_TYPE,
  MEMBER_WALLET_RECHARGE_BIZ_TYPE,
  type MemberDeactivationResult,
} from '@zenith/shared/member';
import { and, eq, exists, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import {
  eventConsumerDeliveries,
  members,
  memberWallets,
  paymentContracts,
  paymentOrders,
  paymentRefunds,
  type MemberRow,
} from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import logger from '../../lib/logger';
import { forceLogoutAllByMember } from '../../lib/member-session-manager';
import { exactTenantCondition } from '../../lib/tenant';
import { lockMemberForActivityWithin, lockMemberPaymentGateWithin } from './member-activity';

async function getDeactivationBlockersWithin(
  tx: DbTransaction,
  member: MemberRow,
): Promise<MemberDeactivationResult['blockers']> {
  const bizId = String(member.id);
  const [wallet] = await tx
    .select({ id: memberWallets.id })
    .from(memberWallets)
    .where(and(eq(memberWallets.memberId, member.id), or(ne(memberWallets.balance, 0), ne(memberWallets.frozen, 0))))
    .limit(1);
  const [order] = await tx
    .select({ id: paymentOrders.id })
    .from(paymentOrders)
    .where(
      and(
        eq(paymentOrders.bizId, bizId),
        inArray(paymentOrders.bizType, [
          MEMBER_WALLET_RECHARGE_BIZ_TYPE,
          MEMBER_RENEWAL_BIZ_TYPE,
          MEMBER_VIP_PURCHASE_BIZ_TYPE,
        ]),
        exactTenantCondition(paymentOrders.tenantId, member.tenantId),
        or(
          inArray(paymentOrders.status, ['pending', 'paying', 'unknown', 'refunding']),
          exists(
            tx
              .select({ id: paymentRefunds.id })
              .from(paymentRefunds)
              .where(
                and(
                  eq(paymentRefunds.orderId, paymentOrders.id),
                  inArray(paymentRefunds.status, ['pending', 'processing', 'unknown']),
                ),
              ),
          ),
          exists(
            tx
              .select({ id: eventConsumerDeliveries.id })
              .from(eventConsumerDeliveries)
              .where(
                and(
                  eq(eventConsumerDeliveries.orderingKey, sql`'payment:' || ${paymentOrders.orderNo}`),
                  eq(eventConsumerDeliveries.consumerKey, 'payment.local-settlement'),
                  notInArray(eventConsumerDeliveries.status, ['succeeded', 'skipped']),
                ),
              ),
          ),
        ),
      ),
    )
    .limit(1);
  const [contract] = await tx
    .select({ id: paymentContracts.id })
    .from(paymentContracts)
    .where(
      and(
        eq(paymentContracts.bizId, bizId),
        eq(paymentContracts.bizType, MEMBER_RENEWAL_BIZ_TYPE),
        exactTenantCondition(paymentContracts.tenantId, member.tenantId),
        inArray(paymentContracts.status, ['pending', 'unknown', 'signed', 'paused']),
      ),
    )
    .limit(1);

  const blockers: MemberDeactivationResult['blockers'] = [];
  if (wallet) blockers.push('wallet_balance');
  if (order) blockers.push('payment_in_flight');
  if (contract) blockers.push('auto_renewal');
  return blockers;
}

async function completeDeactivationWithin(tx: DbTransaction, member: MemberRow): Promise<MemberDeactivationResult> {
  const blockers = await getDeactivationBlockersWithin(tx, member);
  if (blockers.length > 0) return { status: 'pending', blockers };
  await tx.update(members).set({ deletedAt: new Date() }).where(eq(members.id, member.id));
  return { status: 'closed', blockers: [] };
}

async function revokeClosedMemberSessions(memberId: number) {
  try {
    await forceLogoutAllByMember(memberId);
  } catch (error) {
    logger.warn('[MemberDeactivation] 账户已关闭，会话吊销失败', { memberId, error });
  }
}

export async function requestMemberDeactivation(memberId: number, verified: Pick<MemberRow, 'password' | 'phone'>) {
  const result = await db.transaction(async (tx) => {
    await lockMemberPaymentGateWithin(tx, memberId);
    const member = await lockMemberForActivityWithin(tx, memberId, { allowClosing: true });
    if (member.password !== verified.password || member.phone !== verified.phone) {
      throw new HTTPException(409, { message: '账户身份信息已更新，请重新验证' });
    }
    if (!member.deactivationRequestedAt) {
      await tx.update(members).set({ deactivationRequestedAt: new Date() }).where(eq(members.id, memberId));
    }
    return completeDeactivationWithin(tx, member);
  });
  if (result.status === 'closed') await revokeClosedMemberSessions(memberId);
  return result;
}

export async function closeMemberAccountFromAdmin(memberId: number) {
  await db.transaction(async (tx) => {
    await lockMemberPaymentGateWithin(tx, memberId);
    const member = await lockMemberForActivityWithin(tx, memberId, { allowClosing: true });
    const result = await completeDeactivationWithin(tx, member);
    if (result.status === 'pending')
      throw new HTTPException(409, { message: '会员仍有钱包余额、在途支付或自动续费，请结清后再注销' });
  });
  await revokeClosedMemberSessions(memberId);
}

export async function closeSettledMemberAccounts() {
  const pending = await db
    .select({ id: members.id, tenantId: members.tenantId })
    .from(members)
    .where(and(isNotNull(members.deactivationRequestedAt), isNull(members.deletedAt)));
  let closed = 0;
  for (const { id, tenantId } of pending) {
    try {
      const result = await db.transaction(async (tx) => {
        await lockMemberPaymentGateWithin(tx, id);
        const [member] = await tx
          .select()
          .from(members)
          .where(
            and(
              eq(members.id, id),
              isNull(members.deletedAt),
              exactTenantCondition(members.tenantId, tenantId),
              isNotNull(members.deactivationRequestedAt),
            ),
          )
          .for('update')
          .limit(1);
        return member && completeDeactivationWithin(tx, member);
      });
      if (result?.status === 'closed') {
        closed += 1;
        await revokeClosedMemberSessions(id);
      }
    } catch (error) {
      logger.warn('[MemberDeactivation] 复查注销申请失败', { memberId: id, error });
    }
  }
  return closed;
}
