/** 资金日记账行加载与查询映射（原 payment-journal.service.ts）。 */
import { db } from '../../../db';
import {
  paymentJournalLines,
  paymentJournals,
  paymentLedgerAccounts,
  type PaymentJournalRow,
} from '../../../db/schema';
import { currentUser } from '../../../lib/context';
import { formatDateTime } from '../../../lib/datetime';
import { requireRow } from '../../../lib/db-assert';
import { buildListResult } from '../../../lib/list-query';
import { tenantCondition } from '../../../lib/tenant';
import { buildWhere, dateRangeConditions, withPagination } from '../../../lib/where-helpers';
import type { QueryOutputOf } from '@zenith/shared/core';
import { type PaymentJournal, type PaymentJournalLine, paymentJournalContract } from '@zenith/shared/payment';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';

export interface JournalLineWithAccount {
  journalId: number;
  id: number;
  lineNo: number;
  accountId: number;
  accountNo: string;
  accountName: string;
  debitAmount: bigint;
  creditAmount: bigint;
  memo: string | null;
}

export async function loadJournalLines(journalIds: number[]): Promise<Map<number, PaymentJournalLine[]>> {
  if (journalIds.length === 0) return new Map();
  const rows: JournalLineWithAccount[] = await db
    .select({
      journalId: paymentJournalLines.journalId,
      id: paymentJournalLines.id,
      lineNo: paymentJournalLines.lineNo,
      accountId: paymentJournalLines.accountId,
      accountNo: paymentLedgerAccounts.accountNo,
      accountName: paymentLedgerAccounts.name,
      debitAmount: paymentJournalLines.debitAmount,
      creditAmount: paymentJournalLines.creditAmount,
      memo: paymentJournalLines.memo,
    })
    .from(paymentJournalLines)
    .innerJoin(paymentLedgerAccounts, eq(paymentLedgerAccounts.id, paymentJournalLines.accountId))
    .where(inArray(paymentJournalLines.journalId, journalIds))
    .orderBy(paymentJournalLines.journalId, paymentJournalLines.lineNo);
  const grouped = new Map<number, PaymentJournalLine[]>();
  for (const row of rows) {
    const lines = grouped.get(row.journalId) ?? [];
    lines.push({
      id: row.id,
      lineNo: row.lineNo,
      accountId: row.accountId,
      accountNo: row.accountNo,
      accountName: row.accountName,
      debitAmount: row.debitAmount.toString(),
      creditAmount: row.creditAmount.toString(),
      memo: row.memo ?? null,
    });
    grouped.set(row.journalId, lines);
  }
  return grouped;
}

/**
 * Return the child reversal journal for each original journal in the result.
 * Reversal links are stored on the child row, so this reverse lookup must be
 * performed explicitly for list/detail responses. Keep the caller's tenant
 * scope on the lookup to avoid exposing a cross-scope relationship.
 */
export async function loadReversalMap(journalIds: number[], scope?: SQL): Promise<Map<number, number>> {
  if (journalIds.length === 0) return new Map();
  const rows = await db
    .select({ id: paymentJournals.id, reversalOfJournalId: paymentJournals.reversalOfJournalId })
    .from(paymentJournals)
    .where(and(inArray(paymentJournals.reversalOfJournalId, journalIds), scope));
  return new Map(
    rows.flatMap((row) => (row.reversalOfJournalId == null ? [] : [[row.reversalOfJournalId, row.id] as const])),
  );
}

export function mapJournal(
  row: PaymentJournalRow,
  lines: PaymentJournalLine[],
  reversedByJournalId?: number | null,
): PaymentJournal {
  return {
    id: row.id,
    journalNo: row.journalNo,
    credentialVersion: row.credentialVersion,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    description: row.description,
    appId: row.appId,
    channelConfigId: row.channelConfigId,
    channelAccountId: row.channelAccountId,
    currency: row.currency,
    reversalOfJournalId: row.reversalOfJournalId ?? null,
    reversedByJournalId: reversedByJournalId ?? null,
    operatorId: row.operatorId ?? null,
    postedAt: formatDateTime(row.postedAt),
    createdAt: formatDateTime(row.createdAt),
    lines,
  };
}

export async function getJournalRow(id: number): Promise<PaymentJournalRow> {
  const [row] = await db
    .select()
    .from(paymentJournals)
    .where(and(eq(paymentJournals.id, id), tenantCondition(paymentJournals, currentUser())))
    .limit(1);
  requireRow(row, '资金凭证不存在');
  return row;
}

export async function getJournal(id: number): Promise<PaymentJournal> {
  const row = await getJournalRow(id);
  const tenantScope = tenantCondition(paymentJournals, currentUser());
  const [lines, reversalMap] = await Promise.all([loadJournalLines([row.id]), loadReversalMap([row.id], tenantScope)]);
  return mapJournal(row, lines.get(row.id) ?? [], reversalMap.get(row.id));
}

export async function listJournals(q: QueryOutputOf<typeof paymentJournalContract.list>) {
  const { page, pageSize } = q;
  const user = currentUser();
  const tenantScope = tenantCondition(paymentJournals, user);
  const where = buildWhere(
    ...dateRangeConditions(paymentJournals.postedAt, q.startTime, q.endTime),
    q.sourceType ? eq(paymentJournals.sourceType, q.sourceType) : undefined,
    q.appId ? eq(paymentJournals.appId, q.appId) : undefined,
    q.channelConfigId ? eq(paymentJournals.channelConfigId, q.channelConfigId) : undefined,
    q.currency ? eq(paymentJournals.currency, q.currency) : undefined,
    tenantScope,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(paymentJournals, where),
    rows: async () => {
      const rows = await withPagination(
        db
          .select()
          .from(paymentJournals)
          .where(where)
          .orderBy(
            q.sortBy
              ? sql`${paymentJournals.postedAt} ${q.sortOrder === 'asc' ? sql`asc` : sql`desc`} nulls last`
              : desc(paymentJournals.id),
          )
          .$dynamic(),
        page,
        pageSize,
      );
      const journalIds = rows.map((row) => row.id);
      const [lines, reversalMap] = await Promise.all([
        loadJournalLines(journalIds),
        loadReversalMap(journalIds, tenantScope),
      ]);
      return rows.map((row) => mapJournal(row, lines.get(row.id) ?? [], reversalMap.get(row.id)));
    },
  });
}
