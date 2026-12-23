/**
 * 会员自动续费 Service（前台签约代扣入口）。
 *
 * 单次购买和代扣订单都按原始条款授予 VIP。订单号约束保证每单只授予一次。
 * 退款时撤销原订单对应权益，并按剩余未撤销记录重建会员到期时间。
 */
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import type { DbTransaction } from '../../db/types';
import { exactTenantCondition } from '../../lib/tenant';
import {
  members,
  memberVipRenewals,
  paymentApps,
  paymentContracts,
  paymentOrders,
  type MemberVipRenewalRow,
} from '../../db/schema';
import { formatDateTime, formatNullableDateTime } from '../../lib/datetime';
import { requireRow } from '../../lib/db-assert';
import {
  advanceVipExpiry,
  executeDeduction,
  findActiveContractByBiz,
  mapContract,
  signContract,
  terminateContract,
  type SignContractResult,
} from '../payment/payment-contract.service';
import { ensureMemberExists } from './member-auth.service';
import type { MemberRenewalInfo, MemberSignRenewalInput, MemberVipRenewal } from '@zenith/shared/member';
import type { PaymentDeductPlan } from '@zenith/shared/payment';
import { MEMBER_RENEWAL_BIZ_TYPE, MEMBER_VIP_PURCHASE_BIZ_TYPE } from '@zenith/shared/member';
import { allDeductPlans } from '../payment/payment-contract.service';

const vipPaymentTypes = new Set<string>([MEMBER_RENEWAL_BIZ_TYPE, MEMBER_VIP_PURCHASE_BIZ_TYPE]);

async function ensureMemberPaymentApplication(applicationId: number, tenantId: number | null) {
  const [maybeApp] = await db
    .select({ id: paymentApps.id })
    .from(paymentApps)
    .where(
      and(
        eq(paymentApps.id, applicationId),
        eq(paymentApps.status, 'enabled'),
        exactTenantCondition(paymentApps.tenantId, tenantId),
      ),
    )
    .limit(1);
  requireRow(maybeApp, '支付应用不存在、未启用或不属于当前会员租户', 400);
}

function mapRenewal(
  row: Pick<MemberVipRenewalRow, 'id' | 'orderNo' | 'contractNo' | 'amount' | 'vipExpireAfter' | 'createdAt'>,
): MemberVipRenewal {
  return {
    id: row.id,
    orderNo: row.orderNo,
    contractNo: row.contractNo ?? null,
    amount: row.amount,
    vipExpireAfter: formatDateTime(row.vipExpireAfter),
    createdAt: formatDateTime(row.createdAt),
  };
}

/** 会员端可选续费计划（启用中的计划公开视图） */
export async function listRenewalPlans(applicationId: number, memberId: number): Promise<PaymentDeductPlan[]> {
  const member = await ensureMemberExists(memberId);
  await ensureMemberPaymentApplication(applicationId, member.tenantId ?? null);
  return allDeductPlans({ tenantId: member.tenantId ?? null });
}

/** 我的自动续费状态：VIP 到期时间 + 当前协议 + 续费记录 */
export async function getMyRenewal(memberId: number, applicationId: number): Promise<MemberRenewalInfo> {
  const member = await ensureMemberExists(memberId);
  await ensureMemberPaymentApplication(applicationId, member.tenantId ?? null);
  const contract = await db.query.paymentContracts.findFirst({
    where: and(
      eq(paymentContracts.bizType, MEMBER_RENEWAL_BIZ_TYPE),
      eq(paymentContracts.bizId, String(memberId)),
      eq(paymentContracts.appId, applicationId),
      eq(paymentContracts.currency, 'CNY'),
      exactTenantCondition(paymentContracts.tenantId, member.tenantId),
      sql`${paymentContracts.status} in ('pending', 'unknown', 'signed', 'paused')`,
    ),
    with: { plan: { columns: { name: true, period: true, customDays: true, amount: true } } },
  });
  const renewals = await db
    .select({
      id: memberVipRenewals.id,
      orderNo: memberVipRenewals.orderNo,
      contractNo: memberVipRenewals.contractNo,
      amount: memberVipRenewals.amount,
      vipExpireAfter: memberVipRenewals.vipExpireAfter,
      createdAt: memberVipRenewals.createdAt,
    })
    .from(memberVipRenewals)
    .innerJoin(paymentOrders, eq(paymentOrders.orderNo, memberVipRenewals.orderNo))
    .where(
      and(
        eq(memberVipRenewals.memberId, memberId),
        isNull(memberVipRenewals.revokedAt),
        eq(paymentOrders.appId, applicationId),
        eq(paymentOrders.currency, 'CNY'),
        exactTenantCondition(paymentOrders.tenantId, member.tenantId),
      ),
    )
    .orderBy(desc(memberVipRenewals.id))
    .limit(20);
  return {
    vipExpireAt: formatNullableDateTime(member.vipExpireAt),
    contract: contract ? mapContract(contract) : null,
    renewals: renewals.map(mapRenewal),
  };
}

/** 签约自动续费（sandbox 渠道即时生效并执行首期扣款） */
export async function signRenewal(memberId: number, input: MemberSignRenewalInput): Promise<SignContractResult> {
  const member = await ensureMemberExists(memberId);
  const tenantScope = exactTenantCondition(paymentContracts.tenantId, member.tenantId);
  const [existing] = await db
    .select({ id: paymentContracts.id, appId: paymentContracts.appId })
    .from(paymentContracts)
    .where(
      and(
        eq(paymentContracts.bizType, MEMBER_RENEWAL_BIZ_TYPE),
        eq(paymentContracts.bizId, String(memberId)),
        eq(paymentContracts.currency, 'CNY'),
        tenantScope,
        sql`${paymentContracts.status} in ('pending', 'unknown', 'signed', 'paused')`,
      ),
    )
    .limit(1);
  if (existing) throw new HTTPException(409, { message: '该会员已存在生效中的自动续费协议，请先关闭原协议' });
  return signContract({
    applicationId: input.applicationId,
    planId: input.planId,
    payMethod: input.payMethod,
    currency: input.currency,
    signerAccount: member.phone ?? member.username ?? member.email ?? `member-${memberId}`,
    signerName: member.nickname,
    bizType: MEMBER_RENEWAL_BIZ_TYPE,
    bizId: String(memberId),
    remark: '会员自动续费',
    tenantId: member.tenantId ?? null,
    firstDeductNow: true,
  });
}

/** 解约自动续费（仅本人协议） */
export async function terminateMyRenewal(memberId: number, applicationId: number): Promise<void> {
  const member = await ensureMemberExists(memberId);
  const contract = await findActiveContractByBiz({
    bizType: MEMBER_RENEWAL_BIZ_TYPE,
    bizId: String(memberId),
    tenantId: member.tenantId ?? null,
    applicationId,
    currency: 'CNY',
  });
  await terminateContract(requireRow(contract, '未开通自动续费'));
}

/** 会员端手动补扣一期（演示用：到期前手动续费） */
export async function deductMyRenewalNow(memberId: number, applicationId: number) {
  const member = await ensureMemberExists(memberId);
  const contract = await findActiveContractByBiz({
    bizType: MEMBER_RENEWAL_BIZ_TYPE,
    bizId: String(memberId),
    tenantId: member.tenantId ?? null,
    applicationId,
    currency: 'CNY',
  });
  const activeContract = requireRow(contract, '未开通自动续费');
  if (activeContract.status !== 'signed') throw new HTTPException(400, { message: '协议未生效，无法扣款' });
  return executeDeduction(activeContract);
}

async function refreshVipExpiryWithin(tx: DbTransaction, memberId: number, tenantId: number | null) {
  const grants = await tx
    .select()
    .from(memberVipRenewals)
    .where(and(eq(memberVipRenewals.memberId, memberId), isNull(memberVipRenewals.revokedAt)))
    .orderBy(asc(memberVipRenewals.paidAt), asc(memberVipRenewals.id));
  let expiry: Date | null = null;
  for (const grant of grants) {
    const start: Date = expiry && expiry > grant.paidAt ? expiry : grant.paidAt;
    expiry = advanceVipExpiry(start, grant);
    if (grant.vipExpireAfter.getTime() !== expiry.getTime()) {
      await tx.update(memberVipRenewals).set({ vipExpireAfter: expiry }).where(eq(memberVipRenewals.id, grant.id));
    }
  }
  await tx
    .update(members)
    .set({ vipExpireAt: expiry })
    .where(and(eq(members.id, memberId), exactTenantCondition(members.tenantId, tenantId)));
}

async function lockVipOrder(
  tx: DbTransaction,
  event: { bizId: string; orderNo: string; amount: number; appId?: number | null; tenantId?: number | null },
) {
  const memberId = Number(event.bizId);
  if (!Number.isSafeInteger(memberId) || memberId <= 0 || event.appId == null || event.tenantId === undefined) {
    throw new Error('VIP fulfillment requires a member, application and explicit tenant');
  }
  const [order] = await tx
    .select()
    .from(paymentOrders)
    .where(
      and(
        eq(paymentOrders.orderNo, event.orderNo),
        eq(paymentOrders.appId, event.appId),
        exactTenantCondition(paymentOrders.tenantId, event.tenantId),
      ),
    )
    .for('update')
    .limit(1);
  if (
    !order?.paidAt ||
    !order.memberVipTerms ||
    !vipPaymentTypes.has(order.bizType) ||
    !['success', 'refunding', 'refunded'].includes(order.status) ||
    order.bizId !== event.bizId ||
    (order.paidAmount ?? order.amount) !== event.amount
  ) {
    throw new Error('VIP fulfillment does not match its paid order and terms');
  }
  const member = await tx
    .select({ id: members.id })
    .from(members)
    .where(
      and(eq(members.id, memberId), exactTenantCondition(members.tenantId, event.tenantId), isNull(members.deletedAt)),
    )
    .for('update')
    .limit(1);
  if (!member.length) throw new Error('VIP fulfillment member is missing or outside the payment scope');
  return { order, memberId, paidAt: order.paidAt, terms: order.memberVipTerms };
}

export async function extendVipOnRenewalWithin(
  tx: DbTransaction,
  event: Parameters<typeof lockVipOrder>[1],
): Promise<void> {
  const { order, memberId, paidAt, terms } = await lockVipOrder(tx, event);
  const [created] = await tx
    .insert(memberVipRenewals)
    .values({
      memberId,
      orderNo: order.orderNo,
      contractNo: terms.contractNo,
      amount: event.amount,
      paidAt,
      period: terms.period,
      customDays: terms.customDays,
      vipExpireAfter: advanceVipExpiry(paidAt, terms),
      revokedAt: order.status === 'refunded' ? new Date() : null,
    })
    .onConflictDoNothing({ target: memberVipRenewals.orderNo })
    .returning({ id: memberVipRenewals.id });
  if (created) await refreshVipExpiryWithin(tx, memberId, order.tenantId);
}

export async function revokeVipOnRefundWithin(
  tx: DbTransaction,
  event: Parameters<typeof lockVipOrder>[1],
): Promise<void> {
  const { order, memberId } = await lockVipOrder(tx, event);
  // A partial monetary refund keeps the purchased term. The grant is withdrawn on a full refund.
  if (order.status !== 'refunded') return;
  const [revoked] = await tx
    .update(memberVipRenewals)
    .set({ revokedAt: new Date() })
    .where(and(eq(memberVipRenewals.orderNo, order.orderNo), isNull(memberVipRenewals.revokedAt)))
    .returning({ id: memberVipRenewals.id });
  if (revoked) await refreshVipExpiryWithin(tx, memberId, order.tenantId);
}
