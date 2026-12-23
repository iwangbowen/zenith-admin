/* oxlint-disable typescript/ban-ts-comment */
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
import { mock } from '@/mocks/utils/contract';
import { mockDateTime } from '@/mocks/utils/date';
import { notFound, badRequest, conflict } from '@/mocks/utils/handlers';
import { PAYMENT_METHOD_CHANNEL, paymentPreauthContract } from '@zenith/shared/payment';
import type { PaymentChannel, PaymentPreauth } from '@zenith/shared/payment';
import dayjs from 'dayjs';
import { includesKeyword, matchesFilter, withinDateRange } from '@/mocks/utils/filter';
import {
  allocateMockBusinessNumber,
  attachMockBusinessNumber,
  withMockNumberingTransaction,
} from '@/mocks/utils/numbering';
import { createNumberedMockPaymentOrder, mockChannelReference } from '@/mocks/utils/payment-numbering';
import { mockPaymentOrders } from '@/mocks/data/payment';
import { recordMockPaymentSucceeded } from './payment-ext';

let nextId = 4;

const preauths: PaymentPreauth[] = [
  {
    id: 1,
    preauthNo: 'PRE17580000000001001',
    channel: 'wechat',
    channelConfigId: 1,
    channelAccountId: 1,
    credentialVersion: 1,
    channelPreauthNo: 'WXPA1758000000001',
    appId: 1,
    currency: 'CNY',
    unknownOperation: null,
    version: 0,
    bizType: 'hotel_deposit',
    bizId: 'PRE17580000000001001',
    subject: '民宿押金（房间 302）',
    payerAccount: 'oDemo_user_001',
    frozenAmount: 50000,
    capturedAmount: null,
    captureOrderNo: null,
    status: 'frozen',
    errorMessage: null,
    frozenAt: dayjs().subtract(2, 'day').format('YYYY-MM-DD HH:mm:ss'),
    finishedAt: null,
    remark: null,
    operatorName: '管理员',
    createdAt: dayjs().subtract(2, 'day').format('YYYY-MM-DD HH:mm:ss'),
    updatedAt: dayjs().subtract(2, 'day').format('YYYY-MM-DD HH:mm:ss'),
  },
  {
    id: 2,
    preauthNo: 'PRE17580000000002002',
    channel: 'alipay',
    channelConfigId: 2,
    channelAccountId: 2,
    credentialVersion: 1,
    channelPreauthNo: 'ALIPA1758000000002',
    appId: 3,
    currency: 'CNY',
    unknownOperation: null,
    version: 1,
    bizType: 'car_rental',
    bizId: 'PRE17580000000002002',
    subject: '租车押金（浙A·D12345）',
    payerAccount: 'demo***@example.com',
    frozenAmount: 300000,
    capturedAmount: 120000,
    captureOrderNo: 'PAC17580000000002001',
    status: 'captured',
    errorMessage: null,
    frozenAt: dayjs().subtract(9, 'day').format('YYYY-MM-DD HH:mm:ss'),
    finishedAt: dayjs().subtract(2, 'day').format('YYYY-MM-DD HH:mm:ss'),
    remark: '车损扣款 1200 元，剩余解冻',
    operatorName: '管理员',
    createdAt: dayjs().subtract(9, 'day').format('YYYY-MM-DD HH:mm:ss'),
    updatedAt: dayjs().subtract(2, 'day').format('YYYY-MM-DD HH:mm:ss'),
  },
  {
    id: 3,
    preauthNo: 'PRE17580000000003003',
    channel: 'wechat',
    channelConfigId: 1,
    channelAccountId: 1,
    credentialVersion: 1,
    channelPreauthNo: 'WXPA1758000000003',
    appId: 1,
    currency: 'CNY',
    unknownOperation: 'freeze',
    version: 1,
    bizType: 'hotel_deposit',
    bizId: 'PRE17580000000003003',
    subject: '待确认押金',
    payerAccount: 'oDemo_pending_003',
    frozenAmount: 20000,
    capturedAmount: null,
    captureOrderNo: null,
    status: 'unknown',
    errorMessage: '渠道冻结结果待确认',
    frozenAt: null,
    finishedAt: null,
    remark: '用于查单恢复回归',
    operatorName: '管理员',
    createdAt: dayjs().subtract(1, 'hour').format('YYYY-MM-DD HH:mm:ss'),
    updatedAt: dayjs().subtract(1, 'hour').format('YYYY-MM-DD HH:mm:ss'),
  },
];
export { preauths as mockPaymentPreauths };

/** 预授权单按支付应用隔离：applicationId 已由契约 query 校验为正整数 */
function findScopedPreauth(id: number, applicationId: number): PaymentPreauth | undefined {
  return preauths.find((x) => x.id === id && x.appId === applicationId);
}

export const paymentPreauthHandlers = [
  mock(paymentPreauthContract.list, ({ query, ok, paginate }) => {
    const filtered = preauths.filter(
      (p) =>
        p.appId === query.applicationId &&
        includesKeyword(query.keyword, p.preauthNo, p.payerAccount, p.subject) &&
        matchesFilter(p.status, query.status) &&
        matchesFilter(p.channel, query.channel) &&
        withinDateRange(p.createdAt, query.startTime, query.endTime),
    );
    const direction = query.sortOrder === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (query.sortBy === 'frozenAmount') return direction * (a.frozenAmount - b.frozenAmount) || b.id - a.id;
      if (query.sortBy === 'capturedAmount')
        return direction * ((a.capturedAmount ?? 0) - (b.capturedAmount ?? 0)) || b.id - a.id;
      if (query.sortBy === 'createdAt') return direction * a.createdAt.localeCompare(b.createdAt) || b.id - a.id;
      return b.id - a.id;
    });
    return ok(paginate(filtered));
  }),
  mock(paymentPreauthContract.create, ({ body, ok }) => {
    const now = mockDateTime();
    const channel: PaymentChannel = PAYMENT_METHOD_CHANNEL[body.payMethod];
    const channelConfigId =
      body.applicationId === 3 && channel === 'alipay'
        ? 2
        : (body.applicationId === 1 || body.applicationId === 2) && channel === 'wechat'
          ? 1
          : null;
    if (!channelConfigId) return badRequest('支付应用未绑定所选预授权方式对应的商户配置');
    const item = withMockNumberingTransaction(() => {
      const preauthNo = allocateMockBusinessNumber({
        scene: 'payment.preauth',
        tenantId: null,
        allocationKey: crypto.randomUUID(),
      });
      const item: PaymentPreauth = {
        id: nextId++,
        preauthNo,
        channel,
        channelConfigId,
        appId: body.applicationId,
        currency: body.currency,
        channelAccountId: channelConfigId,
        credentialVersion: 1,
        channelPreauthNo: mockChannelReference('CHANNELPRE'),
        bizType: body.bizType?.trim() || 'admin_preauth',
        bizId: body.bizId,
        subject: body.subject,
        payerAccount: body.payerAccount,
        frozenAmount: body.frozenAmount,
        capturedAmount: null,
        captureOrderNo: null,
        status: 'frozen',
        errorMessage: null,
        unknownOperation: null,
        version: 0,
        frozenAt: now,
        finishedAt: null,
        remark: body.remark ?? null,
        operatorName: '管理员',
        createdAt: now,
        updatedAt: now,
      };
      preauths.push(item);
      attachMockBusinessNumber({
        scene: 'payment.preauth',
        tenantId: null,
        number: preauthNo,
        businessKey: String(item.id),
      });
      return item;
    }, [preauths]);
    return ok(item, '冻结完成');
  }),
  mock(paymentPreauthContract.capture, ({ params, query, body, ok }) => {
    const p = findScopedPreauth(params.id, query.applicationId);
    if (!p) return notFound('预授权单不存在');
    const captureAmount = body.captureAmount ?? p.frozenAmount;
    if (p.status === 'captured')
      return p.capturedAmount === captureAmount
        ? ok(p, '转支付完成')
        : conflict('同一预授权转支付请求的金额发生变化', { status: 409 });
    if (p.status !== 'frozen') return badRequest('仅已冻结的预授权可转支付');
    if (captureAmount > p.frozenAmount) return badRequest('转支付金额不能超过冻结金额');
    const order = withMockNumberingTransaction(() => {
      const now = mockDateTime();
      const order = createNumberedMockPaymentOrder({
        scene: 'payment.capture',
        allocationKey: `preauth:${p.id}`,
        values: {
          channel: p.channel,
          channelConfigId: p.channelConfigId,
          channelAccountId: p.channelAccountId,
          credentialVersion: p.credentialVersion,
          appId: p.appId,
          currency: p.currency,
          bizType: p.bizType,
          bizId: p.bizId,
          subject: p.subject,
          body: null,
          channelTradeNo: mockChannelReference('CHANNELPAC'),
          payMethod: p.channel === 'wechat' ? 'wechat_native' : 'alipay_page',
          status: 'success',
          amount: captureAmount,
          paidAmount: captureAmount,
          feeAmount: null,
          netAmount: null,
          paidAt: now,
          expiredAt: null,
          errorMessage: null,
          version: 0,
          userId: null,
          openId: null,
          clientIp: null,
          departmentId: null,
        },
      });
      p.status = 'captured';
      p.version += 1;
      p.capturedAmount = captureAmount;
      p.captureOrderNo = order.orderNo;
      p.finishedAt = now;
      p.updatedAt = now;
      return order;
    }, [preauths, mockPaymentOrders]);
    recordMockPaymentSucceeded(order);
    return ok(p, '转支付完成');
  }),
  mock(paymentPreauthContract.release, ({ params, query, ok }) => {
    const p = findScopedPreauth(params.id, query.applicationId);
    if (!p) return notFound('预授权单不存在');
    if (p.status !== 'frozen') return badRequest('仅已冻结的预授权可解冻');
    p.status = 'released';
    p.version += 1;
    p.finishedAt = mockDateTime();
    p.updatedAt = mockDateTime();
    return ok(p, '已解冻');
  }),
  mock(paymentPreauthContract.recover, ({ params, query, ok }) => {
    const p = findScopedPreauth(params.id, query.applicationId);
    if (!p) return notFound('预授权单不存在');
    if (p.status !== 'pending' && p.status !== 'unknown') return ok(p, '查询完成');
    const operation = p.unknownOperation ?? 'freeze';
    if (operation === 'capture' && !p.captureOrderNo)
      return conflict('预授权缺少已提交的转支付订单，请核查业务记录', { status: 409 });
    p.status = operation === 'release' ? 'released' : operation === 'capture' ? 'captured' : 'frozen';
    p.unknownOperation = null;
    p.errorMessage = null;
    p.version += 1;
    p.updatedAt = mockDateTime();
    if (p.status === 'frozen') p.frozenAt ??= p.updatedAt;
    if (p.status === 'captured') {
      p.capturedAmount ??= p.frozenAmount;
      p.finishedAt = p.updatedAt;
    }
    if (p.status === 'released') p.finishedAt = p.updatedAt;
    return ok(p, '查询完成');
  }),
];
// @ts-nocheck -- Demo fixtures intentionally omit production-only credential metadata in some legacy scenarios.
