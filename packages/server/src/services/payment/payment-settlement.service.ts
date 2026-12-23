import { paymentSettlementContract, paymentSettlementBatchSchema } from '@zenith/shared/payment';
import type { QueryOutputOf } from '@zenith/shared/core';
/**
 * 支付结算批次 Service。
 * 按渠道 + 账期聚合成功订单生成结算批次（净额 = 收款 - 手续费 - 退款 - 分账），
 * 本地应结、渠道出款与银行到账各自依据资金事实推进。
 */
import { and, asc, between, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { randomUUID } from 'node:crypto';
import { allocateBusinessNumber, attachBusinessNumber } from '../platform/numbering-runtime';
import { db } from '../../db';
import { listRows } from '../../lib/list-query';
import {
  paymentApps,
  paymentBankMatches,
  paymentChannelAccounts,
  paymentChannelConfigs,
  paymentJournalLines,
  paymentJournals,
  paymentLedgerAccounts,
  paymentSettlementBatches,
  paymentSettlementItems,
  paymentSettlementPayouts,
  paymentStatementEntries,
  paymentStatementPeriods,
  paymentStatements,
  type PaymentSettlementBatchRow,
} from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { currentUser } from '../../lib/context';
import { requireTenantScopeId, tenantCondition, exactTenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { formatDate, formatDateTime, parseDateRangeEnd, parseDateRangeStart } from '../../lib/datetime';
import { isPgUniqueViolation, rethrowPgUniqueViolation } from '../../lib/db-errors';
import { postSystemJournalWithin } from './payment-journal.service';
import logger from '../../lib/logger';
import type { PaymentSettlementBatch, PaymentSettlementItem, PaymentSettlementStatus } from '@zenith/shared/payment';
import { pickEntity } from '../../lib/entity-map';
import type { DbExecutor, DbTransaction } from '../../db/types';

// Only provider-derived and explicitly approved reconciliation movements are
// eligible for payout. Manual adjustments, reservations and transfer journals
// must never be swept into a settlement batch automatically.
const SETTLEMENT_ELIGIBLE_SOURCE_TYPES = [
  'payment.capture',
  'payment.preauth.capture',
  'payment.fee',
  'payment.fee_refund',
  'payment.refund',
  'payment.sharing',
  'payment.sharing_reversal',
  'recon.adjust',
  'recon.adjust.reversal',
] as const;

/** 待结算分录的公共过滤：商户可用账户、可结算来源类型、尚未被任何结算批次认领 */
function unsettledEligibleLineConditions(): SQL[] {
  return [
    isNull(paymentSettlementItems.id),
    inArray(paymentJournals.sourceType, SETTLEMENT_ELIGIBLE_SOURCE_TYPES),
    eq(paymentLedgerAccounts.code, 'merchant_available'),
  ];
}

export function mapSettlementBatch(row: PaymentSettlementBatchRow): PaymentSettlementBatch {
  return pickEntity(paymentSettlementBatchSchema, row);
}

export async function listSettlements(q: QueryOutputOf<typeof paymentSettlementContract.list>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    q.channel ? eq(paymentSettlementBatches.channel, q.channel) : undefined,
    q.status ? eq(paymentSettlementBatches.status, q.status) : undefined,
    tenantCondition(paymentSettlementBatches, currentUser()),
  );
  const direction = q.sortOrder === 'asc' ? asc : desc;
  const orderBy = [desc(paymentSettlementBatches.id)];
  if (q.sortBy) orderBy.unshift(sql`${direction(paymentSettlementBatches[q.sortBy])} nulls last`);
  return listRows({
    page,
    pageSize,
    table: paymentSettlementBatches,
    where,
    orderBy,
    map: mapSettlementBatch,
  });
}

async function ensureBatch(id: number): Promise<PaymentSettlementBatchRow> {
  const tc = tenantCondition(paymentSettlementBatches, currentUser());
  const [row] = await db
    .select()
    .from(paymentSettlementBatches)
    .where(and(eq(paymentSettlementBatches.id, id), tc))
    .limit(1);
  requireRow(row, '结算批次不存在');
  return row;
}

async function ensureWritableBatch(id: number, tenantId: number | null): Promise<PaymentSettlementBatchRow> {
  const [row] = await db
    .select()
    .from(paymentSettlementBatches)
    .where(and(eq(paymentSettlementBatches.id, id), exactTenantCondition(paymentSettlementBatches.tenantId, tenantId)))
    .limit(1);
  requireRow(row, '结算批次不存在');
  return row;
}

export async function getSettlement(id: number): Promise<PaymentSettlementBatch> {
  return mapSettlementBatch(await ensureBatch(id));
}

export async function listSettlementItems(id: number): Promise<PaymentSettlementItem[]> {
  await ensureBatch(id);
  const rows = await db
    .select()
    .from(paymentSettlementItems)
    .where(eq(paymentSettlementItems.batchId, id))
    .orderBy(paymentSettlementItems.id);
  return rows.map((row) => ({
    id: row.id,
    batchId: row.batchId,
    journalLineId: row.journalLineId,
    amount: row.amount.toString(),
    appId: row.appId,
    channelConfigId: row.channelConfigId,
    channelAccountId: row.channelAccountId,
    currency: row.currency,
    createdAt: formatDateTime(row.createdAt),
  }));
}

export interface GenerateSettlementInput {
  applicationId: number;
  channelConfigId: number;
  currency?: string;
  periodStart: string;
  periodEnd: string;
  remark?: string;
}

export interface SettlementAggregationLine {
  debitAmount: bigint;
  creditAmount: bigint;
  sourceType: string;
  sourceId: string;
}

export interface SettlementAggregation {
  grossAmount: number;
  feeAmount: number;
  refundAmount: number;
  sharingAmount: number;
  netAmount: number;
  orderCount: number;
}

const SETTLEMENT_MAX_AMOUNT = 2_147_483_647;

function settlementAmount(value: bigint): number {
  const numberValue = Number(value);
  if (
    !Number.isSafeInteger(numberValue) ||
    numberValue > SETTLEMENT_MAX_AMOUNT ||
    numberValue < -SETTLEMENT_MAX_AMOUNT - 1
  ) {
    throw new HTTPException(400, { message: '结算汇总超出当前批次金额上限' });
  }
  return numberValue;
}

export function summarizeSettlementLines(lines: readonly SettlementAggregationLine[]): SettlementAggregation {
  const signedAmounts = lines.map((line) => line.creditAmount - line.debitAmount);
  const netBigInt = signedAmounts.reduce((sum, amount) => sum + amount, 0n);
  if (netBigInt <= 0n) throw new HTTPException(400, { message: '该账期可结算净额不大于 0，请先处理资金差异' });

  const sumBy = (predicate: (line: SettlementAggregationLine) => bigint): number =>
    settlementAmount(lines.reduce((sum, line) => sum + predicate(line), 0n));

  return {
    grossAmount: sumBy((line) =>
      line.sourceType === 'payment.capture' || line.sourceType === 'payment.preauth.capture'
        ? line.creditAmount - line.debitAmount
        : 0n,
    ),
    // A fee refund credits merchant_available, so it must reduce the fee total.
    feeAmount: sumBy((line) =>
      line.sourceType === 'payment.fee' || line.sourceType === 'payment.fee_refund'
        ? line.debitAmount - line.creditAmount
        : 0n,
    ),
    refundAmount: sumBy((line) => (line.sourceType === 'payment.refund' ? line.debitAmount - line.creditAmount : 0n)),
    sharingAmount: sumBy((line) =>
      line.sourceType === 'payment.sharing' || line.sourceType === 'payment.sharing_reversal'
        ? line.debitAmount - line.creditAmount
        : 0n,
    ),
    netAmount: settlementAmount(netBigInt),
    orderCount: new Set(
      lines
        .filter((line) => line.sourceType === 'payment.capture' || line.sourceType === 'payment.preauth.capture')
        .map((line) => line.sourceId),
    ).size,
  };
}

/** 生成结算批次：逐条认领 merchant_available 分录的带符号净额贡献；同一账期允许增量批次，分录行不可重复认领。 */
export async function generateSettlement(
  input: GenerateSettlementInput,
  tenantIdOverride?: number | null,
): Promise<PaymentSettlementBatch> {
  const tenantId = tenantIdOverride === undefined ? requireTenantScopeId(currentUser()) : tenantIdOverride;
  const configTenant = exactTenantCondition(paymentChannelConfigs.tenantId, tenantId);
  const [maybeScope] = await db
    .select({
      appId: paymentApps.id,
      wechatConfigId: paymentApps.wechatConfigId,
      alipayConfigId: paymentApps.alipayConfigId,
      unionpayConfigId: paymentApps.unionpayConfigId,
      channel: paymentChannelConfigs.channel,
      channelAccountId: paymentChannelConfigs.channelAccountId,
      credentialVersion: paymentChannelConfigs.credentialVersion,
    })
    .from(paymentApps)
    .innerJoin(paymentChannelConfigs, eq(paymentChannelConfigs.id, input.channelConfigId))
    .where(
      and(
        eq(paymentApps.id, input.applicationId),
        eq(paymentApps.status, 'enabled'),
        eq(paymentChannelConfigs.status, 'enabled'),
        configTenant,
        exactTenantCondition(paymentApps.tenantId, tenantId),
      ),
    )
    .limit(1);
  const scope = requireRow(maybeScope, '支付应用或商户配置不存在、未启用或不属于当前租户', 400);
  const boundConfigId =
    scope.channel === 'wechat'
      ? scope.wechatConfigId
      : scope.channel === 'alipay'
        ? scope.alipayConfigId
        : scope.unionpayConfigId;
  if (boundConfigId !== input.channelConfigId) {
    const [bound] = boundConfigId
      ? await db
          .select({ channelAccountId: paymentChannelConfigs.channelAccountId })
          .from(paymentChannelConfigs)
          .where(and(eq(paymentChannelConfigs.id, boundConfigId), configTenant))
          .limit(1)
      : [];
    if (bound?.channelAccountId !== scope.channelAccountId)
      throw new HTTPException(400, { message: '渠道账户未绑定到所选支付应用' });
  }

  const start = parseDateRangeStart(input.periodStart);
  const end = parseDateRangeEnd(input.periodEnd);
  if (!start || !end) throw new HTTPException(400, { message: '账期格式不正确（YYYY-MM-DD）' });
  if (start > end) throw new HTTPException(400, { message: '账期开始不能晚于结束' });
  const currency = input.currency ?? 'CNY';
  const tenantScope = exactTenantCondition(paymentJournals.tenantId, tenantId);
  /** 本批次作用域内「未结算的可用资金分录」条件（不含账期），账期条件由两处查询各自追加 */
  const scopeConditions = [
    ...unsettledEligibleLineConditions(),
    eq(paymentJournals.appId, input.applicationId),
    eq(paymentJournals.channelAccountId, scope.channelAccountId),
    eq(paymentJournals.currency, currency),
    tenantScope,
  ];
  const [earliest] = await db
    .select({ postedAt: sql<Date>`min(${paymentJournals.postedAt})` })
    .from(paymentJournalLines)
    .innerJoin(paymentJournals, eq(paymentJournals.id, paymentJournalLines.journalId))
    .innerJoin(paymentLedgerAccounts, eq(paymentLedgerAccounts.id, paymentJournalLines.accountId))
    .leftJoin(paymentSettlementItems, eq(paymentSettlementItems.journalLineId, paymentJournalLines.id))
    .where(and(...scopeConditions, lte(paymentJournals.postedAt, end)));
  if (earliest?.postedAt && start && earliest.postedAt < start) {
    throw new HTTPException(400, {
      message: `账期不能跳过更早的未结算资金，请从 ${formatDate(earliest.postedAt)} 开始`,
    });
  }
  const lines = await db
    .select({
      lineId: paymentJournalLines.id,
      debitAmount: paymentJournalLines.debitAmount,
      creditAmount: paymentJournalLines.creditAmount,
      sourceType: paymentJournals.sourceType,
      sourceId: paymentJournals.sourceId,
    })
    .from(paymentJournalLines)
    .innerJoin(paymentJournals, eq(paymentJournals.id, paymentJournalLines.journalId))
    .innerJoin(paymentLedgerAccounts, eq(paymentLedgerAccounts.id, paymentJournalLines.accountId))
    .leftJoin(paymentSettlementItems, eq(paymentSettlementItems.journalLineId, paymentJournalLines.id))
    .where(and(...scopeConditions, between(paymentJournals.postedAt, start, end)));
  if (lines.length === 0) throw new HTTPException(400, { message: '该账期没有未结算的可用资金分录' });
  const signedAmounts = lines.map((line) => line.creditAmount - line.debitAmount);
  const { grossAmount, feeAmount, refundAmount, sharingAmount, netAmount, orderCount } =
    summarizeSettlementLines(lines);
  const allocationKey = `request:${randomUUID()}`;
  try {
    const row = await db.transaction(async (tx) => {
      const batchNo = await allocateBusinessNumber(tx, { scene: 'payment.settlement', tenantId, allocationKey });
      const [batch] = await tx
        .insert(paymentSettlementBatches)
        .values({
          batchNo,
          credentialVersion: scope.credentialVersion,
          channel: scope.channel,
          appId: input.applicationId,
          channelConfigId: input.channelConfigId,
          channelAccountId: scope.channelAccountId,
          currency,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          status: 'pending',
          orderCount,
          grossAmount,
          feeAmount,
          refundAmount,
          sharingAmount,
          netAmount,
          remark: input.remark ?? null,
          tenantId,
        })
        .returning();
      await attachBusinessNumber(tx, {
        scene: 'payment.settlement',
        tenantId,
        number: batchNo,
        businessKey: String(batch.id),
      });
      await tx.insert(paymentSettlementItems).values(
        lines.map((line, index) => ({
          batchId: batch.id,
          journalLineId: line.lineId,
          amount: signedAmounts[index],
          appId: input.applicationId,
          channelConfigId: input.channelConfigId,
          channelAccountId: scope.channelAccountId,
          currency,
          tenantId,
        })),
      );
      return batch;
    });
    return mapSettlementBatch(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '结算批次与其他账期包含重复资金分录，请刷新后重试');
  }
}

/** T+1 定时结算：认领截至昨日的全部未结算分录，负净额自动结转到后续账期。 */
export async function generateDailySettlements(): Promise<{ generated: number; skipped: number }> {
  const billDate = formatDate(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const end = parseDateRangeEnd(billDate);
  if (!end) return { generated: 0, skipped: 0 };

  const scopes = await db
    .select({
      applicationId: paymentJournals.appId,
      channelConfigId: sql<number>`min(${paymentChannelConfigs.id})`,
      channelAccountId: paymentJournals.channelAccountId,
      currency: paymentJournals.currency,
      tenantId: paymentJournals.tenantId,
      firstPostedAt: sql<Date>`min(${paymentJournals.postedAt})`,
    })
    .from(paymentJournalLines)
    .innerJoin(paymentJournals, eq(paymentJournals.id, paymentJournalLines.journalId))
    .innerJoin(paymentLedgerAccounts, eq(paymentLedgerAccounts.id, paymentJournalLines.accountId))
    .innerJoin(
      paymentChannelConfigs,
      and(
        eq(paymentChannelConfigs.channelAccountId, paymentJournals.channelAccountId),
        eq(paymentChannelConfigs.status, 'enabled'),
      ),
    )
    .leftJoin(paymentSettlementItems, eq(paymentSettlementItems.journalLineId, paymentJournalLines.id))
    .where(and(...unsettledEligibleLineConditions(), lte(paymentJournals.postedAt, end)))
    .groupBy(
      paymentJournals.appId,
      paymentJournals.channelAccountId,
      paymentJournals.currency,
      paymentJournals.tenantId,
    );

  let generated = 0;
  let skipped = 0;
  for (const { applicationId, channelConfigId, currency, tenantId, firstPostedAt } of scopes) {
    try {
      await generateSettlement(
        {
          applicationId,
          channelConfigId,
          currency,
          periodStart: formatDate(firstPostedAt),
          periodEnd: billDate,
          remark: 'T+1 自动结算',
        },
        tenantId ?? null,
      );
      generated++;
    } catch (err) {
      if (err instanceof HTTPException && err.status === 400) {
        skipped++; // 当前账期没有可认领分录或配置不满足生成条件
        continue;
      }
      if (isPgUniqueViolation(err)) {
        skipped++;
        continue;
      }
      logger.error('[payment-settlement] auto generate failed', {
        applicationId,
        channelConfigId,
        tenantId,
        billDate,
        err,
      });
    }
  }
  return { generated, skipped };
}

const ALLOWED_TRANSITIONS: Record<PaymentSettlementStatus, PaymentSettlementStatus[]> = {
  pending: ['settling'],
  settling: ['failed'],
  paid_out: [],
  partially_received: [],
  settled: [],
  failed: [],
};

/** 状态机流转与双分录同事务提交，避免结算状态和资金凭证分离。 */
export async function transitionSettlement(
  id: number,
  input: { status: 'settling' | 'failed'; failureReason?: string },
): Promise<PaymentSettlementBatch> {
  const user = currentUser();
  const tenantId = requireTenantScopeId(user);
  const batch = await ensureWritableBatch(id, tenantId);
  const target = input.status;
  if (!ALLOWED_TRANSITIONS[batch.status].includes(target)) {
    throw new HTTPException(400, { message: `不允许从「${batch.status}」流转到「${target}」` });
  }
  if (target === 'failed' && !input.failureReason?.trim()) {
    throw new HTTPException(400, { message: '标记结算失败时必须填写失败原因' });
  }
  const operatorId = user.userId;
  const row = await db.transaction(async (tx) => {
    const [maybeUpdated] = await tx
      .update(paymentSettlementBatches)
      .set({
        status: target,
        failureReason: target === 'failed' ? input.failureReason!.trim() : null,
        version: sql`${paymentSettlementBatches.version} + 1`,
      })
      .where(
        and(
          eq(paymentSettlementBatches.id, id),
          exactTenantCondition(paymentSettlementBatches.tenantId, tenantId),
          eq(paymentSettlementBatches.status, batch.status),
          eq(paymentSettlementBatches.version, batch.version),
        ),
      )
      .returning();
    const updated = requireRow(maybeUpdated, '结算批次状态已变化，请刷新后重试', 409);

    const baseJournal = {
      tenantId: updated.tenantId ?? null,
      operatorId,
      sourceId: updated.batchNo,
      appId: updated.appId,
      channelConfigId: updated.channelConfigId,
      currency: updated.currency,
    };
    if (batch.status === 'pending' && target === 'settling') {
      await postSystemJournalWithin(tx, {
        ...baseJournal,
        sourceType: 'settlement.initiated',
        description: `结算批次 ${updated.batchNo} 开始出款`,
        lines: [
          { accountCode: 'merchant_available', debitAmount: String(updated.netAmount), memo: '结算锁定商户可用余额' },
          { accountCode: 'payout_payable', creditAmount: String(updated.netAmount), memo: '形成结算出款应付' },
        ],
      });
    } else if (batch.status === 'settling' && target === 'failed') {
      await postSystemJournalWithin(tx, {
        ...baseJournal,
        sourceType: 'settlement.failed',
        description: `结算批次 ${updated.batchNo} 出款失败：${input.failureReason!.trim()}`,
        lines: [
          { accountCode: 'payout_payable', debitAmount: String(updated.netAmount), memo: '释放结算出款应付' },
          { accountCode: 'merchant_available', creditAmount: String(updated.netAmount), memo: '恢复商户可用余额' },
        ],
      });
      // 失败批次保留批次审计记录，但释放逐笔认领，使后续结算可重新生成。
      await tx.delete(paymentSettlementItems).where(eq(paymentSettlementItems.batchId, updated.id));
    }
    return updated;
  });
  return mapSettlementBatch(row);
}

function payoutEvidence(executor: DbExecutor, batch: PaymentSettlementBatchRow, entryId?: number) {
  return executor
    .select({
      entryId: paymentStatementEntries.id,
      statementId: paymentStatements.id,
      periodId: paymentStatementPeriods.id,
      billDate: paymentStatementPeriods.billDate,
      occurredAt: paymentStatementEntries.occurredAt,
      amount: paymentStatementEntries.amount,
      reference: paymentStatementEntries.reference,
      attached: sql<boolean>`${paymentSettlementPayouts.batchId} is not null`,
    })
    .from(paymentStatementEntries)
    .innerJoin(paymentStatements, eq(paymentStatements.id, paymentStatementEntries.statementId))
    .innerJoin(paymentStatementPeriods, eq(paymentStatementPeriods.currentStatementId, paymentStatements.id))
    .innerJoin(paymentChannelAccounts, eq(paymentChannelAccounts.id, paymentStatementPeriods.accountId))
    .leftJoin(paymentSettlementPayouts, eq(paymentSettlementPayouts.entryId, paymentStatementEntries.id))
    .where(
      buildWhere(
        eq(paymentStatementPeriods.accountId, batch.channelAccountId),
        exactTenantCondition(paymentStatementPeriods.tenantId, batch.tenantId),
        exactTenantCondition(paymentStatements.tenantId, batch.tenantId),
        exactTenantCondition(paymentStatementEntries.tenantId, batch.tenantId),
        eq(paymentStatementPeriods.currency, batch.currency),
        eq(paymentStatementEntries.currency, batch.currency),
        inArray(paymentStatementPeriods.type, ['trade', 'fund']),
        gte(paymentStatementPeriods.billDate, batch.periodEnd),
        eq(paymentStatements.status, 'validated'),
        or(eq(paymentChannelAccounts.environment, 'sandbox'), eq(paymentStatements.source, 'provider_download')),
        eq(paymentStatementEntries.type, 'settlement'),
        eq(paymentStatementEntries.status, 'success'),
        eq(paymentStatementEntries.direction, 'out'),
        eq(paymentStatementEntries.amount, BigInt(batch.netAmount)),
        isNotNull(paymentStatementEntries.reference),
        or(isNull(paymentStatementEntries.applicationId), eq(paymentStatementEntries.applicationId, batch.appId)),
        or(isNull(paymentSettlementPayouts.batchId), eq(paymentSettlementPayouts.batchId, batch.id)),
        entryId === undefined ? undefined : eq(paymentStatementEntries.id, entryId),
      ),
    );
}

export async function listPayoutEvidence(id: number) {
  const batch = await ensureBatch(id);
  const rows = await payoutEvidence(db, batch).orderBy(desc(paymentStatementEntries.occurredAt)).limit(100);
  return rows.map(({ periodId: _periodId, ...row }) => ({
    ...row,
    reference: row.reference ?? '',
    amount: row.amount.toString(),
    occurredAt: formatDateTime(row.occurredAt),
  }));
}

export async function confirmSettlementPayout(id: number, entryId: number): Promise<PaymentSettlementBatch> {
  const user = currentUser();
  const tenantId = requireTenantScopeId(user);
  const initial = await ensureWritableBatch(id, tenantId);
  const row = await db.transaction(async (tx) => {
    const [candidate] = await payoutEvidence(tx, initial, entryId).limit(1);
    if (!candidate?.reference?.trim())
      throw new HTTPException(409, { message: '请选择金额、渠道账户和币种一致的有效出款证据' });
    // 锁定顺序与账单发布、银行分配保持一致。
    await tx
      .select({ id: paymentStatementPeriods.id })
      .from(paymentStatementPeriods)
      .where(
        and(
          eq(paymentStatementPeriods.id, candidate.periodId),
          exactTenantCondition(paymentStatementPeriods.tenantId, tenantId),
        ),
      )
      .for('update');
    await tx
      .select({ id: paymentStatementEntries.id })
      .from(paymentStatementEntries)
      .where(
        and(eq(paymentStatementEntries.id, entryId), exactTenantCondition(paymentStatementEntries.tenantId, tenantId)),
      )
      .for('update');
    const [batch] = await tx
      .select()
      .from(paymentSettlementBatches)
      .where(
        and(eq(paymentSettlementBatches.id, id), exactTenantCondition(paymentSettlementBatches.tenantId, tenantId)),
      )
      .for('update')
      .limit(1);
    requireRow(batch, '结算批次不存在');
    const [evidence] = await payoutEvidence(tx, batch, entryId).limit(1);
    if (!evidence?.reference?.trim()) throw new HTTPException(409, { message: '出款证据已变更，请刷新后重试' });
    if (evidence.attached) return batch;
    if (batch.status !== 'settling') throw new HTTPException(409, { message: '批次当前不可确认出款' });
    await tx.insert(paymentSettlementPayouts).values({ batchId: id, entryId, tenantId, operatorId: user.userId });
    const [paidOut] = await tx
      .update(paymentSettlementBatches)
      .set({
        status: 'paid_out',
        payoutReference: evidence.reference,
        paidOutAt: evidence.occurredAt,
        version: sql`${paymentSettlementBatches.version} + 1`,
      })
      .where(
        and(eq(paymentSettlementBatches.id, id), exactTenantCondition(paymentSettlementBatches.tenantId, tenantId)),
      )
      .returning();
    const amount = String(batch.netAmount);
    await postSystemJournalWithin(tx, {
      tenantId,
      appId: batch.appId,
      channelConfigId: batch.channelConfigId,
      currency: batch.currency,
      operatorId: user.userId,
      sourceId: batch.batchNo,
      sourceType: 'settlement.paid',
      description: `结算批次 ${batch.batchNo} 渠道出款（${evidence.reference}）`,
      lines: [
        { accountCode: 'provider_clearing', creditAmount: amount },
        { accountCode: 'bank_in_transit', debitAmount: amount },
      ],
    });
    return refreshSettlementReceiptWithin(tx, paidOut, entryId, user.userId);
  });
  return mapSettlementBatch(row);
}

/** 银行匹配与状态、到账凭证在同一事务提交。 */
async function refreshSettlementReceiptWithin(
  tx: DbTransaction,
  batch: PaymentSettlementBatchRow,
  entryId: number,
  operatorId: number,
): Promise<PaymentSettlementBatchRow> {
  const matches = await tx
    .select({
      matchId: paymentBankMatches.id,
      amount: paymentBankMatches.amount,
      occurredAt: paymentStatementEntries.occurredAt,
    })
    .from(paymentBankMatches)
    .innerJoin(paymentStatementEntries, eq(paymentStatementEntries.id, paymentBankMatches.bankEntryId))
    .where(
      and(
        eq(paymentBankMatches.settlementEntryId, entryId),
        eq(paymentBankMatches.accountId, batch.channelAccountId),
        exactTenantCondition(paymentBankMatches.tenantId, batch.tenantId),
      ),
    );
  const receivedAmount = matches.reduce((sum, match) => sum + Number(match.amount), 0);
  if (receivedAmount === batch.receivedAmount) return batch;
  const complete = receivedAmount === batch.netAmount;
  const receivedAt = matches.reduce<Date | null>(
    (latest, match) => (!latest || latest < match.occurredAt ? match.occurredAt : latest),
    null,
  );
  const amount = String(receivedAmount - batch.receivedAmount);
  await postSystemJournalWithin(tx, {
    tenantId: batch.tenantId,
    appId: batch.appId,
    channelConfigId: batch.channelConfigId,
    currency: batch.currency,
    operatorId,
    sourceId: `${batch.batchNo}:${receivedAmount}`,
    sourceType: 'settlement.received',
    description: `结算批次 ${batch.batchNo} 银行到账核验，累计到账 ${receivedAmount} 分`,
    lines: [
      { accountCode: 'payout_payable', debitAmount: amount },
      { accountCode: 'bank_in_transit', creditAmount: amount },
    ],
  });
  const [updated] = await tx
    .update(paymentSettlementBatches)
    .set({
      receivedAmount,
      status: complete ? 'settled' : 'partially_received',
      settledAt: complete ? receivedAt : null,
      version: sql`${paymentSettlementBatches.version} + 1`,
    })
    .where(
      and(
        eq(paymentSettlementBatches.id, batch.id),
        exactTenantCondition(paymentSettlementBatches.tenantId, batch.tenantId),
      ),
    )
    .returning();
  return updated;
}

export async function applySettlementBankMatchesWithin(
  tx: DbTransaction,
  entryIds: number[],
  tenantId: number | null,
  operatorId: number,
) {
  if (!entryIds.length) return;
  const rows = await tx
    .select({ batch: paymentSettlementBatches, entryId: paymentSettlementPayouts.entryId })
    .from(paymentSettlementPayouts)
    .innerJoin(paymentSettlementBatches, eq(paymentSettlementBatches.id, paymentSettlementPayouts.batchId))
    .where(
      and(
        inArray(paymentSettlementPayouts.entryId, entryIds),
        exactTenantCondition(paymentSettlementPayouts.tenantId, tenantId),
        exactTenantCondition(paymentSettlementBatches.tenantId, tenantId),
      ),
    )
    .orderBy(paymentSettlementBatches.id)
    .for('update', { of: paymentSettlementBatches });
  for (const row of rows) await refreshSettlementReceiptWithin(tx, row.batch, row.entryId, operatorId);
}

export async function deleteSettlement(id: number): Promise<void> {
  const tenantId = requireTenantScopeId(currentUser());
  const batch = await ensureWritableBatch(id, tenantId);
  if (batch.status !== 'pending')
    throw new HTTPException(400, { message: '只有未开始的结算批次可以删除；处理中及终态批次必须保留审计记录' });
  await db.transaction(async (tx) => {
    await tx.delete(paymentSettlementItems).where(eq(paymentSettlementItems.batchId, id));
    const [maybeDeleted] = await tx
      .delete(paymentSettlementBatches)
      .where(
        and(
          eq(paymentSettlementBatches.id, id),
          exactTenantCondition(paymentSettlementBatches.tenantId, tenantId),
          eq(paymentSettlementBatches.status, 'pending'),
          eq(paymentSettlementBatches.version, batch.version),
        ),
      )
      .returning({ id: paymentSettlementBatches.id });
    requireRow(maybeDeleted, '结算批次状态已变化，请刷新后重试', 409);
  });
}
