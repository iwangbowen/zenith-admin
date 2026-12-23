/** 资金台账账户：映射、作用域校验与标准账户确保（原 payment-journal.service.ts）。 */
import { db, readSnapshot } from '../../../db';
import {
  paymentApps,
  paymentChannelConfigs,
  paymentFundReservations,
  paymentJournalLines,
  paymentLedgerAccounts,
  type PaymentLedgerAccountRow,
} from '../../../db/schema';
import type { DbExecutor } from '../../../db/types';
import { currentUser } from '../../../lib/context';
import { formatDateTime, formatTimestamps } from '../../../lib/datetime';
import { requireRow } from '../../../lib/db-assert';
import { rethrowPgUniqueViolation } from '../../../lib/db-errors';
import { listRows } from '../../../lib/list-query';
import { requireTenantScopeId, tenantCondition, exactTenantCondition } from '../../../lib/tenant';
import { buildWhere, keywordCondition } from '../../../lib/where-helpers';
import { QueryOutputOf } from '@zenith/shared/core';
import {
  PAYMENT_LEDGER_STANDARD_ACCOUNTS,
  type SystemPaymentJournalInput,
  type CreatePaymentLedgerAccountInput,
  type PaymentLedgerAccount,
  type PaymentLedgerAccountBalance,
  type PaymentLedgerAccountCode,
  paymentJournalContract,
} from '@zenith/shared/payment';
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomUUID } from 'node:crypto';

export interface PaymentMoneyScope {
  tenantId: number | null;
  appId: number;
  channelConfigId: number;
  /** 内部归一后的稳定商户账户，不由客户端指定。 */
  channelAccountId?: number;
  credentialVersion?: number;
  currency: string;
}

export interface JournalActor {
  tenantId: number | null;
  operatorId: number | null;
}

export function mapLedgerAccount(row: PaymentLedgerAccountRow): PaymentLedgerAccount {
  return {
    id: row.id,
    accountNo: row.accountNo,
    name: row.name,
    code: row.code,
    normalBalance: row.normalBalance,
    appId: row.appId,
    channelConfigId: row.channelConfigId,
    channelAccountId: row.channelAccountId,
    currency: row.currency,
    status: row.status,
    ...formatTimestamps(row),
  };
}

export async function assertScopeOwnership(executor: DbExecutor, scope: PaymentMoneyScope): Promise<void> {
  const tenantScopeForApp = exactTenantCondition(paymentApps.tenantId, scope.tenantId);
  const tenantScopeForConfig = exactTenantCondition(paymentChannelConfigs.tenantId, scope.tenantId);
  const [maybeApp] = await executor
    .select({
      id: paymentApps.id,
      wechatConfigId: paymentApps.wechatConfigId,
      alipayConfigId: paymentApps.alipayConfigId,
      unionpayConfigId: paymentApps.unionpayConfigId,
    })
    .from(paymentApps)
    .where(and(eq(paymentApps.id, scope.appId), tenantScopeForApp))
    .limit(1);
  const [maybeChannelConfig] = await executor
    .select({
      id: paymentChannelConfigs.id,
      channel: paymentChannelConfigs.channel,
      channelAccountId: paymentChannelConfigs.channelAccountId,
      credentialVersion: paymentChannelConfigs.credentialVersion,
    })
    .from(paymentChannelConfigs)
    .where(and(eq(paymentChannelConfigs.id, scope.channelConfigId), tenantScopeForConfig))
    .limit(1);
  const app = requireRow(maybeApp, '账务作用域中的支付应用不存在或租户不一致', 400);
  const channelConfig = requireRow(maybeChannelConfig, '账务作用域中的商户配置不存在或租户不一致', 400);
  const boundConfigId =
    channelConfig.channel === 'wechat'
      ? app.wechatConfigId
      : channelConfig.channel === 'alipay'
        ? app.alipayConfigId
        : app.unionpayConfigId;
  if (boundConfigId !== channelConfig.id) {
    const [bound] = boundConfigId
      ? await executor
          .select({ channelAccountId: paymentChannelConfigs.channelAccountId })
          .from(paymentChannelConfigs)
          .where(and(eq(paymentChannelConfigs.id, boundConfigId), tenantScopeForConfig))
          .limit(1)
      : [];
    if (bound?.channelAccountId !== channelConfig.channelAccountId)
      throw new HTTPException(400, { message: '账务作用域中的渠道账户未绑定到所选支付应用' });
  }
  if (scope.channelAccountId !== undefined && scope.channelAccountId !== channelConfig.channelAccountId)
    throw new HTTPException(400, { message: '资金事实中的渠道账户与配置不一致' });
  scope.channelAccountId = channelConfig.channelAccountId;
  scope.credentialVersion = channelConfig.credentialVersion;
}

export function accountScopeMatches(account: PaymentLedgerAccountRow, scope: PaymentMoneyScope): boolean {
  return (
    (account.tenantId ?? null) === scope.tenantId &&
    account.appId === scope.appId &&
    account.channelAccountId === scope.channelAccountId &&
    account.currency === scope.currency
  );
}

export async function listLedgerAccounts(q: QueryOutputOf<typeof paymentJournalContract.accounts>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    keywordCondition(q.keyword, [paymentLedgerAccounts.accountNo, paymentLedgerAccounts.name]),
    q.appId ? eq(paymentLedgerAccounts.appId, q.appId) : undefined,
    q.channelConfigId ? eq(paymentLedgerAccounts.channelConfigId, q.channelConfigId) : undefined,
    q.currency ? eq(paymentLedgerAccounts.currency, q.currency) : undefined,
    q.status ? eq(paymentLedgerAccounts.status, q.status) : undefined,
    tenantCondition(paymentLedgerAccounts, currentUser()),
  );
  // 余额按账户正常方向的借贷净额、可用余额再减未过期活跃预占（与 getLedgerAccountBalance 同口径）
  const balanceExpr = sql`(case when ${paymentLedgerAccounts.normalBalance} = 'debit' then 1 else -1 end) * coalesce((select sum(${paymentJournalLines.debitAmount} - ${paymentJournalLines.creditAmount}) from ${paymentJournalLines} where ${paymentJournalLines.accountId} = ${paymentLedgerAccounts.id}), 0)`;
  const availableExpr = sql`(${balanceExpr}) - coalesce((select sum(${paymentFundReservations.amount}) from ${paymentFundReservations} where ${paymentFundReservations.accountId} = ${paymentLedgerAccounts.id} and ${paymentFundReservations.status} = 'active' and (${paymentFundReservations.expiresAt} is null or ${paymentFundReservations.expiresAt} > now())), 0)`;
  return listRows({
    page,
    pageSize,
    table: paymentLedgerAccounts,
    where,
    orderBy:
      q.sortBy === 'balance' || q.sortBy === 'available'
        ? [
            sql`${q.sortOrder === 'asc' ? asc(q.sortBy === 'balance' ? balanceExpr : availableExpr) : desc(q.sortBy === 'balance' ? balanceExpr : availableExpr)} nulls last`,
            desc(paymentLedgerAccounts.id),
          ]
        : [
            q.sortBy
              ? sql`${paymentLedgerAccounts[q.sortBy]} ${q.sortOrder === 'asc' ? sql`asc` : sql`desc`} nulls last`
              : desc(paymentLedgerAccounts.id),
          ],
    map: mapLedgerAccount,
  });
}

/** 账户余额视图：账面余额按正常余额方向展示，available 再扣除 active reservation。 */
export async function getLedgerAccountBalance(id: number): Promise<PaymentLedgerAccountBalance> {
  const user = currentUser();
  return readSnapshot(async (tx) => {
    const [account] = await tx
      .select()
      .from(paymentLedgerAccounts)
      .where(and(eq(paymentLedgerAccounts.id, id), tenantCondition(paymentLedgerAccounts, user)))
      .limit(1);
    requireRow(account, '账本账户不存在');
    const [totals] = await tx
      .select({
        debit: sql<string>`coalesce(sum(${paymentJournalLines.debitAmount}), 0)::text`,
        credit: sql<string>`coalesce(sum(${paymentJournalLines.creditAmount}), 0)::text`,
      })
      .from(paymentJournalLines)
      .where(eq(paymentJournalLines.accountId, id));
    const [reserved] = await tx
      .select({ amount: sql<string>`coalesce(sum(${paymentFundReservations.amount}), 0)::text` })
      .from(paymentFundReservations)
      .where(
        and(
          eq(paymentFundReservations.accountId, id),
          eq(paymentFundReservations.status, 'active'),
          or(isNull(paymentFundReservations.expiresAt), gt(paymentFundReservations.expiresAt, new Date())),
          exactTenantCondition(paymentFundReservations.tenantId, account.tenantId),
        ),
      );
    const debit = BigInt(totals?.debit ?? '0');
    const credit = BigInt(totals?.credit ?? '0');
    const signed = account.normalBalance === 'debit' ? debit - credit : credit - debit;
    const reservation = BigInt(reserved?.amount ?? '0');
    return {
      accountId: account.id,
      accountNo: account.accountNo,
      name: account.name,
      code: account.code,
      normalBalance: account.normalBalance,
      currency: account.currency,
      debitTotal: debit.toString(),
      creditTotal: credit.toString(),
      balance: signed.toString(),
      activeReservation: reservation.toString(),
      available: (signed - reservation).toString(),
      asOf: formatDateTime(new Date()),
    };
  });
}

export async function createLedgerAccount(input: CreatePaymentLedgerAccountInput): Promise<PaymentLedgerAccount> {
  const user = currentUser();
  const scope: PaymentMoneyScope = {
    tenantId: requireTenantScopeId(user),
    appId: input.appId,
    channelConfigId: input.channelConfigId,
    currency: input.currency,
  };
  await assertScopeOwnership(db, scope);
  try {
    const [row] = await db
      .insert(paymentLedgerAccounts)
      .values({
        accountNo: `PLA${randomUUID().replaceAll('-', '')}`,
        name: input.name,
        code: input.code,
        normalBalance: PAYMENT_LEDGER_STANDARD_ACCOUNTS[input.code].normalBalance,
        appId: scope.appId,
        channelConfigId: scope.channelConfigId,
        channelAccountId: scope.channelAccountId!,
        currency: scope.currency,
        status: 'enabled',
        tenantId: scope.tenantId,
      })
      .returning();
    return mapLedgerAccount(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '同一账务作用域下该科目已存在');
  }
}

export function standardAccountNo(scope: PaymentMoneyScope, code: PaymentLedgerAccountCode): string {
  const digest = createHash('sha256')
    .update(`${scope.tenantId ?? 0}:${scope.appId}:${scope.channelAccountId}:${scope.currency}:${code}`)
    .digest('hex')
    .slice(0, 32)
    .toUpperCase();
  return `PLA${digest}`;
}

export async function ensureStandardLedgerAccountsInternal(
  executor: DbExecutor,
  scope: PaymentMoneyScope,
  codes: readonly PaymentLedgerAccountCode[],
): Promise<Map<PaymentLedgerAccountCode, PaymentLedgerAccountRow>> {
  const uniqueCodes = [...new Set(codes)];
  if (uniqueCodes.length === 0) return new Map();
  await assertScopeOwnership(executor, scope);
  await executor
    .insert(paymentLedgerAccounts)
    .values(
      uniqueCodes.map((code) => ({
        accountNo: standardAccountNo(scope, code),
        name: PAYMENT_LEDGER_STANDARD_ACCOUNTS[code].name,
        code,
        normalBalance: PAYMENT_LEDGER_STANDARD_ACCOUNTS[code].normalBalance,
        appId: scope.appId,
        channelConfigId: scope.channelConfigId,
        channelAccountId: scope.channelAccountId!,
        currency: scope.currency,
        status: 'enabled' as const,
        tenantId: scope.tenantId,
      })),
    )
    .onConflictDoNothing();
  const rows = await executor
    .select()
    .from(paymentLedgerAccounts)
    .where(
      and(
        exactTenantCondition(paymentLedgerAccounts.tenantId, scope.tenantId),
        eq(paymentLedgerAccounts.appId, scope.appId),
        eq(paymentLedgerAccounts.channelAccountId, scope.channelAccountId!),
        eq(paymentLedgerAccounts.currency, scope.currency),
        inArray(paymentLedgerAccounts.code, uniqueCodes),
      ),
    );
  const accountByCode = new Map(rows.map((row) => [row.code, row]));
  for (const code of uniqueCodes) {
    const maybeAccount = accountByCode.get(code);
    const account = requireRow(maybeAccount, `标准账本账户 ${code} 创建失败`, 409);
    if (account.status !== 'enabled') throw new HTTPException(409, { message: `标准账本账户 ${code} 已停用` });
  }
  return accountByCode;
}

/** 为资金业务显式作用域取得标准账户；不依赖 HTTP/currentUser 上下文。 */
export async function ensureSystemLedgerAccount(
  scope: PaymentMoneyScope,
  code: PaymentLedgerAccountCode,
): Promise<PaymentLedgerAccountRow> {
  return db.transaction(async (tx) => {
    const accounts = await ensureStandardLedgerAccountsInternal(tx, scope, [code]);
    return accounts.get(code)!;
  });
}

export interface PostSystemPaymentJournalInput extends SystemPaymentJournalInput {
  /** Business-approved reversal; original scope and every opposite entry are validated before posting. */
  reversalOfJournalId?: number;
  tenantId: number | null;
  operatorId: number | null;
}
