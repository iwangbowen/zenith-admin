/**
 * 支付异常收口：渠道已发生但本地无法按正常状态机推进的事实。
 *
 * 当前覆盖：
 * - late_payment：订单已 closed/failed/unknown 终态后渠道再确认支付成功；
 * - amount_mismatch：回调/查单金额与订单不一致（由调用方记录）。
 *
 * 异常只落库、不自动改单；运营人员通过异常中心决定确认入账、原路退款或挂账。
 */
import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { BodyOf, QueryOutputOf } from '@zenith/shared/core';
import {
  PAYMENT_EXCEPTION_ACTION_LABELS,
  paymentExceptionActionSchema,
  paymentExceptionSchema,
  paymentOpsContract,
  type PaymentException,
} from '@zenith/shared/payment';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import {
  paymentExceptionActions,
  paymentExceptions,
  paymentOrders,
  paymentRefunds,
  type PaymentExceptionRow,
} from '../../db/schema';
import { currentUser, hasPermission } from '../../lib/context';
import { exactTenantCondition, requireTenantScopeId, tenantCondition } from '../../lib/tenant';
import { requireRow } from '../../lib/db-assert';
import { requireTenantUser } from '../../lib/user-nicknames';
import { buildWhere, dateRangeConditions, keywordCondition } from '../../lib/where-helpers';
import { listRows } from '../../lib/list-query';
import { pickEntity } from '../../lib/entity-map';

export interface RecordPaymentExceptionInput {
  type: 'late_payment' | 'amount_mismatch' | 'refund_unknown' | 'provider_error';
  orderNo?: string | null;
  refundNo?: string | null;
  channel?: 'wechat' | 'alipay' | 'unionpay' | null;
  channelConfigId?: number | null;
  appId?: number | null;
  amount?: number | null;
  currency?: string | null;
  message?: string | null;
  payload?: unknown;
  tenantId: number | null;
}

function exceptionDedupeKey(input: RecordPaymentExceptionInput): string {
  const canonical = JSON.stringify({
    type: input.type,
    orderNo: input.orderNo ?? null,
    refundNo: input.refundNo ?? null,
    channelConfigId: input.channelConfigId ?? null,
    amount: input.amount ?? null,
    message: input.message ?? null,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** 记录异常；同一事实重复回调不会重复落案。 */
export async function recordPaymentException(
  input: RecordPaymentExceptionInput,
  executor: DbExecutor = db,
): Promise<void> {
  await executor
    .insert(paymentExceptions)
    .values({
      type: input.type,
      dedupeKey: exceptionDedupeKey(input),
      orderNo: input.orderNo ?? null,
      refundNo: input.refundNo ?? null,
      channel: input.channel ?? null,
      channelConfigId: input.channelConfigId ?? null,
      appId: input.appId ?? null,
      amount: input.amount ?? null,
      currency: input.currency ?? null,
      message: input.message?.slice(0, 500) ?? null,
      payload: input.payload == null ? null : input.payload,
      dueAt: new Date(Date.now() + 24 * 60 * 60_000),
      tenantId: input.tenantId,
    })
    .onConflictDoNothing({ target: paymentExceptions.dedupeKey });
}

export type PaymentExceptionListQuery = QueryOutputOf<typeof paymentOpsContract.exceptions>;

export function mapPaymentException(row: PaymentExceptionRow): PaymentException {
  return pickEntity(paymentExceptionSchema, row, {
    type: row.type as PaymentException['type'],
    payload: row.payload as Record<string, unknown> | null,
  });
}

export async function listPaymentExceptions(q: PaymentExceptionListQuery) {
  const where = buildWhere(
    keywordCondition(q.keyword, [paymentExceptions.orderNo, paymentExceptions.refundNo, paymentExceptions.message]),
    q.status ? eq(paymentExceptions.status, q.status) : undefined,
    q.type ? eq(paymentExceptions.type, q.type) : undefined,
    ...dateRangeConditions(paymentExceptions.createdAt, q.startTime, q.endTime),
    tenantCondition(paymentExceptions, currentUser()),
  );
  const direction = q.sortOrder === 'asc' ? sql`asc` : sql`desc`;
  return listRows({
    page: q.page,
    pageSize: q.pageSize,
    table: paymentExceptions,
    where,
    orderBy: [q.sortBy ? sql`${paymentExceptions[q.sortBy]} ${direction} nulls last` : desc(paymentExceptions.id)],
    map: mapPaymentException,
  });
}

export async function ensurePaymentException(id: number): Promise<PaymentExceptionRow> {
  const [row] = await db
    .select()
    .from(paymentExceptions)
    .where(and(eq(paymentExceptions.id, id), tenantCondition(paymentExceptions, currentUser())))
    .limit(1);
  if (!row) throw new HTTPException(404, { message: '支付异常记录不存在' });
  return row;
}

export async function listPaymentExceptionActions(id: number) {
  const row = await ensurePaymentException(id);
  const actions = await db
    .select()
    .from(paymentExceptionActions)
    .where(
      and(
        eq(paymentExceptionActions.exceptionId, row.id),
        exactTenantCondition(paymentExceptionActions.tenantId, row.tenantId),
      ),
    )
    .orderBy(desc(paymentExceptionActions.id))
    .limit(100);
  return actions.map((action) =>
    pickEntity(paymentExceptionActionSchema, {
      ...action,
      action: paymentExceptionActionSchema.shape.action.parse(action.action),
    }),
  );
}

export async function resolvePaymentException(
  id: number,
  input: BodyOf<typeof paymentOpsContract.handleException>,
): Promise<PaymentException> {
  const user = currentUser();
  const tenantId = requireTenantScopeId(user);
  const row = await ensurePaymentException(id);
  if (row.tenantId !== tenantId) throw new HTTPException(404, { message: '支付异常记录不存在' });
  if (row.status === 'resolved' || row.status === 'ignored') throw new HTTPException(409, { message: '异常已完结' });
  const { action, remark, assignedTo, dueAt } = input;
  const patch: Partial<PaymentExceptionRow> = {};
  let result: string = PAYMENT_EXCEPTION_ACTION_LABELS[action];

  if (action === 'assign') {
    if (!assignedTo || !dueAt) throw new HTTPException(400, { message: '请选择责任人和处理期限' });
    const target = await requireTenantUser(assignedTo, '责任人不可用', { enabledOnly: true, tenantId });
    patch.assignedTo = target.id;
    patch.dueAt = new Date(dueAt);
  } else if (action === 'refund') {
    if (!(await hasPermission('payment:order:refund'))) throw new HTTPException(403, { message: '缺少发起退款权限' });
    if (row.type !== 'late_payment' || !row.orderNo || !row.amount)
      throw new HTTPException(409, { message: '该异常不适用原路退款' });
    const { getOrderDetailByNo, refund } = await import('./payment.service');
    const order = await getOrderDetailByNo(row.orderNo);
    if (!order.exceptionalPayment || order.amount !== row.amount)
      throw new HTTPException(409, { message: '找不到与异常匹配的渠道实收' });
    const outcome = await refund({
      orderNo: row.orderNo,
      refundAmount: row.amount,
      idempotencyKey: `exception:${row.id}`,
      reason: `支付异常 #${row.id} 原路退回`,
      onPersisted: async (tx, refundRow) => {
        const [linked] = await tx
          .update(paymentExceptions)
          .set({ refundNo: refundRow.refundNo })
          .where(
            and(
              eq(paymentExceptions.id, row.id),
              exactTenantCondition(paymentExceptions.tenantId, tenantId),
              inArray(paymentExceptions.status, ['open', 'suspended']),
            ),
          )
          .returning({ id: paymentExceptions.id });
        requireRow(linked, '异常已被其他操作完结', 409);
      },
    });
    result = `退款单 ${outcome.refundNo} · ${outcome.status}`;
  } else if (action === 'query') {
    const { queryPayment, refreshRefundById } = await import('./payment.service');
    if (row.refundNo) {
      if (!(await hasPermission('payment:refund:sync'))) throw new HTTPException(403, { message: '缺少退款查单权限' });
      const [linked] = await db
        .select({ id: paymentRefunds.id })
        .from(paymentRefunds)
        .where(and(eq(paymentRefunds.refundNo, row.refundNo), exactTenantCondition(paymentRefunds.tenantId, tenantId)))
        .limit(1);
      const refreshed = await refreshRefundById(requireRow(linked, '退款单不存在').id);
      result = `退款单 ${refreshed.refundNo} · ${refreshed.status}`;
    } else {
      if (!(await hasPermission('payment:order:sync'))) throw new HTTPException(403, { message: '缺少支付查单权限' });
      if (!row.orderNo) throw new HTTPException(409, { message: '该异常没有可查询的渠道尝试' });
      const refreshed = await queryPayment(row.orderNo, { verifyTerminal: true });
      result = `渠道尝试 ${refreshed.orderNo} · ${refreshed.status}`;
    }
  } else if (action === 'suspend') {
    patch.status = 'suspended';
  } else if (action === 'resolve' || action === 'ignore') {
    if (row.type === 'late_payment') {
      const [order] = row.orderNo
        ? await db
            .select({ status: paymentOrders.status })
            .from(paymentOrders)
            .where(and(eq(paymentOrders.orderNo, row.orderNo), exactTenantCondition(paymentOrders.tenantId, tenantId)))
            .limit(1)
        : [];
      if (order?.status !== 'refunded')
        throw new HTTPException(409, { message: '实际收款仍待处理，请完成原路退款或挂账跟进' });
    }
    patch.status = action === 'resolve' ? 'resolved' : 'ignored';
    patch.resolvedAt = new Date();
    patch.resolvedBy = user.userId;
  }

  return db.transaction(async (tx) => {
    const where = and(
      eq(paymentExceptions.id, row.id),
      exactTenantCondition(paymentExceptions.tenantId, tenantId),
      inArray(paymentExceptions.status, ['open', 'suspended']),
    );
    const [current] = await tx.select().from(paymentExceptions).where(where).for('update').limit(1);
    requireRow(current, '异常已被其他操作完结', 409);
    let updated = current;
    if (Object.keys(patch).length) {
      const [saved] = await tx.update(paymentExceptions).set(patch).where(where).returning();
      updated = requireRow(saved, '异常状态已变更', 409);
    }
    await tx.insert(paymentExceptionActions).values({
      exceptionId: row.id,
      action,
      remark,
      result,
      operatorId: user.userId,
      tenantId,
    });
    return mapPaymentException(updated);
  });
}
