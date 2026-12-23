/* oxlint-disable typescript/ban-ts-comment */
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
import {
  PAYMENT_LEDGER_STANDARD_ACCOUNTS,
  paymentJournalContract,
  type PaymentFundReservation,
  type PaymentJournal,
  type PaymentJournalLine,
  type PaymentLedgerAccount,
  type PaymentLedgerAccountCode,
} from '@zenith/shared/payment';
import { mock } from '@/mocks/utils/contract';
import { requireItem } from '@/mocks/utils/crud';
import { mockDateTime } from '@/mocks/utils/date';
import { badRequest, conflict } from '@/mocks/utils/handlers';
import { filterByKeyword, matchesFilter, withinDateRange } from '@/mocks/utils/filter';

const accounts: PaymentLedgerAccount[] = [];
const journals: PaymentJournal[] = [];
export { journals as mockPaymentJournals };
const reservations: PaymentFundReservation[] = [];
let nextAccountId = 1;
let nextJournalId = 1;
let nextLineId = 1;
let nextReservationId = 1;

export interface MockSystemJournalInput {
  sourceType: string;
  sourceId: string;
  description: string;
  appId: number;
  channelConfigId: number;
  channelAccountId?: number;
  credentialVersion?: number;
  currency: string;
  lines: Array<{
    accountCode: PaymentLedgerAccountCode;
    debitAmount?: string;
    creditAmount?: string;
    memo?: string;
  }>;
}

function ensureAccount(
  scope: Pick<MockSystemJournalInput, 'appId' | 'channelConfigId' | 'currency'>,
  code: PaymentLedgerAccountCode,
): PaymentLedgerAccount {
  const existing = accounts.find(
    (account) =>
      account.appId === scope.appId &&
      account.channelConfigId === scope.channelConfigId &&
      account.currency === scope.currency &&
      account.code === code,
  );
  if (existing) return existing;
  const meta = PAYMENT_LEDGER_STANDARD_ACCOUNTS[code];
  const now = mockDateTime();
  const account: PaymentLedgerAccount = {
    id: nextAccountId++,
    accountNo: `PLA${scope.appId}${scope.channelConfigId}${code.replaceAll('_', '').toUpperCase()}`,
    name: meta.name,
    code,
    normalBalance: meta.normalBalance,
    appId: scope.appId,
    channelConfigId: scope.channelConfigId,
    channelAccountId: scope.channelAccountId ?? 1,
    credentialVersion: scope.credentialVersion ?? 1,
    currency: scope.currency,
    status: 'enabled',
    createdAt: now,
    updatedAt: now,
  };
  accounts.push(account);
  return account;
}

function totals(lines: Array<Pick<PaymentJournalLine, 'debitAmount' | 'creditAmount'>>) {
  return lines.reduce(
    (sum, line) => ({
      debit: sum.debit + BigInt(line.debitAmount),
      credit: sum.credit + BigInt(line.creditAmount),
    }),
    { debit: 0n, credit: 0n },
  );
}

export function recordMockSystemJournal(input: MockSystemJournalInput): PaymentJournal {
  const existing = journals.find(
    (journal) =>
      journal.sourceType === input.sourceType &&
      journal.sourceId === input.sourceId &&
      journal.appId === input.appId &&
      journal.channelConfigId === input.channelConfigId &&
      journal.currency === input.currency,
  );
  if (existing) return existing;
  const now = mockDateTime();
  const journalId = nextJournalId++;
  const lines: PaymentJournalLine[] = input.lines.map((line, index) => {
    const account = ensureAccount(input, line.accountCode);
    return {
      id: nextLineId++,
      lineNo: index + 1,
      accountId: account.id,
      accountNo: account.accountNo,
      accountName: account.name,
      debitAmount: line.debitAmount ?? '0',
      creditAmount: line.creditAmount ?? '0',
      memo: line.memo ?? null,
    };
  });
  const total = totals(lines);
  if (total.debit <= 0n || total.debit !== total.credit) throw new Error('Mock Journal 借贷不平衡');
  const journal: PaymentJournal = {
    id: journalId,
    journalNo: `JRNMOCK${String(journalId).padStart(8, '0')}`,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    description: input.description,
    appId: input.appId,
    channelConfigId: input.channelConfigId,
    channelAccountId: input.channelAccountId ?? 1,
    credentialVersion: input.credentialVersion ?? 1,
    currency: input.currency,
    reversalOfJournalId: null,
    reversedByJournalId: null,
    operatorId: null,
    postedAt: now,
    createdAt: now,
    lines,
  };
  journals.unshift(journal);
  return journal;
}

recordMockSystemJournal({
  sourceType: 'payment.capture',
  sourceId: 'PAY1700000000001',
  description: '支付收款 PAY1700000000001',
  appId: 1,
  channelConfigId: 1,
  channelAccountId: 1,
  credentialVersion: 1,
  currency: 'CNY',
  lines: [
    { accountCode: 'provider_clearing', debitAmount: '9900', memo: '渠道应收增加' },
    { accountCode: 'merchant_available', creditAmount: '9900', memo: '商户可用余额增加' },
  ],
});

function reservationTransition(
  reservation: PaymentFundReservation,
  action: 'capture' | 'release',
  body: { version: number; reason: string },
) {
  if (body.version !== reservation.version) return conflict('资金预占版本已变化');
  if (reservation.status !== 'active') return conflict('资金预占已处理');
  reservation.status = action === 'capture' ? 'captured' : 'released';
  reservation.finalizationReason = body.reason;
  reservation.finalizedAt = mockDateTime();
  reservation.updatedAt = mockDateTime();
  reservation.version += 1;
  return null;
}

export const paymentJournalHandlers = [
  mock(paymentJournalContract.accounts, ({ query, ok, paginate }) => {
    const keyword = query.keyword?.trim() ?? '';
    const filtered = filterByKeyword(accounts, keyword, [
      (account) => account.accountNo,
      (account) => account.name,
    ]).filter(
      (account) =>
        matchesFilter(account.appId, query.appId) &&
        matchesFilter(account.channelConfigId, query.channelConfigId) &&
        matchesFilter(account.currency, query.currency) &&
        matchesFilter(account.status, query.status),
    );
    if (query.sortBy === 'balance' || query.sortBy === 'available') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      const balanceOf = (accountId: number, normalBalance: string) => {
        let debit = 0n;
        let credit = 0n;
        for (const journal of journals)
          for (const line of journal.lines) {
            if (line.accountId === accountId) {
              debit += BigInt(line.debitAmount);
              credit += BigInt(line.creditAmount);
            }
          }
        const signed = normalBalance === 'debit' ? debit - credit : credit - debit;
        if (query.sortBy === 'balance') return signed;
        const reserved = reservations
          .filter((r) => r.accountId === accountId && r.status === 'active')
          .reduce((sum, r) => sum + BigInt(r.amount), 0n);
        return signed - reserved;
      };
      filtered.sort((a, b) => {
        const va = balanceOf(a.id, a.normalBalance);
        const vb = balanceOf(b.id, b.normalBalance);
        return direction * (va < vb ? -1 : va > vb ? 1 : 0) || b.id - a.id;
      });
      return ok(paginate(filtered));
    }
    if (query.sortBy === 'createdAt') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      filtered.sort((a, b) => direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id);
    }
    return ok(paginate([...filtered].reverse()));
  }),
  mock(paymentJournalContract.createAccount, ({ body, ok }) => {
    if (
      accounts.some(
        (account) =>
          account.appId === body.appId &&
          account.channelConfigId === body.channelConfigId &&
          account.currency === body.currency &&
          account.code === body.code,
      )
    ) {
      return conflict('同一账务作用域下该科目已存在');
    }
    const account = ensureAccount(
      { appId: body.appId, channelConfigId: body.channelConfigId, currency: body.currency },
      body.code,
    );
    account.name = body.name;
    return ok(account, '创建成功');
  }),
  mock(paymentJournalContract.activeReservation, ({ params, ok }) => {
    const accountId = params.id;
    requireItem(accounts, accountId, '账本账户不存在');
    const amount = reservations
      .filter((reservation) => reservation.accountId === accountId && reservation.status === 'active')
      .reduce((sum, reservation) => sum + BigInt(reservation.amount), 0n);
    return ok({ accountId, amount: amount.toString() });
  }),
  mock(paymentJournalContract.reservations, ({ query, ok, paginate }) => {
    const filtered = reservations.filter(
      (reservation) =>
        matchesFilter(reservation.accountId, query.accountId) &&
        matchesFilter(reservation.sourceType, query.sourceType) &&
        matchesFilter(reservation.status, query.status) &&
        withinDateRange(reservation.createdAt, query.startTime, query.endTime),
    );
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    if (query.sortBy === 'expiresAt')
      filtered.sort((a, b) => direction * (a.expiresAt ?? '').localeCompare(b.expiresAt ?? '') || b.id - a.id);
    else if (query.sortBy === 'createdAt')
      filtered.sort((a, b) => direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id);
    else if (query.sortBy === 'amount')
      filtered.sort((a, b) => direction * (Number(a.amount) - Number(b.amount)) || b.id - a.id);
    else if (query.sortBy === 'finalizedAt')
      filtered.sort((a, b) => {
        if (a.finalizedAt == null && b.finalizedAt == null) return b.id - a.id;
        if (a.finalizedAt == null) return 1;
        if (b.finalizedAt == null) return -1;
        return direction * a.finalizedAt.localeCompare(b.finalizedAt) || b.id - a.id;
      });
    else filtered.reverse();
    return ok(paginate(filtered));
  }),
  mock(paymentJournalContract.createReservation, ({ body, ok }) => {
    const account = requireItem(accounts, body.accountId, '账本账户不存在');
    const now = mockDateTime();
    const reservation: PaymentFundReservation = {
      id: nextReservationId++,
      reservationNo: `RSVMOCK${String(nextReservationId).padStart(8, '0')}`,
      accountId: account.id,
      sourceType: body.sourceType,
      sourceId: body.sourceId,
      amount: body.amount,
      status: 'active',
      version: 0,
      reason: body.reason,
      finalizationReason: null,
      appId: account.appId,
      channelConfigId: account.channelConfigId,
      currency: account.currency,
      expiresAt: body.expiresAt ?? null,
      finalizedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    reservations.push(reservation);
    return ok(reservation, '预占成功');
  }),
  mock(paymentJournalContract.captureReservation, ({ params, body, ok }) => {
    const reservation = requireItem(reservations, params.id, '资金预占不存在');
    return reservationTransition(reservation, 'capture', body) ?? ok(reservation, '核销成功');
  }),
  mock(paymentJournalContract.releaseReservation, ({ params, body, ok }) => {
    const reservation = requireItem(reservations, params.id, '资金预占不存在');
    return reservationTransition(reservation, 'release', body) ?? ok(reservation, '释放成功');
  }),
  mock(paymentJournalContract.list, ({ query, ok, paginate }) => {
    const filtered = journals.filter(
      (journal) =>
        matchesFilter(journal.sourceType, query.sourceType) &&
        matchesFilter(journal.appId, query.appId) &&
        matchesFilter(journal.channelConfigId, query.channelConfigId) &&
        matchesFilter(journal.currency, query.currency) &&
        withinDateRange(journal.postedAt, query.startTime, query.endTime),
    );
    if (query.sortBy === 'postedAt') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      filtered.sort((a, b) => direction * (a.postedAt ?? '').localeCompare(b.postedAt ?? '') || b.id - a.id);
    }
    return ok(paginate(filtered));
  }),
  mock(paymentJournalContract.detail, ({ params, ok }) => {
    const journal = requireItem(journals, params.id, '资金凭证不存在');
    return ok(journal);
  }),
  mock(paymentJournalContract.post, ({ body, ok }) => {
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const lines = body.lines.map((line, index): PaymentJournalLine | null => {
      const account = accountById.get(line.accountId);
      if (
        !account ||
        account.appId !== body.appId ||
        account.channelConfigId !== body.channelConfigId ||
        account.currency !== body.currency
      )
        return null;
      return {
        id: nextLineId++,
        lineNo: index + 1,
        accountId: account.id,
        accountNo: account.accountNo,
        accountName: account.name,
        debitAmount: line.debitAmount,
        creditAmount: line.creditAmount,
        memo: line.memo ?? null,
      };
    });
    if (lines.some((line) => line == null)) return badRequest('凭证账户与账务作用域不一致');
    const typedLines = lines as PaymentJournalLine[];
    const total = totals(typedLines);
    if (total.debit <= 0n || total.debit !== total.credit) return badRequest('资金凭证借贷金额必须相等且大于 0');
    const existing = journals.find(
      (journal) =>
        journal.sourceType === body.sourceType &&
        journal.sourceId === body.sourceId &&
        journal.appId === body.appId &&
        journal.channelConfigId === body.channelConfigId &&
        journal.currency === body.currency,
    );
    if (existing) return ok(existing, '过账成功');
    const now = mockDateTime();
    const journal: PaymentJournal = {
      id: nextJournalId++,
      journalNo: `JRNMOCK${String(nextJournalId).padStart(8, '0')}`,
      sourceType: body.sourceType,
      sourceId: body.sourceId,
      description: body.description,
      appId: body.appId,
      channelConfigId: body.channelConfigId,
      currency: body.currency,
      reversalOfJournalId: null,
      reversedByJournalId: null,
      operatorId: 1,
      postedAt: now,
      createdAt: now,
      lines: typedLines,
    };
    journals.unshift(journal);
    return ok(journal, '过账成功');
  }),
  mock(paymentJournalContract.reverse, ({ params, body, ok }) => {
    const original = requireItem(journals, params.id, '资金凭证不存在');
    if (journals.some((journal) => journal.reversalOfJournalId === original.id)) return conflict('该资金凭证已冲正');
    const now = mockDateTime();
    const reversal: PaymentJournal = {
      ...original,
      id: nextJournalId++,
      journalNo: `JRNMOCK${String(nextJournalId).padStart(8, '0')}`,
      sourceType: 'manual.reversal',
      sourceId: `reversal:${original.id}`,
      description: `冲正 ${original.journalNo}：${body.reason}`,
      reversalOfJournalId: original.id,
      reversedByJournalId: null,
      operatorId: 1,
      postedAt: now,
      createdAt: now,
      lines: original.lines.map((line, index) => ({
        ...line,
        id: nextLineId++,
        lineNo: index + 1,
        debitAmount: line.creditAmount,
        creditAmount: line.debitAmount,
      })),
    };
    original.reversedByJournalId = reversal.id;
    journals.unshift(reversal);
    return ok(reversal, '冲正成功');
  }),
];
