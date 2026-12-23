import dayjs from 'dayjs';
import { publishMockWatchEvent } from '@/mocks/data/entity-watch-events';
import {
  paymentOpsContract,
  paymentReconContract,
  paymentRefundContract,
  PAYMENT_EXCEPTION_ACTION_LABELS,
  type paymentExceptionActionSchema,
  type PaymentException,
  type PaymentOpsHealth,
  type PaymentEventAttempt,
  type PaymentOutboxEvent,
  type PaymentReconAdjustment,
  type PaymentReconCase,
  type PaymentReconCaseEvent,
  type PaymentReconSummary,
  type PaymentReconRun,
  type PaymentStatement,
  type PaymentStatementEntry,
  type PaymentStatementPeriod,
} from '@zenith/shared/payment';
import type * as z from 'zod';
import { PAYMENT_MOCK_SEED_TIME, mockPaymentOrders, mockPaymentRefunds } from '@/mocks/data/payment';
import { mock } from '@/mocks/utils/contract';
import { requireItem } from '@/mocks/utils/crud';
import { mockDateTime } from '@/mocks/utils/date';
import { badRequest } from '@/mocks/utils/handlers';
import { recordMockNotification, recordMockOperationAudit } from '@/mocks/data/entity-subjects';
import { recordMockSystemJournal } from './payment-journals';
import { filterByKeyword, matchesFilter } from '@/mocks/utils/filter';
import { createImmediateMockTask } from './async-tasks';

/* The legacy in-memory payment fixture intentionally uses broad filters and helper imports. */
/* oxlint-disable eslint-js/no-restricted-syntax */

const SEED = PAYMENT_MOCK_SEED_TIME;
const now = () => mockDateTime();
const period = (id: number, status: PaymentStatementPeriod['status'] = 'ready'): PaymentStatementPeriod => ({
  id,
  accountId: 1,
  billDate: '2026-09-17',
  type: 'trade',
  currency: 'CNY',
  status,
  nextAttemptAt: null,
  deadlineAt: '2026-09-19 00:00:00',
  lastError: null,
  currentStatementId: id,
  taskId: null,
  generation: 0,
  completedAt: now(),
  tenantId: null,
  createdBy: 1,
  updatedBy: 1,
  createdAt: SEED,
  updatedAt: SEED,
});
const periods: PaymentStatementPeriod[] = [period(1), period(2, 'failed')];
const statements: PaymentStatement[] = [
  {
    id: 1,
    periodId: 1,
    version: 1,
    source: 'provider_download',
    contentHash: 'a'.repeat(64),
    parserVersion: 'mock/1',
    status: 'validated',
    summary: { count: 2 },
    verification: { verified: true },
    tenantId: null,
    createdBy: 1,
    updatedBy: 1,
    createdAt: SEED,
    updatedAt: SEED,
  },
];
const entries: PaymentStatementEntry[] = [
  {
    id: 1,
    statementId: 1,
    entryKey: 'PAY1700000000001',
    type: 'payment',
    merchantOrderNo: 'PAY1700000000001',
    merchantRefundNo: null,
    providerTransactionId: '4200001234567890',
    providerRefundId: null,
    reference: null,
    currency: 'CNY',
    amount: '9900',
    direction: 'in',
    status: 'success',
    occurredAt: SEED,
    applicationId: 1,
    raw: {},
    lineNo: 2,
    feeAmount: '0',
    netAmount: '9900',
    balance: null,
    createdAt: SEED,
    tenantId: null,
  },
];
entries.push(
  {
    ...entries[0],
    id: 2,
    entryKey: 'MOCK-PAYOUT-002',
    type: 'settlement',
    direction: 'out',
    reference: 'MOCK-PAYOUT-002',
    merchantOrderNo: null,
    providerTransactionId: null,
    amount: '88312',
    currency: 'CNY',
    applicationId: 3,
  },
  {
    ...entries[0],
    id: 3,
    statementId: 3,
    entryKey: 'MOCK-BANK-002',
    type: 'settlement',
    direction: 'in',
    reference: 'MOCK-BANK-002',
    merchantOrderNo: null,
    providerTransactionId: null,
    amount: '88312',
    currency: 'CNY',
    applicationId: 3,
  },
);
periods.push({ ...period(3), type: 'bank', accountId: 2 });
statements.push({ ...statements[0], id: 3, periodId: 3, source: 'manual_upload' });
const bankMatches: Array<{
  id: number;
  bankEntryId: number;
  settlementEntryId: number;
  amount: string;
  accountId: number;
  tenantId: null;
  createdBy: number;
  updatedBy: number;
  createdAt: string;
  updatedAt: string;
}> = [];
export { entries as mockPaymentStatementEntries, bankMatches as mockPaymentBankMatches };
const runs: PaymentReconRun[] = [];
const cases: PaymentReconCase[] = [
  {
    id: 1,
    accountId: 1,
    periodId: 1,
    caseKey: 'payment:merchant:PAY1700000000004',
    entryKey: 'PAY1700000000004',
    type: 'amount_diff',
    stage: 'trade',
    status: 'open',
    version: 1,
    lastRunId: 0,
    applicationId: 1,
    orderId: 4,
    refundId: null,
    localAmount: '5000',
    channelAmount: '4900',
    currency: 'CNY',
    evidence: { source: 'provider_download' },
    assignedTo: null,
    dueAt: '2026-09-20 00:00:00',
    resolution: null,
    tenantId: null,
    createdBy: 1,
    updatedBy: 1,
    createdAt: SEED,
    updatedAt: SEED,
  },
];
const caseEvents: PaymentReconCaseEvent[] = [];
const adjustments: PaymentReconAdjustment[] = [];
export { cases as mockPaymentReconCases, adjustments as mockPaymentReconAdjustments };
for (const item of cases)
  recordMockNotification('payment.recon.difference', [{ type: 'payment.recon-case', key: String(item.id) }]);
const summary: PaymentReconSummary = {
  activeRuns: 0,
  runRevision: '',
  expectedPeriods: 0,
  waitingPeriods: 0,
  readyPeriods: 1,
  failedPeriods: 1,
  openCases: 1,
  suspendedCases: 0,
  overdueCases: 0,
  pendingAdjustments: 0,
  unmatchedBankEntries: 0,
  unmatchedSettlementEntries: 0,
  differenceAmounts: [{ currency: 'CNY', amount: '100' }],
};
let nextId = 20;
const exceptionActions: (z.infer<typeof paymentExceptionActionSchema> & { exceptionId: number })[] = [];
const asyncTask = (taskType: string, title: string) => createImmediateMockTask({ taskType, title, module: '支付中心' });
const paginate = <T>(list: T[], page: number, pageSize: number) => ({
  list: list.slice((page - 1) * pageSize, page * pageSize),
  total: list.length,
  page,
  pageSize,
});
const reconHandlers = [
  mock(paymentReconContract.list, ({ query, ok }) => {
    const rows = periods.filter(
      (p) =>
        (!query.accountId || p.accountId === query.accountId) &&
        (!query.status || p.status === query.status) &&
        (!query.type || p.type === query.type),
    );
    if (query.sortBy === 'billDate')
      rows.sort((a, b) => (query.sortOrder === 'asc' ? 1 : -1) * a.billDate.localeCompare(b.billDate) || b.id - a.id);
    return ok(paginate(rows, query.page, query.pageSize));
  }),
  mock(paymentReconContract.detail, ({ params, ok }) => ok(requireItem(periods, params.id, '账期不存在'))),
  mock(paymentReconContract.submit, ({ body, ok }) =>
    ok(asyncTask('payment-statement-download', `获取 ${body.billDate} 渠道账单`)),
  ),
  mock(paymentReconContract.retry, ({ params, ok }) =>
    ok(asyncTask('payment-statement-download', `重试账期 #${params.id}`)),
  ),
  mock(paymentReconContract.importBill, ({ body, ok }) =>
    ok(asyncTask('payment-statement-import', `导入 ${body.filename}`)),
  ),
  mock(paymentReconContract.statements, ({ params, ok }) => ok(statements.filter((s) => s.periodId === params.id))),
  mock(paymentReconContract.statement, ({ params, ok }) => {
    const s = requireItem(statements, params.id, '账单不存在');
    return ok({
      ...s,
      files: [
        {
          id: 1,
          statementId: s.id,
          filename: 'statement.csv',
          mimeType: 'text/csv',
          sha256: s.contentHash,
          providerHash: null,
          byteLength: 640,
          createdAt: SEED,
        },
      ],
    });
  }),
  mock(paymentReconContract.entries, ({ params, query, ok }) =>
    ok(
      paginate(
        entries.filter((e) => e.statementId === params.id && (!query.type || e.type === query.type)),
        query.page,
        query.pageSize,
      ),
    ),
  ),
  mock(paymentReconContract.reconcile, ({ params, ok }) =>
    ok(asyncTask('payment-reconcile', `核对账单 #${params.id}`)),
  ),
  mock(paymentReconContract.runs, ({ query, ok }) => {
    const rows = runs.filter((r) => !query.status || r.status === query.status);
    if (query.sortBy === 'finishedAt')
      rows.sort(
        (a, b) =>
          (query.sortOrder === 'asc' ? 1 : -1) * (a.finishedAt ?? '').localeCompare(b.finishedAt ?? '') || b.id - a.id,
      );
    return ok(paginate(rows, query.page, query.pageSize));
  }),
  mock(paymentReconContract.cases, ({ query, ok }) => {
    const rows = cases.filter(
      (item) =>
        (!query.accountId || item.accountId === query.accountId) &&
        (!query.status || item.status === query.status) &&
        (!query.type || item.type === query.type),
    );
    if (query.sortBy === 'dueAt')
      rows.sort(
        (a, b) => (query.sortOrder === 'asc' ? 1 : -1) * (a.dueAt ?? '').localeCompare(b.dueAt ?? '') || b.id - a.id,
      );
    return ok(paginate(rows, query.page, query.pageSize));
  }),
  mock(paymentReconContract.caseDetail, ({ params, ok }) => {
    const item = requireItem(cases, params.id, '差异案件不存在');
    return ok({
      ...item,
      events: caseEvents.filter((event) => event.caseId === item.id),
      adjustments: adjustments.filter((a) => a.caseId === item.id),
    });
  }),
  mock(paymentReconContract.handleCase, ({ params, body, ok }) => {
    const item = requireItem(cases, params.id, '差异案件不存在');
    if (item.version !== body.expectedVersion) return badRequest('案件已经变化，请刷新后操作');
    item.status =
      body.action === 'investigate'
        ? 'investigating'
        : body.action === 'suspend'
          ? 'suspended'
          : body.action === 'ignore'
            ? 'ignored'
            : 'open';
    item.version += 1;
    item.resolution = body.remark;
    caseEvents.push({
      id: nextId++,
      caseId: item.id,
      action: body.action,
      actorId: 1,
      remark: body.remark,
      before: {},
      after: { status: item.status },
      createdAt: now(),
      tenantId: null,
    });
    return ok(item);
  }),
  mock(paymentReconContract.compensate, ({ params, request, ok }) => {
    requireItem(cases, params.id, '差异案件不存在');
    const task = createImmediateMockTask({
      taskType: 'payment-recon-compensate',
      title: `补偿案件 #${params.id}`,
      module: '支付中心',
      subjectRefs: [{ type: 'payment.recon-case', key: String(params.id) }],
    });
    recordMockOperationAudit(request, `提交对账补偿 #${params.id}`, [
      { type: 'payment.recon-case', key: String(params.id) },
      { type: 'tasks.async', key: String(task.id) },
    ]);
    return ok(task);
  }),
  mock(paymentReconContract.adjustments, ({ query, ok }) => {
    const rows = adjustments.filter((item) => !query.caseId || item.caseId === query.caseId);
    if (query.sortBy === 'amount')
      rows.sort((a, b) => (query.sortOrder === 'asc' ? 1 : -1) * Number(a.amount ?? 0) || b.id - a.id);
    return ok(paginate(rows, query.page, query.pageSize));
  }),
  mock(paymentReconContract.createAdjustment, ({ params, body, ok }) => {
    const item: PaymentReconAdjustment = {
      id: nextId++,
      caseId: params.id,
      caseVersion: 1,
      applicationId: body.applicationId,
      channelConfigId: body.channelConfigId,
      amount: body.amount,
      direction: body.direction,
      reason: body.reason,
      evidence: {},
      status: 'draft',
      workflowInstanceId: null,
      journalId: null,
      reversalOfId: null,
      applicantId: 1,
      approverId: null,
      approvedAt: null,
      executedAt: null,
      tenantId: null,
      createdBy: 1,
      updatedBy: 1,
      createdAt: now(),
      updatedAt: now(),
    };
    adjustments.unshift(item);
    return ok(item);
  }),
  mock(paymentReconContract.submitAdjustment, ({ params, ok }) => {
    const item = requireItem(adjustments, params.id, '调整单不存在');
    item.status = 'pending';
    return ok(item);
  }),
  mock(paymentReconContract.executeAdjustment, ({ params, ok }) => {
    const item = requireItem(adjustments, params.id, '调整单不存在');
    item.status = 'executed';
    item.journalId = nextId++;
    item.executedAt = now();
    return ok(item);
  }),
  mock(paymentReconContract.reverseAdjustment, ({ params, body, ok }) => {
    const item = requireItem(adjustments, params.id, '调整单不存在');
    const reversal: PaymentReconAdjustment = {
      ...item,
      id: nextId++,
      status: 'draft',
      reason: body.reason,
      reversalOfId: item.id,
      journalId: null,
      executedAt: null,
      createdAt: now(),
      updatedAt: now(),
    };
    adjustments.unshift(reversal);
    return ok(reversal);
  }),
  mock(paymentReconContract.workflowPreview, ({ ok }) => ok({ definition: null, nodes: [] })),
  mock(paymentReconContract.workflowContext, ({ ok }) => ok({ instance: null, previousInstances: [] })),
  mock(paymentReconContract.approvalDetail, ({ params, ok }) =>
    ok(requireItem(adjustments, params.id, '调整单不存在')),
  ),
  mock(paymentReconContract.adjustmentDetail, ({ params, ok }) =>
    ok(requireItem(adjustments, params.id, '调整单不存在', { status: 404 })),
  ),
  mock(paymentReconContract.matchBank, async ({ body, ok }) => {
    const { updateMockSettlementReceipts } = await import('./payment-bext');
    const rows = [];
    for (const item of body.allocations) {
      const existing = bankMatches.find(
        (row) => row.bankEntryId === item.bankEntryId && row.settlementEntryId === item.settlementEntryId,
      );
      if (existing) {
        if (existing.amount !== item.amount) return badRequest('重复分配金额不一致');
        rows.push(existing);
        continue;
      }
      const row = {
        id: nextId++,
        ...item,
        accountId: body.accountId,
        tenantId: null,
        createdBy: 1,
        updatedBy: 1,
        createdAt: now(),
        updatedAt: now(),
      };
      bankMatches.push(row);
      rows.push(row);
    }
    updateMockSettlementReceipts();
    return ok(rows);
  }),
  mock(paymentReconContract.summary, ({ ok }) => ok(summary)),
];
// ─── 支付事件（Outbox / 运营排障）────────────────────────────────────────────
const outboxEvents: PaymentOutboxEvent[] = [
  {
    id: 1,
    eventId: '00000000-0000-4000-8000-000000000001',
    type: 'payment.succeeded',
    orderNo: 'PAY1700000000001',
    consumerKey: 'payment.local-settlement',
    status: 'succeeded',
    attempts: 1,
    maxAttempts: 5,
    generation: 1,
    payload: {},
    result: { outcome: 'completed' },
    lastError: null,
    createdAt: SEED,
    runAt: SEED,
    finishedAt: SEED,
  },
  {
    id: 2,
    eventId: '00000000-0000-4000-8000-000000000002',
    type: 'refund.succeeded',
    orderNo: 'PAY1700000000003',
    consumerKey: 'payment.local-settlement',
    status: 'succeeded',
    attempts: 1,
    maxAttempts: 5,
    generation: 1,
    payload: {},
    result: { outcome: 'completed' },
    lastError: null,
    createdAt: SEED,
    runAt: SEED,
    finishedAt: SEED,
  },
  {
    id: 3,
    eventId: '00000000-0000-4000-8000-000000000003',
    type: 'payment.succeeded',
    orderNo: 'PAY1700000000099',
    consumerKey: 'payment.local-settlement',
    status: 'dead',
    attempts: 3,
    maxAttempts: 3,
    generation: 3,
    payload: {},
    result: null,
    lastError: '业务订阅者处理超时',
    createdAt: SEED,
    runAt: SEED,
    finishedAt: SEED,
  },
];
let nextEventId = 4;
const outboxAttempts: PaymentEventAttempt[] = [
  {
    id: 1,
    eventId: 1,
    generation: 1,
    attemptNo: 1,
    status: 'succeeded',
    errorMessage: null,
    startedAt: SEED,
    finishedAt: SEED,
  },
  {
    id: 2,
    eventId: 2,
    generation: 1,
    attemptNo: 1,
    status: 'succeeded',
    errorMessage: null,
    startedAt: SEED,
    finishedAt: SEED,
  },
  {
    id: 3,
    eventId: 3,
    generation: 1,
    attemptNo: 1,
    status: 'failed',
    errorMessage: '业务订阅者处理超时',
    startedAt: SEED,
    finishedAt: SEED,
  },
  {
    id: 4,
    eventId: 3,
    generation: 2,
    attemptNo: 2,
    status: 'failed',
    errorMessage: '业务订阅者处理超时',
    startedAt: SEED,
    finishedAt: SEED,
  },
  {
    id: 5,
    eventId: 3,
    generation: 3,
    attemptNo: 3,
    status: 'failed',
    errorMessage: '业务订阅者处理超时',
    startedAt: SEED,
    finishedAt: SEED,
  },
];
let nextEventAttemptId = 6;

type MockPaymentEventType =
  | 'payment.succeeded'
  | 'refund.succeeded'
  | 'payment.closed'
  | 'payment.failed'
  | 'refund.failed';

function recordMockOutboxEvent(eventType: MockPaymentEventType, orderNo: string) {
  if (outboxEvents.some((e) => e.type === eventType && e.orderNo === orderNo)) return;
  const now = mockDateTime();
  const id = nextEventId++;
  const event: PaymentOutboxEvent = {
    id,
    eventId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    type: eventType,
    orderNo,
    consumerKey: 'payment.local-settlement',
    status: 'succeeded',
    attempts: 1,
    maxAttempts: 5,
    generation: 1,
    payload: {},
    result: { outcome: 'completed' },
    lastError: null,
    createdAt: now,
    runAt: now,
    finishedAt: now,
  };
  outboxEvents.unshift(event);
  outboxAttempts.unshift({
    id: nextEventAttemptId++,
    eventId: event.id,
    generation: 1,
    attemptNo: 1,
    status: 'succeeded',
    errorMessage: null,
    startedAt: now,
    finishedAt: now,
  });
}

export function recordMockPaymentSucceeded(order: (typeof mockPaymentOrders)[number]) {
  const amount = order.paidAmount ?? order.amount;
  const fee = Math.min(Math.round(amount * 0.006), amount);
  order.feeAmount = fee;
  order.netAmount = amount - fee;
  recordMockSystemJournal({
    sourceType: 'payment.capture',
    sourceId: order.orderNo,
    description: `支付收款 ${order.orderNo}`,
    appId: order.appId,
    channelConfigId: order.channelConfigId,
    currency: order.currency,
    lines: [
      { accountCode: 'provider_clearing', debitAmount: String(amount), memo: '渠道应收增加' },
      { accountCode: 'merchant_available', creditAmount: String(amount), memo: '商户可用余额增加' },
    ],
  });
  if (fee > 0) {
    recordMockSystemJournal({
      sourceType: 'payment.fee',
      sourceId: order.orderNo,
      description: `支付手续费 ${order.orderNo}`,
      appId: order.appId,
      channelConfigId: order.channelConfigId,
      currency: order.currency,
      lines: [
        { accountCode: 'merchant_available', debitAmount: String(fee), memo: '扣减商户可用余额' },
        { accountCode: 'platform_fee', creditAmount: String(fee), memo: '确认平台手续费' },
      ],
    });
  }
  recordMockOutboxEvent('payment.succeeded', order.orderNo);
  publishMockWatchEvent({
    id: `payment:${order.id}:succeeded`,
    eventType: 'payment.succeeded',
    occurredAt: dayjs().toISOString(),
    sourceRef: { type: 'payment.order', key: String(order.id) },
    subjectRefs: [{ type: 'payment.order', key: String(order.id), role: 'primary' }],
    visibility: 'restricted',
    payload: { orderNo: order.orderNo, amount: order.amount, currency: order.currency },
  });
}

export function recordMockRefundSucceeded(refund: (typeof mockPaymentRefunds)[number]) {
  const order = mockPaymentOrders.find((o) => o.orderNo === refund.orderNo);
  if (!order) return;
  recordMockSystemJournal({
    sourceType: 'payment.refund',
    sourceId: refund.refundNo,
    description: `支付退款 ${refund.refundNo}`,
    appId: order.appId,
    channelConfigId: order.channelConfigId,
    currency: order.currency,
    lines: [
      { accountCode: 'merchant_available', debitAmount: String(refund.refundAmount), memo: '商户可用余额减少' },
      { accountCode: 'provider_clearing', creditAmount: String(refund.refundAmount), memo: '渠道应收减少' },
    ],
  });
  recordMockOutboxEvent('refund.succeeded', refund.orderNo);
  publishMockWatchEvent({
    id: `refund:${refund.id}:succeeded`,
    eventType: 'refund.succeeded',
    occurredAt: dayjs().toISOString(),
    sourceRef: { type: 'payment.refund', key: String(refund.id) },
    subjectRefs: [
      { type: 'payment.order', key: String(order.id), role: 'related' },
      { type: 'payment.refund', key: String(refund.id), role: 'primary' },
    ],
    visibility: 'restricted',
    payload: {
      orderNo: order.orderNo,
      amount: order.amount,
      currency: order.currency,
      refundNo: refund.refundNo,
      refundAmount: refund.refundAmount,
    },
  });
}

const MOCK_OPS_HEALTH: PaymentOpsHealth = {
  outboxPending: 2,
  outboxFailed: 1,
  webhookPending: 3,
  webhookFailed24h: 1,
  sharingProcessing: 1,
  transferProcessing: 1,
  reconPendingDiff: 1,
  paymentExceptionsOpen: 0,
};

const mockPaymentExceptions: PaymentException[] = [];

const opsHandlers = [
  mock(paymentOpsContract.health, ({ ok }) => ok(MOCK_OPS_HEALTH)),
  mock(paymentOpsContract.exceptions, ({ query, ok, paginate }) => {
    const filtered = filterByKeyword(mockPaymentExceptions, query.keyword, [
      (e) => e.orderNo,
      (e) => e.refundNo,
      (e) => e.message,
    ]).filter((e) => matchesFilter(e.status, query.status) && matchesFilter(e.type, query.type));
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    const rows = [...filtered];
    if (query.sortBy === 'amount') rows.sort((a, b) => direction * ((a.amount ?? 0) - (b.amount ?? 0)) || b.id - a.id);
    else if (query.sortBy === 'dueAt')
      rows.sort((a, b) => direction * (a.dueAt ?? '').localeCompare(b.dueAt ?? '') || b.id - a.id);
    else if (query.sortBy === 'createdAt')
      rows.sort((a, b) => direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id);
    else rows.reverse();
    return ok(paginate(rows));
  }),
  mock(paymentOpsContract.handleException, ({ params, body, ok }) => {
    const item = requireItem(mockPaymentExceptions, params.id, '支付异常不存在');
    if (body.action === 'resolve' || body.action === 'ignore') {
      item.status = body.action === 'resolve' ? 'resolved' : 'ignored';
      item.resolvedAt = mockDateTime();
      item.resolvedBy = 1;
    }
    if (body.action === 'suspend') item.status = 'suspended';
    if (body.action === 'assign') {
      item.assignedTo = body.assignedTo;
      item.dueAt = body.dueAt;
    }
    exceptionActions.unshift({
      id: nextId++,
      exceptionId: item.id,
      action: body.action,
      remark: body.remark,
      result: PAYMENT_EXCEPTION_ACTION_LABELS[body.action],
      operatorId: 1,
      createdAt: mockDateTime(),
    });
    return ok(item);
  }),
  mock(paymentOpsContract.exceptionActions, ({ params, ok }) =>
    ok(exceptionActions.filter((row) => row.exceptionId === params.id)),
  ),
  mock(paymentOpsContract.events, ({ query, ok, paginate }) => {
    const filtered = filterByKeyword(outboxEvents, query.keyword, [(e) => e.orderNo]).filter(
      (e) => matchesFilter(e.status, query.status) && matchesFilter(e.type, query.type),
    );
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    const rows = [...filtered];
    if (query.sortBy === 'attempts')
      rows.sort((a, b) => direction * ((a.attempts ?? 0) - (b.attempts ?? 0)) || b.id - a.id);
    else if (query.sortBy === 'createdAt')
      rows.sort((a, b) => direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id);
    else rows.reverse();
    return ok(paginate(rows));
  }),
  mock(paymentOpsContract.eventAttempts, ({ params, ok }) => {
    requireItem(outboxEvents, params.id, '事件不存在');
    return ok(
      outboxAttempts
        .filter((attempt) => attempt.eventId === params.id)
        .sort((left, right) => right.generation - left.generation || right.attemptNo - left.attemptNo),
    );
  }),
  mock(paymentOpsContract.redispatchEvent, ({ params, ok }) => {
    const e = requireItem(outboxEvents, params.id, '事件不存在');
    if (e.type === 'payment.succeeded') {
      const order = mockPaymentOrders.find((o) => o.orderNo === e.orderNo);
      if (order) recordMockPaymentSucceeded(order);
    } else if (e.type === 'refund.succeeded') {
      const refund = mockPaymentRefunds.find((r) => r.orderNo === e.orderNo && r.status === 'success');
      if (refund) recordMockRefundSucceeded(refund);
    }
    e.status = 'pending';
    e.generation += 1;
    e.attempts = 0;
    e.lastError = null;
    e.runAt = mockDateTime();
    e.finishedAt = null;
    return ok(e, '已重投');
  }),
  mock(paymentOpsContract.simulateOrderPaid, ({ params, ok }) => {
    const o = requireItem(mockPaymentOrders, params.id, '支付订单不存在');
    if (o.status !== 'pending' && o.status !== 'paying') return badRequest('仅待支付/支付中订单可模拟支付');
    o.status = 'success';
    o.paidAmount = o.amount;
    o.paidAt = mockDateTime();
    o.version += 1;
    o.updatedAt = mockDateTime();
    recordMockPaymentSucceeded(o);
    return ok(o, '已模拟支付成功');
  }),
];

// ─── 退款审批（approve / reject）──────────────────────────────────────────────
const refundApprovalHandlers = [
  mock(paymentRefundContract.approveRefund, ({ params, body, ok }) => {
    const r = requireItem(mockPaymentRefunds, params.id, '退款记录不存在');
    if (r.approvalStatus !== 'pending') return badRequest('该退款单无需审批或已处理');
    r.approvalStatus = 'approved';
    r.approverId = 1;
    r.approvedAt = mockDateTime();
    r.approvalRemark = body.remark ?? null;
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
    return ok({ refundNo: r.refundNo, status: 'success' }, '已审批通过');
  }),
  mock(paymentRefundContract.rejectRefund, ({ params, body, ok }) => {
    const r = requireItem(mockPaymentRefunds, params.id, '退款记录不存在');
    if (r.approvalStatus !== 'pending') return badRequest('该退款单无需审批或已处理');
    r.approvalStatus = 'rejected';
    r.approverId = 1;
    r.approvedAt = mockDateTime();
    r.approvalRemark = body.remark;
    r.status = 'failed';
    r.errorMessage = '退款审批被驳回';
    r.version += 1;
    r.updatedAt = mockDateTime();
    return ok(null, '已驳回');
  }),
];

export const paymentExtHandlers = [...reconHandlers, ...opsHandlers, ...refundApprovalHandlers];
