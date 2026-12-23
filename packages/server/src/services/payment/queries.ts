import type { QueryOutputOf } from '@zenith/shared/core';
import { and, asc, desc, eq, exists, gte, lte, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { listRows } from '../../lib/list-query';
import {
  appWebhookDeliveries,
  oauth2Clients,
  paymentIntents,
  paymentApps,
  paymentNotifyLogs,
  paymentOrders,
  paymentRefunds,
} from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { currentUser, hasPermission, setAuditSubjects } from '../../lib/context';
import { tenantCondition, exactTenantCondition } from '../../lib/tenant';
import { getDataScopeCondition } from '../../lib/data-scope';
import { buildWhere, dateRangeConditions, keywordCondition } from '../../lib/where-helpers';
import {
  paymentAttemptGroupSchema,
  paymentOrderContract,
  paymentRefundContract,
  paymentNotifyLogContract,
} from '@zenith/shared/payment';
import type { PaymentChannel, PaymentNotifyLog, PaymentOrder, PaymentRefund } from '@zenith/shared/payment';
import { getAdapter } from '../../lib/payment';
import type { DbExecutor } from '../../db/types';
import { assertEffectivePaymentOperation } from './payment-capability-evaluator';
import { formatNullableDateTime } from '../../lib/datetime';
import {
  buildAdapterContext,
  buildOrderIdWhere,
  buildOrderNoWhere,
  mapOrder,
  mapRefund,
  mapNotifyLog,
} from './context';
import { syncOrderStatus, closePayment } from './orders';

export type ListOrdersQuery = QueryOutputOf<typeof paymentOrderContract.orders>;
export type PaymentOrderListFilter = Omit<ListOrdersQuery, 'page' | 'pageSize'>;

export async function buildOrdersWhere(q: PaymentOrderListFilter, executor: DbExecutor = db) {
  const user = currentUser();
  const tc = tenantCondition(paymentOrders, user);
  const scope = await getDataScopeCondition({
    currentUserId: user.userId,
    deptColumn: paymentOrders.departmentId,
    ownerColumn: paymentOrders.createdBy,
    executor,
  });
  const paymentNo = paymentAttemptGroupSchema.shape.paymentNo.safeParse(q.keyword?.trim());
  const keyword = q.keyword
    ? or(
        keywordCondition(q.keyword, [
          paymentOrders.orderNo,
          paymentOrders.outTradeNo,
          paymentOrders.subject,
          paymentOrders.bizId,
          paymentOrders.channelTradeNo,
        ]),
        paymentNo.success
          ? exists(
              executor
                .select({ id: paymentIntents.id })
                .from(paymentIntents)
                .where(
                  and(eq(paymentIntents.id, paymentOrders.intentId), eq(paymentIntents.paymentNo, paymentNo.data)),
                ),
            )
          : undefined,
      )
    : undefined;
  return buildWhere(
    keyword,
    q.status ? eq(paymentOrders.status, q.status) : undefined,
    q.channel ? eq(paymentOrders.channel, q.channel) : undefined,
    q.payMethod ? eq(paymentOrders.payMethod, q.payMethod) : undefined,
    q.bizType ? eq(paymentOrders.bizType, q.bizType) : undefined,
    q.minAmount != null ? gte(paymentOrders.amount, q.minAmount) : undefined,
    q.maxAmount != null ? lte(paymentOrders.amount, q.maxAmount) : undefined,
    ...dateRangeConditions(paymentOrders.createdAt, q.startTime, q.endTime),
    tc,
    scope,
  );
}

export async function listOrders(q: ListOrdersQuery) {
  const { page, pageSize } = q;
  const finalWhere = await buildOrdersWhere(q);
  const direction = q.sortOrder === 'asc' ? asc : desc;
  const orderBy = [desc(paymentOrders.id)];
  if (q.sortBy) orderBy.unshift(sql`${direction(paymentOrders[q.sortBy])} nulls last`);
  return listRows({
    page,
    pageSize,
    table: paymentOrders,
    where: finalWhere,
    orderBy,
    map: mapOrder,
  });
}

export async function getOrderDetail(id: number): Promise<PaymentOrder> {
  const [row] = await db
    .select()
    .from(paymentOrders)
    .where(await buildOrderIdWhere(id))
    .limit(1);
  requireRow(row, '支付订单不存在');
  return mapOrder(row);
}

export async function getOrderAttempts(id: number) {
  const scope = await buildOrderIdWhere(id);
  const [maybeOrder] = await db.select().from(paymentOrders).where(scope).limit(1);
  const order = requireRow(maybeOrder, '支付订单不存在');
  const [intent] = await db
    .select()
    .from(paymentIntents)
    .where(and(eq(paymentIntents.id, order.intentId), exactTenantCondition(paymentIntents.tenantId, order.tenantId)))
    .limit(1);
  requireRow(intent, '应收支付单不存在');
  const filters = await buildOrdersWhere({});
  const attempts = await db
    .select()
    .from(paymentOrders)
    .where(
      buildWhere(
        eq(paymentOrders.intentId, intent.id),
        exactTenantCondition(paymentOrders.tenantId, intent.tenantId),
        filters,
      ),
    )
    .orderBy(desc(paymentOrders.id));
  return paymentAttemptGroupSchema.parse({
    paymentNo: intent.paymentNo,
    cancelledAt: formatNullableDateTime(intent.cancelledAt),
    attempts: attempts.map(mapOrder),
  });
}

export async function getOrderWebhookDeliveries(id: number) {
  if (!(await hasPermission('payment:order:list'))) throw new HTTPException(403, { message: '缺少读取支付订单权限' });
  const where = await buildOrderIdWhere(id);
  const [scope] = await db
    .select({ paymentNo: paymentIntents.paymentNo, clientId: oauth2Clients.clientId, tenantId: paymentOrders.tenantId })
    .from(paymentOrders)
    .innerJoin(paymentIntents, eq(paymentIntents.id, paymentOrders.intentId))
    .innerJoin(paymentApps, eq(paymentApps.id, paymentOrders.appId))
    .innerJoin(oauth2Clients, eq(oauth2Clients.id, paymentApps.openClientId))
    .where(where)
    .limit(1);
  requireRow(scope, '支付订单不存在');
  const rows = await db
    .select({
      id: appWebhookDeliveries.id,
      eventType: appWebhookDeliveries.eventType,
      status: appWebhookDeliveries.status,
      attempt: appWebhookDeliveries.attempt,
      responseStatus: appWebhookDeliveries.responseStatus,
      finishedAt: appWebhookDeliveries.finishedAt,
    })
    .from(appWebhookDeliveries)
    .where(
      and(
        eq(appWebhookDeliveries.clientId, scope.clientId),
        exactTenantCondition(appWebhookDeliveries.tenantId, scope.tenantId),
        sql`coalesce(${appWebhookDeliveries.payload}->'data'->>'paymentNo', ${appWebhookDeliveries.payload}->>'paymentNo') = ${scope.paymentNo}`,
      ),
    )
    .orderBy(desc(appWebhookDeliveries.id))
    .limit(50);
  return rows.map((row) => ({ ...row, finishedAt: formatNullableDateTime(row.finishedAt) }));
}

export async function getOrderDetailByNo(orderNo: string): Promise<PaymentOrder> {
  const [row] = await db
    .select()
    .from(paymentOrders)
    .where(await buildOrderNoWhere(orderNo))
    .limit(1);
  requireRow(row, '支付订单不存在');
  return mapOrder(row);
}

export async function refreshOrderById(id: number): Promise<PaymentOrder> {
  const [row] = await db
    .select()
    .from(paymentOrders)
    .where(await buildOrderIdWhere(id))
    .limit(1);
  requireRow(row, '支付订单不存在');
  setAuditSubjects([{ type: 'payment.order', key: String(row.id), role: 'primary' }], row.tenantId);
  return mapOrder(await syncOrderStatus(row));
}

export async function closeOrderById(id: number): Promise<void> {
  const [row] = await db
    .select({ id: paymentOrders.id, orderNo: paymentOrders.orderNo, tenantId: paymentOrders.tenantId })
    .from(paymentOrders)
    .where(await buildOrderIdWhere(id))
    .limit(1);
  requireRow(row, '支付订单不存在');
  setAuditSubjects([{ type: 'payment.order', key: String(row.id), role: 'primary' }], row.tenantId);
  await closePayment(row.orderNo);
}

export async function listOrderRefunds(orderId: number): Promise<PaymentRefund[]> {
  const [order] = await db
    .select({ id: paymentOrders.id })
    .from(paymentOrders)
    .where(await buildOrderIdWhere(orderId))
    .limit(1);
  requireRow(order, '支付订单不存在');
  const rows = await db
    .select()
    .from(paymentRefunds)
    .where(and(eq(paymentRefunds.orderId, order.id), tenantCondition(paymentRefunds, currentUser())))
    .orderBy(desc(paymentRefunds.id));
  return rows.map(mapRefund);
}

export type ListRefundsQuery = QueryOutputOf<typeof paymentRefundContract.refunds>;
export type PaymentRefundListFilter = Omit<ListRefundsQuery, 'page' | 'pageSize'>;

export function buildRefundsWhere(q: PaymentRefundListFilter) {
  return buildWhere(
    keywordCondition(q.keyword, [paymentRefunds.refundNo, paymentRefunds.orderNo]),
    q.status ? eq(paymentRefunds.status, q.status) : undefined,
    q.approvalStatus ? eq(paymentRefunds.approvalStatus, q.approvalStatus) : undefined,
    q.channel ? eq(paymentRefunds.channel, q.channel) : undefined,
    ...dateRangeConditions(paymentRefunds.createdAt, q.startTime, q.endTime),
    tenantCondition(paymentRefunds, currentUser()),
  );
}

export async function listRefunds(q: ListRefundsQuery) {
  const { page, pageSize } = q;
  const finalWhere = buildRefundsWhere(q);
  const direction = q.sortOrder === 'asc' ? asc : desc;
  const orderBy = [desc(paymentRefunds.id)];
  if (q.sortBy) orderBy.unshift(sql`${direction(paymentRefunds[q.sortBy])} nulls last`);
  return listRows({
    page,
    pageSize,
    table: paymentRefunds,
    where: finalWhere,
    orderBy,
    map: mapRefund,
  });
}

export async function getRefundDetail(id: number): Promise<PaymentRefund> {
  const tc = tenantCondition(paymentRefunds, currentUser());
  const [row] = await db
    .select()
    .from(paymentRefunds)
    .where(and(eq(paymentRefunds.id, id), tc))
    .limit(1);
  requireRow(row, '退款记录不存在');
  return mapRefund(row);
}

export async function listNotifyLogs(q: QueryOutputOf<typeof paymentNotifyLogContract.logs>) {
  const { page, pageSize } = q;
  const finalWhere = buildWhere(
    keywordCondition(q.keyword, [paymentNotifyLogs.orderNo]),
    q.channel ? eq(paymentNotifyLogs.channel, q.channel) : undefined,
    q.scene ? eq(paymentNotifyLogs.scene, q.scene) : undefined,
    q.signatureValid != null ? eq(paymentNotifyLogs.signatureValid, q.signatureValid) : undefined,
    ...dateRangeConditions(paymentNotifyLogs.createdAt, q.startTime, q.endTime),
    tenantCondition(paymentNotifyLogs, currentUser()),
  );
  return listRows({
    page,
    pageSize,
    table: paymentNotifyLogs,
    where: finalWhere,
    orderBy: [
      q.sortBy
        ? sql`${paymentNotifyLogs.createdAt} ${q.sortOrder === 'asc' ? sql`asc` : sql`desc`} nulls last`
        : desc(paymentNotifyLogs.id),
    ],
    map: mapNotifyLog,
  });
}

export async function getNotifyLog(id: number): Promise<PaymentNotifyLog> {
  const [row] = await db
    .select()
    .from(paymentNotifyLogs)
    .where(and(eq(paymentNotifyLogs.id, id), tenantCondition(paymentNotifyLogs, currentUser())))
    .limit(1);
  requireRow(row, '回调日志不存在');
  return mapNotifyLog(row);
}

/**
 * 对指定渠道配置发起轻量探测请求（查询一个不存在的订单号），
 * 验证商户凭据（API Key / 私钥 / 商户号等）是否正确。
 * @returns { success, message, latencyMs }
 */
export async function testChannelConnectivity(
  id: number,
): Promise<{ success: boolean; message: string; latencyMs: number }> {
  const { ensureChannelConfigExists } = await import('./payment-channels.service');
  const channelConfig = await ensureChannelConfigExists(id);
  try {
    // Connectivity probes exercise the provider's query path. Reuse the same
    // effective capability gate as real payment operations so engine
    // sandbox/off modes can never reach a live adapter by mistake.
    await assertEffectivePaymentOperation({
      configRow: channelConfig,
      operation: 'payment.query',
      currency: 'CNY',
    });
  } catch (err) {
    const message = err instanceof HTTPException ? err.message : String(err);
    return { success: false, message: `连通性测试被支付能力策略阻止：${message}`, latencyMs: 0 };
  }
  // 沙箱渠道全链路为模拟实现，不外呼真实渠道；直接判定可用，避免「渠道可用但测试报凭据缺失」的矛盾
  if (channelConfig.sandbox) {
    return { success: true, message: '沙箱模式：跳过真实渠道探测（所有支付操作走模拟实现）', latencyMs: 0 };
  }
  const adapter = getAdapter(channelConfig.channel as PaymentChannel);
  if (!adapter.testConnectivity) {
    return { success: false, message: `渠道 ${channelConfig.channel} 暂不支持连通性测试`, latencyMs: 0 };
  }
  const ctx = buildAdapterContext(channelConfig);
  const start = Date.now();
  try {
    await adapter.testConnectivity(ctx);
    return { success: true, message: '连通性测试通过（凭据有效）', latencyMs: Date.now() - start };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof HTTPException ? err.message : String(err);
    return { success: false, message: `连通性测试失败：${msg}`, latencyMs };
  }
}
