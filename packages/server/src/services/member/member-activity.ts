import { eq, isNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { members } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { requireRow } from '../../lib/db-assert';
import { optionalExactTenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';

/** Serialize new member activity with account closure. */
export async function lockMemberForActivityWithin(
  tx: DbTransaction,
  memberId: number,
  options?: { allowClosing?: boolean; tenantId?: number | null },
) {
  const [row] = await tx
    .select()
    .from(members)
    .where(
      buildWhere(
        eq(members.id, memberId),
        isNull(members.deletedAt),
        optionalExactTenantCondition(members.tenantId, options?.tenantId),
      ),
    )
    .for('update')
    .limit(1);
  const member = requireRow(row, '会员不存在');
  if (member.deactivationRequestedAt && !options?.allowClosing) {
    throw new HTTPException(409, { message: '会员正在注销，暂不能发起新业务' });
  }
  return member;
}

/** Serialize payment acceptance with closure without taking the settlement's member row lock. */
export async function lockMemberPaymentGateWithin(tx: DbTransaction, memberId: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`member-payment-gate:${memberId}`}))`);
}

export async function lockPaymentMemberForActivityWithin(
  tx: DbTransaction,
  bizId: string,
  tenantId: number | null,
  options?: { allowClosing?: boolean },
) {
  const memberId = Number(bizId);
  if (!Number.isSafeInteger(memberId) || memberId <= 0)
    throw new HTTPException(400, { message: '会员支付缺少有效会员标识' });
  await lockMemberPaymentGateWithin(tx, memberId);
  const [row] = await tx
    .select({ deactivationRequestedAt: members.deactivationRequestedAt })
    .from(members)
    .where(
      buildWhere(
        eq(members.id, memberId),
        isNull(members.deletedAt),
        optionalExactTenantCondition(members.tenantId, tenantId),
      ),
    )
    .limit(1);
  const member = requireRow(row, '会员不存在');
  if (member.deactivationRequestedAt && !options?.allowClosing)
    throw new HTTPException(409, { message: '会员正在注销，暂不能发起新业务' });
  return member;
}
