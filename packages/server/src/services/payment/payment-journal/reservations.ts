/** 资金预留（冻结/捕获/释放）（原 payment-journal.service.ts）。 */
import { db } from '../../../db';
import {
  paymentFundReservations,
  paymentJournalLines,
  paymentLedgerAccounts,
  type PaymentFundReservationRow,
} from '../../../db/schema';
import type { DbExecutor } from '../../../db/types';
import { currentUser } from '../../../lib/context';
import { formatNullableDateTime, formatTimestamps, parseDateTimeInput } from '../../../lib/datetime';
import { requireRow } from '../../../lib/db-assert';
import { listRows } from '../../../lib/list-query';
import { requireTenantScopeId, tenantCondition, exactTenantCondition } from '../../../lib/tenant';
import { buildWhere, dateRangeConditions } from '../../../lib/where-helpers';
import { assertScopeOwnership, type PaymentMoneyScope } from './accounts';
import type { QueryOutputOf } from '@zenith/shared/core';
import {
  type CreatePaymentFundReservationInput,
  type PaymentActiveReservationAmount,
  type PaymentFundReservation,
  type TransitionPaymentFundReservationInput,
  paymentJournalContract,
} from '@zenith/shared/payment';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { randomUUID } from 'node:crypto';

export function mapFundReservation(row: PaymentFundReservationRow): PaymentFundReservation {
  return {
    id: row.id,
    reservationNo: row.reservationNo,
    accountId: row.accountId,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    amount: row.amount.toString(),
    status: row.status,
    version: row.version,
    reason: row.reason ?? null,
    finalizationReason: row.finalizationReason ?? null,
    appId: row.appId,
    channelConfigId: row.channelConfigId,
    channelAccountId: row.channelAccountId,
    currency: row.currency,
    expiresAt: formatNullableDateTime(row.expiresAt),
    finalizedAt: formatNullableDateTime(row.finalizedAt),
    ...formatTimestamps(row),
  };
}

export async function getReservationRow(id: number): Promise<PaymentFundReservationRow> {
  const [row] = await db
    .select()
    .from(paymentFundReservations)
    .where(and(eq(paymentFundReservations.id, id), tenantCondition(paymentFundReservations, currentUser())))
    .limit(1);
  requireRow(row, '资金预占不存在');
  return row;
}

export async function listFundReservations(q: QueryOutputOf<typeof paymentJournalContract.reservations>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    ...dateRangeConditions(paymentFundReservations.createdAt, q.startTime, q.endTime),
    q.accountId ? eq(paymentFundReservations.accountId, q.accountId) : undefined,
    q.status ? eq(paymentFundReservations.status, q.status) : undefined,
    q.sourceType ? eq(paymentFundReservations.sourceType, q.sourceType) : undefined,
    tenantCondition(paymentFundReservations, currentUser()),
  );
  return listRows({
    page,
    pageSize,
    table: paymentFundReservations,
    where,
    orderBy: [
      q.sortBy
        ? sql`${paymentFundReservations[q.sortBy]} ${q.sortOrder === 'asc' ? sql`asc` : sql`desc`} nulls last`
        : desc(paymentFundReservations.id),
    ],
    map: mapFundReservation,
  });
}

/**
 * 账户可用余额（分，bigint）：凭证行「贷方 − 借方」的累计余额，扣除仍在生效期内（active 且未过期）的资金预占。
 * 人工预占与转账预占共用同一口径；调用方需先对账户行加锁再计算。
 */
export async function computeAccountAvailable(tx: DbExecutor, accountId: number, now = new Date()): Promise<bigint> {
  const [balance] = await tx
    .select({
      amount: sql<string>`coalesce(sum(${paymentJournalLines.creditAmount} - ${paymentJournalLines.debitAmount}), 0)::text`,
    })
    .from(paymentJournalLines)
    .where(eq(paymentJournalLines.accountId, accountId));
  const [reserved] = await tx
    .select({ amount: sql<string>`coalesce(sum(${paymentFundReservations.amount}), 0)::text` })
    .from(paymentFundReservations)
    .where(
      and(
        eq(paymentFundReservations.accountId, accountId),
        eq(paymentFundReservations.status, 'active'),
        or(isNull(paymentFundReservations.expiresAt), gt(paymentFundReservations.expiresAt, now)),
      ),
    );
  return BigInt(balance?.amount ?? '0') - BigInt(reserved?.amount ?? '0');
}

export async function createFundReservation(input: CreatePaymentFundReservationInput): Promise<PaymentFundReservation> {
  if (!input.sourceType.startsWith('manual.')) {
    throw new HTTPException(400, { message: '人工预占来源类型必须以 manual. 开头' });
  }
  const user = currentUser();
  const tenantId = requireTenantScopeId(user);
  const expiresAt = input.expiresAt ? parseDateTimeInput(input.expiresAt) : null;
  if (input.expiresAt && !expiresAt) throw new HTTPException(400, { message: '预占到期时间格式不正确' });
  if (expiresAt && expiresAt <= new Date()) throw new HTTPException(400, { message: '预占到期时间必须晚于当前时间' });
  const amount = BigInt(input.amount);
  return db.transaction(async (tx) => {
    const [account] = await tx
      .select()
      .from(paymentLedgerAccounts)
      .where(
        and(
          eq(paymentLedgerAccounts.id, input.accountId),
          exactTenantCondition(paymentLedgerAccounts.tenantId, tenantId),
        ),
      )
      .for('update')
      .limit(1);
    requireRow(account, '账本账户不存在');
    if (account.status !== 'enabled') throw new HTTPException(400, { message: '账本账户已停用' });
    if (account.code !== 'merchant_available' || account.normalBalance !== 'credit') {
      throw new HTTPException(400, { message: '资金预占只能作用于商户可用账户' });
    }
    const scope: PaymentMoneyScope = {
      tenantId,
      appId: account.appId,
      channelConfigId: account.channelConfigId,
      currency: account.currency,
    };
    await assertScopeOwnership(tx, scope);
    const sourceWhere = and(
      exactTenantCondition(paymentFundReservations.tenantId, scope.tenantId),
      eq(paymentFundReservations.appId, scope.appId),
      eq(paymentFundReservations.channelAccountId, scope.channelAccountId!),
      eq(paymentFundReservations.currency, scope.currency),
      eq(paymentFundReservations.sourceType, input.sourceType),
      eq(paymentFundReservations.sourceId, input.sourceId),
    );
    const [prior] = await tx.select().from(paymentFundReservations).where(sourceWhere).limit(1);
    if (prior) {
      if (
        prior.accountId !== account.id ||
        prior.amount !== amount ||
        prior.reason !== input.reason ||
        prior.expiresAt?.getTime() !== expiresAt?.getTime()
      ) {
        throw new HTTPException(409, { message: '同一预占来源对应的参数不一致' });
      }
      return mapFundReservation(prior);
    }

    const now = new Date();
    const available = await computeAccountAvailable(tx, account.id, now);
    if (available < amount) {
      throw new HTTPException(400, { message: `商户可用余额不足（可预占 ${available.toString()}）` });
    }

    const [row] = await tx
      .insert(paymentFundReservations)
      .values({
        reservationNo: `RSV${randomUUID().replaceAll('-', '')}`,
        accountId: account.id,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        amount,
        reason: input.reason ?? null,
        appId: scope.appId,
        channelConfigId: scope.channelConfigId,
        channelAccountId: scope.channelAccountId!,
        currency: scope.currency,
        tenantId: scope.tenantId,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning();
    if (row) return mapFundReservation(row);
    const [raced] = await tx.select().from(paymentFundReservations).where(sourceWhere).limit(1);
    if (!raced || raced.accountId !== account.id || raced.amount !== amount || raced.reason !== input.reason) {
      throw new HTTPException(409, { message: '资金预占幂等冲突' });
    }
    return mapFundReservation(raced);
  });
}

export async function finalizeFundReservation(
  id: number,
  target: 'captured' | 'released',
  input: TransitionPaymentFundReservationInput,
): Promise<PaymentFundReservation> {
  requireTenantScopeId(currentUser());
  const row = await getReservationRow(id);
  if (row.status === target) return mapFundReservation(row);
  if (row.status !== 'active') throw new HTTPException(409, { message: `资金预占已处于 ${row.status} 状态` });
  if (row.expiresAt && row.expiresAt <= new Date()) {
    await db
      .update(paymentFundReservations)
      .set({
        status: 'expired',
        finalizedAt: new Date(),
        finalizationReason: '预占已到期',
        version: sql`${paymentFundReservations.version} + 1`,
      })
      .where(
        and(
          eq(paymentFundReservations.id, row.id),
          eq(paymentFundReservations.version, input.version),
          eq(paymentFundReservations.status, 'active'),
        ),
      );
    throw new HTTPException(409, { message: '资金预占已过期' });
  }
  const [maybeUpdated] = await db
    .update(paymentFundReservations)
    .set({
      status: target,
      finalizedAt: new Date(),
      finalizationReason: input.reason ?? null,
      version: sql`${paymentFundReservations.version} + 1`,
    })
    .where(
      and(
        eq(paymentFundReservations.id, row.id),
        eq(paymentFundReservations.version, input.version),
        eq(paymentFundReservations.status, 'active'),
      ),
    )
    .returning();
  const updated = requireRow(maybeUpdated, '资金预占版本已变化，请刷新后重试', 409);
  return mapFundReservation(updated);
}

export function captureFundReservation(id: number, input: TransitionPaymentFundReservationInput) {
  return finalizeFundReservation(id, 'captured', input);
}

export function releaseFundReservation(id: number, input: TransitionPaymentFundReservationInput) {
  return finalizeFundReservation(id, 'released', input);
}

export async function getActiveReservationAmount(accountId: number): Promise<PaymentActiveReservationAmount> {
  const account = await db
    .select({ id: paymentLedgerAccounts.id })
    .from(paymentLedgerAccounts)
    .where(and(eq(paymentLedgerAccounts.id, accountId), tenantCondition(paymentLedgerAccounts, currentUser())))
    .limit(1);
  requireRow(account[0], '账本账户不存在');
  const [row] = await db
    .select({ amount: sql<string>`coalesce(sum(${paymentFundReservations.amount}), 0)::text` })
    .from(paymentFundReservations)
    .where(
      and(
        eq(paymentFundReservations.accountId, accountId),
        eq(paymentFundReservations.status, 'active'),
        or(isNull(paymentFundReservations.expiresAt), gt(paymentFundReservations.expiresAt, new Date())),
        tenantCondition(paymentFundReservations, currentUser()),
      ),
    );
  return { accountId, amount: row?.amount ?? '0' };
}
