import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { randomUUID } from 'node:crypto';
import { allocateBusinessNumber, attachBusinessNumber } from '../platform/numbering-runtime';
import { db } from '../../db';
import {
  paymentOrders,
  paymentRefunds,
  paymentSharingOrders,
  type PaymentChannelConfigRow,
  type PaymentOrderRow,
  type PaymentRefundRow,
} from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { currentUser, currentUserOrNull, setAuditSubjects } from '../../lib/context';
import { tenantCondition, exactTenantCondition, tenantScope } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { getSettings } from '../../lib/settings';
import logger from '../../lib/logger';
import type { CreateRefundInput, PaymentRefund } from '@zenith/shared/payment';
import { getAdapter } from '../../lib/payment';
import { recordEvent } from './payment-outbox.service';
import { buildPaymentEventPayload } from './payment-events';
import { lockPaymentMemberForActivityWithin } from '../member/member-activity';
import { assertPaymentEngineConfig } from './payment-channel-config-resolver';
import type { DbTransaction } from '../../db/types';
import {
  errMessage,
  assertNotifyUrl,
  buildAdapterContext,
  assertPaymentOperation,
  loadOrderConfig,
  getOrderRowByNo,
  recomputeOrderRefundState,
  markRefundFailed,
  mapRefund,
  isMemberPaymentBusiness,
  settleRefundSuccess,
  calcLockedRefundAmount,
} from './context';

/** 执行渠道退款并落库（审批通过或免审批后调用）。失败时回滚订单状态并抛出。 */
export async function executeChannelRefund(
  order: PaymentOrderRow,
  refundRow: PaymentRefundRow,
  config: PaymentChannelConfigRow,
): Promise<{ refundNo: string; status: string }> {
  assertPaymentEngineConfig(config);
  await assertPaymentOperation(config, 'refund.create', order.payMethod, order.currency, { recovery: true });
  if (!config.sandbox && order.channel === 'wechat') {
    const { approveWechatComplaintBeforeRefund } = await import('./payment-dispute.service');
    try {
      await approveWechatComplaintBeforeRefund(refundRow.refundNo, refundRow.tenantId);
    } catch (err) {
      const message = `微信投诉退款审批待同步：${errMessage(err)}`.slice(0, 500);
      await db
        .update(paymentRefunds)
        .set({ errorMessage: message })
        .where(
          and(
            eq(paymentRefunds.id, refundRow.id),
            eq(paymentRefunds.status, 'processing'),
            isNull(paymentRefunds.channelSubmittedAt),
          ),
        );
      return { refundNo: refundRow.refundNo, status: 'processing' };
    }
  }
  try {
    const ctx = buildAdapterContext(config);
    assertNotifyUrl(ctx.notifyUrl, config.sandbox);
    // 先把“已提交渠道”持久化，进程在调用前后崩溃都能区分“未提交”和“结果未知”。
    const [claimed] = await db
      .update(paymentRefunds)
      .set({
        channelSubmittedAt: new Date(),
        submitAttempts: sql`${paymentRefunds.submitAttempts} + 1`,
        unknownSince: null,
      })
      .where(
        and(
          eq(paymentRefunds.id, refundRow.id),
          eq(paymentRefunds.status, 'processing'),
          isNull(paymentRefunds.channelSubmittedAt),
        ),
      )
      .returning({ id: paymentRefunds.id });
    if (!claimed) {
      const [current] = await db
        .select({ status: paymentRefunds.status })
        .from(paymentRefunds)
        .where(eq(paymentRefunds.id, refundRow.id))
        .limit(1);
      return { refundNo: refundRow.refundNo, status: current?.status ?? 'unknown' };
    }
    const res = await getAdapter(order.channel).refund(ctx, order, refundRow);

    if (res.status === 'success') {
      // 单事务收口：退款单置 success + 订单状态流转 + refund.succeeded 事件原子持久化
      await settleRefundSuccess(order, refundRow, { channelRefundNo: res.channelRefundNo ?? null });
    } else if (res.status === 'failed') {
      await db
        .update(paymentRefunds)
        .set({ channelRefundNo: res.channelRefundNo ?? null })
        .where(eq(paymentRefunds.id, refundRow.id));
      await markRefundFailed(order, refundRow, '渠道退款失败');
    } else {
      await db
        .update(paymentRefunds)
        .set({
          status: res.status,
          channelRefundNo: res.channelRefundNo ?? null,
          refundedAt: null,
          version: sql`${paymentRefunds.version} + 1`,
        })
        .where(and(eq(paymentRefunds.id, refundRow.id), inArray(paymentRefunds.status, ['pending', 'processing'])));
    }
    return { refundNo: refundRow.refundNo, status: res.status };
  } catch (err) {
    const [unknownRefund] = await db
      .update(paymentRefunds)
      .set({
        status: 'unknown',
        unknownSince: new Date(),
        errorMessage: `渠道结果待确认：${errMessage(err)}`.slice(0, 500),
        version: sql`${paymentRefunds.version} + 1`,
      })
      .where(
        and(
          eq(paymentRefunds.id, refundRow.id),
          eq(paymentRefunds.version, refundRow.version),
          inArray(paymentRefunds.status, ['pending', 'processing']),
        ),
      )
      .returning({ status: paymentRefunds.status });
    if (unknownRefund) return { refundNo: refundRow.refundNo, status: unknownRefund.status };
    const [latest] = await db
      .select({ status: paymentRefunds.status })
      .from(paymentRefunds)
      .where(eq(paymentRefunds.id, refundRow.id))
      .limit(1);
    return { refundNo: refundRow.refundNo, status: latest?.status ?? 'unknown' };
  }
}

/** 退款审批金额阈值（分）；≥阈值需审批，0=不审批。来源：运行时设置 payment.refundApprovalThreshold，按订单所属租户解析（未覆盖继承平台）。 */
async function refundApprovalThreshold(tenantId: number | null): Promise<number> {
  const v = (await getSettings('payment', { tenantId })).refundApprovalThreshold;
  return Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

export interface PreparedRefund {
  readonly order: PaymentOrderRow;
  readonly row: PaymentRefundRow;
  readonly config: PaymentChannelConfigRow;
  readonly needApproval: boolean;
}

/**
 * 退款申请落库阶段（纯数据库）：校验可退余额、分配退款单号、占用可退额度并写入退款单。
 * 不调用渠道；审批阈值命中时只落 pending 审批单。HTTP 命令 accept 与内部退款复用此阶段。
 */
export async function prepareRefund(
  input: CreateRefundInput & {
    /** 业务幂等/分号锚点；HTTP durable 命令传入 commandId 派生的稳定值。 */
    allocationKey?: string;
    /** 兼容内部调用方的旧字段名，仅作为 allocationKey 使用，不再落库。 */
    idempotencyKey?: string;
    operatorId?: number;
    /** Internal domain linkage, committed with the refund before calling the payment provider. */
    onPersisted?: (tx: DbTransaction, row: PaymentRefundRow) => Promise<void>;
  },
): Promise<PreparedRefund> {
  const order = await getOrderRowByNo(input.orderNo);
  setAuditSubjects([{ type: 'payment.order', key: String(order.id), role: 'primary' }], order.tenantId);
  if (order.status !== 'success' && order.status !== 'refunding') {
    throw new HTTPException(400, { message: '订单未支付成功，无法退款' });
  }
  const config = await loadOrderConfig(order);
  if (!config) throw new HTTPException(400, { message: '支付渠道配置不存在，无法退款' });
  const activeSharingCount = await db.$count(
    paymentSharingOrders,
    and(
      eq(paymentSharingOrders.orderNo, order.orderNo),
      inArray(paymentSharingOrders.status, ['processing', 'success']),
      exactTenantCondition(paymentSharingOrders.tenantId, order.tenantId),
    ),
  );
  if (activeSharingCount > 0) {
    throw new HTTPException(409, { message: '订单存在已受理分账，请先完成分账回退后再退款' });
  }

  // Reject deterministic configuration/capability failures before creating a
  // refund row. Otherwise the row would reserve the order's refundable amount
  // and leave the order in `refunding` even though no provider call occurred.
  assertPaymentEngineConfig(config);
  await assertPaymentOperation(config, 'refund.create', order.payMethod, order.currency, { recovery: true });
  assertNotifyUrl(buildAdapterContext(config).notifyUrl, config.sandbox);

  const operatorId = input.operatorId ?? currentUserOrNull()?.userId ?? null;
  const threshold = await refundApprovalThreshold(order.tenantId ?? null);
  const needApproval = threshold > 0 && input.refundAmount >= threshold;
  const allocationToken = (input.allocationKey ?? input.idempotencyKey ?? randomUUID()).trim() || randomUUID();

  // ── 原子校验 + 插入（事务内 SELECT FOR UPDATE 防并发超退） ──────────────────
  const refundResult = await db.transaction(async (tx) => {
    if (isMemberPaymentBusiness(order.bizType)) {
      await lockPaymentMemberForActivityWithin(tx, order.bizId, order.tenantId, { allowClosing: true });
    }
    await tx.execute(sql`SELECT id FROM payment_orders WHERE id = ${order.id} FOR UPDATE`);
    const existing = await tx
      .select({ amount: paymentRefunds.refundAmount, status: paymentRefunds.status })
      .from(paymentRefunds)
      .where(eq(paymentRefunds.orderId, order.id));
    const lockedTotal = calcLockedRefundAmount(existing);
    if (lockedTotal + input.refundAmount > order.amount) {
      throw new HTTPException(400, { message: `退款金额超过可退余额（剩余 ${order.amount - lockedTotal} 分）` });
    }
    const refundNo = await allocateBusinessNumber(tx, {
      scene: 'payment.refund',
      tenantId: order.tenantId,
      allocationKey: `order:${order.id}:request:${allocationToken}`,
      context: { refundAmount: input.refundAmount },
    });
    const [row] = await tx
      .insert(paymentRefunds)
      .values({
        refundNo,
        outRefundNo: refundNo,
        orderNo: order.orderNo,
        orderId: order.id,
        channelAccountId: order.channelAccountId,
        credentialVersion: config.credentialVersion,
        channel: order.channel,
        refundAmount: input.refundAmount,
        totalAmount: order.amount,
        reason: input.reason ?? null,
        status: needApproval ? 'pending' : 'processing',
        approvalStatus: needApproval ? 'pending' : 'none',
        appliedById: operatorId,
        operatorId,
        tenantId: order.tenantId,
      })
      .returning();
    await attachBusinessNumber(tx, {
      scene: 'payment.refund',
      tenantId: order.tenantId,
      number: refundNo,
      businessKey: String(row.id),
    });
    // 退款申请一经落库即占用可退额度，订单状态统一由全部退款操作重算。
    await recomputeOrderRefundState(tx, order.id);
    await input.onPersisted?.(tx, row);
    return row;
  });

  auditRefundSubjects(refundResult);
  return { order, row: refundResult, config, needApproval };
}

/** 渠道退款阶段：按退款单重新加载订单与配置后执行渠道退款，供 Worker effect 幂等重试。 */
export async function executeRefundChannelById(refundId: number): Promise<{ refundNo: string; status: string }> {
  const [row] = await db
    .select()
    .from(paymentRefunds)
    .where(and(eq(paymentRefunds.id, refundId), tenantScope(paymentRefunds)))
    .limit(1);
  requireRow(row, '退款记录不存在', 404);
  auditRefundSubjects(row);
  if (row.status === 'success' || row.status === 'failed' || row.status === 'unknown') {
    return { refundNo: row.refundNo, status: row.status };
  }
  if (row.approvalStatus === 'pending' || row.approvalStatus === 'rejected') {
    return { refundNo: row.refundNo, status: row.status };
  }
  const [order] = await db
    .select()
    .from(paymentOrders)
    .where(and(eq(paymentOrders.id, row.orderId), exactTenantCondition(paymentOrders.tenantId, row.tenantId)))
    .limit(1);
  requireRow(order, '原支付订单不存在', 404);
  const config = await loadOrderConfig(order);
  if (!config) throw new HTTPException(400, { message: '支付渠道配置不存在，无法退款' });
  return executeChannelRefund(order, row, config);
}

/** 同步内部入口：落库并（免审批时）立即执行渠道退款。HTTP 路由走 durable Command。 */
export async function refund(
  input: CreateRefundInput & {
    allocationKey?: string;
    idempotencyKey?: string;
    operatorId?: number;
    onPersisted?: (tx: DbTransaction, row: PaymentRefundRow) => Promise<void>;
  },
): Promise<{ refundNo: string; status: string }> {
  const prepared = await prepareRefund(input);
  if (prepared.needApproval) return { refundNo: prepared.row.refundNo, status: prepared.row.status };
  return executeChannelRefund(prepared.order, prepared.row, prepared.config);
}

function auditRefundSubjects(row: Pick<PaymentRefundRow, 'id' | 'orderId' | 'tenantId'>): void {
  setAuditSubjects(
    [
      { type: 'payment.refund', key: String(row.id), role: 'primary' },
      { type: 'payment.order', key: String(row.orderId), role: 'related' },
    ],
    row.tenantId,
  );
}

/** 审批 / 驳回共用的前置：租户可见的待审批退款单 + 原订单 */
async function loadPendingRefundForApproval(id: number) {
  const user = currentUser();
  const [refundRow] = await db
    .select()
    .from(paymentRefunds)
    .where(buildWhere(eq(paymentRefunds.id, id), tenantCondition(paymentRefunds, user)))
    .limit(1);
  requireRow(refundRow, '退款记录不存在');
  auditRefundSubjects(refundRow);
  if (refundRow.approvalStatus !== 'pending') throw new HTTPException(400, { message: '该退款单无需审批或已处理' });
  const [order] = await db.select().from(paymentOrders).where(eq(paymentOrders.orderNo, refundRow.orderNo)).limit(1);
  requireRow(order, '原支付订单不存在');
  return { user, refundRow, order };
}

/** 退款审批落库阶段（纯数据库）：校验审批人并占位为 processing。 */
export async function prepareApproveRefund(
  id: number,
  remark?: string,
): Promise<{ order: PaymentOrderRow; row: PaymentRefundRow; config: PaymentChannelConfigRow }> {
  const { user, refundRow, order } = await loadPendingRefundForApproval(id);
  const applicantId = refundRow.appliedById ?? refundRow.operatorId;
  if (applicantId != null && applicantId === user.userId) {
    throw new HTTPException(403, { message: '退款申请人与审批人必须为不同用户' });
  }
  const config = await loadOrderConfig(order);
  if (!config) throw new HTTPException(400, { message: '支付渠道配置不存在，无法退款' });

  const [maybeApproved] = await db
    .update(paymentRefunds)
    .set({
      approvalStatus: 'approved',
      status: 'processing',
      approverId: user.userId,
      approvedAt: new Date(),
      approvalRemark: remark ?? null,
      version: sql`${paymentRefunds.version} + 1`,
    })
    .where(
      and(
        eq(paymentRefunds.id, id),
        eq(paymentRefunds.version, refundRow.version),
        eq(paymentRefunds.approvalStatus, 'pending'),
      ),
    )
    .returning();
  const approved = requireRow(maybeApproved, '退款审批状态已变化，请刷新后重试', 409);
  await db
    .update(paymentOrders)
    .set({ status: 'refunding', version: sql`${paymentOrders.version} + 1` })
    .where(and(eq(paymentOrders.id, order.id), eq(paymentOrders.status, 'success')));
  return { order, row: approved, config };
}

/** 审批通过待审批退款单并执行渠道退款（内部同步入口）。 */
export async function approveRefund(id: number, remark?: string): Promise<{ refundNo: string; status: string }> {
  const prepared = await prepareApproveRefund(id, remark);
  return executeChannelRefund(prepared.order, prepared.row, prepared.config);
}

/** 驳回待审批退款单（退款单置失败，订单不变）。 */
export async function rejectRefund(id: number, remark: string): Promise<void> {
  const { user, refundRow, order } = await loadPendingRefundForApproval(id);
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM payment_orders WHERE id = ${order.id} FOR UPDATE`);
    const updated = await tx
      .update(paymentRefunds)
      .set({
        approvalStatus: 'rejected',
        approverId: user.userId,
        approvedAt: new Date(),
        approvalRemark: remark,
        status: 'failed',
        errorMessage: '退款审批被驳回',
        version: sql`${paymentRefunds.version} + 1`,
      })
      .where(
        and(
          eq(paymentRefunds.id, id),
          eq(paymentRefunds.version, refundRow.version),
          eq(paymentRefunds.approvalStatus, 'pending'),
        ),
      )
      .returning({ id: paymentRefunds.id });
    if (updated.length === 0) return null;
    await recomputeOrderRefundState(tx, order.id);
    if (order.exceptionalPayment) return;
    return recordEvent(tx, {
      type: 'refund.failed',
      orderNo: order.orderNo,
      tenantId: order.tenantId,
      payload: buildPaymentEventPayload('refund.failed', order, {
        refundId: refundRow.id,
        refundNo: refundRow.refundNo,
        refundAmount: refundRow.refundAmount,
      }),
    });
  });
}

/** 已持久化退款单的查单收敛入口，供人工查询与后台 unknown 扫描复用。 */
export async function syncRefundStatus(
  refundRow: PaymentRefundRow,
  order: PaymentOrderRow,
  config: PaymentChannelConfigRow,
): Promise<PaymentRefundRow> {
  if (refundRow.status === 'success' || refundRow.status === 'failed' || !refundRow.channelSubmittedAt)
    return refundRow;
  assertPaymentEngineConfig(config, { recovery: true });
  await assertPaymentOperation(config, 'refund.query', order.payMethod, order.currency, { recovery: true });
  await db.update(paymentRefunds).set({ lastQueryAt: new Date() }).where(eq(paymentRefunds.id, refundRow.id));
  const res = await getAdapter(refundRow.channel).queryRefund(buildAdapterContext(config), refundRow, order);

  if (res.status === 'success') {
    // 单事务收口：退款单置 success + 订单状态流转 + refund.succeeded 事件原子持久化
    await settleRefundSuccess(order, refundRow, {
      channelRefundNo: res.channelRefundNo ?? refundRow.channelRefundNo,
      refundedAt: res.refundedAt ?? new Date(),
    });
  } else if (res.status === 'failed') {
    await markRefundFailed(order, refundRow, '渠道退款查单失败');
  } else {
    await db
      .update(paymentRefunds)
      .set({
        status: 'processing',
        channelRefundNo: res.channelRefundNo ?? refundRow.channelRefundNo,
        errorMessage: null,
        version: sql`${paymentRefunds.version} + 1`,
      })
      .where(
        and(
          eq(paymentRefunds.id, refundRow.id),
          eq(paymentRefunds.version, refundRow.version),
          inArray(paymentRefunds.status, ['pending', 'processing', 'unknown']),
        ),
      );
  }

  const [latest] = await db.select().from(paymentRefunds).where(eq(paymentRefunds.id, refundRow.id)).limit(1);
  return latest ?? refundRow;
}

/**
 * 恢复“已落库但从未提交渠道”的退款。
 *
 * 退款单创建后、渠道调用前进程崩溃会留下 processing + channelSubmittedAt IS NULL。
 * 这里用渠道幂等键 outRefundNo 重提；已提交过的退款不会进入本查询，避免重复退款。
 */
export async function retryUnsubmittedRefunds(): Promise<{ scanned: number; submitted: number }> {
  const cutoff = new Date(Date.now() - 2 * 60_000);
  const rows = await db
    .select()
    .from(paymentRefunds)
    .where(
      and(
        eq(paymentRefunds.status, 'processing'),
        isNull(paymentRefunds.channelSubmittedAt),
        inArray(paymentRefunds.approvalStatus, ['none', 'approved']),
        lt(paymentRefunds.createdAt, cutoff),
      ),
    )
    .orderBy(paymentRefunds.id)
    .limit(100);
  let submitted = 0;
  for (const refundRow of rows) {
    const [order] = await db.select().from(paymentOrders).where(eq(paymentOrders.id, refundRow.orderId)).limit(1);
    if (!order || (order.status !== 'success' && order.status !== 'refunding')) continue;
    const config = await loadOrderConfig(order);
    if (!config) continue;
    try {
      await executeChannelRefund(order, refundRow, config);
      submitted += 1;
    } catch (err) {
      logger.warn('[payment] retry unsubmitted refund failed', { refundNo: refundRow.refundNo, err: errMessage(err) });
    }
  }
  return { scanned: rows.length, submitted };
}

/** 主动向渠道查询退款状态并同步本地（供后台「退款查单」）。 */
export async function refreshRefundById(id: number): Promise<PaymentRefund> {
  const tc = tenantCondition(paymentRefunds, currentUser());
  const [refundRow] = await db
    .select()
    .from(paymentRefunds)
    .where(and(eq(paymentRefunds.id, id), tc))
    .limit(1);
  requireRow(refundRow, '退款记录不存在');
  auditRefundSubjects(refundRow);
  if (refundRow.status === 'success' || refundRow.status === 'failed') return mapRefund(refundRow);

  const exactTenant = exactTenantCondition(paymentOrders.tenantId, refundRow.tenantId);
  const [order] = await db
    .select()
    .from(paymentOrders)
    .where(and(eq(paymentOrders.orderNo, refundRow.orderNo), exactTenant))
    .limit(1);
  requireRow(order, '原支付订单不存在');
  const config = await loadOrderConfig(order);
  if (!config) throw new HTTPException(400, { message: '支付渠道配置不存在，无法查单' });
  try {
    return mapRefund(await syncRefundStatus(refundRow, order, config));
  } catch (err) {
    logger.warn('[payment] query refund failed', { refundNo: refundRow.refundNo, err: errMessage(err) });
    throw new HTTPException(502, { message: `退款查单失败：${errMessage(err)}` });
  }
}
