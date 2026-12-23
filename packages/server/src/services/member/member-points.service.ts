import { memberPointContract, memberPointAccountSchema } from '@zenith/shared/member';
import type { QueryOutputOf } from '@zenith/shared/core';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, lte, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { memberPointAccounts, memberPointBatches, memberPointTransactions } from '../../db/schema';
import type { MemberPointAccountRow, MemberPointTransactionRow } from '../../db/schema';
import { currentMemberId } from '../../lib/member-context';
import { pageOffset } from '../../lib/pagination';
import { buildWhere } from '../../lib/where-helpers';
import { buildListResult } from '../../lib/list-query';
import { requireRow } from '../../lib/db-assert';
import { loadSettingsEntry } from '../../lib/settings';
import { lockMemberForActivityWithin } from './member-activity';
import { memberReferenceCondition, mapLedgerTransaction } from './member-query-helpers';
import { publishAnalyticsFactWithin } from '../analytics/analytics-server-events.service';
import { memberSelfContract } from '@zenith/shared/member';
import type { PointTxType } from '@zenith/shared/member';
import { ANALYTICS_MEMBER_POINTS_EVENT_BY_TX_TYPE } from '@zenith/shared/analytics';
import type { DbTransaction } from '../../db/types';
import { pickEntity } from '../../lib/entity-map';
import { formatDateTime } from '../../lib/datetime';

// ─── 数据映射 ─────────────────────────────────────────────────────────────────
export function mapPointAccount(row: MemberPointAccountRow) {
  return pickEntity(memberPointAccountSchema, row);
}

export const mapPointTransaction = (row: MemberPointTransactionRow, memberName?: string | null) =>
  mapLedgerTransaction(row, memberName);

// ─── 账户查询 / 确保存在 ───────────────────────────────────────────────────────
export async function ensurePointAccount(memberId: number): Promise<MemberPointAccountRow> {
  const [acc] = await db.select().from(memberPointAccounts).where(eq(memberPointAccounts.memberId, memberId)).limit(1);
  if (acc) return acc;
  // 兜底：账户缺失时按需创建（正常注册时已创建）；并发首建时 onConflictDoNothing 容忍撞唯一索引，回读胜者行
  const [created] = await db.insert(memberPointAccounts).values({ memberId }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db
    .select()
    .from(memberPointAccounts)
    .where(eq(memberPointAccounts.memberId, memberId))
    .limit(1);
  return existing;
}

export async function getPointAccount(memberId: number) {
  const now = new Date();
  const [row] = await db
    .select({
      memberId: memberPointAccounts.memberId,
      balance: sql<number>`(${memberPointAccounts.balance} - coalesce((
      select sum(${memberPointBatches.remaining}) from ${memberPointBatches}
      where ${memberPointBatches.memberId} = ${memberPointAccounts.memberId}
        and ${memberPointBatches.expiresAt} <= ${now.toISOString()}::timestamptz
        and ${memberPointBatches.remaining} > 0
    ), 0))`.mapWith(Number),
      frozen: memberPointAccounts.frozen,
      totalEarned: memberPointAccounts.totalEarned,
      totalSpent: memberPointAccounts.totalSpent,
      nextExpiry: sql<{ amount: number; expiresAt: string } | null>`(
      select jsonb_build_object('amount', sum(${memberPointBatches.remaining}), 'expiresAt', ${memberPointBatches.expiresAt})
      from ${memberPointBatches}
      where ${memberPointBatches.memberId} = ${memberPointAccounts.memberId}
        and ${memberPointBatches.expiresAt} > ${now.toISOString()}::timestamptz
        and ${memberPointBatches.remaining} > 0
      group by ${memberPointBatches.expiresAt}
      order by ${memberPointBatches.expiresAt}
      limit 1
    )`,
    })
    .from(memberPointAccounts)
    .where(eq(memberPointAccounts.memberId, memberId))
    .limit(1);
  if (!row) return { ...mapPointAccount(await ensurePointAccount(memberId)), nextExpiry: null };
  return pickEntity(memberPointAccountSchema, row, {
    nextExpiry: row.nextExpiry
      ? { amount: row.nextExpiry.amount, expiresAt: formatDateTime(new Date(row.nextExpiry.expiresAt)) }
      : null,
  });
}

export async function getPointAccountBeforeAudit(memberId: number) {
  const [acc] = await db.select().from(memberPointAccounts).where(eq(memberPointAccounts.memberId, memberId)).limit(1);
  return mapPointAccount(requireRow(acc, '积分账户不存在'));
}

export async function getMyPointAccount() {
  return getPointAccount(currentMemberId());
}

// ─── 统一记账入口 ─────────────────────────────────────────────────────────────
export interface ChangePointsInput {
  memberId: number;
  type: PointTxType;
  /** 带符号变动量：earn/refund 为正，redeem/expire 为负，adjust 可正可负 */
  amount: number;
  bizType?: string;
  bizId?: string;
  remark?: string;
  /** 后台操作人（管理员手动调整时记录）*/
  operatorId?: number;
  /** Accepted obligations can settle after a member has requested closure. */
  allowClosing?: boolean;
}

export interface PointChangeResult {
  newBalance: number;
  newTotalEarned: number;
  newTotalSpent: number;
}

/**
 * 计算积分账户变动后的新值（纯函数，无 DB 依赖，便于单测）。
 * - earn/refund(正)累加 totalEarned；redeem/expire(负)累加 totalSpent
 * - 余额不足（变动后 < 0）抛 400
 */
export function computePointChange(
  acc: { balance: number; totalEarned: number; totalSpent: number },
  amount: number,
): PointChangeResult {
  const newBalance = acc.balance + amount;
  if (newBalance < 0) throw new HTTPException(400, { message: '积分余额不足' });
  return {
    newBalance,
    newTotalEarned: amount > 0 ? acc.totalEarned + amount : acc.totalEarned,
    newTotalSpent: amount < 0 ? acc.totalSpent + Math.abs(amount) : acc.totalSpent,
  };
}

async function loadPointAccountWithin(tx: DbTransaction, memberId: number) {
  await tx.insert(memberPointAccounts).values({ memberId }).onConflictDoNothing();
  const [acc] = await tx.select().from(memberPointAccounts).where(eq(memberPointAccounts.memberId, memberId)).limit(1);
  return requireRow(acc, '积分账户不存在');
}

async function appendPointChangeWithin(
  tx: DbTransaction,
  account: MemberPointAccountRow,
  tenantId: number | null,
  input: ChangePointsInput,
  allocations: { batchId: number; amount: number }[],
) {
  const { newBalance, newTotalEarned, newTotalSpent } = computePointChange(account, input.amount);
  const [updated] = await tx
    .update(memberPointAccounts)
    .set({
      balance: newBalance,
      totalEarned: newTotalEarned,
      totalSpent: newTotalSpent,
      version: account.version + 1,
    })
    .where(eq(memberPointAccounts.id, account.id))
    .returning();
  const [fact] = await tx
    .insert(memberPointTransactions)
    .values({
      memberId: input.memberId,
      type: input.type,
      amount: input.amount,
      balanceAfter: newBalance,
      bizType: input.bizType ?? null,
      bizId: input.bizId ?? null,
      remark: input.remark ?? null,
      operatorId: input.operatorId ?? null,
      allocations,
    })
    .returning({ id: memberPointTransactions.id });
  await publishAnalyticsFactWithin(
    tx,
    {
      eventName: ANALYTICS_MEMBER_POINTS_EVENT_BY_TX_TYPE[input.type],
      memberId: input.memberId,
      tenantId,
      properties: {
        memberId: input.memberId,
        amount: input.amount,
        balanceAfter: newBalance,
        bizType: input.bizType ?? null,
        bizId: input.bizId ?? null,
      },
    },
    { type: 'member.member', key: String(input.memberId), role: 'primary' },
    String(fact.id),
  );
  return { account: updated, transactionId: fact.id };
}

async function expirePointBatchesWithin(
  tx: DbTransaction,
  account: MemberPointAccountRow,
  tenantId: number | null,
  now: Date,
) {
  const expired = await tx
    .select()
    .from(memberPointBatches)
    .where(
      and(
        eq(memberPointBatches.memberId, account.memberId),
        gt(memberPointBatches.remaining, 0),
        lte(memberPointBatches.expiresAt, now),
      ),
    )
    .orderBy(asc(memberPointBatches.expiresAt), asc(memberPointBatches.id));
  let updated = account;
  for (const batch of expired) {
    await tx.update(memberPointBatches).set({ remaining: 0 }).where(eq(memberPointBatches.id, batch.id));
    ({ account: updated } = await appendPointChangeWithin(
      tx,
      updated,
      tenantId,
      {
        memberId: account.memberId,
        type: 'expire',
        amount: -batch.remaining,
        bizType: 'points_batch_expire',
        bizId: String(batch.id),
        remark: '积分批次到期',
      },
      [{ batchId: batch.id, amount: batch.remaining }],
    ));
  }
  return { account: updated, expired: expired.length };
}

export async function expireMemberPointBatches(memberId: number, now: Date) {
  return db.transaction(async (tx) => {
    const member = await lockMemberForActivityWithin(tx, memberId, { allowClosing: true });
    const account = await loadPointAccountWithin(tx, memberId);
    return (await expirePointBatchesWithin(tx, account, member.tenantId, now)).expired;
  });
}

async function allocatePointDebitWithin(tx: DbTransaction, memberId: number, amount: number) {
  const batches = await tx
    .select()
    .from(memberPointBatches)
    .where(and(eq(memberPointBatches.memberId, memberId), gt(memberPointBatches.remaining, 0)))
    .orderBy(asc(memberPointBatches.expiresAt), asc(memberPointBatches.id));
  const allocations: { batchId: number; amount: number }[] = [];
  let unallocated = amount;
  for (const batch of batches) {
    if (unallocated === 0) break;
    const consumed = Math.min(unallocated, batch.remaining);
    await tx
      .update(memberPointBatches)
      .set({ remaining: batch.remaining - consumed })
      .where(eq(memberPointBatches.id, batch.id));
    allocations.push({ batchId: batch.id, amount: consumed });
    unallocated -= consumed;
  }
  if (unallocated !== 0) throw new HTTPException(400, { message: '积分余额不足' });
  return allocations;
}

/** Every producer shares the same member lock, source key, batch allocation and ledger. */
export async function changePointsWithin(tx: DbTransaction, input: ChangePointsInput): Promise<MemberPointAccountRow> {
  if (!Number.isSafeInteger(input.amount) || input.amount === 0)
    throw new HTTPException(400, { message: '积分变动量必须为非零整数' });
  if (
    input.type === 'expire' ||
    (input.type === 'redeem' && input.amount > 0) ||
    ((input.type === 'earn' || input.type === 'refund') && input.amount < 0)
  ) {
    throw new HTTPException(400, { message: '积分变动类型与数量不匹配' });
  }
  const member = await lockMemberForActivityWithin(tx, input.memberId, {
    allowClosing: input.type === 'refund' || input.allowClosing === true,
  });
  const account = await loadPointAccountWithin(tx, input.memberId);
  if (input.bizType && input.bizId) {
    const [existing] = await tx
      .select({ amount: memberPointTransactions.amount })
      .from(memberPointTransactions)
      .where(
        and(
          eq(memberPointTransactions.memberId, input.memberId),
          eq(memberPointTransactions.type, input.type),
          eq(memberPointTransactions.bizType, input.bizType),
          eq(memberPointTransactions.bizId, input.bizId),
        ),
      )
      .limit(1);
    if (existing) {
      if (existing.amount !== input.amount) throw new HTTPException(409, { message: '同一积分来源的变动量不一致' });
      return account;
    }
  }

  const now = new Date();
  const balance = await expirePointBatchesWithin(tx, account, member.tenantId, now);
  if (balance.account.balance + input.amount < 0) throw new HTTPException(400, { message: '积分余额不足' });
  const allocations = input.amount < 0 ? await allocatePointDebitWithin(tx, input.memberId, -input.amount) : [];
  const applied = await appendPointChangeWithin(tx, balance.account, member.tenantId, input, allocations);
  if (input.amount > 0) {
    const { effective } = await loadSettingsEntry(tx, 'member', null);
    const expiresAt =
      effective.pointExpireDays > 0 ? new Date(now.getTime() + effective.pointExpireDays * 86_400_000) : null;
    await tx.insert(memberPointBatches).values({
      memberId: input.memberId,
      grantTransactionId: applied.transactionId,
      remaining: input.amount,
      expiresAt,
    });
  }
  return applied.account;
}

export function changePointsInTransaction(input: ChangePointsInput, tx: DbTransaction) {
  return changePointsWithin(tx, input);
}

export function changePoints(input: ChangePointsInput): Promise<MemberPointAccountRow> {
  return db.transaction((tx) => changePointsWithin(tx, input));
}

/** 增加积分（amount 取绝对值，正向）*/
export function earnPoints(
  memberId: number,
  amount: number,
  opts?: { bizType?: string; bizId?: string; remark?: string },
) {
  return changePoints({ memberId, type: 'earn', amount: Math.abs(amount), ...opts });
}

/** 扣减积分（amount 取负，校验余额）*/
export function redeemPoints(
  memberId: number,
  amount: number,
  opts?: { bizType?: string; bizId?: string; remark?: string },
) {
  return changePoints({ memberId, type: 'redeem', amount: -Math.abs(amount), ...opts });
}

/** 后台手动调整（delta 可正可负）；校验会员存在且未删除，并发站内通知 */
export async function adjustPoints(
  memberId: number,
  delta: number,
  operatorId: number,
  remark?: string,
  requestId: string = randomUUID(),
) {
  const bizId = `${operatorId}:${requestId}`;
  const acc = await changePoints({
    memberId,
    type: 'adjust',
    amount: delta,
    bizType: 'admin_adjust',
    bizId,
    remark,
    operatorId,
  });
  const { createMemberNotification } = await import('./member-notifications.service');
  await createMemberNotification({
    memberId,
    type: 'point_adjust',
    title: '积分变动通知',
    content: `管理员${delta > 0 ? '增加' : '扣减'}了你的 ${Math.abs(delta)} 积分${remark ? `（${remark}）` : ''}，当前余额 ${acc.balance}。`,
    bizId,
  }).catch(() => undefined);
  return acc;
}

// ─── 流水查询 ─────────────────────────────────────────────────────────────────
export type ListPointTxQuery = QueryOutputOf<typeof memberPointContract.transactions> & { memberId?: number };

export function buildPointTxWhere(q: {
  memberId?: number;
  memberKeyword?: string;
  type?: PointTxType;
}): SQL | undefined {
  return buildWhere(
    memberReferenceCondition(memberPointTransactions.memberId, q),
    q.type ? eq(memberPointTransactions.type, q.type) : undefined,
  );
}

export async function listPointTransactions(q: ListPointTxQuery) {
  const where = buildPointTxWhere(q);

  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(memberPointTransactions, where),
    rows: () =>
      db.query.memberPointTransactions.findMany({
        where,
        with: { member: { columns: { nickname: true } } },
        orderBy: q.sortBy
          ? q.sortOrder === 'asc'
            ? asc(memberPointTransactions.createdAt)
            : desc(memberPointTransactions.createdAt)
          : desc(memberPointTransactions.id),
        limit: q.pageSize,
        offset: pageOffset(q.page, q.pageSize),
      }),
    map: (r) => mapPointTransaction(r, r.member?.nickname),
  });
}

export function listMyPointTransactions(q: QueryOutputOf<typeof memberSelfContract.pointTransactions>) {
  return listPointTransactions({ ...q, memberId: currentMemberId() });
}
