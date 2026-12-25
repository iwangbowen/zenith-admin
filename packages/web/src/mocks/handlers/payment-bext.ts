/* oxlint-disable typescript/ban-ts-comment */
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
import {
  PAYMENT_MOCK_SEED_TIME,
  mockPaymentChannels,
  mockPaymentOrders,
  mockPaymentRefunds,
} from '@/mocks/data/payment';
import { mock } from '@/mocks/utils/contract';
import { mockDateTime, mockDateTimeOffset } from '@/mocks/utils/date';
import { notFound, badRequest, conflict, forbidden } from '@/mocks/utils/handlers';
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
import {
  PAYMENT_CASHIER_METHODS,
  PAYMENT_CHANNEL_LABELS,
  PAYMENT_METHOD_CHANNEL,
  paymentAppContract,
  paymentFeeRuleContract,
  paymentLinkContract,
  paymentLinkPublicContract,
  paymentMethodContract,
  paymentReportContract,
  paymentRiskRuleContract,
  paymentSettlementContract,
  paymentSharingContract,
  paymentTransferContract,
  type CreatePaymentResult,
  type PaymentApp,
  type PaymentCashierMethod,
  type PaymentCashierSession,
  type PaymentChannel,
  type PaymentFeeRule,
  type PaymentLink,
  type PaymentLinkPublic,
  type PaymentLinkStatus,
  type PaymentMethod,
  type PaymentMethodConfig,
  type PaymentReportRow,
  type PaymentRiskRule,
  type PaymentSettlementBatch,
  type PaymentSettlementItem,
  type PaymentSettlementStatus,
  type PaymentSharingOrder,
  type PaymentSharingReceiver,
  type PaymentSharingReversal,
  type PaymentTransfer,
} from '@zenith/shared/payment';
import { SEED_PAYMENT_METHOD_CONFIGS } from '@zenith/shared/seed';
import { recordMockPaymentSucceeded } from './payment-ext';
import { recordMockSystemJournal } from './payment-journals';
import { mockPaymentBankMatches, mockPaymentStatementEntries } from './payment-ext';
import { mockOAuth2Clients } from './oauth2-apps';
import { filterByKeyword, includesKeyword, matchesFilter, withinDateRange } from '@/mocks/utils/filter';
import { removeByIds, requireItem, updateItem } from '@/mocks/utils/crud';
import { mockResource } from '@/mocks/utils/resource';
import {
  allocateMockBusinessNumber,
  attachMockBusinessNumber,
  withMockNumberingTransaction,
} from '@/mocks/utils/numbering';
import { createNumberedMockPaymentOrder, mockChannelReference } from '@/mocks/utils/payment-numbering';

const SEED = PAYMENT_MOCK_SEED_TIME;
const methodConfigs: PaymentMethodConfig[] = SEED_PAYMENT_METHOD_CONFIGS.map((m) => ({
  id: m.id,
  method: m.method as PaymentMethod,
  channel: m.channel as PaymentChannel,
  label: m.label,
  icon: m.icon,
  enabled: m.enabled,
  sort: m.sort,
  createdAt: SEED,
  updatedAt: SEED,
}));
const cashierMethodSet = new Set<PaymentMethod>(PAYMENT_CASHIER_METHODS);

function getMockLinkAvailableMethods(link: PaymentLink): PaymentLinkPublic['availableMethods'] {
  const app = apps.find((item) => item.id === link.appId && item.status === 'enabled');
  if (!app) return [];
  const boundConfigIds = new Set(
    [app.wechatConfigId, app.alipayConfigId, app.unionpayConfigId].filter((id): id is number => id != null),
  );
  const enabledChannels = new Set(
    mockPaymentChannels
      .filter(
        (config) =>
          boundConfigIds.has(config.id) &&
          config.status === 'enabled' &&
          config.sandbox === (app.environment === 'sandbox'),
      )
      .map((config) => config.channel),
  );
  return methodConfigs
    .filter(
      (config) =>
        config.enabled &&
        enabledChannels.has(config.channel) &&
        cashierMethodSet.has(config.method) &&
        (!link.payMethod || config.method === link.payMethod),
    )
    .sort((a, b) => a.sort - b.sort)
    .map((config) => ({
      method: config.method as PaymentCashierMethod,
      label: config.label,
      icon: config.icon ?? null,
    }));
}

// ─── 费率规则 ─────────────────────────────────────────────────────────────────
const feeRules: PaymentFeeRule[] = [
  {
    id: 1,
    name: '微信标准费率',
    channel: 'wechat',
    payMethod: null,
    rateBps: 60,
    fixedFee: 0,
    minFee: null,
    maxFee: null,
    status: 'enabled',
    priority: 10,
    remark: '0.6%',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 2,
    name: '支付宝标准费率',
    channel: 'alipay',
    payMethod: null,
    rateBps: 55,
    fixedFee: 0,
    minFee: null,
    maxFee: 5000,
    status: 'enabled',
    priority: 10,
    remark: '0.55%，封顶 50 元',
    createdAt: SEED,
    updatedAt: SEED,
  },
];

const feeHandlers = [
  mock(paymentFeeRuleContract.list, ({ query, ok, paginate }) => {
    const filtered = feeRules.filter(
      (r) => matchesFilter(r.channel, query.channel) && matchesFilter(r.status, query.status),
    );
    const sortBy = query.sortBy;
    if (sortBy) {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      filtered.sort((a, b) => {
        const va = a[sortBy];
        const vb = b[sortBy];
        if (va == null && vb == null) return b.priority - a.priority || b.id - a.id;
        if (va == null) return 1;
        if (vb == null) return -1;
        return (
          direction *
            (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) ||
          b.priority - a.priority ||
          b.id - a.id
        );
      });
      return ok(paginate(filtered));
    }
    return ok(paginate([...filtered].sort((a, b) => b.priority - a.priority)));
  }),
  ...mockResource(paymentFeeRuleContract, {
    store: feeRules,
    notFound: '费率规则不存在',
    create: (body, id, now): PaymentFeeRule => ({
      id,
      name: body.name,
      channel: body.channel,
      payMethod: body.payMethod ?? null,
      rateBps: body.rateBps,
      fixedFee: body.fixedFee,
      minFee: body.minFee ?? null,
      maxFee: body.maxFee ?? null,
      status: body.status,
      priority: body.priority,
      remark: body.remark ?? null,
      createdAt: now,
      updatedAt: now,
    }),
    exclude: ['list', 'remove'],
  }),
  mock(paymentFeeRuleContract.remove, ({ params, ok }) => {
    const deleted = removeByIds(feeRules, [params.id]);
    if (deleted === 0) return notFound('费率规则不存在');
    return ok(null, '删除成功');
  }),
];

// ─── 结算批次 ─────────────────────────────────────────────────────────────────
const settlements: PaymentSettlementBatch[] = [
  {
    id: 1,
    batchNo: 'SETTLE1700000000001',
    channel: 'wechat',
    appId: 1,
    channelConfigId: 1,
    currency: 'CNY',
    periodStart: '2024-01-01',
    periodEnd: '2024-01-07',
    status: 'settled',
    orderCount: 12,
    grossAmount: 158800,
    feeAmount: 953,
    refundAmount: 1900,
    sharingAmount: 0,
    netAmount: 155947,
    settledAt: SEED,
    failureReason: null,
    payoutReference: 'MOCK-PAYOUT-001',
    version: 1,
    remark: '首周结算',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 2,
    batchNo: 'SETTLE1700000000002',
    channel: 'alipay',
    appId: 3,
    channelConfigId: 2,
    currency: 'CNY',
    periodStart: '2024-01-08',
    periodEnd: '2024-01-14',
    status: 'pending',
    orderCount: 8,
    grossAmount: 88800,
    feeAmount: 488,
    refundAmount: 0,
    sharingAmount: 0,
    netAmount: 88312,
    settledAt: null,
    failureReason: null,
    payoutReference: null,
    version: 0,
    remark: null,
    createdAt: SEED,
    updatedAt: SEED,
  },
];
let nextSettlementId = 3;
interface MockSettlementLine {
  id: number;
  journalLineId: number;
  amount: string;
  appId: number;
  channelConfigId: number;
  currency: string;
  postedDate: string;
  batchId: number | null;
  createdAt: string;
}
const mockSettlementLines: MockSettlementLine[] = [
  {
    id: 1,
    journalLineId: 10001,
    amount: '155947',
    appId: 1,
    channelConfigId: 1,
    currency: 'CNY',
    postedDate: '2024-01-03',
    batchId: 1,
    createdAt: SEED,
  },
  {
    id: 2,
    journalLineId: 10002,
    amount: '88312',
    appId: 3,
    channelConfigId: 2,
    currency: 'CNY',
    postedDate: '2024-01-10',
    batchId: 2,
    createdAt: SEED,
  },
  {
    id: 3,
    journalLineId: 10003,
    amount: '1900',
    appId: 1,
    channelConfigId: 1,
    currency: 'CNY',
    postedDate: '2024-01-15',
    batchId: null,
    createdAt: SEED,
  },
];
for (const batch of settlements) {
  batch.receivedAmount = batch.status === 'settled' ? batch.netAmount : 0;
  batch.paidOutAt = batch.settledAt ?? null;
}
const TRANSITIONS: Record<PaymentSettlementStatus, PaymentSettlementStatus[]> = {
  pending: ['settling'],
  settling: ['failed'],
  paid_out: [],
  partially_received: [],
  settled: [],
  failed: [],
};
const payoutEntries = new Map<number, number>();

export function updateMockSettlementReceipts() {
  for (const batch of settlements) {
    const entryId = payoutEntries.get(batch.id);
    if (!entryId) continue;
    const total = mockPaymentBankMatches
      .filter((row) => row.settlementEntryId === entryId)
      .reduce((sum, row) => sum + Number(row.amount), 0);
    if (!total || total === batch.receivedAmount) continue;
    batch.receivedAmount = total;
    batch.status = total === batch.netAmount ? 'settled' : 'partially_received';
    batch.settledAt = batch.status === 'settled' ? mockDateTime() : null;
    batch.version += 1;
  }
}
export { settlements as mockPaymentSettlements, mockSettlementLines };

const settlementHandlers = [
  mock(paymentSettlementContract.list, ({ query, ok, paginate }) => {
    const filtered = settlements.filter(
      (s) => matchesFilter(s.channel, query.channel) && matchesFilter(s.status, query.status),
    );
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (query.sortBy === 'grossAmount') return direction * (a.grossAmount - b.grossAmount) || b.id - a.id;
      if (query.sortBy === 'netAmount') return direction * (a.netAmount - b.netAmount) || b.id - a.id;
      if (query.sortBy === 'orderCount') return direction * (a.orderCount - b.orderCount) || b.id - a.id;
      if (query.sortBy === 'createdAt') return direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id;
      return b.id - a.id;
    });
    return ok(paginate(filtered));
  }),
  mock(paymentSettlementContract.items, ({ params, ok }) => {
    const batchId = params.id;
    requireItem(settlements, batchId, '结算批次不存在');
    const items: PaymentSettlementItem[] = mockSettlementLines
      .filter((line) => line.batchId === batchId)
      .map((line) => ({
        id: line.id,
        batchId,
        journalLineId: line.journalLineId,
        amount: line.amount,
        appId: line.appId,
        channelConfigId: line.channelConfigId,
        currency: line.currency,
        createdAt: line.createdAt,
      }));
    return ok(items);
  }),
  mock(paymentSettlementContract.detail, ({ params, ok }) => {
    const s = requireItem(settlements, params.id, '结算批次不存在');
    return ok(s);
  }),
  mock(paymentSettlementContract.generate, ({ body, ok }) => {
    const config = mockPaymentChannels.find((item) => item.id === body.channelConfigId && item.status === 'enabled');
    const app = apps.find((item) => item.id === body.applicationId && item.status === 'enabled');
    const appConfigIds = [app?.wechatConfigId, app?.alipayConfigId, app?.unionpayConfigId];
    if (!config || !app || !appConfigIds.includes(config.id))
      return badRequest('支付应用或商户配置不存在、未启用或未绑定');
    const availableLines = mockSettlementLines.filter(
      (line) =>
        line.batchId == null &&
        line.appId === body.applicationId &&
        line.channelConfigId === body.channelConfigId &&
        line.currency === body.currency &&
        line.postedDate >= body.periodStart &&
        line.postedDate <= body.periodEnd,
    );
    if (availableLines.length === 0) return badRequest('该账期没有未结算的可用资金分录');
    const netBigInt = availableLines.reduce((sum, line) => sum + BigInt(line.amount), 0n);
    if (netBigInt <= 0n || netBigInt > BigInt(Number.MAX_SAFE_INTEGER)) return badRequest('该账期可结算净额无效');
    const netAmount = Number(netBigInt);
    const item = withMockNumberingTransaction(() => {
      const batchNo = allocateMockBusinessNumber({
        scene: 'payment.settlement',
        tenantId: null,
        allocationKey: crypto.randomUUID(),
      });
      const batchId = nextSettlementId++;
      const now = mockDateTime();
      const item: PaymentSettlementBatch = {
        id: batchId,
        batchNo,
        channel: config.channel,
        appId: body.applicationId,
        channelConfigId: body.channelConfigId,
        currency: body.currency,
        periodStart: body.periodStart,
        periodEnd: body.periodEnd,
        status: 'pending',
        orderCount: availableLines.length,
        grossAmount: netAmount,
        feeAmount: 0,
        refundAmount: 0,
        sharingAmount: 0,
        netAmount,
        settledAt: null,
        paidOutAt: null,
        receivedAmount: 0,
        failureReason: null,
        payoutReference: null,
        version: 0,
        remark: body.remark ?? null,
        createdAt: now,
        updatedAt: now,
      };
      availableLines.forEach((line) => {
        line.batchId = batchId;
        line.createdAt = now;
      });
      settlements.push(item);
      attachMockBusinessNumber({
        scene: 'payment.settlement',
        tenantId: null,
        number: batchNo,
        businessKey: String(item.id),
      });
      return item;
    }, [settlements, mockSettlementLines]);
    return ok(item, '生成成功');
  }),
  mock(paymentSettlementContract.transition, ({ params, body, ok }) => {
    const s = requireItem(settlements, params.id, '结算批次不存在');
    const { status, failureReason } = body;
    if (!TRANSITIONS[s.status].includes(status)) return badRequest(`不允许从「${s.status}」流转到「${status}」`);
    if (status === 'failed' && !failureReason?.trim()) return badRequest('标记结算失败时必须填写失败原因');
    s.status = status;
    s.failureReason = status === 'failed' ? failureReason!.trim() : null;
    s.version += 1;
    s.updatedAt = mockDateTime();
    return ok(s, '操作成功');
  }),
  mock(paymentSettlementContract.payoutCandidates, ({ params, ok }) => {
    const batch = requireItem(settlements, params.id, '结算批次不存在');
    return ok(
      mockPaymentStatementEntries
        .filter(
          (x) =>
            x.type === 'settlement' &&
            x.direction === 'out' &&
            x.reference &&
            x.applicationId === batch.appId &&
            Number(x.amount) === batch.netAmount,
        )
        .map((x) => ({
          entryId: x.id,
          amount: x.amount,
          reference: x.reference!,
          occurredAt: x.occurredAt,
          statementId: x.statementId,
          billDate: x.occurredAt.slice(0, 10),
          attached: payoutEntries.get(batch.id) === x.id,
        })),
    );
  }),
  mock(paymentSettlementContract.confirmPayout, ({ params, body, ok }) => {
    const batch = requireItem(settlements, params.id, '结算批次不存在');
    if (payoutEntries.get(batch.id) === body.entryId) return ok(batch);
    const entry = mockPaymentStatementEntries.find(
      (x) =>
        x.id === body.entryId &&
        x.type === 'settlement' &&
        x.direction === 'out' &&
        x.applicationId === batch.appId &&
        Number(x.amount) === batch.netAmount,
    );
    if (batch.status !== 'settling' || !entry || [...payoutEntries.values()].includes(entry.id))
      return conflict('出款证据不可用');
    payoutEntries.set(batch.id, entry.id);
    batch.status = 'paid_out';
    batch.paidOutAt = entry.occurredAt;
    batch.payoutReference = entry.reference;
    batch.version += 1;
    updateMockSettlementReceipts();
    return ok(batch);
  }),
  mock(paymentSettlementContract.remove, ({ params, ok }) => {
    const item = requireItem(settlements, params.id, '结算批次不存在');
    if (item.status !== 'pending') return badRequest('只有未开始的结算批次可以删除');
    mockSettlementLines.forEach((line) => {
      if (line.batchId === item.id) line.batchId = null;
    });
    removeByIds(settlements, [params.id]);
    return ok(null, '删除成功');
  }),
];

// ─── 分账（接收方 + 分账单）────────────────────────────────────────────────────
const receivers: PaymentSharingReceiver[] = [
  {
    id: 1,
    name: '合作商户 A',
    receiverType: 'merchant',
    account: '1600000001',
    ratioBps: 1000,
    autoShare: true,
    status: 'enabled',
    remark: '10% 分成',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 2,
    name: '推广个人 B',
    receiverType: 'personal',
    account: 'oXYZ888',
    ratioBps: 500,
    autoShare: false,
    status: 'enabled',
    remark: '5% 分成',
    createdAt: SEED,
    updatedAt: SEED,
  },
];
let nextReceiverId = 3;
const sharingOrders: PaymentSharingOrder[] = [
  {
    id: 1,
    sharingNo: 'SHR1700000000001',
    orderNo: 'PAY1700000000001',
    receiverId: 1,
    receiverName: '合作商户 A',
    amount: 990,
    status: 'success',
    channelSharingNo: 'WXSHARE202401010001',
    version: 0,
    finishedAt: SEED,
    remark: null,
    createdAt: SEED,
    updatedAt: SEED,
  },
];
let nextSharingOrderId = 2;
const sharingReversals: PaymentSharingReversal[] = [
  {
    id: 1,
    reversalNo: 'SHRR1700000000001',
    sharingOrderId: 1,
    sharingNo: 'SHR1700000000001',
    orderNo: 'PAY1700000000001',
    amount: 990,
    status: 'failed',
    channelReversalNo: null,
    reason: '演示冲正失败记录',
    attempts: 1,
    queryAttempts: 1,
    version: 1,
    errorMessage: '渠道返回原分账单状态不可冲正',
    finishedAt: SEED,
    createdAt: SEED,
    updatedAt: SEED,
  },
];
let nextSharingReversalId = 2;
export {
  receivers as mockPaymentSharingReceivers,
  sharingOrders as mockPaymentSharingOrders,
  sharingReversals as mockPaymentSharingReversals,
};
const sharingReversalIdempotency = new Map<string, { requestHash: string; reversalId: number }>();

const sharingHandlers = [
  mock(paymentSharingContract.receivers, ({ query, ok, paginate }) => {
    const filtered = filterByKeyword(receivers, query.keyword, [(r) => r.name]).filter((r) =>
      matchesFilter(r.status, query.status),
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
      return ok(paginate(filtered));
    }
    return ok(paginate([...filtered].reverse()));
  }),
  mock(paymentSharingContract.receiverDetail, ({ params, ok }) => {
    const r = requireItem(receivers, params.id, '分账接收方不存在');
    return ok(r);
  }),
  mock(paymentSharingContract.createReceiver, ({ body, ok }) => {
    const now = mockDateTime();
    const item: PaymentSharingReceiver = {
      id: nextReceiverId++,
      name: body.name,
      receiverType: body.receiverType,
      account: body.account,
      ratioBps: body.ratioBps ?? null,
      autoShare: body.autoShare,
      status: body.status,
      remark: body.remark ?? null,
      createdAt: now,
      updatedAt: now,
    };
    receivers.push(item);
    return ok(item, '创建成功');
  }),
  mock(paymentSharingContract.updateReceiver, ({ params, body, ok }) => {
    const r = updateItem(receivers, params.id, body, { notFoundMessage: '分账接收方不存在', now: mockDateTime });
    return ok(r, '更新成功');
  }),
  mock(paymentSharingContract.removeReceiver, ({ params, ok }) => {
    const deleted = removeByIds(receivers, [params.id]);
    if (deleted === 0) return notFound('分账接收方不存在');
    return ok(null, '删除成功');
  }),
  mock(paymentSharingContract.orders, ({ query, ok, paginate }) => {
    const filtered = filterByKeyword(sharingOrders, query.keyword, [(o) => o.orderNo]).filter(
      (o) => matchesFilter(o.status, query.status) && matchesFilter(o.receiverId, query.receiverId),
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
      return ok(paginate(filtered));
    }
    return ok(paginate([...filtered].reverse()));
  }),
  mock(paymentSharingContract.orderDetail, ({ params, ok }) => {
    return ok(requireItem(sharingOrders, params.id, '分账单不存在', { status: 404 }));
  }),
  mock(paymentSharingContract.dispatch, ({ body, ok }) => {
    const order = mockPaymentOrders.find((o) => o.orderNo === body.orderNo);
    if (!order) return notFound('支付订单不存在');
    if (!['success', 'refunding', 'refunded'].includes(order.status)) return badRequest('仅支付成功的订单可发起分账');
    const receiver = requireItem(receivers, body.receiverId, '分账接收方不存在');
    if (receiver.status !== 'enabled') return badRequest('分账接收方已停用');
    const paid = order.paidAmount ?? order.amount;
    const amount = body.amount ?? (receiver.ratioBps != null ? Math.round((paid * receiver.ratioBps) / 10000) : 0);
    if (amount <= 0) return badRequest('分账金额必须大于 0');
    if (amount > paid) return badRequest('分账金额不能超过订单实付金额');
    const item = withMockNumberingTransaction(() => {
      const sharingNo = allocateMockBusinessNumber({
        scene: 'payment.sharing',
        tenantId: null,
        allocationKey: crypto.randomUUID(),
        context: { orderId: order.id, receiverId: receiver.id },
      });
      const now = mockDateTime();
      const item: PaymentSharingOrder = {
        id: nextSharingOrderId++,
        sharingNo,
        orderNo: body.orderNo,
        receiverId: receiver.id,
        receiverName: receiver.name,
        amount,
        status: 'success',
        channelSharingNo: mockChannelReference('CHANNELSHR'),
        version: 0,
        finishedAt: now,
        remark: body.remark ?? null,
        createdAt: now,
        updatedAt: now,
      };
      sharingOrders.push(item);
      attachMockBusinessNumber({
        scene: 'payment.sharing',
        tenantId: null,
        number: sharingNo,
        businessKey: String(item.id),
      });
      return item;
    }, [sharingOrders]);
    return ok(item, '分账已发起');
  }),
  mock(paymentSharingContract.reversals, ({ query, ok, paginate }) => {
    const filtered = sharingReversals.filter(
      (record) =>
        matchesFilter(record.sharingOrderId, query.sharingOrderId) &&
        matchesFilter(record.status, query.status) &&
        withinDateRange(record.createdAt, query.startTime, query.endTime),
    );
    return ok(paginate([...filtered].reverse()));
  }),
  mock(paymentSharingContract.reversalDetail, ({ params, ok }) => {
    const reversal = requireItem(sharingReversals, params.id, '分账冲正单不存在');
    return ok(reversal);
  }),
  mock(paymentSharingContract.reverse, ({ params, request, body, ok }) => {
    const sharingOrderId = params.id;
    const sharingOrder = requireItem(sharingOrders, sharingOrderId, '分账单不存在', { status: 404 });
    if (sharingOrder.status !== 'success') return badRequest('仅分账成功的分账单可冲正', { status: 400 });
    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const reason = body.reason;
    const requestHash = JSON.stringify({ sharingOrderId, reason });
    const mapKey = `${sharingOrderId}:${idempotencyKey}`;
    const previous = sharingReversalIdempotency.get(mapKey);
    if (previous) {
      if (previous.requestHash !== requestHash) return conflict('同一幂等键不能用于不同冲正请求', { status: 409 });
      const existing = sharingReversals.find((record) => record.id === previous.reversalId);
      return existing ? ok(existing, '冲正已受理') : conflict('幂等记录对应的冲正单不存在', { status: 409 });
    }
    const now = mockDateTime();
    const reversal: PaymentSharingReversal = {
      id: nextSharingReversalId++,
      reversalNo: `SHRR${Date.now()}`,
      sharingOrderId,
      sharingNo: sharingOrder.sharingNo,
      orderNo: sharingOrder.orderNo,
      amount: sharingOrder.amount,
      status: 'processing',
      channelReversalNo: null,
      reason,
      attempts: 1,
      queryAttempts: 0,
      version: 0,
      errorMessage: null,
      finishedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    sharingReversals.push(reversal);
    sharingReversalIdempotency.set(mapKey, { requestHash, reversalId: reversal.id });
    return ok(reversal, '冲正已受理');
  }),
  mock(paymentSharingContract.queryReversal, ({ params, ok }) => {
    const reversal = requireItem(sharingReversals, params.id, '分账冲正单不存在', { status: 404 });
    reversal.queryAttempts += 1;
    reversal.version += 1;
    reversal.updatedAt = mockDateTime();
    if (reversal.status === 'processing' || reversal.status === 'unknown') {
      reversal.status = 'success';
      reversal.channelReversalNo = `WXSHRR${Date.now()}`;
      reversal.errorMessage = null;
      reversal.finishedAt = reversal.updatedAt;
      const sharingOrder = sharingOrders.find((record) => record.id === reversal.sharingOrderId);
      if (sharingOrder) {
        sharingOrder.status = 'reversed';
        sharingOrder.version += 1;
        sharingOrder.updatedAt = reversal.updatedAt;
      }
    }
    return ok(reversal, '查单完成');
  }),
];

// ─── 支付链接 ─────────────────────────────────────────────────────────────────
const links: PaymentLink[] = [
  {
    id: 1,
    linkNo: 'LINK1700000000001',
    token: 'demotoken0000000000000000000001',
    appId: 1,
    subject: '会员年费收款',
    amount: 9900,
    payMethod: 'wechat_native',
    bizType: 'membership',
    maxUses: null,
    usedCount: 3,
    reservedCount: 0,
    expiredAt: null,
    status: 'active',
    remark: '演示固定金额链接',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 2,
    linkNo: 'LINK1700000000002',
    token: 'demotoken0000000000000000000002',
    appId: 2,
    subject: '自由打赏',
    amount: null,
    payMethod: null,
    bizType: 'general',
    maxUses: 100,
    usedCount: 12,
    reservedCount: 0,
    expiredAt: null,
    status: 'active',
    remark: '用户自填金额',
    createdAt: SEED,
    updatedAt: SEED,
  },
];
let nextLinkId = 3;
let nextLinkToken = 3;
const cashierSessions = new Map<string, PaymentCashierSession>();
let nextCashierSessionId = 1;

function computeLinkStatus(l: PaymentLink): PaymentLinkStatus {
  if (l.status === 'disabled') return 'disabled';
  if (l.expiredAt && new Date(l.expiredAt).getTime() < Date.now()) return 'expired';
  if (l.maxUses != null && l.usedCount + l.reservedCount >= l.maxUses) return 'expired';
  return 'active';
}

const linkHandlers = [
  mock(paymentLinkContract.list, ({ query, ok, paginate }) => {
    const filtered = filterByKeyword(links, query.keyword, [(l) => l.subject]).filter((l) =>
      matchesFilter(computeLinkStatus(l), query.status),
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
      return ok(paginate(filtered.map((l) => ({ ...l, status: computeLinkStatus(l) }))));
    }
    return ok(paginate([...filtered].reverse().map((l) => ({ ...l, status: computeLinkStatus(l) }))));
  }),
  mock(paymentLinkContract.detail, ({ params, ok }) => {
    const l = links.find((x) => x.id === params.id);
    return l ? ok({ ...l, status: computeLinkStatus(l) }) : notFound('支付链接不存在');
  }),
  mock(paymentLinkContract.create, ({ body, ok }) => {
    const app = apps.find((item) => item.id === body.applicationId && item.status === 'enabled');
    if (!app) return badRequest('支付应用不存在或已停用');
    const now = mockDateTime();
    const item: PaymentLink = {
      id: nextLinkId++,
      linkNo: '',
      token: `demotoken${String(nextLinkToken++).padStart(23, '0')}`,
      appId: app.id,
      subject: body.subject,
      amount: body.amount ?? null,
      payMethod: body.payMethod ?? null,
      bizType: body.bizType,
      maxUses: body.maxUses ?? null,
      usedCount: 0,
      reservedCount: 0,
      expiredAt: body.expiredAt ?? null,
      status: body.status === 'disabled' ? 'disabled' : 'active',
      remark: body.remark ?? null,
      createdAt: now,
      updatedAt: now,
    };
    if (getMockLinkAvailableMethods(item).length === 0) {
      return badRequest(item.payMethod ? '所选固定支付方式当前不可用' : '支付应用当前没有可用的公开收银台支付方式');
    }
    withMockNumberingTransaction(() => {
      item.linkNo = allocateMockBusinessNumber({
        scene: 'payment.link',
        tenantId: null,
        allocationKey: crypto.randomUUID(),
      });
      links.push(item);
      attachMockBusinessNumber({
        scene: 'payment.link',
        tenantId: null,
        number: item.linkNo,
        businessKey: String(item.id),
      });
    }, [links]);
    return ok(item, '创建成功');
  }),
  mock(paymentLinkContract.update, ({ params, body, ok }) => {
    const l = requireItem(links, params.id, '支付链接不存在');
    const next: PaymentLink = { ...l, ...body, updatedAt: mockDateTime() };
    if (next.maxUses != null && next.maxUses < next.usedCount + next.reservedCount) {
      return badRequest('使用上限不能小于已核销次数与有效预占次数之和');
    }
    if (getMockLinkAvailableMethods(next).length === 0) {
      return badRequest(next.payMethod ? '所选固定支付方式当前不可用' : '支付应用当前没有可用的公开收银台支付方式');
    }
    Object.assign(l, next);
    return ok({ ...l, status: computeLinkStatus(l) }, '更新成功');
  }),
  mock(paymentLinkContract.rotateToken, ({ params, ok }) => {
    const l = requireItem(links, params.id, '支付链接不存在');
    l.token = `demotoken${Date.now()}`;
    l.updatedAt = mockDateTime();
    return ok({ ...l, status: computeLinkStatus(l) }, 'token 已重置');
  }),
  mock(paymentLinkContract.remove, ({ params, ok }) => {
    const deleted = removeByIds(links, [params.id]);
    if (deleted === 0) return notFound('支付链接不存在');
    return ok(null, '删除成功');
  }),
  mock(paymentLinkPublicContract.detail, ({ params, ok }) => {
    const l = links.find((x) => x.token === params.token);
    if (!l) return notFound('支付链接不存在或已删除');
    const data: PaymentLinkPublic = {
      token: l.token,
      subject: l.subject,
      amount: l.amount,
      payMethod: l.payMethod,
      bizType: l.bizType,
      status: computeLinkStatus(l),
      expiredAt: l.expiredAt,
      remainingUses: l.maxUses != null ? Math.max(0, l.maxUses - l.usedCount - l.reservedCount) : null,
      availableMethods: getMockLinkAvailableMethods(l),
    };
    return ok(data);
  }),
  mock(paymentLinkPublicContract.pay, ({ params, body, request, ok }) => {
    const l = links.find((x) => x.token === params.token);
    if (!l) return notFound('支付链接不存在或已删除');
    const status = computeLinkStatus(l);
    if (status === 'disabled') return badRequest('该支付链接已停用');
    if (status === 'expired') return badRequest('该支付链接已过期或已达使用上限');
    const amount = l.amount ?? body.amount;
    if (!amount || amount <= 0) return badRequest('请输入有效的支付金额');
    const payMethod = l.payMethod ?? body.payMethod;
    if (!payMethod) return badRequest('请选择支付方式');
    const availableMethod = getMockLinkAvailableMethods(l).find((item) => item.method === payMethod);
    if (!availableMethod) return badRequest('该支付方式当前未启用或不属于此收款链接');
    if (l.maxUses != null && l.usedCount + l.reservedCount >= l.maxUses)
      return badRequest('该支付链接已过期或已达使用上限');
    const channel = PAYMENT_METHOD_CHANNEL[payMethod];
    const sessionToken = `${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    const sessionId = nextCashierSessionId++;
    const now = mockDateTime();
    const expiresAt = mockDateTimeOffset(30 * 60 * 1000);
    const consumesUseSlot = l.maxUses != null;
    const order = withMockNumberingTransaction(() => {
      const order = createNumberedMockPaymentOrder({
        scene: 'payment.order',
        allocationKey: `app:${l.appId}:request:${sessionToken}`,
        values: {
          channelTradeNo: null,
          bizType: l.bizType,
          bizId: `link:${l.id}:session:${sessionId}`,
          subject: l.subject,
          body: null,
          amount,
          currency: 'CNY',
          channel,
          channelConfigId: channel === 'wechat' ? 1 : 2,
          channelAccountId: channel === 'wechat' ? 1 : 2,
          credentialVersion: 1,
          appId: l.appId,
          payMethod,
          status: 'paying',
          userId: null,
          openId: body.openId ?? null,
          clientIp: '127.0.0.1',
          departmentId: null,
          paidAmount: null,
          feeAmount: null,
          netAmount: null,
          paidAt: null,
          expiredAt: expiresAt,
          errorMessage: null,
          version: 0,
        },
      });
      if (consumesUseSlot) l.reservedCount += 1;
      l.updatedAt = now;
      return order;
    }, [mockPaymentOrders, links]);
    const orderNo = order.orderNo;
    const payParams: CreatePaymentResult = {
      orderNo,
      channel,
      payMethod,
      codeUrl: channel === 'wechat' ? `weixin://wxpay/bizpayurl?pr=${orderNo}` : undefined,
      payUrl: channel === 'alipay' ? `https://openapi.alipaydev.com/gateway.do?out_trade_no=${orderNo}` : undefined,
      expiredAt: expiresAt,
    };
    const returnUrl = new URL(`/public/payment/link/${encodeURIComponent(l.token)}`, request.url);
    returnUrl.searchParams.set('session', sessionToken);
    const session: PaymentCashierSession = {
      sessionToken,
      linkId: l.id,
      appId: l.appId,
      orderNo,
      payMethod: availableMethod.method,
      amount,
      status: 'processing',
      useSlotStatus: consumesUseSlot ? 'reserved' : 'none',
      payParams,
      returnUrl: returnUrl.toString(),
      errorMessage: null,
      expiresAt,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    cashierSessions.set(sessionToken, session);
    return ok(session, '收银台会话已创建');
  }),
  mock(paymentLinkPublicContract.session, ({ params, ok }) => {
    const link = links.find((item) => item.token === params.token);
    const session = cashierSessions.get(params.sessionToken);
    if (!link || !session || session.linkId !== link.id) return notFound('收银台会话不存在或已失效');
    const previousStatus = session.status;
    const previousError = session.errorMessage ?? null;
    const order = session.orderNo
      ? mockPaymentOrders.find((item) => item.orderNo === session.orderNo && item.appId === session.appId)
      : undefined;
    if (order?.status === 'paying' && Date.now() - new Date(order.createdAt.replace(' ', 'T')).getTime() > 15000) {
      order.status = 'success';
      order.paidAmount = order.amount;
      order.paidAt = mockDateTime();
      order.version += 1;
      order.updatedAt = mockDateTime();
      recordMockPaymentSucceededFromLink(order);
    }
    if (order?.status === 'success' || order?.status === 'refunding' || order?.status === 'refunded') {
      session.status = 'succeeded';
      if (session.useSlotStatus === 'reserved') {
        link.reservedCount = Math.max(0, link.reservedCount - 1);
        link.usedCount += 1;
        session.useSlotStatus = 'consumed';
        link.updatedAt = mockDateTime();
      }
    } else if (order?.status === 'failed' || order?.status === 'closed') {
      session.status = 'failed';
      if (session.useSlotStatus === 'reserved') {
        link.reservedCount = Math.max(0, link.reservedCount - 1);
        session.useSlotStatus = 'released';
        link.updatedAt = mockDateTime();
      }
    } else if (order?.status === 'unknown') session.status = 'unknown';
    else if (new Date(session.expiresAt.replace(' ', 'T')).getTime() <= Date.now()) {
      session.status = 'expired';
      if (session.useSlotStatus === 'reserved') {
        link.reservedCount = Math.max(0, link.reservedCount - 1);
        session.useSlotStatus = 'released';
        link.updatedAt = mockDateTime();
      }
    } else if (order?.status === 'paying') session.status = 'processing';
    session.errorMessage = order?.errorMessage ?? null;
    if (session.status !== previousStatus || session.errorMessage !== previousError) {
      session.version += 1;
      session.updatedAt = mockDateTime();
    }
    return ok({ ...session });
  }),
];

/** 收银台演示支付成功：走统一 mock 履约（Journal / 事件 / Open Platform Webhook）。 */
function recordMockPaymentSucceededFromLink(order: (typeof mockPaymentOrders)[number]) {
  recordMockPaymentSucceeded(order);
}

// ─── 支付应用（App 维度）───────────────────────────────────────────────────────
const apps: PaymentApp[] = [
  {
    id: 1,
    name: '官网商城',
    openClientId: 1,
    openClientKey: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    openClientName: '示例应用（授权码模式）',
    environment: 'production',
    status: 'enabled',
    wechatConfigId: 1,
    wechatConfigName: '微信主配置',
    alipayConfigId: null,
    alipayConfigName: null,
    unionpayConfigId: null,
    unionpayConfigName: null,
    remark: '官网下单应用',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 2,
    name: '内部支付服务',
    openClientId: 2,
    openClientKey: 'f0e1d2c3-b4a5-6789-0abc-de1234567891',
    openClientName: '内部服务（客户端凭证）',
    environment: 'production',
    status: 'enabled',
    wechatConfigId: 1,
    wechatConfigName: '微信主配置',
    alipayConfigId: null,
    alipayConfigName: null,
    unionpayConfigId: null,
    unionpayConfigName: null,
    remark: null,
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 3,
    name: '沙箱收银台',
    openClientId: 4,
    openClientKey: 'sandbox-pay-1234-5678-9abc-def012345678',
    openClientName: '沙箱支付服务',
    environment: 'sandbox',
    status: 'enabled',
    wechatConfigId: null,
    wechatConfigName: null,
    alipayConfigId: 2,
    alipayConfigName: '支付宝主商户',
    unionpayConfigId: null,
    unionpayConfigName: null,
    remark: '支付宝沙箱演示应用',
    createdAt: SEED,
    updatedAt: SEED,
  },
];
let nextAppId = 4;

function fillPaymentAppConfigNames(app: PaymentApp) {
  const openClient = mockOAuth2Clients.find((client) => client.id === app.openClientId);
  const wechat = app.wechatConfigId ? mockPaymentChannels.find((c) => c.id === app.wechatConfigId) : null;
  const alipay = app.alipayConfigId ? mockPaymentChannels.find((c) => c.id === app.alipayConfigId) : null;
  const unionpay = app.unionpayConfigId ? mockPaymentChannels.find((c) => c.id === app.unionpayConfigId) : null;
  app.openClientKey = openClient?.clientId ?? app.openClientKey;
  app.openClientName = openClient?.name ?? app.openClientName;
  app.environment = openClient?.environment ?? app.environment;
  app.wechatConfigName = app.wechatConfigName ?? wechat?.name ?? null;
  app.alipayConfigName = app.alipayConfigName ?? alipay?.name ?? null;
  app.unionpayConfigName = app.unionpayConfigName ?? unionpay?.name ?? null;
  if (!app.wechatConfigId) app.wechatConfigName = null;
  if (!app.alipayConfigId) app.alipayConfigName = null;
  if (!app.unionpayConfigId) app.unionpayConfigName = null;
  return app;
}

const appHandlers = [
  mock(paymentAppContract.list, ({ query, ok, paginate }) => {
    const filtered = filterByKeyword(apps, query.keyword, [
      (a) => a.name,
      (a) => a.openClientKey,
      (a) => a.openClientName,
    ]).filter((a) => matchesFilter(a.status, query.status));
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
      return ok(paginate(filtered.map((a) => fillPaymentAppConfigNames({ ...a }))));
    }
    return ok(paginate([...filtered].reverse().map((a) => fillPaymentAppConfigNames({ ...a }))));
  }),
  mock(paymentAppContract.detail, ({ params, ok }) => {
    const app = apps.find((x) => x.id === params.id);
    return app ? ok(fillPaymentAppConfigNames({ ...app })) : notFound('支付应用不存在');
  }),
  mock(paymentAppContract.create, ({ body, ok }) => {
    const openClient = mockOAuth2Clients.find((client) => client.id === body.openClientId);
    if (
      !openClient ||
      openClient.status !== 'enabled' ||
      openClient.reviewStatus !== 'approved' ||
      openClient.isPublic ||
      !openClient.signEnabled
    ) {
      return badRequest('所选开放客户端不可用于支付接入');
    }
    const now = mockDateTime();
    const item: PaymentApp = {
      id: nextAppId++,
      name: body.name,
      openClientId: openClient.id,
      openClientKey: openClient.clientId,
      openClientName: openClient.name,
      environment: openClient.environment,
      status: body.status,
      wechatConfigId: body.wechatConfigId ?? null,
      wechatConfigName: null,
      alipayConfigId: body.alipayConfigId ?? null,
      alipayConfigName: null,
      unionpayConfigId: body.unionpayConfigId ?? null,
      unionpayConfigName: null,
      remark: body.remark ?? null,
      createdAt: now,
      updatedAt: now,
    };
    apps.push(fillPaymentAppConfigNames(item));
    return ok(item, '创建成功');
  }),
  mock(paymentAppContract.update, ({ params, body, ok }) => {
    const app = requireItem(apps, params.id, '支付应用不存在');
    Object.assign(app, {
      name: body.name ?? app.name,
      status: body.status ?? app.status,
      wechatConfigId: body.wechatConfigId !== undefined ? body.wechatConfigId : app.wechatConfigId,
      alipayConfigId: body.alipayConfigId !== undefined ? body.alipayConfigId : app.alipayConfigId,
      unionpayConfigId: body.unionpayConfigId !== undefined ? body.unionpayConfigId : app.unionpayConfigId,
      remark: body.remark !== undefined ? body.remark : app.remark,
      wechatConfigName: null,
      alipayConfigName: null,
      unionpayConfigName: null,
      updatedAt: mockDateTime(),
    });
    return ok(fillPaymentAppConfigNames(app), '更新成功');
  }),
  mock(paymentAppContract.remove, ({ params, ok }) => {
    const deleted = removeByIds(apps, [params.id]);
    if (deleted === 0) return notFound('支付应用不存在');
    return ok(null, '删除成功');
  }),
];

// ─── 风控规则 ─────────────────────────────────────────────────────────────────
export const mockPaymentRiskRules: PaymentRiskRule[] = [
  {
    id: 1,
    name: '单笔大额拦截',
    scope: 'global',
    channel: null,
    bizType: null,
    singleLimit: 5000000,
    dailyLimit: null,
    dailyCountLimit: null,
    blockListKeys: ['risk_blacklist'],
    allowListKeys: ['vip_whitelist'],
    action: 'block',
    status: 'enabled',
    remark: '单笔不超过 5 万元；名单引用规则中心名单库',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 2,
    name: '会员业务限频',
    scope: 'bizType',
    channel: null,
    bizType: 'membership',
    singleLimit: null,
    dailyLimit: 2000000,
    dailyCountLimit: 50,
    blockListKeys: [],
    allowListKeys: [],
    action: 'review',
    status: 'enabled',
    remark: null,
    createdAt: SEED,
    updatedAt: SEED,
  },
];
const riskRules = mockPaymentRiskRules;

const riskHandlers = [
  mock(paymentRiskRuleContract.list, ({ query, ok, paginate }) => {
    const filtered = riskRules.filter(
      (r) => matchesFilter(r.scope, query.scope) && matchesFilter(r.status, query.status),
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
      return ok(paginate(filtered));
    }
    return ok(paginate([...filtered].reverse()));
  }),
  ...mockResource(paymentRiskRuleContract, {
    store: riskRules,
    notFound: '风控规则不存在',
    create: (body, id, now): PaymentRiskRule => ({
      id,
      name: body.name,
      scope: body.scope,
      channel: body.channel ?? null,
      bizType: body.bizType ?? null,
      singleLimit: body.singleLimit ?? null,
      dailyLimit: body.dailyLimit ?? null,
      dailyCountLimit: body.dailyCountLimit ?? null,
      blockListKeys: body.blockListKeys,
      allowListKeys: body.allowListKeys,
      action: body.action,
      status: body.status,
      remark: body.remark ?? null,
      createdAt: now,
      updatedAt: now,
    }),
    exclude: ['list', 'remove'],
  }),
  mock(paymentRiskRuleContract.remove, ({ params, ok }) => {
    const deleted = removeByIds(riskRules, [params.id]);
    if (deleted === 0) return notFound('风控规则不存在');
    return ok(null, '删除成功');
  }),
];

// ─── 支付方式配置 ─────────────────────────────────────────────────────────────
const methodHandlers = [
  mock(paymentMethodContract.enabled, ({ ok }) =>
    ok(methodConfigs.filter((m) => m.enabled).sort((a, b) => a.sort - b.sort)),
  ),
  mock(paymentMethodContract.list, ({ ok }) => ok([...methodConfigs].sort((a, b) => a.sort - b.sort))),
  ...mockResource(paymentMethodContract, {
    store: methodConfigs,
    notFound: '支付方式配置不存在',
    exclude: ['list'],
  }),
];

// ─── 财务报表 ─────────────────────────────────────────────────────────────────
const reportHandlers = [
  mock(paymentReportContract.summary, ({ query, ok }) => {
    const groupBy = query.groupBy ?? 'day';
    const { startTime, endTime } = query;
    const paid = mockPaymentOrders.filter(
      (o) => o.status === 'success' || o.status === 'refunding' || o.status === 'refunded',
    );
    const groups = new Map<string, { gross: number; fee: number; refund: number; count: number }>();
    const orderGroup = new Map<string, string>();
    const dimensionKey = (order: (typeof mockPaymentOrders)[number], eventTime: string) => {
      if (groupBy === 'application') return String(order.appId);
      if (groupBy === 'merchantAccount') return String(order.channelConfigId);
      if (groupBy === 'currency') return order.currency;
      if (groupBy === 'channel') return order.channel;
      return eventTime.slice(0, 10);
    };
    for (const o of paid) {
      const paidTime = o.paidAt ?? o.createdAt;
      if (startTime && paidTime < startTime) continue;
      if (endTime && paidTime > endTime) continue;
      const key = dimensionKey(o, paidTime);
      orderGroup.set(o.orderNo, key);
      const g = groups.get(key) ?? { gross: 0, fee: 0, refund: 0, count: 0 };
      g.gross += o.paidAmount ?? o.amount;
      g.fee += o.feeAmount ?? Math.round((o.paidAmount ?? o.amount) * 0.006);
      g.count += 1;
      groups.set(key, g);
    }
    for (const refund of mockPaymentRefunds) {
      if (refund.status !== 'success') continue;
      const order = mockPaymentOrders.find((o) => o.orderNo === refund.orderNo);
      if (!order) continue;
      const refundedAt = refund.refundedAt ?? refund.createdAt;
      if (startTime && refundedAt < startTime) continue;
      if (endTime && refundedAt > endTime) continue;
      const key = orderGroup.get(order.orderNo) ?? dimensionKey(order, refundedAt);
      const g = groups.get(key) ?? { gross: 0, fee: 0, refund: 0, count: 0 };
      g.refund += refund.refundAmount;
      groups.set(key, g);
    }
    const rows: PaymentReportRow[] = [...groups.entries()].map(([key, g]) => {
      const label =
        groupBy === 'channel'
          ? (PAYMENT_CHANNEL_LABELS[key as PaymentChannel] ?? key)
          : groupBy === 'application'
            ? (apps.find((app) => String(app.id) === key)?.name ?? `应用 #${key}`)
            : groupBy === 'merchantAccount'
              ? (mockPaymentChannels.find((config) => String(config.id) === key)?.name ?? `配置 #${key}`)
              : key;
      // Mock 简化：分账按 0 计（真实口径见 payment-report.service）
      return {
        key,
        label,
        gross: g.gross,
        fee: g.fee,
        refund: g.refund,
        sharing: 0,
        net: g.gross - g.fee - g.refund,
        count: g.count,
      };
    });
    rows.sort((a, b) => a.key.localeCompare(b.key));
    const summary = {
      groupBy,
      rows,
      totalGross: rows.reduce((s, r) => s + r.gross, 0),
      totalFee: rows.reduce((s, r) => s + r.fee, 0),
      totalRefund: rows.reduce((s, r) => s + r.refund, 0),
      totalSharing: 0,
      totalNet: rows.reduce((s, r) => s + r.net, 0),
      totalCount: rows.reduce((s, r) => s + r.count, 0),
    };
    return ok({
      ...summary,
      prev: query.compare
        ? {
            totalGross: Math.round(summary.totalGross * 0.8),
            totalFee: Math.round(summary.totalFee * 0.8),
            totalRefund: Math.round(summary.totalRefund * 0.8),
            totalSharing: 0,
            totalNet: Math.round(summary.totalNet * 0.8),
            totalCount: Math.round(summary.totalCount * 0.8),
            rows: rows.map((r) => ({
              ...r,
              gross: Math.round(r.gross * 0.8),
              fee: Math.round(r.fee * 0.8),
              refund: Math.round(r.refund * 0.8),
              net: Math.round(r.net * 0.8),
              count: Math.round(r.count * 0.8),
            })),
          }
        : null,
    });
  }),
];

// ─── 转账/代付 ────────────────────────────────────────────────────────────────
const transfers: PaymentTransfer[] = [
  {
    id: 1,
    transferNo: 'TRF1700000000001',
    outTransferNo: 'TRF1700000000001',
    channel: 'wechat',
    appId: 1,
    channelConfigId: 1,
    currency: 'CNY',
    receiverAccount: 'oDEMO_openid_001',
    receiverName: '张三',
    amount: 5000,
    remark: '活动奖励发放',
    status: 'success',
    approvalStatus: 'none',
    appliedById: 1,
    approverId: null,
    approvedAt: null,
    approvalRemark: null,
    channelTransferNo: 'WXTRF202401010001',
    failReason: null,
    attempts: 1,
    fundReservationId: 20001,
    version: 1,
    bizType: 'activity_reward',
    bizId: 'ACT-1',
    finishedAt: SEED,
    operatorName: '管理员',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 2,
    transferNo: 'TRF1700000000002',
    outTransferNo: 'TRF1700000000002',
    channel: 'alipay',
    appId: 3,
    channelConfigId: 2,
    currency: 'CNY',
    receiverAccount: 'demo@alipay.com',
    receiverName: null,
    amount: 12000,
    remark: '供应商结算',
    status: 'processing',
    approvalStatus: 'none',
    appliedById: 1,
    approverId: null,
    approvedAt: null,
    approvalRemark: null,
    channelTransferNo: 'ALITRF202401010002',
    failReason: null,
    attempts: 1,
    fundReservationId: 20002,
    version: 0,
    bizType: null,
    bizId: null,
    finishedAt: null,
    operatorName: '管理员',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 3,
    transferNo: 'TRF1700000000003',
    outTransferNo: 'TRF1700000000003',
    channel: 'wechat',
    appId: 1,
    channelConfigId: 1,
    currency: 'CNY',
    receiverAccount: 'oDEMO_openid_003',
    receiverName: null,
    amount: 800,
    remark: '红包补发',
    status: 'failed',
    approvalStatus: 'none',
    appliedById: 1,
    approverId: null,
    approvedAt: null,
    approvalRemark: null,
    channelTransferNo: null,
    failReason: '收款账号不存在',
    attempts: 1,
    fundReservationId: 20003,
    version: 1,
    bizType: null,
    bizId: null,
    finishedAt: SEED,
    operatorName: '管理员',
    createdAt: SEED,
    updatedAt: SEED,
  },
  {
    id: 4,
    transferNo: 'TRF1700000000004',
    outTransferNo: 'TRF1700000000004',
    channel: 'wechat',
    appId: 1,
    channelConfigId: 1,
    currency: 'CNY',
    receiverAccount: 'oDEMO_openid_004',
    receiverName: '李四',
    amount: 180000,
    remark: '市场活动大额奖励',
    status: 'pending',
    approvalStatus: 'pending',
    appliedById: 2,
    approverId: null,
    approvedAt: null,
    approvalRemark: null,
    channelTransferNo: null,
    failReason: null,
    attempts: 0,
    fundReservationId: 20004,
    version: 0,
    bizType: 'activity_reward',
    bizId: 'ACT-4',
    finishedAt: null,
    operatorName: '财务经办',
    createdAt: SEED,
    updatedAt: SEED,
  },
];
let nextTransferId = 5;
export { transfers as mockPaymentTransfers, links as mockPaymentLinks };
const transferIdempotency = new Map<string, { requestHash: string; transferId: number }>();

const transferHandlers = [
  mock(paymentTransferContract.summary, ({ query, ok }) => {
    const scoped = transfers.filter((t) => matchesFilter(t.channel, query.channel));
    const success = scoped.filter((t) => t.status === 'success');
    return ok({
      totalAmount: success.reduce((s, t) => s + t.amount, 0),
      successCount: success.length,
      processingCount: scoped.filter((t) => t.status === 'processing' || t.status === 'unknown').length,
      failedCount: scoped.filter((t) => t.status === 'failed').length,
    });
  }),
  mock(paymentTransferContract.list, ({ query, ok, paginate }) => {
    const filtered = transfers.filter(
      (t) =>
        includesKeyword(query.keyword, t.transferNo, t.receiverAccount) &&
        matchesFilter(t.channel, query.channel) &&
        matchesFilter(t.status, query.status) &&
        matchesFilter(t.approvalStatus, query.approvalStatus) &&
        withinDateRange(t.createdAt, query.startTime, query.endTime),
    );
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (query.sortBy === 'amount') return direction * (a.amount - b.amount) || b.id - a.id;
      if (query.sortBy === 'createdAt') return direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id;
      return b.id - a.id;
    });
    return ok(paginate(filtered));
  }),
  mock(paymentTransferContract.detail, ({ params, ok }) => {
    const t = requireItem(transfers, params.id, '转账单不存在');
    return ok(t);
  }),
  mock(paymentTransferContract.create, ({ request, body, ok }) => {
    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const remark = body.remark;
    const requestHash = JSON.stringify({
      applicationId: body.applicationId,
      channel: body.channel,
      currency: body.currency,
      receiverAccount: body.receiverAccount,
      receiverName: body.receiverName ?? null,
      amount: body.amount,
      remark,
      bizType: body.bizType ?? null,
      bizId: body.bizId ?? null,
    });
    const mapKey = `${body.applicationId}:${idempotencyKey}`;
    const previous = transferIdempotency.get(mapKey);
    if (previous) {
      if (previous.requestHash !== requestHash) return conflict('同一幂等键不能用于不同转账请求', { status: 409 });
      const existing = transfers.find((transfer) => transfer.id === previous.transferId);
      return existing ? ok(existing, '转账已受理') : conflict('幂等记录对应的转账单不存在', { status: 409 });
    }
    const app = apps.find((item) => item.id === body.applicationId && item.status === 'enabled');
    const channelConfigId =
      body.channel === 'wechat'
        ? app?.wechatConfigId
        : body.channel === 'alipay'
          ? app?.alipayConfigId
          : app?.unionpayConfigId;
    if (!app || !channelConfigId) return badRequest('支付应用未绑定所选转账渠道');
    const now = mockDateTime();
    const needsApproval = body.amount >= 100_000;
    const item = withMockNumberingTransaction(() => {
      const no = allocateMockBusinessNumber({
        scene: 'payment.transfer',
        tenantId: null,
        allocationKey: `app:${app.id}:request:${idempotencyKey}`,
        context: { requestHash },
      });
      const transferId = nextTransferId++;
      const item: PaymentTransfer = {
        id: transferId,
        transferNo: no,
        outTransferNo: no,
        channel: body.channel,
        appId: app.id,
        channelConfigId,
        currency: body.currency,
        receiverAccount: body.receiverAccount,
        receiverName: body.receiverName ?? null,
        amount: body.amount,
        remark,
        status: needsApproval ? 'pending' : 'success',
        approvalStatus: needsApproval ? 'pending' : 'none',
        appliedById: 1,
        approverId: null,
        approvedAt: null,
        approvalRemark: null,
        channelTransferNo: needsApproval ? null : `${body.channel === 'wechat' ? 'WXTRF' : 'ALITRF'}${Date.now()}`,
        failReason: null,
        attempts: needsApproval ? 0 : 1,
        fundReservationId: 20000 + transferId,
        version: 0,
        bizType: body.bizType ?? null,
        bizId: body.bizId ?? null,
        finishedAt: needsApproval ? null : now,
        operatorName: '管理员',
        createdAt: now,
        updatedAt: now,
      };
      transfers.push(item);
      attachMockBusinessNumber({ scene: 'payment.transfer', tenantId: null, number: no, businessKey: String(item.id) });
      return item;
    }, [transfers]);
    transferIdempotency.set(mapKey, { requestHash, transferId: item.id });
    if (!needsApproval) {
      recordMockSystemJournal({
        sourceType: 'payment.transfer',
        sourceId: item.transferNo,
        description: `转账出款 ${item.transferNo}`,
        appId: item.appId,
        channelConfigId: item.channelConfigId,
        currency: item.currency,
        lines: [
          { accountCode: 'merchant_available', debitAmount: String(item.amount), memo: '扣减商户可用余额' },
          { accountCode: 'provider_clearing', creditAmount: String(item.amount), memo: '渠道出款清算' },
        ],
      });
    }
    return ok(item, needsApproval ? '转账申请已提交，等待审批' : '转账已受理');
  }),
  mock(paymentTransferContract.approve, ({ params, body, ok }) => {
    const t = requireItem(transfers, params.id, '转账单不存在');
    const remark = body.remark;
    if (t.status !== 'pending' || t.approvalStatus !== 'pending') return badRequest('该转账单无需审批或已处理');
    if (t.appliedById === 1) return forbidden('转账申请人与审批人必须为不同用户');
    const now = mockDateTime();
    t.approvalStatus = 'approved';
    t.approverId = 1;
    t.approvedAt = now;
    t.approvalRemark = remark;
    t.status = 'success';
    t.attempts = 1;
    t.channelTransferNo = `${t.channel === 'wechat' ? 'WXTRF' : 'ALITRF'}${Date.now()}`;
    t.finishedAt = now;
    t.updatedAt = now;
    t.version += 2;
    recordMockSystemJournal({
      sourceType: 'payment.transfer',
      sourceId: t.transferNo,
      description: `转账出款 ${t.transferNo}`,
      appId: t.appId,
      channelConfigId: t.channelConfigId,
      currency: t.currency,
      lines: [
        { accountCode: 'merchant_available', debitAmount: String(t.amount), memo: '扣减商户可用余额' },
        { accountCode: 'provider_clearing', creditAmount: String(t.amount), memo: '渠道出款清算' },
      ],
    });
    return ok(t, '转账审批通过并已受理');
  }),
  mock(paymentTransferContract.reject, ({ params, body, ok }) => {
    const t = requireItem(transfers, params.id, '转账单不存在');
    const remark = body.remark;
    if (t.status !== 'pending' || t.approvalStatus !== 'pending') return badRequest('该转账单无需审批或已处理');
    const now = mockDateTime();
    t.approvalStatus = 'rejected';
    t.approverId = 1;
    t.approvedAt = now;
    t.approvalRemark = remark;
    t.status = 'failed';
    t.failReason = '转账审批被驳回';
    t.finishedAt = now;
    t.updatedAt = now;
    t.version += 1;
    return ok(t, '转账已驳回');
  }),
  mock(paymentTransferContract.query, ({ params, ok }) => {
    const t = requireItem(transfers, params.id, '转账单不存在');
    if (t.status === 'processing') {
      t.status = 'success';
      t.version += 1;
      t.finishedAt = mockDateTime();
      t.updatedAt = mockDateTime();
      recordMockSystemJournal({
        sourceType: 'payment.transfer',
        sourceId: t.transferNo,
        description: `转账出款 ${t.transferNo}`,
        appId: t.appId,
        channelConfigId: t.channelConfigId,
        currency: t.currency,
        lines: [
          { accountCode: 'merchant_available', debitAmount: String(t.amount), memo: '扣减商户可用余额' },
          { accountCode: 'provider_clearing', creditAmount: String(t.amount), memo: '渠道出款清算' },
        ],
      });
    }
    return ok(t, '查单完成');
  }),
];

export const paymentBExtHandlers = [
  ...feeHandlers,
  ...settlementHandlers,
  ...sharingHandlers,
  ...linkHandlers,
  ...appHandlers,
  ...riskHandlers,
  ...methodHandlers,
  ...reportHandlers,
  ...transferHandlers,
];
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
