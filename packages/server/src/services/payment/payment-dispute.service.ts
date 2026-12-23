import type { QueryOutputOf, SubjectRef } from '@zenith/shared/core';
import type { DomainEventType } from '@zenith/shared/platform';
/**
 * 交易投诉/争议 Service。
 *
 * 对标微信支付投诉 / 支付宝交易投诉的商户处理台：本地聚合工单（payment_disputes）
 * + 处理时间线（payment_dispute_replies）。生产微信商户可接收回调并定时拉单，沙箱支持模拟投诉。
 *
 * 状态机：pending →(商户回复) processing →(完结/退款) resolved | refunded。
 * 投诉退款直接复用支付中心 refund()（含审批阈值链路），退款单号回填工单。
 */
import { and, asc, desc, eq, gte, inArray, lt, notInArray, or, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { randomInt } from 'node:crypto';
import { allocateBusinessNumber, attachBusinessNumber } from '../platform/numbering-runtime';
import dayjs from 'dayjs';
import { config } from '../../config';
import { db } from '../../db';
import { listRows } from '../../lib/list-query';
import {
  paymentChannelConfigs,
  paymentDisputeReplies,
  paymentDisputes,
  paymentOrders,
  paymentRefunds,
  type PaymentChannelConfigRow,
  type PaymentDisputeReplyRow,
  type PaymentDisputeRow,
} from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { currentUser, currentUserOrNull, setAuditSubjects, addAuditSubject } from '../../lib/context';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { recordDomainEvent } from '../platform/relations/events.service';
import { tenantCondition, exactTenantCondition } from '../../lib/tenant';
import { buildWhere, dateRangeConditions, keywordCondition, nullableEq } from '../../lib/where-helpers';
import { formatDate, formatNullableDateTime } from '../../lib/datetime';
import { buildAdapterContext, refund } from './payment.service';
import {
  getWechatComplaint,
  listWechatComplaints,
  readWechatComplaintNotification,
  respondToWechatComplaint,
  updateWechatComplaintRefundApproval,
  type WechatComplaint,
} from '../../lib/payment/wechat-complaints';
import { decide } from '../platform/rules-runtime.service';
import logger from '../../lib/logger';
import {
  paymentDisputeSchema,
  paymentDisputeReplySchema,
  type PaymentChannel,
  type PaymentDispute,
  type PaymentDisputeDetail,
  type PaymentDisputeReply,
  type PaymentDisputeStats,
  type PaymentDisputeStatus,
  type PaymentDisputeType,
  type RefundPaymentDisputeInput,
} from '@zenith/shared/payment';
import { PAYMENT_DISPUTE_ROUTE_LABELS, paymentDisputeContract } from '@zenith/shared/payment';
import { pickEntity } from '../../lib/entity-map';

const OPEN_STATUSES: PaymentDisputeStatus[] = ['pending', 'processing'];
/** 模拟拉单：保持未完结工单不超过该数量，避免演示环境刷屏 */
const SYNC_MAX_OPEN = 3;
/** 默认处理时效（小时） */
const DEFAULT_DEADLINE_HOURS = 24;

function isOverdue(row: PaymentDisputeRow): boolean {
  return OPEN_STATUSES.includes(row.status) && row.deadline != null && row.deadline.getTime() < Date.now();
}

export function mapDispute(row: PaymentDisputeRow): PaymentDispute {
  return pickEntity(paymentDisputeSchema, row, {
    overdue: isOverdue(row),
  });
}

export function mapReply(
  row: PaymentDisputeReplyRow & { operator?: { nickname: string | null } | null },
): PaymentDisputeReply {
  return pickEntity(paymentDisputeReplySchema, row, {
    operatorName: row.operator?.nickname ?? null,
  });
}

// ─── 查询 ─────────────────────────────────────────────────────────────────────

export type ListDisputesQuery = QueryOutputOf<typeof paymentDisputeContract.list>;

function disputesTenantCondition() {
  const user = currentUserOrNull();
  return user ? tenantCondition(paymentDisputes, user) : undefined;
}

export async function buildDisputesWhere(q: ListDisputesQuery) {
  return buildWhere(
    keywordCondition(q.keyword, [paymentDisputes.disputeNo, paymentDisputes.orderNo, paymentDisputes.complainant]),
    q.status ? eq(paymentDisputes.status, q.status) : undefined,
    q.channel ? eq(paymentDisputes.channel, q.channel) : undefined,
    q.type ? eq(paymentDisputes.type, q.type) : undefined,
    q.route ? eq(paymentDisputes.route, q.route) : undefined,
    q.overdueOnly ? inArray(paymentDisputes.status, OPEN_STATUSES) : undefined,
    q.overdueOnly ? lt(paymentDisputes.deadline, new Date()) : undefined,
    ...dateRangeConditions(paymentDisputes.createdAt, q.startTime, q.endTime),
    disputesTenantCondition(),
  );
}

export async function listDisputes(q: ListDisputesQuery) {
  const { page, pageSize } = q;
  const where = await buildDisputesWhere(q);
  const direction = q.sortOrder === 'asc' ? asc : desc;
  const orderBy = [desc(paymentDisputes.id)];
  if (q.sortBy) orderBy.unshift(sql`${direction(paymentDisputes[q.sortBy])} nulls last`);
  return listRows({
    page,
    pageSize,
    table: paymentDisputes,
    where,
    orderBy,
    map: mapDispute,
  });
}

export async function ensureDispute(id: number): Promise<PaymentDisputeRow> {
  const [row] = await db
    .select()
    .from(paymentDisputes)
    .where(and(eq(paymentDisputes.id, id), disputesTenantCondition()))
    .limit(1);
  requireRow(row, '投诉工单不存在');
  return row;
}

export async function getDisputeDetail(id: number): Promise<PaymentDisputeDetail> {
  const row = requireRow(
    await db.query.paymentDisputes.findFirst({
      where: buildWhere(eq(paymentDisputes.id, id), disputesTenantCondition()),
      with: { replies: { with: { operator: { columns: { nickname: true } } }, orderBy: paymentDisputeReplies.id } },
    }),
    '投诉工单不存在',
  );
  const [order] = await db
    .select({
      orderNo: paymentOrders.orderNo,
      subject: paymentOrders.subject,
      amount: paymentOrders.amount,
      status: paymentOrders.status,
      paidAt: paymentOrders.paidAt,
    })
    .from(paymentOrders)
    .where(and(eq(paymentOrders.orderNo, row.orderNo), exactTenantCondition(paymentOrders.tenantId, row.tenantId)))
    .limit(1);
  return {
    ...mapDispute(row),
    replies: row.replies.map(mapReply),
    order: order ? { ...order, paidAt: formatNullableDateTime(order.paidAt) } : null,
  };
}

// ─── 统计 ─────────────────────────────────────────────────────────────────────

export async function getDisputeStats(): Promise<PaymentDisputeStats> {
  const tc = disputesTenantCondition();
  const orderTenant = tenantCondition(paymentOrders, currentUser());
  const since30d = dayjs().subtract(30, 'day').toDate();
  const [open, overdue, last30dCount, last30dOrders, resolvedRows] = await Promise.all([
    db.$count(paymentDisputes, buildWhere(inArray(paymentDisputes.status, OPEN_STATUSES), tc)),
    db.$count(
      paymentDisputes,
      buildWhere(and(inArray(paymentDisputes.status, OPEN_STATUSES), lt(paymentDisputes.deadline, new Date())), tc),
    ),
    db.$count(paymentDisputes, buildWhere(gte(paymentDisputes.createdAt, since30d), tc)),
    db.$count(
      paymentOrders,
      buildWhere(
        and(
          inArray(paymentOrders.status, ['success', 'refunding', 'refunded']),
          gte(paymentOrders.createdAt, since30d),
        ),
        orderTenant,
      ),
    ),
    db
      .select({
        avgHours: sql<number>`coalesce(avg(extract(epoch from (${paymentDisputes.resolvedAt} - ${paymentDisputes.createdAt})) / 3600), 0)`,
      })
      .from(paymentDisputes)
      .where(
        buildWhere(
          and(notInArray(paymentDisputes.status, OPEN_STATUSES), sql`${paymentDisputes.resolvedAt} is not null`),
          tc,
        ),
      ),
  ]);
  const rate = last30dOrders > 0 ? Number(((last30dCount / last30dOrders) * 100).toFixed(2)) : 0;
  return {
    open,
    overdue,
    last30dCount,
    last30dRate: rate,
    avgResolveHours: Number(Number(resolvedRows[0]?.avgHours ?? 0).toFixed(1)),
  };
}

// ─── 智能分流（规则中心 dispute_triage 决策表，optional：未发布不影响工单创建）────

/** 分流约定表 key：发布即生效，输出 route/priority/slaHours；未命中或未发布走默认队列 */
const DISPUTE_TRIAGE_TABLE_KEY = 'dispute_triage';

/**
 * 新工单智能分流：组装事实（工单类型/金额 + 投诉人近90天投诉数）交决策表裁决，
 * 命中则写 route/priority/slaHours（SLA 同步收紧 deadline，只紧不松）并落 system 时间线。
 * 决策表输出是「建议」——auto_refund_suggest 仅在 UI 呈现徽标与预填退款，资金动作仍人工确认。
 */
export async function triageDispute(row: PaymentDisputeRow): Promise<void> {
  const complainant = row.complainant ?? '';
  const history90d = complainant
    ? await db.$count(
        paymentDisputes,
        and(
          eq(paymentDisputes.complainant, complainant),
          gte(paymentDisputes.createdAt, dayjs().subtract(90, 'day').toDate()),
          exactTenantCondition(paymentDisputes.tenantId, row.tenantId),
        ),
      )
    : 0;
  const decision = await decide(
    { kind: 'table', key: DISPUTE_TRIAGE_TABLE_KEY },
    {
      dispute: { type: row.type, amount: row.amount },
      history: { disputeCount90d: history90d },
    },
    { caller: 'payment.dispute', tenantId: row.tenantId ?? null, bizRef: `payment:dispute:${row.disputeNo}` },
  );
  if (!decision.matched) return;
  const route = typeof decision.outputs.route === 'string' && decision.outputs.route ? decision.outputs.route : null;
  if (!route) return;
  const priority = Number.isFinite(Number(decision.outputs.priority)) ? Number(decision.outputs.priority) : null;
  const slaHours =
    Number.isFinite(Number(decision.outputs.slaHours)) && Number(decision.outputs.slaHours) > 0
      ? Number(decision.outputs.slaHours)
      : null;
  const patch: Partial<typeof paymentDisputes.$inferInsert> = { route, priority, slaHours };
  // SLA 只收紧不放松：分流 deadline 早于默认时效才覆盖
  if (slaHours != null) {
    const slaDeadline = dayjs(row.createdAt).add(slaHours, 'hour').toDate();
    if (row.deadline == null || slaDeadline.getTime() < row.deadline.getTime()) patch.deadline = slaDeadline;
  }
  await db.update(paymentDisputes).set(patch).where(eq(paymentDisputes.id, row.id));
  const label = (PAYMENT_DISPUTE_ROUTE_LABELS as Record<string, string>)[route] ?? route;
  const bits = [`路由：${label}`];
  if (priority != null) bits.push(`优先级 ${priority}`);
  if (slaHours != null) bits.push(`SLA ${slaHours} 小时`);
  await appendReply(
    row.id,
    'system',
    `智能分流（规则中心 ${DISPUTE_TRIAGE_TABLE_KEY} v${decision.ref.version ?? '-'}）：${bits.join(' · ')}`,
  );
}

// ─── 处理动作 ─────────────────────────────────────────────────────────────────

async function appendReply(
  disputeId: number,
  author: 'merchant' | 'user' | 'system',
  content: string,
  operatorId?: number | null,
  executor: DbExecutor = db,
): Promise<void> {
  await executor.insert(paymentDisputeReplies).values({ disputeId, author, content, operatorId: operatorId ?? null });
}

/** The dispute owns its tenant and business links; response text and personal data never enter the event summary. */
const disputeEventColumns = {
  id: paymentDisputes.id,
  disputeNo: paymentDisputes.disputeNo,
  orderNo: paymentDisputes.orderNo,
  refundNo: paymentDisputes.refundNo,
  status: paymentDisputes.status,
  tenantId: paymentDisputes.tenantId,
};
type DisputeEventRow = Pick<PaymentDisputeRow, keyof typeof disputeEventColumns>;

async function recordDisputeEvent(
  tx: DbTransaction,
  eventType: Extract<DomainEventType, `payment.dispute.${string}`>,
  row: DisputeEventRow,
  dedupeKey?: string,
): Promise<void> {
  const source = { type: 'payment.dispute', key: String(row.id) };
  const subjects: SubjectRef[] = [{ ...source, role: 'primary' }];
  const [order] = await tx
    .select({ id: paymentOrders.id })
    .from(paymentOrders)
    .where(and(eq(paymentOrders.orderNo, row.orderNo), exactTenantCondition(paymentOrders.tenantId, row.tenantId)))
    .limit(1);
  if (order) subjects.push({ type: 'payment.order', key: String(order.id), role: 'related' });
  if (row.refundNo) {
    const [relatedRefund] = await tx
      .select({ id: paymentRefunds.id })
      .from(paymentRefunds)
      .where(
        and(eq(paymentRefunds.refundNo, row.refundNo), exactTenantCondition(paymentRefunds.tenantId, row.tenantId)),
      )
      .limit(1);
    if (relatedRefund) subjects.push({ type: 'payment.refund', key: String(relatedRefund.id), role: 'related' });
  }
  setAuditSubjects(subjects, row.tenantId);
  await recordDomainEvent(tx, {
    eventType,
    payload: { disputeNo: row.disputeNo, status: row.status },
    subjects,
    source,
    tenantId: row.tenantId,
    dedupeKey,
  });
}

/** 商户回复：pending → processing */
export async function replyDispute(id: number, content: string): Promise<PaymentDisputeDetail> {
  const row = await ensureDispute(id);
  if (!OPEN_STATUSES.includes(row.status)) throw new HTTPException(400, { message: '工单已完结，无法回复' });
  await sendWechatDisputeAction(row, content);
  await db.transaction(async (tx) => {
    const [changed] = await tx
      .update(paymentDisputes)
      .set({ status: 'processing' })
      .where(
        and(
          eq(paymentDisputes.id, id),
          exactTenantCondition(paymentDisputes.tenantId, row.tenantId),
          inArray(paymentDisputes.status, OPEN_STATUSES),
        ),
      )
      .returning();
    const updated = requireRow(changed, '工单已被其他操作完结', 409);
    await appendReply(id, 'merchant', content, currentUser().userId, tx);
    await recordDisputeEvent(tx, 'payment.dispute.replied', updated);
  });
  return getDisputeDetail(id);
}

/** 完结工单（协商解决，无需退款） */
export async function resolveDispute(id: number, remark?: string): Promise<PaymentDisputeDetail> {
  const row = await ensureDispute(id);
  if (!OPEN_STATUSES.includes(row.status)) throw new HTTPException(400, { message: '工单已完结' });
  await sendWechatDisputeAction(row, undefined, remark);
  await db.transaction(async (tx) => {
    const [changed] = await tx
      .update(paymentDisputes)
      .set({ status: 'resolved', resolvedAt: new Date() })
      .where(
        and(
          eq(paymentDisputes.id, id),
          exactTenantCondition(paymentDisputes.tenantId, row.tenantId),
          inArray(paymentDisputes.status, OPEN_STATUSES),
        ),
      )
      .returning();
    const updated = requireRow(changed, '工单已被其他操作完结', 409);
    await appendReply(id, 'system', remark ? `工单已完结：${remark}` : '工单已完结', currentUser().userId, tx);
    await recordDisputeEvent(tx, 'payment.dispute.resolved', updated, `dispute:${id}:resolved`);
  });
  return getDisputeDetail(id);
}

/** 投诉退款：复用支付中心退款（含大额审批链路），退款真正成功前工单保持处理中。 */
export async function refundDispute(id: number, input: RefundPaymentDisputeInput): Promise<PaymentDisputeDetail> {
  const row = await ensureDispute(id);
  if (!OPEN_STATUSES.includes(row.status)) throw new HTTPException(400, { message: '工单已完结' });
  if (row.refundNo) {
    const [existingRefund] = await db
      .select({ status: paymentRefunds.status })
      .from(paymentRefunds)
      .where(
        and(eq(paymentRefunds.refundNo, row.refundNo), exactTenantCondition(paymentRefunds.tenantId, row.tenantId)),
      )
      .limit(1);
    if (existingRefund?.status !== 'failed') {
      throw new HTTPException(400, { message: `该工单已有退款处理中（${row.refundNo}）` });
    }
  }
  const refundAmount = input.refundAmount ?? row.amount;
  if (refundAmount <= 0) throw new HTTPException(400, { message: '退款金额必须大于 0' });
  const res = await refund({
    orderNo: row.orderNo,
    refundAmount,
    reason: input.reason ?? `交易投诉退款（${row.disputeNo}）`,
    idempotencyKey: `dispute:${row.disputeNo}:${row.refundNo ?? 'initial'}`,
    operatorId: currentUser().userId,
    onPersisted: async (tx, createdRefund) => {
      const [changed] = await tx
        .update(paymentDisputes)
        .set({ refundNo: createdRefund.refundNo, status: 'processing', resolvedAt: null })
        .where(
          and(
            eq(paymentDisputes.id, id),
            exactTenantCondition(paymentDisputes.tenantId, row.tenantId),
            inArray(paymentDisputes.status, OPEN_STATUSES),
            or(
              nullableEq(paymentDisputes.refundNo, row.refundNo),
              eq(paymentDisputes.refundNo, createdRefund.refundNo),
            ),
          ),
        )
        .returning();
      const updated = requireRow(changed, '工单状态已变化，无法发起退款', 409);
      await appendReply(
        id,
        'system',
        `已登记退款 ${createdRefund.refundNo}（${(refundAmount / 100).toFixed(2)} 元，状态：${createdRefund.status}）`,
        currentUser().userId,
        tx,
      );
      await recordDisputeEvent(
        tx,
        'payment.dispute.refund-requested',
        updated,
        `dispute:${id}:refund-requested:${createdRefund.refundNo}`,
      );
    },
  });
  addAuditSubject({ type: 'payment.dispute', key: String(row.id), role: 'primary' }, row.tenantId);
  if (res.status === 'success') await completeDisputeRefund(res.refundNo, row.tenantId);
  return getDisputeDetail(id);
}

/** 退款成功事件的唯一终结入口；CAS 保证重复事件不会重复写时间线。 */
export async function completeDisputeRefund(refundNo: string, tenantId: number | null): Promise<void> {
  return db.transaction((tx) => completeDisputeRefundWithin(tx, refundNo, tenantId));
}

export async function completeDisputeRefundWithin(
  tx: DbTransaction,
  refundNo: string,
  tenantId: number | null,
): Promise<void> {
  const updated = await tx
    .update(paymentDisputes)
    .set({ status: 'refunded', resolvedAt: new Date() })
    .where(
      and(
        eq(paymentDisputes.refundNo, refundNo),
        exactTenantCondition(paymentDisputes.tenantId, tenantId),
        inArray(paymentDisputes.status, OPEN_STATUSES),
      ),
    )
    .returning();
  for (const row of updated) {
    await appendReply(row.id, 'system', `退款 ${refundNo} 已成功，投诉工单自动完结`, null, tx);
    await recordDisputeEvent(tx, 'payment.dispute.refunded', row, `dispute:${row.id}:refunded:${refundNo}`);
  }
}

/** 退款失败仅追加说明并保持工单开放，允许人工核实后再次发起。 */
export async function recordDisputeRefundFailureWithin(
  tx: DbTransaction,
  refundNo: string,
  tenantId: number | null,
): Promise<void> {
  const rows = await tx
    .select(disputeEventColumns)
    .from(paymentDisputes)
    .where(
      and(
        eq(paymentDisputes.refundNo, refundNo),
        exactTenantCondition(paymentDisputes.tenantId, tenantId),
        inArray(paymentDisputes.status, OPEN_STATUSES),
      ),
    )
    .for('update');
  for (const row of rows) {
    const content = `退款 ${refundNo} 未成功，工单保持处理中`;
    const recorded = await tx.$count(
      paymentDisputeReplies,
      and(
        eq(paymentDisputeReplies.disputeId, row.id),
        eq(paymentDisputeReplies.author, 'system'),
        eq(paymentDisputeReplies.content, content),
      ),
    );
    if (recorded > 0) continue;
    await appendReply(row.id, 'system', content, null, tx);
    await recordDisputeEvent(tx, 'payment.dispute.refund-failed', row, `dispute:${row.id}:refund-failed:${refundNo}`);
  }
}

// ─── 渠道拉单（cron / 手动模拟）──────────────────────────────────────────────

const MOCK_COMPLAINTS: Array<{ type: PaymentDisputeType; content: string }> = [
  { type: 'refund_request', content: '商品与描述不符，申请全额退款。' },
  { type: 'refund_request', content: '重复扣款，请核实并退回多扣金额。' },
  { type: 'service_issue', content: '付款成功后长时间未到账/未发货，请尽快处理。' },
  { type: 'service_issue', content: '联系客服无人响应，问题一直未解决。' },
  { type: 'fraud_report', content: '怀疑该笔交易为他人冒用本人账户支付，要求核查。' },
  { type: 'other', content: '发票信息开具错误，需要重开。' },
];

async function loadWechatDisputeContext(row: PaymentDisputeRow) {
  if (row.channel !== 'wechat' || row.channelConfigId == null || !row.channelDisputeNo) return;
  const [channel] = await db
    .select()
    .from(paymentChannelConfigs)
    .where(
      and(
        eq(paymentChannelConfigs.id, row.channelConfigId),
        exactTenantCondition(paymentChannelConfigs.tenantId, row.tenantId),
      ),
    )
    .limit(1);
  if (!channel || channel.sandbox || config.payment.engineMode !== 'live') {
    throw new HTTPException(409, { message: '微信投诉的生产商户配置不可用' });
  }
  return { context: buildAdapterContext(channel), complaintId: row.channelDisputeNo };
}

async function sendWechatDisputeAction(row: PaymentDisputeRow, content?: string, reason?: string) {
  const upstream = await loadWechatDisputeContext(row);
  if (!upstream) return;
  if (!content && row.type === 'refund_request') {
    if (!reason?.trim()) throw new HTTPException(400, { message: '拒绝微信投诉退款须填写原因' });
    await updateWechatComplaintRefundApproval(upstream.context, upstream.complaintId, 'REJECT', reason);
  } else {
    await respondToWechatComplaint(upstream.context, upstream.complaintId, content);
  }
}

export async function approveWechatComplaintBeforeRefund(refundNo: string, tenantId: number | null) {
  const [dispute] = await db
    .select()
    .from(paymentDisputes)
    .where(
      and(
        eq(paymentDisputes.refundNo, refundNo),
        eq(paymentDisputes.channel, 'wechat'),
        eq(paymentDisputes.type, 'refund_request'),
        exactTenantCondition(paymentDisputes.tenantId, tenantId),
      ),
    )
    .limit(1);
  if (!dispute) return;
  const upstream = await loadWechatDisputeContext(dispute);
  if (!upstream) return;
  const [confirmed] = await db
    .select({ id: paymentDisputeReplies.id })
    .from(paymentDisputeReplies)
    .where(
      and(
        eq(paymentDisputeReplies.disputeId, dispute.id),
        eq(paymentDisputeReplies.author, 'system'),
        eq(paymentDisputeReplies.content, `微信投诉退款审批已同步：${refundNo}`),
      ),
    )
    .limit(1);
  if (confirmed) return;
  await updateWechatComplaintRefundApproval(upstream.context, upstream.complaintId, 'APPROVE');
  await appendReply(dispute.id, 'system', `微信投诉退款审批已同步：${refundNo}`, null);
}

async function ingestWechatComplaint(channel: PaymentChannelConfigRow, complaint: WechatComplaint): Promise<boolean> {
  if (complaint.complainted_mchid && complaint.complainted_mchid !== channel.wechatMchId) return false;
  const identities = complaint.complaint_order_info.flatMap((item) => {
    if (item.out_trade_no && item.transaction_id)
      return [
        and(eq(paymentOrders.outTradeNo, item.out_trade_no), eq(paymentOrders.channelTradeNo, item.transaction_id)),
      ];
    if (item.out_trade_no) return [eq(paymentOrders.outTradeNo, item.out_trade_no)];
    if (item.transaction_id) return [eq(paymentOrders.channelTradeNo, item.transaction_id)];
    return [];
  });
  if (!identities.length) return false;
  const [order] = await db
    .select()
    .from(paymentOrders)
    .where(
      and(
        eq(paymentOrders.channelAccountId, channel.channelAccountId),
        exactTenantCondition(paymentOrders.tenantId, channel.tenantId),
        or(...identities),
      ),
    )
    .orderBy(paymentOrders.id)
    .limit(1);
  if (!order) return false;

  const requested =
    complaint.complaint_state === 'PROCESSED'
      ? complaint.complaint_full_refunded
        ? 'refunded'
        : 'resolved'
      : complaint.complaint_state === 'PROCESSING'
        ? 'processing'
        : 'pending';
  const at = new Date();
  const occurrence = new Date(complaint.complaint_time);
  const text = complaint.complaint_detail?.trim().slice(0, 4000) || '微信支付消费者投诉';
  const where = and(
    eq(paymentDisputes.channelAccountId, channel.channelAccountId),
    eq(paymentDisputes.channelDisputeNo, complaint.complaint_id),
    exactTenantCondition(paymentDisputes.tenantId, channel.tenantId),
  );
  const created = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(paymentDisputes).where(where).for('update').limit(1);
    if (existing) {
      if (
        existing.status === 'refunded' ||
        (existing.status === 'resolved' && !['resolved', 'refunded'].includes(requested))
      )
        return null;
      if (existing.status === 'processing' && requested === 'pending') return null;
      if (existing.status !== requested) {
        await tx
          .update(paymentDisputes)
          .set({
            status: requested,
            providerUpdatedAt: at,
            resolvedAt: requested === 'resolved' || requested === 'refunded' ? at : null,
          })
          .where(where);
        await appendReply(existing.id, 'system', `微信投诉状态同步为 ${requested}`, null, tx);
      }
      return null;
    }
    const disputeNo = await allocateBusinessNumber(tx, {
      scene: 'payment.dispute',
      tenantId: channel.tenantId,
      allocationKey: `wechat:${channel.channelAccountId}:${complaint.complaint_id}`,
    });
    const orderAmount =
      complaint.complaint_order_info.find(
        (item) =>
          item.out_trade_no === order.outTradeNo ||
          (order.channelTradeNo && item.transaction_id === order.channelTradeNo),
      )?.amount ?? order.amount;
    const amount = Math.min(orderAmount, complaint.apply_refund_amount || orderAmount);
    const [row] = await tx
      .insert(paymentDisputes)
      .values({
        disputeNo,
        channelDisputeNo: complaint.complaint_id,
        channel: 'wechat',
        channelConfigId: channel.id,
        channelAccountId: channel.channelAccountId,
        providerUpdatedAt: at,
        orderNo: order.orderNo,
        complainant: complaint.payer_openid ?? null,
        type:
          complaint.problem_type === 'REFUND'
            ? 'refund_request'
            : complaint.problem_type === 'SERVICE_NOT_WORK'
              ? 'service_issue'
              : 'other',
        content: text,
        amount,
        status: requested,
        deadline: dayjs(occurrence).add(DEFAULT_DEADLINE_HOURS, 'hour').toDate(),
        resolvedAt: requested === 'resolved' || requested === 'refunded' ? at : null,
        tenantId: order.tenantId,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) return null;
    await attachBusinessNumber(tx, {
      scene: 'payment.dispute',
      tenantId: channel.tenantId,
      number: disputeNo,
      businessKey: String(row.id),
    });
    await appendReply(row.id, 'user', text, null, tx);
    return row;
  });
  if (!created) return false;
  if (OPEN_STATUSES.includes(created.status)) {
    try {
      await triageDispute(created);
    } catch (error) {
      logger.warn('[payment-dispute] triage failed', { disputeNo: created.disputeNo, err: error });
    }
  }
  return true;
}

async function syncWechatDisputes(): Promise<number> {
  const channels = await db
    .selectDistinctOn([paymentChannelConfigs.channelAccountId])
    .from(paymentChannelConfigs)
    .where(
      and(
        eq(paymentChannelConfigs.channel, 'wechat'),
        eq(paymentChannelConfigs.sandbox, false),
        eq(paymentChannelConfigs.status, 'enabled'),
        eq(paymentChannelConfigs.wechatComplaintsEnabled, true),
      ),
    )
    .orderBy(paymentChannelConfigs.channelAccountId, desc(paymentChannelConfigs.credentialVersion));
  let count = 0;
  const end = formatDate(new Date());
  const begin = formatDate(dayjs().subtract(29, 'day').toDate());
  for (const channel of channels) {
    try {
      for (let offset = 0; ;) {
        const page = await listWechatComplaints(buildAdapterContext(channel), begin, end, offset);
        if (!page.complaints.length) break;
        for (const complaint of page.complaints) {
          if (await ingestWechatComplaint(channel, complaint)) count += 1;
        }
        offset += page.complaints.length;
        if (offset >= page.total) break;
      }
    } catch (err) {
      logger.warn('[payment-dispute] 微信投诉同步失败', { channelConfigId: channel.id, err });
    }
  }
  return count;
}

export async function handleWechatComplaintNotification(
  callbackToken: string,
  body: string,
  headers: Headers,
): Promise<void> {
  const [channel] = await db
    .select()
    .from(paymentChannelConfigs)
    .where(
      and(
        eq(paymentChannelConfigs.callbackToken, callbackToken),
        eq(paymentChannelConfigs.channel, 'wechat'),
        eq(paymentChannelConfigs.sandbox, false),
        eq(paymentChannelConfigs.wechatComplaintsEnabled, true),
      ),
    )
    .limit(1);
  if (!channel || config.payment.engineMode !== 'live') throw new HTTPException(404, { message: '微信投诉回调未配置' });
  const ctx = buildAdapterContext(channel);
  const complaintId = await readWechatComplaintNotification(ctx, body, headers);
  await ingestWechatComplaint(channel, await getWechatComplaint(ctx, complaintId));
}

/** 为一笔成功订单生成模拟投诉（演示：对标渠道投诉 API 拉单） */
async function createMockDispute(order: {
  orderNo: string;
  channel: PaymentChannel;
  amount: number;
  openId: string | null;
  tenantId: number | null;
}): Promise<PaymentDisputeRow> {
  const tpl = MOCK_COMPLAINTS[randomInt(0, MOCK_COMPLAINTS.length)];
  const channelDisputeNo = `${order.channel === 'wechat' ? 'WXC' : order.channel === 'alipay' ? 'ALIC' : 'UPC'}${Date.now()}${randomInt(100, 999)}`;
  const row = await db.transaction(async (tx) => {
    const disputeNo = await allocateBusinessNumber(tx, {
      scene: 'payment.dispute',
      tenantId: order.tenantId,
      allocationKey: `channel:${order.channel}:dispute:${channelDisputeNo}`,
    });
    const [existing] = await tx
      .select()
      .from(paymentDisputes)
      .where(
        and(eq(paymentDisputes.disputeNo, disputeNo), exactTenantCondition(paymentDisputes.tenantId, order.tenantId)),
      )
      .limit(1);
    if (existing) return existing;
    const [created] = await tx
      .insert(paymentDisputes)
      .values({
        disputeNo,
        channelDisputeNo,
        channel: order.channel,
        orderNo: order.orderNo,
        complainant: order.openId ?? `user_${randomInt(1000, 9999)}`,
        complainantPhone: `138****${String(randomInt(0, 9999)).padStart(4, '0')}`,
        type: tpl.type,
        content: tpl.content,
        amount: order.amount,
        status: 'pending',
        deadline: dayjs().add(DEFAULT_DEADLINE_HOURS, 'hour').toDate(),
        tenantId: order.tenantId,
      })
      .returning();
    await attachBusinessNumber(tx, {
      scene: 'payment.dispute',
      tenantId: order.tenantId,
      number: disputeNo,
      businessKey: String(created.id),
    });
    await appendReply(created.id, 'user', tpl.content, null, tx);
    return created;
  });
  // 智能分流（best-effort：决策表未发布/求值异常不阻断工单创建）
  try {
    await triageDispute(row);
  } catch (err) {
    logger.warn('[payment-dispute] triage failed', {
      disputeNo: row.disputeNo,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  const [fresh] = await db.select().from(paymentDisputes).where(eq(paymentDisputes.id, row.id)).limit(1);
  return fresh ?? row;
}

/**
 * Cron：同步渠道投诉单。沙箱/演示模式下对近 7 天成功且未被投诉的订单生成模拟投诉
 * （未完结工单达到上限时跳过），生产模式同步已启用投诉 2.0 的微信商户。
 * 模拟造数默认关闭，需显式设置 PAYMENT_MOCK_DISPUTES=true 开启（演示环境用）；
 * 手动「模拟投诉」按钮不受此开关限制。
 * 返回新增工单数。
 */
export async function syncPaymentDisputes(): Promise<number> {
  if (config.payment.engineMode === 'live') return syncWechatDisputes();
  if (config.payment.engineMode !== 'sandbox') return 0;
  if (process.env.PAYMENT_MOCK_DISPUTES !== 'true') return 0;
  const openCount = await db.$count(paymentDisputes, inArray(paymentDisputes.status, OPEN_STATUSES));
  if (openCount >= SYNC_MAX_OPEN) return 0;
  // 仅对沙箱渠道配置的订单生成模拟投诉，避免真实环境误造数据
  const since = dayjs().subtract(7, 'day').toDate();
  const candidates = await db
    .select({
      orderNo: paymentOrders.orderNo,
      channel: paymentOrders.channel,
      amount: paymentOrders.amount,
      openId: paymentOrders.openId,
      tenantId: paymentOrders.tenantId,
    })
    .from(paymentOrders)
    .innerJoin(paymentChannelConfigs, eq(paymentOrders.channelConfigId, paymentChannelConfigs.id))
    .where(
      and(
        eq(paymentOrders.status, 'success'),
        gte(paymentOrders.createdAt, since),
        eq(paymentChannelConfigs.sandbox, true),
        sql`not exists (select 1 from ${paymentDisputes} where ${paymentDisputes.orderNo} = ${paymentOrders.orderNo})`,
      ),
    )
    .orderBy(desc(paymentOrders.id))
    .limit(10);
  if (candidates.length === 0) return 0;
  const order = candidates[randomInt(0, candidates.length)];
  const row = await createMockDispute(order);
  logger.info('[payment-dispute] mock dispute pulled', { disputeNo: row.disputeNo, orderNo: order.orderNo });
  return 1;
}

/** 手动模拟一条投诉（演示/联调）：可指定订单号，否则取最近一笔成功订单 */
export async function simulateDispute(orderNo?: string): Promise<PaymentDispute> {
  if (config.payment.engineMode !== 'sandbox') {
    throw new HTTPException(403, { message: '模拟投诉仅在支付沙箱模式开放' });
  }
  let order:
    | {
        orderNo: string;
        channel: PaymentChannel;
        amount: number;
        openId: string | null;
        tenantId: number | null;
        sandbox: boolean;
      }
    | undefined;
  const base = db
    .select({
      orderNo: paymentOrders.orderNo,
      channel: paymentOrders.channel,
      amount: paymentOrders.amount,
      openId: paymentOrders.openId,
      tenantId: paymentOrders.tenantId,
      sandbox: paymentChannelConfigs.sandbox,
    })
    .from(paymentOrders)
    .innerJoin(paymentChannelConfigs, eq(paymentChannelConfigs.id, paymentOrders.channelConfigId));
  const orderTenant = tenantCondition(paymentOrders, currentUser());
  const disputeTenant = tenantCondition(paymentDisputes, currentUser());
  if (orderNo) {
    [order] = await base.where(buildWhere(eq(paymentOrders.orderNo, orderNo), orderTenant)).limit(1);
    requireRow(order, '支付订单不存在');
    if (!order.sandbox) throw new HTTPException(400, { message: '仅沙箱商户订单可模拟投诉' });
    const dup = await db.$count(
      paymentDisputes,
      buildWhere(
        and(eq(paymentDisputes.orderNo, orderNo), inArray(paymentDisputes.status, OPEN_STATUSES)),
        disputeTenant,
      ),
    );
    if (dup > 0) throw new HTTPException(400, { message: '该订单已存在未完结投诉' });
  } else {
    [order] = await base
      .where(
        buildWhere(
          and(
            eq(paymentOrders.status, 'success'),
            eq(paymentChannelConfigs.sandbox, true),
            sql`not exists (select 1 from ${paymentDisputes} where ${paymentDisputes.orderNo} = ${paymentOrders.orderNo})`,
          ),
          orderTenant,
        ),
      )
      .orderBy(desc(paymentOrders.id))
      .limit(1);
    if (!order) throw new HTTPException(400, { message: '没有可用于模拟投诉的成功订单' });
  }
  return mapDispute(await createMockDispute(order));
}
