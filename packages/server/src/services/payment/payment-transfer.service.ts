import { paymentTransferContract, paymentTransferSchema } from '@zenith/shared/payment';
import type { QueryOutputOf } from '@zenith/shared/core';
/**
 * 转账/代付 Service。
 * 对接渠道适配器 transfer/queryTransfer（微信商家转账到零钱、支付宝单笔转账；sandbox 渠道为模拟实现）。
 * 状态机：pending → processing → success / failed / unknown；
 * 资金安全：outTransferNo 为渠道幂等键（(channel, out_transfer_no) 唯一），
 * 高额转账先进入四眼审批，审批前严禁调用渠道；未知结果只允许查单收敛，杜绝双付；
 * 转账成功写入不可变会计凭证，并捕获资金预占。
 */
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomUUID } from 'node:crypto';
import { allocateBusinessNumber, attachBusinessNumber } from '../platform/numbering-runtime';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import { buildListResult } from '../../lib/list-query';
import {
  paymentChannelConfigs,
  paymentFundReservations,
  paymentTransfers,
  type PaymentChannelConfigRow,
  type PaymentTransferRow,
} from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { currentUser } from '../../lib/context';
import { requireTenantScopeId, tenantCondition, exactTenantCondition, tenantScope } from '../../lib/tenant';
import { buildWhere, dateRangeConditions, keywordCondition } from '../../lib/where-helpers';
import { pageOffset } from '../../lib/pagination';
import { buildAdapterContext } from './payment.service';
import { computeAccountAvailable, ensureSystemLedgerAccount, postSystemJournal } from './payment-journal.service';
import { getAdapter } from '../../lib/payment/registry';
import logger from '../../lib/logger';
import { isIndeterminateProviderError } from '../../lib/payment/provider-http';
import type { ApprovePaymentTransferInput, CreatePaymentTransferInput, PaymentTransfer } from '@zenith/shared/payment';
import { assertPaymentEngineConfig, resolvePaymentChannelConfig } from './payment-channel-config-resolver';
import { resolveApplicationChannelConfig } from './payment-apps.service';
import { assertEffectivePaymentOperation } from './payment-capability-evaluator';
import { getSettings } from '../../lib/settings';
import { pickEntity } from '../../lib/entity-map';

async function transferApprovalThreshold(tenantId: number | null): Promise<number> {
  return Math.max(0, Math.trunc((await getSettings('payment', { tenantId })).transferApprovalThreshold));
}

/** 能力清单里的金额/实名限制必须在下单前执行，不能只靠适配器抛错。 */
function assertTransferLimits(
  capability:
    | { limits?: { maxAmount?: number | null; receiverNameRequiredAtOrAbove?: number | null } | null }
    | null
    | undefined,
  amount: number,
  receiverName?: string | null,
): void {
  const maxAmount = capability?.limits?.maxAmount;
  if (maxAmount != null && amount > maxAmount) {
    throw new HTTPException(400, { message: `转账金额超过渠道单笔上限（最大 ${maxAmount} 分）` });
  }
  const nameThreshold = capability?.limits?.receiverNameRequiredAtOrAbove;
  if (nameThreshold != null && amount >= nameThreshold && !receiverName?.trim()) {
    throw new HTTPException(400, { message: `该金额转账必须填写收款人实名（阈值 ${nameThreshold} 分）` });
  }
}

export function mapTransfer(row: PaymentTransferRow & { operatorName?: string | null }): PaymentTransfer {
  return pickEntity(paymentTransferSchema, row);
}

async function ensureTransfer(id: number): Promise<PaymentTransferRow> {
  const tc = tenantCondition(paymentTransfers, currentUser());
  const [row] = await db
    .select()
    .from(paymentTransfers)
    .where(and(eq(paymentTransfers.id, id), tc))
    .limit(1);
  requireRow(row, '转账单不存在');
  return row;
}

export async function getTransfer(id: number): Promise<PaymentTransfer> {
  return mapTransfer(await ensureTransfer(id));
}

async function recordTransferJournal(row: PaymentTransferRow, config: PaymentChannelConfigRow): Promise<void> {
  const amount = row.amount.toString();
  await postSystemJournal({
    tenantId: row.tenantId ?? null,
    operatorId: row.operatorId ?? null,
    sourceType: 'payment.transfer',
    sourceId: row.transferNo,
    description: `转账出款 ${row.transferNo}`,
    appId: row.appId,
    channelConfigId: config.id,
    currency: row.currency,
    lines: [
      { accountCode: 'merchant_available', debitAmount: amount, memo: '扣减商户可用余额' },
      { accountCode: 'provider_clearing', creditAmount: amount, memo: '渠道出款清算' },
    ],
  });
}

async function reserveTransferFunds(input: {
  tenantId: number | null;
  appId: number;
  channelConfigId: number;
  currency: string;
  allocationKey: string;
  requestHash: string;
  amount: number;
  reason: string;
  transferValues: Omit<typeof paymentTransfers.$inferInsert, 'fundReservationId' | 'transferNo' | 'outTransferNo'>;
}): Promise<PaymentTransferRow> {
  const account = await ensureSystemLedgerAccount(
    {
      tenantId: input.tenantId,
      appId: input.appId,
      channelConfigId: input.channelConfigId,
      currency: input.currency,
    },
    'merchant_available',
  );
  return db.transaction(async (tx) => {
    const transferNo = await allocateBusinessNumber(tx, {
      scene: 'payment.transfer',
      tenantId: input.tenantId,
      allocationKey: input.allocationKey,
      context: { requestHash: input.requestHash },
    });
    const [existing] = await tx
      .select()
      .from(paymentTransfers)
      .where(
        and(
          eq(paymentTransfers.transferNo, transferNo),
          exactTenantCondition(paymentTransfers.tenantId, input.tenantId),
        ),
      )
      .limit(1);
    if (existing) {
      const expected = input.transferValues;
      if (
        existing.amount !== expected.amount ||
        existing.receiverAccount !== expected.receiverAccount ||
        (existing.receiverName ?? null) !== (expected.receiverName ?? null) ||
        existing.channel !== expected.channel ||
        existing.appId !== expected.appId
      ) {
        throw new HTTPException(409, { message: '同一 Idempotency-Key 不可用于不同转账请求' });
      }
      return existing;
    }
    await tx.execute(sql`SELECT id FROM payment_ledger_accounts WHERE id = ${account.id} FOR UPDATE`);
    const available = await computeAccountAvailable(tx, account.id);
    if (available < BigInt(input.amount)) {
      throw new HTTPException(400, { message: `可用余额不足（可用 ${available.toString()} 分）` });
    }
    const [reservation] = await tx
      .insert(paymentFundReservations)
      .values({
        reservationNo: `RSV${randomUUID().replaceAll('-', '')}`,
        accountId: account.id,
        channelAccountId: account.channelAccountId,
        sourceType: 'payment.transfer',
        sourceId: transferNo,
        amount: BigInt(input.amount),
        status: 'active',
        reason: input.reason,
        appId: input.appId,
        channelConfigId: input.channelConfigId,
        currency: input.currency,
        tenantId: input.tenantId,
      })
      .returning();
    const [transfer] = await tx
      .insert(paymentTransfers)
      .values({
        ...input.transferValues,
        transferNo,
        outTransferNo: transferNo,
        fundReservationId: reservation.id,
      })
      .returning();
    await attachBusinessNumber(tx, {
      scene: 'payment.transfer',
      tenantId: input.tenantId,
      number: transferNo,
      businessKey: String(transfer.id),
    });
    return transfer;
  });
}

async function finalizeTransferReservation(
  row: PaymentTransferRow,
  target: 'captured' | 'released',
  reason: string,
): Promise<void> {
  const [maybeReservation] = await db
    .select({ status: paymentFundReservations.status, version: paymentFundReservations.version })
    .from(paymentFundReservations)
    .where(eq(paymentFundReservations.id, row.fundReservationId))
    .limit(1);
  const reservation = requireRow(maybeReservation, '转账资金预占不存在', 409);
  if (reservation.status === target) return;
  if (reservation.status !== 'active')
    throw new HTTPException(409, { message: `转账资金预占已处于 ${reservation.status}` });
  const [maybeUpdated] = await db
    .update(paymentFundReservations)
    .set({
      status: target,
      finalizedAt: new Date(),
      finalizationReason: reason,
      version: sql`${paymentFundReservations.version} + 1`,
    })
    .where(
      and(
        eq(paymentFundReservations.id, row.fundReservationId),
        eq(paymentFundReservations.status, 'active'),
        eq(paymentFundReservations.version, reservation.version),
      ),
    )
    .returning({ id: paymentFundReservations.id });
  requireRow(maybeUpdated, '转账资金预占状态已变化', 409);
}

/**
 * 乐观并发更新转账单：以读取时的 `version` 做 CAS（命中则 version 自增），`guards` 追加各场景的状态前置条件；
 * 未命中返回 `undefined`，由调用方决定回退读取或抛 409。
 */
async function casUpdateTransfer(
  executor: DbExecutor,
  expected: Pick<PaymentTransferRow, 'id' | 'version'>,
  patch: PgUpdateSetSource<typeof paymentTransfers>,
  ...guards: SQL[]
): Promise<PaymentTransferRow | undefined> {
  const [updated] = await executor
    .update(paymentTransfers)
    .set({ ...patch, version: sql`${paymentTransfers.version} + 1` })
    .where(and(eq(paymentTransfers.id, expected.id), eq(paymentTransfers.version, expected.version), ...guards))
    .returning();
  return updated;
}

/** 调渠道执行转账并落状态；请求前先 claim 为 processing，未知结果只允许查单收敛。 */
async function executeTransferAtChannel(
  row: PaymentTransferRow,
  config: PaymentChannelConfigRow,
): Promise<PaymentTransferRow> {
  if (row.status !== 'pending') {
    throw new HTTPException(409, { message: '该转账单当前状态不可执行渠道转账' });
  }
  if (row.approvalStatus === 'pending') {
    throw new HTTPException(409, { message: '该转账单尚未完成审批' });
  }
  if (row.approvalStatus === 'rejected') {
    throw new HTTPException(409, { message: '已驳回的转账单不可执行' });
  }
  const adapter = getAdapter(row.channel);
  if (!adapter.transfer) throw new HTTPException(400, { message: `渠道 ${row.channel} 暂不支持转账` });
  const claimed = await casUpdateTransfer(
    db,
    row,
    {
      status: 'processing',
      attempts: row.attempts + 1,
      failReason: null,
      finishedAt: null,
    },
    eq(paymentTransfers.status, row.status),
    eq(paymentTransfers.attempts, row.attempts),
  );
  if (!claimed) {
    return (await db.select().from(paymentTransfers).where(eq(paymentTransfers.id, row.id)).limit(1))[0] ?? row;
  }

  let res: Awaited<ReturnType<NonNullable<typeof adapter.transfer>>>;
  try {
    res = await adapter.transfer(buildAdapterContext(config), {
      outTransferNo: row.outTransferNo,
      receiverAccount: row.receiverAccount,
      receiverName: row.receiverName ?? undefined,
      amount: row.amount,
      remark: row.remark ?? undefined,
    });
  } catch (err) {
    const failReason = (err instanceof Error ? err.message : '渠道转账请求失败').slice(0, 500);
    logger.error('[payment-transfer] channel transfer failed', { transferNo: row.transferNo, err: failReason });
    const resultUnknown = isIndeterminateProviderError(err);
    if (!resultUnknown) await finalizeTransferReservation(claimed, 'released', `渠道明确失败：${failReason}`);
    const updated = await casUpdateTransfer(
      db,
      claimed,
      {
        status: resultUnknown ? 'unknown' : 'failed',
        failReason: resultUnknown ? `渠道结果待确认：${failReason}` : failReason,
        finishedAt: resultUnknown ? null : new Date(),
      },
      eq(paymentTransfers.status, 'processing'),
      eq(paymentTransfers.attempts, claimed.attempts),
    );
    return updated ?? claimed;
  }

  if (res.status === 'success') {
    try {
      await recordTransferJournal(claimed, config);
    } catch (accountingError) {
      logger.error('[payment-transfer] journal posting failed', { transferNo: row.transferNo, err: accountingError });
      const pending = await casUpdateTransfer(
        db,
        claimed,
        {
          channelTransferNo: res.channelTransferNo ?? claimed.channelTransferNo,
          status: 'unknown',
          failReason: '渠道已成功，等待账务凭证落地',
        },
        eq(paymentTransfers.status, 'processing'),
      );
      return pending ?? claimed;
    }
    await finalizeTransferReservation(claimed, 'captured', `转账成功 ${res.channelTransferNo ?? claimed.transferNo}`);
  } else if (res.status === 'failed') {
    await finalizeTransferReservation(claimed, 'released', '渠道明确返回转账失败');
  }
  const updated = await casUpdateTransfer(
    db,
    claimed,
    {
      status: res.status,
      channelTransferNo: res.channelTransferNo ?? claimed.channelTransferNo,
      failReason: null,
      finishedAt: res.status === 'success' || res.status === 'failed' ? new Date() : null,
    },
    eq(paymentTransfers.status, 'processing'),
    eq(paymentTransfers.attempts, claimed.attempts),
  );
  return updated ?? claimed;
}

/**
 * 转账落库阶段（纯数据库）：校验能力/限额/审批阈值，分配转账单号并资金预占。
 * 不调用渠道；HTTP durable Command 的 accept 与内部同步转账共用此阶段。
 */
export async function prepareTransfer(
  input: CreatePaymentTransferInput & {
    idempotencyKey?: string;
    allocationKey?: string;
    operatorId?: number;
  },
): Promise<{ row: PaymentTransferRow; needApproval: boolean }> {
  const user = currentUser();
  const tenantId = requireTenantScopeId(user);
  const applicationRoute = await resolveApplicationChannelConfig(input.applicationId, input.channel, tenantId);
  const config = await resolvePaymentChannelConfig({
    channel: input.channel,
    channelConfigId: applicationRoute.channelConfigId,
    tenantId: applicationRoute.tenantId,
  });
  const capability = await assertEffectivePaymentOperation({
    configRow: config,
    operation: 'transfer.create',
    currency: input.currency,
  });
  assertTransferLimits(capability, input.amount, input.receiverName);
  const allocationToken = (input.allocationKey ?? input.idempotencyKey ?? randomUUID()).trim() || randomUUID();
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({
        appId: applicationRoute.appId,
        channel: input.channel,
        currency: input.currency,
        receiverAccount: input.receiverAccount,
        receiverName: input.receiverName?.trim() || null,
        amount: input.amount,
        remark: input.remark?.trim() || null,
        bizType: input.bizType ?? null,
        bizId: input.bizId ?? null,
      }),
    )
    .digest('hex');
  const approvalThreshold = await transferApprovalThreshold(tenantId);
  const needApproval = approvalThreshold > 0 && input.amount >= approvalThreshold;
  const created = await reserveTransferFunds({
    tenantId,
    appId: applicationRoute.appId,
    channelConfigId: config.id,
    currency: input.currency,
    allocationKey: `app:${applicationRoute.appId}:request:${allocationToken}`,
    requestHash,
    amount: input.amount,
    reason: input.remark?.trim() || '转账资金预占',
    transferValues: {
      channel: input.channel,
      appId: applicationRoute.appId,
      channelConfigId: config.id,
      channelAccountId: config.channelAccountId,
      credentialVersion: config.credentialVersion,
      currency: input.currency,
      receiverAccount: input.receiverAccount,
      receiverName: input.receiverName ?? null,
      amount: input.amount,
      remark: input.remark ?? null,
      status: 'pending',
      approvalStatus: needApproval ? 'pending' : 'none',
      appliedById: input.operatorId ?? user.userId,
      bizType: input.bizType ?? null,
      bizId: input.bizId ?? null,
      operatorId: input.operatorId ?? user.userId,
      tenantId,
    },
  });
  return { row: created, needApproval };
}
/** 渠道转账阶段：按已落库转账单重新解析配置并执行渠道转账，供 durable effect 幂等重试。 */
export async function executeTransferById(id: number): Promise<PaymentTransfer> {
  const idFilter = and(eq(paymentTransfers.id, id), tenantScope(paymentTransfers));
  const [row] = await db.select().from(paymentTransfers).where(idFilter).limit(1);
  requireRow(row, '转账单不存在', 404);
  if (row.status !== 'pending' || row.approvalStatus === 'pending' || row.approvalStatus === 'rejected') {
    return mapTransfer(row);
  }
  const config = await resolvePaymentChannelConfig({
    channel: row.channel,
    channelConfigId: row.channelConfigId,
    tenantId: row.tenantId,
  });
  return mapTransfer(await executeTransferAtChannel(row, config));
}

/** 同步内部入口：落库并（免审批时）立即执行渠道转账。HTTP 路由走 durable Command。 */
export async function createTransfer(
  input: CreatePaymentTransferInput & {
    idempotencyKey?: string;
    allocationKey?: string;
    operatorId?: number;
  },
): Promise<PaymentTransfer> {
  const prepared = await prepareTransfer(input);
  if (prepared.needApproval) return mapTransfer(prepared.row);
  return mapTransfer(
    await executeTransferAtChannel(
      prepared.row,
      await resolvePaymentChannelConfig({
        channel: prepared.row.channel,
        channelConfigId: prepared.row.channelConfigId,
        tenantId: prepared.row.tenantId,
      }),
    ),
  );
}

export async function prepareApproveTransfer(
  id: number,
  input: ApprovePaymentTransferInput,
): Promise<{ row: PaymentTransferRow; config: PaymentChannelConfigRow }> {
  const user = currentUser();
  requireTenantScopeId(user);
  const row = await ensureTransfer(id);
  if (row.status !== 'pending' || row.approvalStatus !== 'pending') {
    throw new HTTPException(400, { message: '该转账单无需审批或已处理' });
  }
  if (row.appliedById != null && row.appliedById === user.userId) {
    throw new HTTPException(403, { message: '转账申请人与审批人必须为不同用户' });
  }

  const config = await resolvePaymentChannelConfig({
    channel: row.channel,
    channelConfigId: row.channelConfigId,
    tenantId: row.tenantId,
  });
  const capability = await assertEffectivePaymentOperation({
    configRow: config,
    operation: 'transfer.create',
    currency: row.currency,
  });
  assertTransferLimits(capability, row.amount, row.receiverName);

  const maybeApproved = await casUpdateTransfer(
    db,
    row,
    {
      approvalStatus: 'approved',
      approverId: user.userId,
      approvedAt: new Date(),
      approvalRemark: input.remark.trim(),
    },
    eq(paymentTransfers.status, 'pending'),
    eq(paymentTransfers.approvalStatus, 'pending'),
  );
  const approved = requireRow(maybeApproved, '转账审批状态已变化，请刷新后重试', 409);

  return { row: approved, config };
}

/** 审批通过并执行渠道转账（同步内部入口）。 */
export async function approveTransfer(id: number, input: ApprovePaymentTransferInput): Promise<PaymentTransfer> {
  const prepared = await prepareApproveTransfer(id, input);
  return mapTransfer(await executeTransferAtChannel(prepared.row, prepared.config));
}

/** 审批通过后的渠道执行阶段（durable effect）。 */
export async function executeApprovedTransfer(id: number): Promise<PaymentTransfer> {
  return executeTransferById(id);
}

/** 驳回待审批转账，并在同一事务内释放资金预占。 */
export async function rejectTransfer(id: number, input: ApprovePaymentTransferInput): Promise<PaymentTransfer> {
  const user = currentUser();
  requireTenantScopeId(user);
  const tc = tenantCondition(paymentTransfers, user);
  const rejected = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(paymentTransfers)
      .where(and(eq(paymentTransfers.id, id), tc))
      .for('update')
      .limit(1);
    requireRow(row, '转账单不存在');
    if (row.status !== 'pending' || row.approvalStatus !== 'pending') {
      throw new HTTPException(400, { message: '该转账单无需审批或已处理' });
    }

    const [maybeReservation] = await tx
      .select({ status: paymentFundReservations.status, version: paymentFundReservations.version })
      .from(paymentFundReservations)
      .where(eq(paymentFundReservations.id, row.fundReservationId))
      .for('update')
      .limit(1);
    const reservation = requireRow(maybeReservation, '转账资金预占不存在', 409);
    if (reservation.status !== 'active') {
      throw new HTTPException(409, { message: `转账资金预占已处于 ${reservation.status}` });
    }

    const maybeUpdated = await casUpdateTransfer(
      tx,
      row,
      {
        approvalStatus: 'rejected',
        approverId: user.userId,
        approvedAt: new Date(),
        approvalRemark: input.remark.trim(),
        status: 'failed',
        failReason: '转账审批被驳回',
        finishedAt: new Date(),
      },
      eq(paymentTransfers.status, 'pending'),
      eq(paymentTransfers.approvalStatus, 'pending'),
    );
    const updated = requireRow(maybeUpdated, '转账审批状态已变化，请刷新后重试', 409);

    const [maybeReleased] = await tx
      .update(paymentFundReservations)
      .set({
        status: 'released',
        finalizedAt: new Date(),
        finalizationReason: `转账审批驳回：${input.remark.trim()}`,
        version: sql`${paymentFundReservations.version} + 1`,
      })
      .where(
        and(
          eq(paymentFundReservations.id, row.fundReservationId),
          eq(paymentFundReservations.status, 'active'),
          eq(paymentFundReservations.version, reservation.version),
        ),
      )
      .returning({ id: paymentFundReservations.id });
    requireRow(maybeReleased, '转账资金预占状态已变化', 409);
    return updated;
  });
  return mapTransfer(rejected);
}

/** 主动查询渠道转账结果并同步本地状态（processing 单的兜底纠偏）。 */
export async function syncTransferStatus(id: number): Promise<PaymentTransfer> {
  requireTenantScopeId(currentUser());
  const row = await ensureTransfer(id);
  // Explicit failures are terminal. Querying them again could resurrect a
  // deliberately rejected transfer after its reservation was released.
  if (!['processing', 'unknown'].includes(row.status)) return mapTransfer(row);
  const config = row.channelConfigId
    ? (
        await db
          .select()
          .from(paymentChannelConfigs)
          .where(
            and(
              eq(paymentChannelConfigs.id, row.channelConfigId),
              eq(paymentChannelConfigs.channel, row.channel),
              exactTenantCondition(paymentChannelConfigs.tenantId, row.tenantId),
            ),
          )
          .limit(1)
      )[0]
    : undefined;
  if (!config) return mapTransfer(row);
  const adapter = getAdapter(row.channel);
  if (!adapter.queryTransfer) return mapTransfer(row);
  let res;
  try {
    assertPaymentEngineConfig(config);
    await assertEffectivePaymentOperation({
      configRow: config,
      operation: 'transfer.query',
      currency: row.currency,
      recovery: true,
    });
    res = await adapter.queryTransfer(buildAdapterContext(config), { outTransferNo: row.outTransferNo });
  } catch (err) {
    logger.warn('[payment-transfer] query failed', { transferNo: row.transferNo, err });
    return mapTransfer(row);
  }
  if (res.status === 'processing') return mapTransfer(row);
  if (res.status === 'success') {
    try {
      await recordTransferJournal(row, config);
    } catch (accountingError) {
      logger.error('[payment-transfer] query confirmed success but journal posting failed', {
        transferNo: row.transferNo,
        err: accountingError,
      });
      const pending = await casUpdateTransfer(
        db,
        row,
        {
          status: 'unknown',
          channelTransferNo: res.channelTransferNo ?? row.channelTransferNo,
          failReason: '渠道已成功，等待账务凭证落地',
          finishedAt: null,
        },
        inArray(paymentTransfers.status, ['processing', 'unknown', 'failed']),
      );
      return mapTransfer(pending ?? row);
    }
    await finalizeTransferReservation(row, 'captured', `查单确认转账成功 ${res.channelTransferNo ?? row.transferNo}`);
  } else if (res.status === 'failed') {
    await finalizeTransferReservation(row, 'released', '查单确认转账失败');
  }
  const updated = await casUpdateTransfer(
    db,
    row,
    {
      status: res.status,
      channelTransferNo: res.channelTransferNo ?? row.channelTransferNo,
      failReason: res.failReason?.slice(0, 500) ?? row.failReason,
      finishedAt: res.finishedAt ?? new Date(),
    },
    inArray(paymentTransfers.status, ['processing', 'unknown', 'failed']),
  );
  if (!updated) return mapTransfer(row);
  return mapTransfer(updated);
}

/** 同步所有 processing 转账单（cron 兜底）。 */
export async function syncProcessingTransfers(): Promise<{ scanned: number; finished: number }> {
  const rows = await db
    .select()
    .from(paymentTransfers)
    .where(
      or(
        inArray(paymentTransfers.status, ['processing', 'unknown']),
        and(eq(paymentTransfers.status, 'pending'), eq(paymentTransfers.approvalStatus, 'approved')),
      ),
    )
    .limit(50);
  if (rows.length === 0) return { scanned: 0, finished: 0 };
  // 一批转账单通常只落在少数几份渠道配置上，去重后一次取回，替代逐单点查
  const configIds = [...new Set(rows.map((row) => row.channelConfigId).filter((id): id is number => id != null))];
  const configById = new Map<number, PaymentChannelConfigRow>();
  if (configIds.length > 0) {
    const configs = await db.select().from(paymentChannelConfigs).where(inArray(paymentChannelConfigs.id, configIds));
    for (const cfg of configs) configById.set(cfg.id, cfg);
  }
  let finished = 0;
  for (const row of rows) {
    const config = row.channelConfigId != null ? configById.get(row.channelConfigId) : undefined;
    if (!config || config.channel !== row.channel || (config.tenantId ?? null) !== (row.tenantId ?? null)) {
      logger.warn('[payment-transfer] skipped query with mismatched channel scope', {
        transferNo: row.transferNo,
        channelConfigId: row.channelConfigId,
        channel: row.channel,
        tenantId: row.tenantId ?? null,
      });
      continue;
    }
    const adapter = getAdapter(row.channel);
    try {
      if (row.status === 'pending' && row.approvalStatus === 'approved') {
        await assertEffectivePaymentOperation({
          configRow: config,
          operation: 'transfer.create',
          currency: row.currency,
        });
        const executed = await executeTransferAtChannel(row, config);
        if (executed.status === 'success' || executed.status === 'failed') finished++;
        continue;
      }
      if (!adapter.queryTransfer) continue;
      assertPaymentEngineConfig(config);
      await assertEffectivePaymentOperation({
        configRow: config,
        operation: 'transfer.query',
        currency: row.currency,
        recovery: true,
      });
      const res = await adapter.queryTransfer(buildAdapterContext(config), { outTransferNo: row.outTransferNo });
      if (res.status === 'processing') continue;
      if (res.status === 'success') {
        await recordTransferJournal(row, config);
        await finalizeTransferReservation(
          row,
          'captured',
          `后台查单确认转账成功 ${res.channelTransferNo ?? row.transferNo}`,
        );
      } else if (res.status === 'failed') {
        await finalizeTransferReservation(row, 'released', '后台查单确认转账失败');
      }
      const updated = await casUpdateTransfer(
        db,
        row,
        {
          status: res.status,
          channelTransferNo: res.channelTransferNo ?? row.channelTransferNo,
          failReason: res.failReason?.slice(0, 500) ?? null,
          finishedAt: res.finishedAt ?? new Date(),
        },
        inArray(paymentTransfers.status, ['processing', 'unknown']),
      );
      if (updated) {
        finished++;
      }
    } catch (err) {
      logger.warn('[payment-transfer] sync processing failed', { transferNo: row.transferNo, err });
    }
  }
  return { scanned: rows.length, finished };
}

// ─── 列表查询 ─────────────────────────────────────────────────────────────────
export type ListTransfersQuery = QueryOutputOf<typeof paymentTransferContract.list>;

export async function listTransfers(q: ListTransfersQuery) {
  const { page, pageSize } = q;
  const where = buildWhere(
    keywordCondition(q.keyword, [paymentTransfers.transferNo, paymentTransfers.receiverAccount]),
    q.channel ? eq(paymentTransfers.channel, q.channel) : undefined,
    q.status ? eq(paymentTransfers.status, q.status) : undefined,
    q.approvalStatus ? eq(paymentTransfers.approvalStatus, q.approvalStatus) : undefined,
    ...dateRangeConditions(paymentTransfers.createdAt, q.startTime, q.endTime),
    tenantCondition(paymentTransfers, currentUser()),
  );
  const direction = q.sortOrder === 'asc' ? asc : desc;
  const orderBy = [desc(paymentTransfers.id)];
  if (q.sortBy) orderBy.unshift(sql`${direction(paymentTransfers[q.sortBy])} nulls last`);
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(paymentTransfers, where),
    rows: () =>
      db.query.paymentTransfers.findMany({
        where,
        orderBy,
        limit: pageSize,
        offset: pageOffset(page, pageSize),
        with: { operator: { columns: { nickname: true, username: true } } },
      }),
    map: (r) => mapTransfer({ ...r, operatorName: r.operator?.nickname ?? r.operator?.username ?? null }),
  });
}

/** 转账汇总（列表页顶部统计） */
export type PaymentTransferSummaryFilter = Omit<ListTransfersQuery, 'page' | 'pageSize'>;

export async function getTransferSummary(q: PaymentTransferSummaryFilter) {
  const where = buildWhere(
    q.keyword
      ? keywordCondition(q.keyword, [paymentTransfers.transferNo, paymentTransfers.receiverAccount])
      : undefined,
    q.channel ? eq(paymentTransfers.channel, q.channel) : undefined,
    q.status ? eq(paymentTransfers.status, q.status) : undefined,
    q.approvalStatus ? eq(paymentTransfers.approvalStatus, q.approvalStatus) : undefined,
    ...dateRangeConditions(paymentTransfers.createdAt, q.startTime, q.endTime),
    tenantCondition(paymentTransfers, currentUser()),
  );
  const [row] = await db
    .select({
      totalAmount: sql<number>`coalesce(sum(case when ${paymentTransfers.status} = 'success' then ${paymentTransfers.amount} else 0 end),0)`,
      successCount: sql<number>`count(*) filter (where ${paymentTransfers.status} = 'success')`,
      processingCount: sql<number>`count(*) filter (where ${paymentTransfers.status} in ('processing','unknown'))`,
      failedCount: sql<number>`count(*) filter (where ${paymentTransfers.status} = 'failed')`,
    })
    .from(paymentTransfers)
    .where(where);
  return {
    totalAmount: Number(row?.totalAmount ?? 0),
    successCount: Number(row?.successCount ?? 0),
    processingCount: Number(row?.processingCount ?? 0),
    failedCount: Number(row?.failedCount ?? 0),
  };
}
