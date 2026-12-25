/* oxlint-disable typescript/ban-ts-comment */
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
import {
  PAYMENT_METHOD_CHANNEL,
  paymentChannelContract,
  paymentNotifyLogContract,
  paymentOrderContract,
  paymentRefundContract,
  paymentStatsContract,
  type PaymentChannelConfig,
  type PaymentRefund,
  type PaymentTrendPoint,
} from '@zenith/shared/payment';
import {
  mockPaymentChannels,
  getNextPaymentChannelId,
  mockPaymentOrders,
  mockPaymentRefunds,
  mockPaymentLogs,
} from '@/mocks/data/payment';
import { mock } from '@/mocks/utils/contract';
import { requireItem, removeByIds } from '@/mocks/utils/crud';
import { mockDateTime, mockDateTimeOffset, mockDate } from '@/mocks/utils/date';
import { badRequest, conflict, notFound } from '@/mocks/utils/handlers';
import { recordMockPaymentSucceeded, recordMockRefundSucceeded } from './payment-ext';
import { publishMockWatchEvent } from '@/mocks/data/entity-watch-events';
import dayjs from 'dayjs';
import { filterByKeyword, includesKeyword, matchesFilter, withinDateRange } from '@/mocks/utils/filter';
import { createNumberedMockPaymentOrder, createNumberedMockRefund } from '@/mocks/utils/payment-numbering';

const orderIdempotencyRecords = new Map<
  string,
  { requestHash: string; result: { orderNo: string; paymentNo: string; payParams: unknown } }
>();
const mockPaymentNos = new Map<string, string>();
const isPaid = (status: string) => ['success', 'refunding', 'refunded'].includes(status);
const paymentBusinessKey = (order: { appId: number; bizType: string; bizId: string }) =>
  JSON.stringify([order.appId, order.bizType, order.bizId]);
function mockPaymentNo(order: Parameters<typeof paymentBusinessKey>[0]) {
  const key = paymentBusinessKey(order);
  if (!mockPaymentNos.has(key)) mockPaymentNos.set(key, crypto.randomUUID());
  return mockPaymentNos.get(key)!;
}

function statsOrders(query: {
  environment?: string;
  applicationId?: number;
  accountId?: number;
  channel?: string;
  payMethod?: string;
}) {
  return mockPaymentOrders.filter((o) => {
    const channel = mockPaymentChannels.find((c) => c.id === o.channelConfigId);
    const environment = channel?.sandbox ? 'sandbox' : 'production';
    return (
      environment === (query.environment ?? 'production') &&
      !o.exceptionalPayment &&
      matchesFilter(o.appId, query.applicationId) &&
      matchesFilter(o.channelAccountId, query.accountId) &&
      matchesFilter(o.channel, query.channel) &&
      matchesFilter(o.payMethod, query.payMethod)
    );
  });
}

interface MockRefundIdempotencyRecord {
  requestHash: string;
  result: { refundNo: string; status: PaymentRefund['status'] };
}

const refundIdempotencyRecords = new Map<string, MockRefundIdempotencyRecord>();

function refundRequestHash(values: { refundAmount: number; reason?: string }): string {
  return JSON.stringify({ refundAmount: values.refundAmount, reason: values.reason?.trim() || null });
}

/** Demo 模式的支付应用 → 商户配置绑定（应用 1 / 2 走微信主商户，应用 3 走支付宝沙箱） */
function demoChannelConfigId(applicationId: number): number | null {
  if (applicationId === 3) return 2;
  if (applicationId === 1 || applicationId === 2) return 1;
  return null;
}

export const paymentHandlers = [
  // ── 统计 ──
  mock(paymentStatsContract.stats, ({ query, ok }) => {
    const orders = statsOrders(query);
    const paid = orders.filter((o) => isPaid(o.status));
    const totalAmount = paid.reduce((s, o) => s + o.amount, 0);
    const successRefunds = mockPaymentRefunds.filter(
      (r) => r.status === 'success' && paid.some((o) => o.id === r.orderId),
    );
    const refundAmount = successRefunds.reduce((s, r) => s + r.refundAmount, 0);
    const orderCount = orders.length;
    const successCount = paid.length;
    const byChannel = ['wechat', 'alipay']
      .map((channel) => {
        const list = orders.filter((o) => o.channel === channel);
        const amount = list.filter((o) => isPaid(o.status)).reduce((s, o) => s + o.amount, 0);
        return { channel, count: list.length, amount };
      })
      .filter((c) => c.count > 0);
    const statusMap = new Map<string, number>();
    for (const o of orders) statusMap.set(o.status, (statusMap.get(o.status) ?? 0) + 1);
    const byPayMethodMap = new Map<string, { count: number; amount: number }>();
    for (const o of orders) {
      const cur = byPayMethodMap.get(o.payMethod) ?? { count: 0, amount: 0 };
      cur.count += 1;
      if (isPaid(o.status)) cur.amount += o.amount;
      byPayMethodMap.set(o.payMethod, cur);
    }
    const byBizTypeMap = new Map<string, { count: number; amount: number }>();
    for (const o of orders) {
      if (!isPaid(o.status)) continue;
      const cur = byBizTypeMap.get(o.bizType) ?? { count: 0, amount: 0 };
      cur.count += 1;
      cur.amount += o.amount;
      byBizTypeMap.set(o.bizType, cur);
    }
    const round1 = (n: number) => Math.round(n * 10) / 10;
    return ok({
      totalAmount,
      todayAmount: 0,
      todayCount: 0,
      orderCount,
      successCount,
      refundAmount,
      refundCount: successRefunds.length,
      successRate: orderCount > 0 ? round1((successCount / orderCount) * 100) : 0,
      refundRate: totalAmount > 0 ? round1((refundAmount / totalAmount) * 100) : 0,
      avgAmount: successCount > 0 ? Math.round(totalAmount / successCount) : 0,
      byChannel,
      byStatus: [...statusMap].map(([status, count]) => ({ status, count })),
      byPayMethod: [...byPayMethodMap].map(([payMethod, v]) => ({ payMethod, ...v })),
      byBizType: [...byBizTypeMap]
        .map(([bizType, v]) => ({ bizType, ...v }))
        .sort((a, b) => b.amount - a.amount)
        .slice(0, 10),
    });
  }),

  // ── 收款趋势（Demo 模式生成确定性合成数据，便于图表演示）──
  mock(paymentStatsContract.trend, ({ query, ok }) => {
    const days = query.days ?? 30;
    const orders = statsOrders(query).filter((o) => isPaid(o.status));
    const data: PaymentTrendPoint[] = Array.from({ length: days }, (_, i) => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - (days - 1 - i));
      const date = mockDate(d);
      const paid = orders.filter((o) => o.paidAt?.startsWith(date));
      const refunded = mockPaymentRefunds.filter(
        (r) => r.status === 'success' && r.refundedAt?.startsWith(date) && orders.some((o) => o.id === r.orderId),
      );
      return {
        date,
        amount: paid.reduce((s, o) => s + o.amount, 0),
        count: paid.length,
        refundAmount: refunded.reduce((s, r) => s + r.refundAmount, 0),
      };
    });
    return ok(data);
  }),

  // ── 渠道配置 ──
  mock(paymentChannelContract.channelsAll, ({ ok }) => ok(mockPaymentChannels)),
  mock(paymentChannelContract.channelOperationLookup, ({ ok }) =>
    ok(
      mockPaymentChannels
        .filter((config) => config.status === 'enabled')
        .map(({ id, name, channel, sandbox }) => ({ id, name, channel, sandbox })),
    ),
  ),
  mock(paymentChannelContract.channels, ({ query, ok, paginate }) => {
    const filtered = filterByKeyword(mockPaymentChannels, query.keyword, [(c) => c.name]).filter(
      (c) => matchesFilter(c.channel, query.channel) && matchesFilter(c.status, query.status),
    );
    const sortBy = query.sortBy;
    if (sortBy) {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      filtered.sort((a, b) => {
        const va = a[sortBy];
        const vb = b[sortBy];
        if (va == null && vb == null) return b.id - a.id;
        if (va == null) return 1;
        if (vb == null) return -1;
        return (
          direction *
            (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) ||
          b.id - a.id
        );
      });
    }
    return ok(paginate(filtered));
  }),
  mock(paymentChannelContract.channelDetail, ({ params, ok }) => {
    const c = requireItem(mockPaymentChannels, params.id, '不存在');
    return ok(c);
  }),
  mock(paymentChannelContract.diagnostics, ({ params, ok }) => {
    const c = requireItem(mockPaymentChannels, params.id, '支付渠道不存在');
    return ok({
      environment: c.sandbox ? 'sandbox' : 'production',
      merchantId: c.wechatMchId ?? c.alipaySellerId ?? c.unionpayMerId ?? null,
      credentialVersion: c.credentialVersion,
      signatureMode: c.sandbox
        ? 'sandbox'
        : c.wechatPublicKeyId
          ? 'public_key'
          : c.channel === 'wechat'
            ? 'certificate'
            : 'provider',
      merchantCertificateHint: c.wechatSerialNo ?? null,
      lastVerifiedCallbackAt: null,
      lastPaidAt: null,
      lastBillDate: null,
      complaintsEnabled: c.wechatComplaintsEnabled ?? false,
      complaintNotifyUrl: null,
    });
  }),
  mock(paymentChannelContract.createChannel, ({ body, ok }) => {
    const now = mockDateTime();
    const item: PaymentChannelConfig = {
      id: getNextPaymentChannelId(),
      name: body.name,
      channel: body.channel,
      channelAccountId: mockPaymentChannels.length + 1,
      credentialVersion: 1,
      status: body.status,
      isDefault: body.isDefault,
      sandbox: body.sandbox,
      notifyUrl: body.notifyUrl ?? null,
      wechatAppId: body.wechatAppId ?? null,
      wechatMchId: body.wechatMchId ?? null,
      wechatSerialNo: body.wechatSerialNo ?? null,
      wechatPlatformCert: body.wechatPlatformCert ?? null,
      hasWechatApiV3Key: Boolean(body.wechatApiV3Key),
      hasWechatPrivateKey: Boolean(body.wechatPrivateKey),
      alipayAppId: body.alipayAppId ?? null,
      alipaySellerId: body.alipaySellerId ?? null,
      alipayPublicKey: body.alipayPublicKey ?? null,
      alipaySignType: body.alipaySignType,
      alipayGateway: body.alipayGateway ?? null,
      hasAlipayPrivateKey: Boolean(body.alipayPrivateKey),
      unionpayMerId: body.unionpayMerId ?? null,
      unionpayCertId: body.unionpayCertId ?? null,
      unionpayPublicKey: body.unionpayPublicKey ?? null,
      unionpayGateway: body.unionpayGateway ?? null,
      hasUnionpayPrivateKey: Boolean(body.unionpayPrivateKey),
      remark: body.remark ?? null,
      createdAt: now,
      updatedAt: now,
    };
    mockPaymentChannels.push(item);
    return ok(item, '创建成功');
  }),
  mock(paymentChannelContract.updateChannel, ({ params, body, ok }) => {
    const c = requireItem(mockPaymentChannels, params.id, '不存在');
    const { wechatApiV3Key, wechatPrivateKey, alipayPrivateKey, unionpayPrivateKey, ...fields } = body;
    Object.assign(c, fields, { updatedAt: mockDateTime() });
    if (unionpayPrivateKey) c.hasUnionpayPrivateKey = true;
    if (wechatApiV3Key) c.hasWechatApiV3Key = true;
    if (wechatPrivateKey) c.hasWechatPrivateKey = true;
    if (alipayPrivateKey) c.hasAlipayPrivateKey = true;
    return ok(c, '更新成功');
  }),
  mock(paymentChannelContract.removeChannel, ({ params, ok }) => {
    requireItem(mockPaymentChannels, params.id, '不存在');
    removeByIds(mockPaymentChannels, [params.id]);
    return ok(null, '删除成功');
  }),

  // 渠道连通性测试（Demo 模式模拟 50ms 探测延迟，返回成功）
  mock(paymentChannelContract.testChannel, ({ params, ok }) => {
    requireItem(mockPaymentChannels, params.id, '渠道配置不存在');
    return ok({ success: true, message: '连通性测试通过（演示模式）', latencyMs: 48 }, '操作成功');
  }),

  // 设为默认渠道（同渠道互斥）
  mock(paymentChannelContract.setDefaultChannel, ({ params, ok }) => {
    const target = requireItem(mockPaymentChannels, params.id, '渠道配置不存在');
    const now = mockDateTime();
    for (const c of mockPaymentChannels) {
      if (c.channel === target.channel) c.isDefault = c.id === target.id;
    }
    target.status = 'enabled';
    target.updatedAt = now;
    return ok(target, '已设为默认');
  }),

  // ── 支付订单 ──
  mock(paymentOrderContract.orders, ({ query, ok, paginate }) => {
    const filtered = mockPaymentOrders
      .filter(
        (o) =>
          includesKeyword(query.keyword, o.orderNo, o.outTradeNo, o.bizId, o.channelTradeNo, o.subject) ||
          query.keyword === mockPaymentNos.get(paymentBusinessKey(o)),
      )
      .filter(
        (o) =>
          matchesFilter(o.channel, query.channel) &&
          matchesFilter(o.status, query.status) &&
          matchesFilter(o.bizType, query.bizType) &&
          matchesFilter(o.payMethod, query.payMethod) &&
          (query.minAmount == null || o.amount >= query.minAmount) &&
          (query.maxAmount == null || o.amount <= query.maxAmount) &&
          withinDateRange(o.createdAt, query.startTime, query.endTime),
      );
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (query.sortBy === 'amount') return direction * (a.amount - b.amount) || b.id - a.id;
      if (query.sortBy === 'paidAt' || query.sortBy === 'createdAt') {
        const left = a[query.sortBy];
        const right = b[query.sortBy];
        if (left == null || right == null) return Number(left == null) - Number(right == null) || b.id - a.id;
        return direction * left.localeCompare(right) || b.id - a.id;
      }
      return b.id - a.id;
    });
    return ok(paginate(filtered));
  }),
  mock(paymentOrderContract.createOrder, ({ body, request, ok }) => {
    const idempotencyKey = request.headers.get('idempotency-key')?.trim();
    const allocationKey = `app:${body.applicationId}:request:${idempotencyKey ?? crypto.randomUUID()}`;
    const requestHash = JSON.stringify(body);
    const existing = idempotencyKey ? orderIdempotencyRecords.get(allocationKey) : undefined;
    if (existing) {
      if (existing.requestHash !== requestHash) return conflict('同一幂等键不能用于不同支付请求', { status: 409 });
      return ok(existing.result, '下单成功');
    }
    const channel = PAYMENT_METHOD_CHANNEL[body.payMethod];
    const expectedConfigId = demoChannelConfigId(body.applicationId);
    if (
      !expectedConfigId ||
      mockPaymentChannels.find((config) => config.id === expectedConfigId)?.channel !== channel
    ) {
      return badRequest('支付应用未绑定所选支付方式对应的商户配置');
    }
    const scope = { appId: body.applicationId, bizType: body.bizType, bizId: body.bizId };
    const sameBusiness = mockPaymentOrders.filter((order) => paymentBusinessKey(order) === paymentBusinessKey(scope));
    if (sameBusiness.some((order) => isPaid(order.status))) return conflict('该业务应收已支付');
    if (sameBusiness.some((order) => order.amount !== body.amount)) return conflict('同一业务应收的金额不可变更');
    const active = sameBusiness.find((order) => ['pending', 'paying', 'unknown'].includes(order.status));
    if (active?.status === 'unknown') return conflict('渠道结果待确认');
    if (active && active.payMethod !== body.payMethod) active.status = 'closed';
    const order =
      active?.payMethod === body.payMethod
        ? active
        : createNumberedMockPaymentOrder({
            scene: 'payment.order',
            allocationKey,
            context: { requestHash },
            values: {
              channelTradeNo: null,
              bizType: body.bizType,
              bizId: body.bizId,
              subject: body.subject,
              body: body.body ?? null,
              amount: body.amount,
              currency: body.currency,
              channel,
              channelConfigId: expectedConfigId,
              channelAccountId: expectedConfigId,
              credentialVersion: 1,
              appId: body.applicationId,
              payMethod: body.payMethod,
              status: 'paying',
              userId: body.userId ?? 1,
              openId: body.openId ?? null,
              clientIp: '127.0.0.1',
              departmentId: null,
              paidAmount: null,
              feeAmount: null,
              netAmount: null,
              paidAt: null,
              expiredAt: mockDateTimeOffset(body.expireMinutes * 60 * 1000),
              errorMessage: null,
              version: 0,
            },
          });
    const orderNo = order.orderNo;
    const payParams = {
      orderNo,
      channel,
      payMethod: body.payMethod,
      codeUrl: channel === 'wechat' ? `weixin://wxpay/bizpayurl?pr=${orderNo}` : undefined,
      payUrl: channel === 'alipay' ? `https://openapi.alipaydev.com/gateway.do?out_trade_no=${orderNo}` : undefined,
    };
    const result = { orderNo, paymentNo: mockPaymentNo(scope), payParams };
    if (idempotencyKey) orderIdempotencyRecords.set(allocationKey, { requestHash, result });
    return ok(result, '下单成功');
  }),
  mock(paymentOrderContract.orderByNo, ({ params, ok }) => {
    const o = mockPaymentOrders.find((x) => x.orderNo === params.orderNo);
    return o ? ok(o) : notFound('不存在');
  }),
  mock(paymentOrderContract.orderDetail, ({ params, ok }) => {
    const o = requireItem(mockPaymentOrders, params.id, '不存在');
    return ok(o);
  }),
  mock(paymentOrderContract.orderAttempts, ({ params, ok }) => {
    const order = requireItem(mockPaymentOrders, params.id, '支付订单不存在');
    const attempts = mockPaymentOrders.filter((x) => paymentBusinessKey(x) === paymentBusinessKey(order));
    return ok({ paymentNo: mockPaymentNo(order), cancelledAt: null, attempts });
  }),
  mock(paymentOrderContract.orderDeliveries, ({ params, ok }) => {
    requireItem(mockPaymentOrders, params.id, '支付订单不存在');
    return ok([]);
  }),
  mock(paymentRefundContract.orderRefunds, ({ params, ok }) => {
    const order = requireItem(mockPaymentOrders, params.id, '订单不存在');
    const refunds = mockPaymentRefunds.filter((r) => r.orderId === order.id).sort((a, b) => b.id - a.id);
    return ok(refunds);
  }),
  mock(paymentOrderContract.queryOrder, ({ params, ok }) => {
    const o = requireItem(mockPaymentOrders, params.id, '不存在');
    if (o.status === 'paying') {
      o.status = 'success';
      o.paidAmount = o.amount;
      o.paidAt = mockDateTime();
      o.version += 1;
      o.updatedAt = mockDateTime();
      recordMockPaymentSucceeded(o);
    }
    return ok(o, '已同步');
  }),
  mock(paymentOrderContract.closeOrder, ({ params, ok }) => {
    const o = requireItem(mockPaymentOrders, params.id, '不存在');
    o.status = 'closed';
    o.version += 1;
    o.updatedAt = mockDateTime();
    publishMockWatchEvent({
      id: `payment:${o.id}:closed`,
      eventType: 'payment.closed',
      occurredAt: dayjs().toISOString(),
      sourceRef: { type: 'payment.order', key: String(o.id) },
      subjectRefs: [{ type: 'payment.order', key: String(o.id), role: 'primary' }],
      visibility: 'restricted',
      payload: { orderNo: o.orderNo, amount: o.amount, currency: o.currency },
    });
    return ok(null, '订单已关闭');
  }),

  // ── 退款 ──
  mock(paymentRefundContract.createRefund, ({ request, body, ok }) => {
    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const order = mockPaymentOrders.find((o) => o.orderNo === body.orderNo);
    if (!order) return notFound('订单不存在');
    const cacheKey = `${order.orderNo}:${idempotencyKey}`;
    const requestHash = refundRequestHash(body);
    const existing = refundIdempotencyRecords.get(cacheKey);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        return conflict('该幂等键已用于不同的退款请求', { status: 409 });
      }
      return ok(existing.result, '退款已发起');
    }
    const refund = createNumberedMockRefund({
      order,
      amount: body.refundAmount,
      reason: body.reason,
      allocationKey: `order:${order.id}:request:${idempotencyKey}`,
    });
    const refundNo = refund.refundNo;
    recordMockRefundSucceeded(refund);
    const result = { refundNo, status: refund.status };
    refundIdempotencyRecords.set(cacheKey, { requestHash, result });
    return ok(result, '退款已发起');
  }),
  mock(paymentRefundContract.refunds, ({ query, ok, paginate }) => {
    const filtered = mockPaymentRefunds.filter(
      (r) =>
        includesKeyword(query.keyword, r.refundNo, r.orderNo) &&
        matchesFilter(r.channel, query.channel) &&
        matchesFilter(r.status, query.status) &&
        matchesFilter(r.approvalStatus, query.approvalStatus) &&
        withinDateRange(r.createdAt, query.startTime, query.endTime),
    );
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (query.sortBy === 'refundAmount') return direction * (a.refundAmount - b.refundAmount) || b.id - a.id;
      if (query.sortBy === 'totalAmount') return direction * (a.totalAmount - b.totalAmount) || b.id - a.id;
      if (query.sortBy === 'refundedAt' || query.sortBy === 'createdAt') {
        const left = a[query.sortBy];
        const right = b[query.sortBy];
        if (left == null || right == null) return Number(left == null) - Number(right == null) || b.id - a.id;
        return direction * left.localeCompare(right) || b.id - a.id;
      }
      return b.id - a.id;
    });
    return ok(paginate(filtered));
  }),
  // 退款查单同步（Demo 模式将处理中退款置为成功）
  mock(paymentRefundContract.queryRefund, ({ params, ok }) => {
    const r = requireItem(mockPaymentRefunds, params.id, '退款记录不存在');
    if (r.status === 'processing' || r.status === 'pending') {
      r.status = 'success';
      r.refundedAt = mockDateTime();
      r.version += 1;
      r.updatedAt = mockDateTime();
      const order = mockPaymentOrders.find((o) => o.orderNo === r.orderNo);
      if (order) {
        order.status = r.refundAmount >= order.amount ? 'refunded' : 'success';
        order.version += 1;
      }
      recordMockRefundSucceeded(r);
    }
    return ok(r, '已同步');
  }),
  mock(paymentRefundContract.refundDetail, ({ params, ok }) => {
    const r = requireItem(mockPaymentRefunds, params.id, '不存在');
    return ok(r);
  }),
  // ── 回调日志 ──
  mock(paymentNotifyLogContract.logs, ({ query, ok, paginate }) => {
    const filtered = mockPaymentLogs.filter(
      (l) =>
        includesKeyword(query.keyword, l.orderNo) &&
        matchesFilter(l.channel, query.channel) &&
        matchesFilter(l.scene, query.scene) &&
        matchesFilter(l.signatureValid, query.signatureValid) &&
        withinDateRange(l.createdAt, query.startTime, query.endTime),
    );
    if (query.sortBy === 'createdAt') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      filtered.sort((a, b) => direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id);
    }
    return ok(paginate(filtered));
  }),
];
