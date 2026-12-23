/** 资金日记账记账、冲正与系统记账（原 payment-journal.service.ts）。 */
import { db } from '../../../db';
import {
  paymentFundReservations,
  paymentJournalLines,
  paymentJournals,
  paymentLedgerAccounts,
} from '../../../db/schema';
import type { DbExecutor } from '../../../db/types';
import { runAsUser } from '../../../lib/audit-context';
import { currentUser } from '../../../lib/context';
import { requireRow } from '../../../lib/db-assert';
import { isPgUniqueViolation } from '../../../lib/db-errors';
import { requireTenantScopeId, tenantCondition, exactTenantCondition } from '../../../lib/tenant';
import { buildWhere } from '../../../lib/where-helpers';
import {
  assertScopeOwnership,
  accountScopeMatches,
  ensureStandardLedgerAccountsInternal,
  type JournalActor,
  type PaymentMoneyScope,
  type PostSystemPaymentJournalInput,
} from './accounts';
import { loadJournalLines, loadReversalMap, mapJournal, getJournalRow, getJournal } from './journal-query';
import { type PaymentJournal, type PostPaymentJournalInput } from '@zenith/shared/payment';
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomUUID } from 'node:crypto';

export function journalRequestHash(
  input: PostPaymentJournalInput,
  reversalOfJournalId: number | null,
  channelAccountId: number,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        description: input.description,
        appId: input.appId,
        channelAccountId,
        currency: input.currency,
        reversalOfJournalId,
        lines: input.lines.map((line) => ({
          accountId: line.accountId,
          debitAmount: line.debitAmount,
          creditAmount: line.creditAmount,
          memo: line.memo ?? null,
        })),
      }),
    )
    .digest('hex');
}

/**
 * System journal idempotency is based on immutable financial facts only.
 * Human-readable descriptions and line memos can legitimately change on a
 * replay (for example, the fee rule name is only available on the first fee
 * claim) and must not turn an at-least-once delivery into a conflict.
 */
export function systemJournalRequestHash(
  input: PostSystemPaymentJournalInput,
  reversalOfJournalId: number | null,
  channelAccountId: number,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        appId: input.appId,
        channelAccountId,
        currency: input.currency,
        reversalOfJournalId,
        lines: input.lines.map((line) => ({
          accountCode: line.accountCode,
          debitAmount: line.debitAmount ?? '0',
          creditAmount: line.creditAmount ?? '0',
        })),
      }),
    )
    .digest('hex');
}

export function journalSourceWhere(scope: PaymentMoneyScope, sourceType: string, sourceId: string) {
  return and(
    exactTenantCondition(paymentJournals.tenantId, scope.tenantId),
    eq(paymentJournals.appId, scope.appId),
    eq(paymentJournals.channelAccountId, scope.channelAccountId!),
    eq(paymentJournals.currency, scope.currency),
    eq(paymentJournals.sourceType, sourceType),
    eq(paymentJournals.sourceId, sourceId),
  );
}

/** 分录归一化（顺序行号、bigint 金额、空备注归 null）并校验借贷平衡：借贷相等且大于 0 */
export function normalizeBalancedLines(lines: PostPaymentJournalInput['lines']) {
  const normalized = lines.map((line, index) => ({
    lineNo: index + 1,
    accountId: line.accountId,
    debitAmount: BigInt(line.debitAmount),
    creditAmount: BigInt(line.creditAmount),
    memo: line.memo ?? null,
  }));
  const debitTotal = normalized.reduce((total, line) => total + line.debitAmount, 0n);
  const creditTotal = normalized.reduce((total, line) => total + line.creditAmount, 0n);
  if (debitTotal <= 0n || debitTotal !== creditTotal) {
    throw new HTTPException(400, { message: '资金凭证借贷金额必须相等且大于 0' });
  }
  return normalized;
}

/**
 * 同一凭证来源（作用域 + sourceType + sourceId）已入账时的幂等判定：
 * 内容一致（requestHash 相同）返回已有凭证 id 供复用；不一致抛 409；尚未入账返回 undefined。
 */
export async function findPostedJournalId(
  executor: DbExecutor,
  scope: PaymentMoneyScope,
  source: { sourceType: string; sourceId: string },
  requestHash: string,
): Promise<number | undefined> {
  const [existing] = await executor
    .select({ id: paymentJournals.id, requestHash: paymentJournals.requestHash })
    .from(paymentJournals)
    .where(journalSourceWhere(scope, source.sourceType, source.sourceId))
    .limit(1);
  if (!existing) return undefined;
  if (existing.requestHash !== requestHash) throw new HTTPException(409, { message: '同一凭证来源对应的内容不一致' });
  return existing.id;
}

export async function getJournalForTenant(id: number, tenantId: number | null): Promise<PaymentJournal> {
  const [row] = await db
    .select()
    .from(paymentJournals)
    .where(and(eq(paymentJournals.id, id), exactTenantCondition(paymentJournals.tenantId, tenantId)))
    .limit(1);
  requireRow(row, '资金凭证不存在');
  const tenantScope = exactTenantCondition(paymentJournals.tenantId, tenantId);
  const [lines, reversalMap] = await Promise.all([loadJournalLines([row.id]), loadReversalMap([row.id], tenantScope)]);
  return mapJournal(row, lines.get(row.id) ?? [], reversalMap.get(row.id));
}

export async function postJournalInternal(
  input: PostPaymentJournalInput,
  reversalOfJournalId: number | null,
  actor: JournalActor,
): Promise<PaymentJournal> {
  const scope: PaymentMoneyScope = {
    tenantId: actor.tenantId,
    appId: input.appId,
    channelConfigId: input.channelConfigId,
    currency: input.currency,
  };
  await assertScopeOwnership(db, scope);
  const normalized = normalizeBalancedLines(input.lines);
  const requestHash = journalRequestHash(input, reversalOfJournalId, scope.channelAccountId!);

  let journalId: number;
  try {
    journalId = await db.transaction(async (tx) => {
      const posted = await findPostedJournalId(tx, scope, input, requestHash);
      if (posted !== undefined) return posted;

      await assertScopeOwnership(tx, scope);
      const accountIds = [...new Set(normalized.map((line) => line.accountId))];
      const accounts = await tx
        .select()
        .from(paymentLedgerAccounts)
        .where(inArray(paymentLedgerAccounts.id, accountIds));
      if (accounts.length !== accountIds.length)
        throw new HTTPException(400, { message: '资金凭证包含不存在的账本账户' });
      for (const account of accounts) {
        if (account.status !== 'enabled')
          throw new HTTPException(400, { message: `账本账户 ${account.accountNo} 已停用` });
        if (!accountScopeMatches(account, scope))
          throw new HTTPException(400, { message: `账本账户 ${account.accountNo} 与凭证作用域不一致` });
      }

      const [journal] = await tx
        .insert(paymentJournals)
        .values({
          journalNo: `JRN${randomUUID().replaceAll('-', '')}`,
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          requestHash,
          description: input.description,
          appId: scope.appId,
          channelConfigId: scope.channelConfigId,
          channelAccountId: scope.channelAccountId!,
          currency: scope.currency,
          reversalOfJournalId,
          credentialVersion: scope.credentialVersion!,
          operatorId: actor.operatorId,
          tenantId: scope.tenantId,
        })
        .returning({ id: paymentJournals.id });
      await tx.insert(paymentJournalLines).values(normalized.map((line) => ({ ...line, journalId: journal.id })));
      return journal.id;
    });
  } catch (err) {
    if (!isPgUniqueViolation(err)) throw err;
    const [existing] = await db
      .select({ id: paymentJournals.id, requestHash: paymentJournals.requestHash })
      .from(paymentJournals)
      .where(journalSourceWhere(scope, input.sourceType, input.sourceId))
      .limit(1);
    if (!existing || existing.requestHash !== requestHash) {
      throw new HTTPException(409, { message: '资金凭证幂等冲突' });
    }
    journalId = existing.id;
  }
  return getJournalForTenant(journalId, scope.tenantId);
}

export function postJournal(input: PostPaymentJournalInput): Promise<PaymentJournal> {
  if (!input.sourceType.startsWith('manual.')) {
    throw new HTTPException(400, { message: '人工凭证来源类型必须以 manual. 开头' });
  }
  const user = currentUser();
  return postJournalInternal(input, null, {
    tenantId: requireTenantScopeId(user),
    operatorId: user.userId,
  });
}

export async function postSystemJournalWithExecutor(
  executor: DbExecutor,
  input: PostSystemPaymentJournalInput,
): Promise<number> {
  const scope: PaymentMoneyScope = {
    tenantId: input.tenantId,
    appId: input.appId,
    channelConfigId: input.channelConfigId,
    currency: input.currency,
  };
  const accounts = await ensureStandardLedgerAccountsInternal(
    executor,
    scope,
    input.lines.map((line) => line.accountCode),
  );
  const journalInput: PostPaymentJournalInput = {
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    description: input.description,
    appId: input.appId,
    channelConfigId: input.channelConfigId,
    currency: input.currency,
    lines: input.lines.map((line) => ({
      accountId: accounts.get(line.accountCode)!.id,
      debitAmount: line.debitAmount ?? '0',
      creditAmount: line.creditAmount ?? '0',
      memo: line.memo,
    })),
  };
  const normalized = normalizeBalancedLines(journalInput.lines);
  const reversalOfJournalId = input.reversalOfJournalId ?? null;
  const requestHash = systemJournalRequestHash(input, reversalOfJournalId, scope.channelAccountId!);
  const posted = await findPostedJournalId(executor, scope, input, requestHash);
  if (posted !== undefined) return posted;
  if (reversalOfJournalId != null) {
    const [original] = await executor
      .select()
      .from(paymentJournals)
      .where(
        and(
          eq(paymentJournals.id, reversalOfJournalId),
          exactTenantCondition(paymentJournals.tenantId, scope.tenantId),
        ),
      )
      .for('update')
      .limit(1);
    requireRow(original, '原资金凭证不存在', 400);
    if (
      original.reversalOfJournalId != null ||
      original.appId !== scope.appId ||
      original.channelAccountId !== scope.channelAccountId ||
      original.currency !== scope.currency
    )
      throw new HTTPException(400, { message: '冲正凭证作用域与原凭证不一致或原凭证已是冲正' });
    const originalLines = await executor
      .select()
      .from(paymentJournalLines)
      .where(eq(paymentJournalLines.journalId, original.id))
      .orderBy(paymentJournalLines.lineNo);
    if (
      originalLines.length !== normalized.length ||
      originalLines.some(
        (line, i) =>
          line.accountId !== normalized[i]?.accountId ||
          line.debitAmount !== normalized[i]?.creditAmount ||
          line.creditAmount !== normalized[i]?.debitAmount,
      )
    )
      throw new HTTPException(400, { message: '冲正必须完整反转原凭证逐行借贷金额' });
    const [reversed] = await executor
      .select({ id: paymentJournals.id })
      .from(paymentJournals)
      .where(eq(paymentJournals.reversalOfJournalId, original.id))
      .limit(1);
    if (reversed) throw new HTTPException(409, { message: '原资金凭证已被冲正' });
  }
  // Idempotency must win before any balance check. A retry after a crash may
  // legitimately see the already-posted journal while the current balance has
  // since changed; re-running the debit guard would incorrectly reject it.
  const availableAccount = accounts.get('merchant_available');
  const availableDebit = availableAccount
    ? normalized
        .filter((line) => line.accountId === availableAccount.id)
        .reduce((total, line) => total + line.debitAmount, 0n)
    : 0n;
  if (availableAccount && availableDebit > 0n && !allowsMerchantReceivableDebit(input.sourceType)) {
    await assertMerchantAvailableDebit(
      executor,
      scope,
      availableAccount.id,
      availableDebit,
      input.sourceType,
      input.sourceId,
    );
  }
  const [journal] = await executor
    .insert(paymentJournals)
    .values({
      journalNo: `JRN${randomUUID().replaceAll('-', '')}`,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      requestHash,
      description: input.description,
      appId: input.appId,
      channelConfigId: input.channelConfigId,
      currency: input.currency,
      reversalOfJournalId,
      channelAccountId: scope.channelAccountId!,
      credentialVersion: scope.credentialVersion!,
      operatorId: input.operatorId,
      tenantId: input.tenantId,
    })
    .onConflictDoNothing()
    .returning({ id: paymentJournals.id });
  if (!journal) {
    const [raced] = await executor
      .select({ id: paymentJournals.id, requestHash: paymentJournals.requestHash })
      .from(paymentJournals)
      .where(journalSourceWhere(scope, input.sourceType, input.sourceId))
      .limit(1);
    if (!raced || raced.requestHash !== requestHash) throw new HTTPException(409, { message: '资金凭证幂等冲突' });
    return raced.id;
  }
  await executor.insert(paymentJournalLines).values(normalized.map((line) => ({ ...line, journalId: journal.id })));
  return journal.id;
}

/**
 * 退款、分账、手续费返还、对账调账是“已经发生/必须承认”的资金事实：
 * 商户可用余额不足时不能拒绝过账，否则会出现“渠道已退款、本地台账缺失”的死信。
 * 允许这些来源把 merchant_available 借成负数（即商户应收），后续收款/结算自动冲抵。
 * 转账与人工凭证仍强制执行余额守卫。
 */
export const MERCHANT_RECEIVABLE_SOURCE_TYPES = new Set([
  'payment.refund',
  'payment.fee',
  'payment.sharing',
  'payment.sharing_reversal',
  'recon.adjust',
  'recon.adjust.reversal',
]);

export function allowsMerchantReceivableDebit(sourceType: string): boolean {
  return MERCHANT_RECEIVABLE_SOURCE_TYPES.has(sourceType);
}

/**
 * 在同一事务内锁定可用账户并校验余额。转账有自己的 active reservation，
 * 该 reservation 会从普通可用余额中扣除，但允许由同一 transfer source 消费。
 */
export async function assertMerchantAvailableDebit(
  executor: DbExecutor,
  scope: PaymentMoneyScope,
  accountId: number,
  debitAmount: bigint,
  sourceType: string,
  sourceId: string,
): Promise<void> {
  await executor.execute(sql`SELECT id FROM payment_ledger_accounts WHERE id = ${accountId} FOR UPDATE`);
  const [balance] = await executor
    .select({
      amount: sql<string>`coalesce(sum(${paymentJournalLines.creditAmount} - ${paymentJournalLines.debitAmount}), 0)::text`,
    })
    .from(paymentJournalLines)
    .where(eq(paymentJournalLines.accountId, accountId));
  const excludeCurrentTransfer =
    sourceType === 'payment.transfer'
      ? sql`not (${paymentFundReservations.sourceType} = 'payment.transfer' and ${paymentFundReservations.sourceId} = ${sourceId})`
      : undefined;
  if (sourceType === 'payment.transfer') {
    const [own] = await executor
      .select({ amount: paymentFundReservations.amount })
      .from(paymentFundReservations)
      .where(
        and(
          eq(paymentFundReservations.accountId, accountId),
          eq(paymentFundReservations.sourceType, 'payment.transfer'),
          eq(paymentFundReservations.sourceId, sourceId),
          eq(paymentFundReservations.status, 'active'),
          exactTenantCondition(paymentFundReservations.tenantId, scope.tenantId),
        ),
      )
      .limit(1);
    const ownTransferReservation = own?.amount ?? 0n;
    if (ownTransferReservation < debitAmount) {
      throw new HTTPException(409, { message: '转账资金预占不足，拒绝过账' });
    }
  }
  const [reserved] = await executor
    .select({ amount: sql<string>`coalesce(sum(${paymentFundReservations.amount}), 0)::text` })
    .from(paymentFundReservations)
    .where(
      buildWhere(
        eq(paymentFundReservations.accountId, accountId),
        eq(paymentFundReservations.status, 'active'),
        or(isNull(paymentFundReservations.expiresAt), gt(paymentFundReservations.expiresAt, new Date())),
        exactTenantCondition(paymentFundReservations.tenantId, scope.tenantId),
        excludeCurrentTransfer,
      ),
    );
  const available = BigInt(balance?.amount ?? '0') - BigInt(reserved?.amount ?? '0');
  if (available < debitAmount) {
    throw new HTTPException(409, { message: `商户可用余额不足，拒绝过账（可用 ${available.toString()} 分）` });
  }
}

/** 在调用方事务内过账，供“业务终态 + Journal”原子提交。 */
export function postSystemJournalWithin(executor: DbExecutor, input: PostSystemPaymentJournalInput): Promise<number> {
  const work = () => postSystemJournalWithExecutor(executor, input);
  return input.operatorId == null ? work() : runAsUser(input.operatorId, work);
}

/**
 * 供回调、Outbox 与定时查单使用的显式作用域记账入口。
 * 不读取 HTTP 上下文，标准科目与 Journal 在同一事务中幂等创建。
 */
export async function postSystemJournal(input: PostSystemPaymentJournalInput): Promise<PaymentJournal> {
  const journalId = await db.transaction((tx) => postSystemJournalWithin(tx, input));
  return getJournalForTenant(journalId, input.tenantId);
}

export async function reverseJournal(id: number, reason: string): Promise<PaymentJournal> {
  const user = currentUser();
  const tenantId = requireTenantScopeId(user);
  const original = await getJournalRow(id);
  if (original.reversalOfJournalId != null) throw new HTTPException(400, { message: '冲正凭证不能再次冲正' });
  if (!original.sourceType.startsWith('manual.')) {
    throw new HTTPException(400, { message: '系统业务凭证必须通过对应业务流程冲回，不能在总账中直接冲正' });
  }
  const [existingReversal] = await db
    .select({ id: paymentJournals.id })
    .from(paymentJournals)
    .where(and(eq(paymentJournals.reversalOfJournalId, original.id), tenantCondition(paymentJournals, currentUser())))
    .limit(1);
  if (existingReversal) return getJournal(existingReversal.id);
  const lineMap = await loadJournalLines([original.id]);
  const lines = lineMap.get(original.id) ?? [];
  if (lines.length === 0) throw new HTTPException(409, { message: '原凭证没有可冲正的分录行' });
  return postJournalInternal(
    {
      sourceType: 'journal.reversal',
      sourceId: original.journalNo,
      description: `冲正 ${original.journalNo}：${reason}`,
      appId: original.appId,
      channelConfigId: original.channelConfigId,
      currency: original.currency,
      lines: lines.map((line) => ({
        accountId: line.accountId,
        debitAmount: line.creditAmount,
        creditAmount: line.debitAmount,
        memo: `冲正：${line.memo ?? original.description}`,
      })),
    },
    original.id,
    {
      tenantId,
      operatorId: user.userId,
    },
  );
}
