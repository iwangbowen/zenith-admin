/**
 * 微信支付 v3 适配器（Node 原生 crypto 实现真实签名/验签，外呼统一走 http-client）。
 *
 * 支持：Native 扫码 / JSAPI / H5；查单 / 关单 / 退款 / 退款查询 / 回调验签解密。
 * 文档：https://pay.weixin.qq.com/docs/merchant/apis/native-payment/
 */
import { createHash, randomBytes } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { httpGet, httpPost } from '../http-client';
import { formatDateTime } from '../datetime';
import logger from '../logger';
import type { CreatePaymentResult } from '@zenith/shared/payment';
import { rsaSign, rsaVerify, aesGcmDecrypt, ensurePem, buildWechatPayAuthorization, wechatNonce as genNonce } from './signing';
import { trySandboxNotify } from './sandbox-notify';
import { getPlatformCert } from './wechat-certs';
import { WECHAT_PROVIDER_MANIFEST } from './capabilities';
import { providerHttpExceptionStatus, providerHttpOptions, readProviderResponseText } from './provider-http';
import { requireSandboxOperation, sandboxContractPreauthOps, sandboxProfitShareReverse } from './adapter-sandbox';
import { approvedBillUrl, billArtifact, providerBillRequest, readBillBytes, withBillEvidence } from './bill-io';
import { parseProviderBill } from './bill-parsers';
import { ProviderBillError } from './bill-types';
import type {
  AdapterContext,
  NotifyResult,
  PaymentChannelAdapter,
  PaymentQueryResult,
  ProfitShareQueryResult,
  ProfitShareReverseInput,
  ProfitShareReverseQueryResult,
  ProfitShareReverseResult,
  ProfitShareReceiver,
  ProfitShareResult,
  RefundQueryResult,
  RefundResult,
  TransferInput,
  TransferQueryResult,
  TransferResult,
} from './types';

const WECHAT_BASE = 'https://api.mch.weixin.qq.com';

function requireField<T>(v: T | null | undefined, name: string): T {
  if (v === null || v === undefined || v === '') throw new HTTPException(400, { message: `微信支付配置缺失：${name}` });
  return v;
}

/**
 * 微信支付 v3 的 API 响应也必须验签，否则被攻陷的出站链路可以伪造
 * “支付成功 / 退款成功 / 转账成功”响应。账单响应在下方有独立的错误分类，
 * 这里统一校验时间戳、平台证书和响应签名。
 */
async function verifyWechatResponse(ctx: AdapterContext, headers: Headers, body: string): Promise<void> {
  if (!body) return;
  const timestamp = headers.get('Wechatpay-Timestamp') ?? '';
  const nonce = headers.get('Wechatpay-Nonce') ?? '';
  const signature = headers.get('Wechatpay-Signature') ?? '';
  const serial = headers.get('Wechatpay-Serial') ?? '';
  if (!signature || !nonce || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
    throw new HTTPException(502, { message: '微信支付响应缺少有效签名头或已过期' });
  }
  const platformCert = (serial ? await getPlatformCert(ctx, serial) : null)
    ?? (ctx.config.wechatPlatformCert ? ensurePem(ctx.config.wechatPlatformCert, 'CERTIFICATE') : null);
  if (!platformCert || !rsaVerify(`${timestamp}\n${nonce}\n${body}\n`, signature, platformCert, 'RSA-SHA256')) {
    throw new HTTPException(502, { message: '微信支付响应验签失败' });
  }
}

function buildAuthToken(ctx: AdapterContext, method: string, urlPath: string, body: string): string {
  return buildWechatPayAuthorization({
    mchid: requireField(ctx.config.wechatMchId, '商户号(mchId)'),
    serialNo: requireField(ctx.config.wechatSerialNo, '证书序列号(serialNo)'),
    privateKey: requireField(ctx.secrets.wechatPrivateKey, '商户私钥'),
    method,
    urlPath,
    body,
  });
}

async function wechatRequest<T = Record<string, unknown>>(
  ctx: AdapterContext,
  method: 'GET' | 'POST',
  urlPath: string,
  bodyObj?: Record<string, unknown>,
): Promise<T> {
  const bodyStr = bodyObj ? JSON.stringify(bodyObj) : '';
  const authToken = buildAuthToken(ctx, method, urlPath, bodyStr);
  const headers: Record<string, string> = {
    Authorization: authToken,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'zenith-admin',
  };
  const url = `${WECHAT_BASE}${urlPath}`;
  const requestOptions = { ...providerHttpOptions(), headers };
  const resp = method === 'GET' ? await httpGet(url, requestOptions) : await httpPost(url, bodyStr, requestOptions);
  const text = await readProviderResponseText(resp, '微信支付');
  if (urlPath.startsWith('/v3/bill/')) {
    if (!resp.ok) {
      let code = '';
      try { code = (JSON.parse(text) as { code?: string }).code ?? ''; } catch { /* Unstructured gateway rejection. */ }
      if (code === 'NO_BILL_EXIST') throw new ProviderBillError('no_bill', '微信未提供该账期账单，需确认出账状态，不代表零交易');
      if (code === 'STATEMENT_CREATING' || code === 'BILL_CREATING') throw new ProviderBillError('waiting', '微信账单正在生成');
      throw new ProviderBillError(resp.status === 429 || resp.status >= 500 ? 'temporary' : 'permanent', `微信账单申请失败(${resp.status}/${code})`);
    }
    const timestamp = resp.headers.get('Wechatpay-Timestamp') ?? '';
    const nonce = resp.headers.get('Wechatpay-Nonce') ?? '';
    const signature = resp.headers.get('Wechatpay-Signature') ?? '';
    const serial = resp.headers.get('Wechatpay-Serial') ?? '';
    const platformCert = (await getPlatformCert(ctx, serial))
      ?? (ctx.config.wechatPlatformCert ? ensurePem(ctx.config.wechatPlatformCert, 'CERTIFICATE') : null);
    if (!signature || !nonce || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || !platformCert || !rsaVerify(`${timestamp}\n${nonce}\n${text}\n`, signature, platformCert, 'RSA-SHA256')) {
      throw new ProviderBillError('integrity', '微信账单申请响应验签失败');
    }
  }
  if (!resp.ok) {
    logger.warn('[wechat-pay] api error', { urlPath, status: resp.status, body: text.slice(0, 500) });
    let msg = `微信支付接口错误(${resp.status})`;
    try {
      const e = JSON.parse(text) as { message?: string };
      if (e.message) msg += `：${e.message}`;
    } catch {
      /* ignore parse error */
    }
    throw new HTTPException(providerHttpExceptionStatus(resp.status), { message: msg });
  }
  // 账单响应在上面的分支里已按 ProviderBillError 分类验签；其余所有成功响应统一验签。
  if (!urlPath.startsWith('/v3/bill/')) await verifyWechatResponse(ctx, resp.headers, text);
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new HTTPException(502, { message: '微信支付响应解析失败' });
  }
}

function buildJsapiParams(ctx: AdapterContext, appId: string, prepayId: string): Record<string, string> {
  const timeStamp = Math.floor(Date.now() / 1000).toString();
  const nonceStr = genNonce();
  const pkg = `prepay_id=${prepayId}`;
  const message = `${appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`;
  const privateKey = ensurePem(requireField(ctx.secrets.wechatPrivateKey, '商户私钥'), 'PRIVATE KEY');
  const paySign = rsaSign(message, privateKey, 'RSA-SHA256');
  return { appId, timeStamp, nonceStr, package: pkg, signType: 'RSA', paySign };
}

function mapTradeState(state: string | undefined): PaymentQueryResult['status'] {
  switch (state) {
    case 'SUCCESS':
      return 'success';
    case 'CLOSED':
    case 'REVOKED':
      return 'closed';
    case 'PAYERROR':
      return 'failed';
    case 'NOTPAY':
    case 'USERPAYING':
      return 'pending';
    default:
      return 'unknown';
  }
}

function mapRefundStatus(status: string | undefined): RefundResult['status'] {
  switch (status) {
    case 'SUCCESS':
      return 'success';
    case 'PROCESSING':
      return 'processing';
    default:
      return 'failed'; // CLOSED / ABNORMAL
  }
}

function mapNotifyTradeStatus(state: string | undefined): NotifyResult['tradeStatus'] {
  if (state === 'SUCCESS') return 'success';
  if (state === 'CLOSED') return 'closed';
  return 'failed';
}

interface WechatTransaction {
  appid?: string;
  mchid?: string;
  trade_state?: string;
  transaction_id?: string;
  amount?: { total?: number; payer_total?: number; currency?: string; payer_currency?: string };
  success_time?: string;
}
interface WechatRefund {
  refund_id?: string;
  status?: string;
  success_time?: string;
}
interface WechatProfitShareOrder {
  order_id?: string;
  state?: string; // PROCESSING / FINISHED
  receivers?: Array<{ result?: string; finish_time?: string; fail_reason?: string }>;
}
interface WechatTransferDetail {
  detail_id?: string;
  detail_status?: string; // INIT / WAIT_PAY / PROCESSING / SUCCESS / FAIL
  fail_reason?: string;
  update_time?: string;
}

function mapProfitShareState(order: WechatProfitShareOrder): ProfitShareQueryResult['status'] {
  if (order.state !== 'FINISHED') return 'processing';
  const results = order.receivers?.map((r) => r.result) ?? [];
  if (results.some((r) => r === 'CLOSED')) return 'failed';
  return results.every((r) => r === 'SUCCESS') ? 'success' : 'processing';
}

function mapTransferDetailStatus(status: string | undefined): TransferQueryResult['status'] {
  if (status === 'SUCCESS') return 'success';
  if (status === 'FAIL') return 'failed';
  return 'processing'; // INIT / WAIT_PAY / PROCESSING
}

/** 微信分账接收方类型映射：商户号 / 个人 openid */
function wechatReceiverType(receiverType: ProfitShareReceiver['receiverType']): string {
  return receiverType === 'personal' ? 'PERSONAL_OPENID' : 'MERCHANT_ID';
}

function appendH5Redirect(payUrl: string, returnUrl: string | null): string {
  if (!returnUrl) return payUrl;
  const url = new URL(payUrl);
  url.searchParams.set('redirect_url', returnUrl);
  return url.toString();
}

export const wechatPayAdapter: PaymentChannelAdapter = {
  channel: 'wechat',
  manifest: WECHAT_PROVIDER_MANIFEST,

  async createPayment(ctx, order): Promise<CreatePaymentResult> {
    const expiredAtSandbox = order.expiredAt ? formatDateTime(order.expiredAt) : undefined;
    if (ctx.config.sandbox) {
      logger.info('[wechat-pay] simulate createPayment (sandbox)', { orderNo: order.orderNo, payMethod: order.payMethod });
      await Promise.resolve();
      const mockNo = `SBX${order.orderNo}`;
      switch (order.payMethod) {
        case 'wechat_native':
          return { orderNo: order.orderNo, channel: 'wechat', payMethod: order.payMethod, codeUrl: `weixin://wxpay/bizpayurl?pr=${mockNo}`, expiredAt: expiredAtSandbox };
        case 'wechat_h5':
          return { orderNo: order.orderNo, channel: 'wechat', payMethod: order.payMethod, payUrl: appendH5Redirect(`https://sandbox.wechatpay.example/h5/${mockNo}`, order.returnUrl), expiredAt: expiredAtSandbox };
        case 'wechat_jsapi':
          return { orderNo: order.orderNo, channel: 'wechat', payMethod: order.payMethod, jsapiParams: { appId: 'sandbox', timeStamp: String(Math.floor(Date.now() / 1000)), nonceStr: mockNo, package: `prepay_id=${mockNo}`, signType: 'RSA', paySign: 'sandbox' }, expiredAt: expiredAtSandbox };
        default:
          throw new HTTPException(400, { message: `微信支付不支持的支付方式：${order.payMethod}` });
      }
    }
    const appId = requireField(ctx.config.wechatAppId, 'AppId');
    const mchid = requireField(ctx.config.wechatMchId, '商户号');
    const base: Record<string, unknown> = {
      appid: appId,
      mchid,
      description: order.subject,
      out_trade_no: order.outTradeNo,
      notify_url: ctx.notifyUrl,
      amount: { total: order.amount, currency: order.currency || 'CNY' },
    };
    const expiredAt = order.expiredAt ? formatDateTime(order.expiredAt) : undefined;
    switch (order.payMethod) {
      case 'wechat_native': {
        const res = await wechatRequest<{ code_url: string }>(ctx, 'POST', '/v3/pay/transactions/native', base);
        return { orderNo: order.orderNo, channel: 'wechat', payMethod: order.payMethod, codeUrl: res.code_url, expiredAt };
      }
      case 'wechat_h5': {
        const body = { ...base, scene_info: { payer_client_ip: order.clientIp || '127.0.0.1', h5_info: { type: 'Wap' } } };
        const res = await wechatRequest<{ h5_url: string }>(ctx, 'POST', '/v3/pay/transactions/h5', body);
        return { orderNo: order.orderNo, channel: 'wechat', payMethod: order.payMethod, payUrl: appendH5Redirect(res.h5_url, order.returnUrl), expiredAt };
      }
      case 'wechat_jsapi': {
        const openId = requireField(order.openId, 'JSAPI openId');
        const body = { ...base, payer: { openid: openId } };
        const res = await wechatRequest<{ prepay_id: string }>(ctx, 'POST', '/v3/pay/transactions/jsapi', body);
        return {
          orderNo: order.orderNo,
          channel: 'wechat',
          payMethod: order.payMethod,
          jsapiParams: buildJsapiParams(ctx, appId, res.prepay_id),
          expiredAt,
        };
      }
      default:
        throw new HTTPException(400, { message: `微信支付不支持的支付方式：${order.payMethod}` });
    }
  },

  async queryPayment(ctx, order): Promise<PaymentQueryResult> {
    if (ctx.config.sandbox) {
      // 沙箱无渠道侧订单：维持本地状态（pending），由运营「模拟支付成功」推进
      await Promise.resolve();
      return {
        status: order.status === 'success' ? 'success' : 'pending',
        merchantId: ctx.config.wechatMchId ?? undefined,
        providerAppId: ctx.config.wechatAppId ?? undefined,
        currency: order.currency || 'CNY',
      };
    }
    const mchid = requireField(ctx.config.wechatMchId, '商户号');
    const res = await wechatRequest<WechatTransaction>(
      ctx,
      'GET',
      `/v3/pay/transactions/out-trade-no/${order.outTradeNo}?mchid=${mchid}`,
    );
    if (!res.mchid || res.mchid !== mchid) {
      throw new HTTPException(502, { message: '微信查单响应商户号不匹配' });
    }
    const expectedAppId = requireField(ctx.config.wechatAppId, 'AppId');
    if (!res.appid || res.appid !== expectedAppId) {
      throw new HTTPException(502, { message: '微信查单响应 AppId 不匹配' });
    }
    return {
      status: mapTradeState(res.trade_state),
      channelTradeNo: res.transaction_id,
      providerEventId: res.transaction_id,
      merchantId: res.mchid,
      providerAppId: res.appid,
      currency: res.amount?.payer_currency ?? res.amount?.currency,
      paidAmount: res.amount?.payer_total ?? res.amount?.total,
      paidAt: res.success_time ? new Date(res.success_time) : undefined,
      raw: res,
    };
  },

  async closePayment(ctx, order): Promise<void> {
    if (ctx.config.sandbox) {
      await Promise.resolve();
      return;
    }
    const mchid = requireField(ctx.config.wechatMchId, '商户号');
    await wechatRequest(ctx, 'POST', `/v3/pay/transactions/out-trade-no/${order.outTradeNo}/close`, { mchid });
  },

  async refund(ctx, order, refund): Promise<RefundResult> {
    if (ctx.config.sandbox) {
      logger.info('[wechat-pay] simulate refund (sandbox)', { outRefundNo: refund.outRefundNo, amount: refund.refundAmount });
      await Promise.resolve();
      return { channelRefundNo: `WXRF${Date.now()}${randomBytes(3).toString('hex')}`, status: 'success' };
    }
    const body: Record<string, unknown> = {
      out_trade_no: order.outTradeNo,
      out_refund_no: refund.outRefundNo,
      reason: refund.reason || undefined,
      notify_url: ctx.notifyUrl,
      amount: { refund: refund.refundAmount, total: refund.totalAmount, currency: 'CNY' },
    };
    const res = await wechatRequest<WechatRefund>(ctx, 'POST', '/v3/refund/domestic/refunds', body);
    return { channelRefundNo: res.refund_id, status: mapRefundStatus(res.status), raw: res };
  },

  async queryRefund(ctx, refund): Promise<RefundQueryResult> {
    if (ctx.config.sandbox) {
      await Promise.resolve();
      return { status: 'success' };
    }
    const res = await wechatRequest<WechatRefund>(ctx, 'GET', `/v3/refund/domestic/refunds/${refund.outRefundNo}`);
    return {
      channelRefundNo: res.refund_id,
      status: mapRefundStatus(res.status),
      refundedAt: res.success_time ? new Date(res.success_time) : undefined,
      raw: res,
    };
  },

  async verifyNotify(ctx, rawBody, headers): Promise<NotifyResult> {
    // 沙箱配置 + 协议头：走统一沙箱回调协议（明文 JSON），生产配置不受影响
    const sandboxResult = trySandboxNotify(ctx, rawBody, headers, { body: JSON.stringify({ code: 'SUCCESS', message: '成功' }), contentType: 'application/json', status: 200 });
    if (sandboxResult) return sandboxResult;
    const timestamp = headers.get('Wechatpay-Timestamp') ?? '';
    const nonce = headers.get('Wechatpay-Nonce') ?? '';
    const signature = headers.get('Wechatpay-Signature') ?? '';
    const serial = headers.get('Wechatpay-Serial') ?? '';
    const timestampSeconds = Number(timestamp);
    if (!Number.isInteger(timestampSeconds) || Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > 5 * 60) {
      return {
        valid: false,
        scene: 'payment',
        tradeStatus: 'unknown',
        ack: { body: JSON.stringify({ code: 'FAIL', message: '时间戳无效' }), contentType: 'application/json', status: 401 },
        message: '微信回调时间戳无效或已过期',
      };
    }
    const message = `${timestamp}\n${nonce}\n${rawBody}\n`;
    // 优先按回调头 Wechatpay-Serial 选用自动下载的平台证书（应对证书轮换）；回退到手工配置的证书
    let platformCert = '';
    if (serial) {
      const downloaded = await getPlatformCert(ctx, serial);
      if (downloaded) platformCert = downloaded;
    }
    if (!platformCert && ctx.config.wechatPlatformCert) {
      platformCert = ensurePem(ctx.config.wechatPlatformCert, 'CERTIFICATE');
    }
    const valid = platformCert ? rsaVerify(message, signature, platformCert, 'RSA-SHA256') : false;
    const ack = valid
      ? { body: JSON.stringify({ code: 'SUCCESS', message: '成功' }), contentType: 'application/json', status: 200 }
      : { body: JSON.stringify({ code: 'FAIL', message: '验签失败' }), contentType: 'application/json', status: 401 };
    if (!valid) return { valid: false, scene: 'payment', tradeStatus: 'unknown', ack, message: '微信回调验签失败' };

    let envelope: Record<string, unknown>;
    try {
      envelope = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return { valid: false, scene: 'payment', tradeStatus: 'unknown', ack, message: '回调体解析失败' };
    }
    const resource = (envelope.resource ?? {}) as { nonce?: string; associated_data?: string; ciphertext?: string };
    const apiV3Key = requireField(ctx.secrets.wechatApiV3Key, 'APIv3 Key');
    let data: Record<string, any>;
    try {
      const plaintext = aesGcmDecrypt(apiV3Key, resource.nonce ?? '', resource.associated_data ?? '', resource.ciphertext ?? '');
      data = JSON.parse(plaintext) as Record<string, any>;
    } catch (err) {
      logger.warn('[wechat-pay] decrypt notify failed', { err });
      return { valid: false, scene: 'payment', tradeStatus: 'unknown', ack, message: '回调解密失败' };
    }

    const eventType = typeof envelope.event_type === 'string' ? envelope.event_type : '';
    const isRefund = eventType.includes('REFUND');
    const merchantId = typeof data.mchid === 'string' ? data.mchid : undefined;
    const providerAppId = typeof data.appid === 'string' ? data.appid : undefined;
    const currency = typeof data.amount?.payer_currency === 'string'
      ? data.amount.payer_currency
      : typeof data.amount?.currency === 'string'
        ? data.amount.currency
        : undefined;
    // 微信退款通知通常只带 mchid，不带 appid/币种；退款场景以本地退款单绑定的
    // 商户配置为准，支付场景仍强校验 appid + 币种。
    const identityValid = merchantId === ctx.config.wechatMchId && (isRefund || providerAppId === ctx.config.wechatAppId);
    if (!identityValid || (!isRefund && !currency)) {
      return {
        valid: false,
        scene: isRefund ? 'refund' : 'payment',
        tradeStatus: 'unknown',
        ack: { body: JSON.stringify({ code: 'FAIL', message: '商户身份不匹配' }), contentType: 'application/json', status: 401 },
        message: !identityValid ? '微信回调商户号或 AppId 不匹配' : '微信回调缺少币种',
      };
    }
    const providerEventId = typeof envelope.id === 'string' ? envelope.id : undefined;
    if (!providerEventId) {
      return {
        valid: false,
        scene: eventType.includes('REFUND') ? 'refund' : 'payment',
        tradeStatus: 'unknown',
        ack: { body: JSON.stringify({ code: 'FAIL', message: '事件标识缺失' }), contentType: 'application/json', status: 400 },
        message: '微信回调缺少事件标识',
      };
    }
    if (isRefund) {
      return {
        valid: true,
        scene: 'refund',
        ack,
        providerEventId,
        merchantId,
        providerAppId,
        currency,
        outTradeNo: data.out_trade_no,
        outRefundNo: data.out_refund_no,
        channelRefundNo: data.refund_id,
        tradeStatus: data.refund_status === 'SUCCESS' ? 'refunded' : 'failed',
        paidAmount: typeof data.amount?.refund === 'number' ? data.amount.refund : undefined,
        raw: data,
      };
    }
    if (!eventType.includes('TRANSACTION')) {
      return {
        valid: false,
        scene: 'payment',
        tradeStatus: 'unknown',
        ack: { body: JSON.stringify({ code: 'FAIL', message: '事件类型不支持' }), contentType: 'application/json', status: 400 },
        message: `不支持的微信回调事件：${eventType || 'unknown'}`,
      };
    }
    return {
      valid: true,
      scene: 'payment',
      ack,
      providerEventId,
      merchantId,
      providerAppId,
      currency,
      outTradeNo: data.out_trade_no,
      channelTradeNo: data.transaction_id,
      tradeStatus: mapNotifyTradeStatus(data.trade_state),
      paidAmount: data.amount?.payer_total ?? data.amount?.total,
      paidAt: data.success_time ? new Date(data.success_time) : undefined,
      raw: data,
    };
  },

  async testConnectivity(ctx: AdapterContext): Promise<void> {
    const fakeNo = `TEST${Date.now()}`;
    try {
      await wechatRequest(ctx, 'GET', `/v3/pay/transactions/out-trade-no/${fakeNo}`);
      // 真实订单意外命中也视为凭据可用
    } catch (err) {
      if (!(err instanceof HTTPException)) throw err;
      const msg = err.message ?? '';
      // ORDER_NOT_EXIST / RESOURCE_NOT_EXISTS = 凭据有效，订单不存在属预期
      if (msg.includes('ORDER_NOT_EXIST') || msg.includes('RESOURCE_NOT_EXISTS')) return;
      throw err; // 签名错误 / 商户号不存在 / 其他鉴权失败
    }
  },

  async profitShare(ctx: AdapterContext, order, receiver: ProfitShareReceiver, outSharingNo: string): Promise<ProfitShareResult> {
    if (ctx.config.sandbox) {
      // 沙箱：模拟受理成功（真实分账需商户开通分账权限并添加接收方）
      logger.info('[wechat-pay] simulate profit share (sandbox)', { orderNo: order.orderNo, account: receiver.account, amount: receiver.amount });
      await Promise.resolve();
      return { channelSharingNo: `WXSHARE${Date.now()}${randomBytes(3).toString('hex')}`, status: 'success' };
    }
    const appId = requireField(ctx.config.wechatAppId, 'AppId');
    const transactionId = requireField(order.channelTradeNo, '微信订单号(channelTradeNo)');
    const body = {
      appid: appId,
      transaction_id: transactionId,
      out_order_no: outSharingNo,
      unfreeze_unsplit: false,
      receivers: [
        {
          type: wechatReceiverType(receiver.receiverType),
          account: receiver.account,
          amount: receiver.amount,
          description: (receiver.name ? `分给${receiver.name}` : '订单分账').slice(0, 80),
        },
      ],
    };
    let res: WechatProfitShareOrder;
    try {
      res = await wechatRequest<WechatProfitShareOrder>(ctx, 'POST', '/v3/profitsharing/orders', body);
    } catch (err) {
      // 接收方尚未添加：自动添加后重试一次（重复添加微信按幂等处理）
      const msg = err instanceof HTTPException ? err.message : '';
      if (!/RECEIVER|接收方/i.test(msg)) throw err;
      await wechatRequest(ctx, 'POST', '/v3/profitsharing/receivers/add', {
        appid: appId,
        type: wechatReceiverType(receiver.receiverType),
        account: receiver.account,
        relation_type: receiver.receiverType === 'personal' ? 'DISTRIBUTOR' : 'PARTNER',
        name: receiver.receiverType === 'personal' ? undefined : receiver.name,
      });
      res = await wechatRequest<WechatProfitShareOrder>(ctx, 'POST', '/v3/profitsharing/orders', body);
    }
    return { channelSharingNo: res.order_id, status: mapProfitShareState(res), raw: res };
  },

  async queryProfitShare(ctx: AdapterContext, order, outSharingNo: string): Promise<ProfitShareQueryResult> {
    if (ctx.config.sandbox) {
      await Promise.resolve();
      return { status: 'success' };
    }
    const transactionId = requireField(order.channelTradeNo, '微信订单号(channelTradeNo)');
    const res = await wechatRequest<WechatProfitShareOrder>(
      ctx,
      'GET',
      `/v3/profitsharing/orders/${encodeURIComponent(outSharingNo)}?transaction_id=${encodeURIComponent(transactionId)}`,
    );
    const finish = res.receivers?.find((r) => r.finish_time)?.finish_time;
    return { status: mapProfitShareState(res), channelSharingNo: res.order_id, finishedAt: finish ? new Date(finish) : undefined, raw: res };
  },

  async reverseProfitShare(ctx: AdapterContext, order, input: ProfitShareReverseInput): Promise<ProfitShareReverseResult> {
    requireSandboxOperation(ctx, 'profit-sharing.reverse', 'wechat');
    logger.info('[wechat-pay] signed sandbox profit-sharing reversal', { outReversalNo: input.outReversalNo, amount: input.amount });
    return sandboxProfitShareReverse(ctx, order, input, { prefix: 'WXPSR', label: 'wechat' });
  },

  async queryProfitShareReverse(ctx: AdapterContext, order, input: ProfitShareReverseInput): Promise<ProfitShareReverseQueryResult> {
    return sandboxProfitShareReverse(ctx, order, input, { prefix: 'WXPSR', label: 'wechat', query: true });
  },

  async transfer(ctx: AdapterContext, input: TransferInput): Promise<TransferResult> {
    if (ctx.config.sandbox) {
      logger.info('[wechat-pay] simulate transfer (sandbox)', { outTransferNo: input.outTransferNo, amount: input.amount });
      await Promise.resolve();
      return { channelTransferNo: `WXTRF${Date.now()}${randomBytes(3).toString('hex')}`, status: 'success' };
    }
    if (input.amount >= 200_000) {
      throw new HTTPException(400, { message: '微信大额转账需要加密传输收款人实名，当前生产适配器尚未实现该能力' });
    }
    const appId = requireField(ctx.config.wechatAppId, 'AppId');
    const remark = (input.remark || '转账').slice(0, 32);
    const res = await wechatRequest<{ batch_id?: string }>(ctx, 'POST', '/v3/transfer/batches', {
      appid: appId,
      out_batch_no: input.outTransferNo,
      batch_name: remark,
      batch_remark: remark,
      total_amount: input.amount,
      total_num: 1,
      transfer_detail_list: [
        {
          out_detail_no: input.outTransferNo,
          transfer_amount: input.amount,
          transfer_remark: remark,
          openid: input.receiverAccount,
          // 明细金额 ≥ 2000 元时微信要求实名 user_name（RSA 加密），本实现面向小额场景不传
        },
      ],
    });
    // 受理成功即 processing，终态由 queryTransfer 同步
    return { channelTransferNo: res.batch_id, status: 'processing', raw: res };
  },

  async queryTransfer(ctx: AdapterContext, input): Promise<TransferQueryResult> {
    if (ctx.config.sandbox) {
      await Promise.resolve();
      return { status: 'success' };
    }
    const res = await wechatRequest<WechatTransferDetail>(
      ctx,
      'GET',
      `/v3/transfer/batches/out-batch-no/${encodeURIComponent(input.outTransferNo)}/details/out-detail-no/${encodeURIComponent(input.outTransferNo)}`,
    );
    return {
      status: mapTransferDetailStatus(res.detail_status),
      channelTransferNo: res.detail_id,
      finishedAt: res.update_time ? new Date(res.update_time) : undefined,
      failReason: res.fail_reason,
      raw: res,
    };
  },

  async downloadBill(ctx, billDate, kind = 'trade') {
    return providerBillRequest(async () => {
      if (ctx.config.sandbox) throw new ProviderBillError('permanent', '沙箱账单必须由独立模拟来源生成');
      const endpoint = kind === 'trade' ? 'tradebill' : 'fundflowbill';
      const query = kind === 'trade' ? 'bill_type=ALL' : 'account_type=BASIC';
      const meta = await wechatRequest<{ download_url?: string; hash_type?: string; hash_value?: string }>(ctx, 'GET', `/v3/bill/${endpoint}?bill_date=${encodeURIComponent(billDate)}&${query}`);
      if (!meta.download_url || meta.hash_type !== 'SHA1' || !/^[a-fA-F0-9]{40}$/.test(meta.hash_value ?? '')) {
        throw new ProviderBillError('integrity', '微信账单缺少有效下载地址或 SHA1 摘要');
      }
      const downloadUrl = approvedBillUrl(meta.download_url, 'wechat');
      const url = new URL(downloadUrl);
      const resp = await httpGet(downloadUrl, {
        ...providerHttpOptions(),
        headers: { Authorization: buildAuthToken(ctx, 'GET', `${url.pathname}${url.search}`, ''), Accept: 'text/csv', 'User-Agent': 'zenith-admin' },
      });
      const bytes = await readBillBytes(resp);
      if (!resp.ok) throw new ProviderBillError(resp.status === 429 || resp.status >= 500 ? 'temporary' : 'permanent', `微信账单下载失败(${resp.status})`);
      const filename = `wechat_${ctx.config.wechatMchId}_${billDate}_${kind}.csv`;
      const artifact = billArtifact(bytes, filename);
      const providerHash = meta.hash_value as string;
      artifact.providerHash = { algorithm: 'SHA1', value: providerHash };
      return withBillEvidence([artifact], () => {
        if (createHash('sha1').update(bytes).digest('hex') !== providerHash.toLowerCase()) throw new ProviderBillError('integrity', '微信账单 SHA1 摘要不匹配');
        const result = parseProviderBill('wechat', kind, bytes, filename, requireField(ctx.config.wechatMchId, '商户号'), billDate);
        result.artifacts = [artifact];
        return result;
      });
    });
  },

  // ── 签约代扣（委托代扣）/ 预授权：真实模式需商户开通对应产品权限，本期仅支持沙箱模拟 ──
  ...sandboxContractPreauthOps({
    label: 'wechat',
    logPrefix: '[wechat-pay]',
    refs: { contract: 'WXCT', preauth: 'WXPA', preauthCapture: 'WXPAC', deduct: 'WXDED' },
    deductSuffix: () => randomBytes(3).toString('hex'),
    liveMessages: {
      sign: '微信委托代扣需商户开通产品权限，当前仅支持沙箱渠道签约',
      terminate: '微信委托代扣需商户开通产品权限，当前仅支持沙箱渠道解约',
      deduct: '微信委托代扣需商户开通产品权限，当前仅支持沙箱渠道扣款',
      preauthFreeze: '微信预授权需商户开通资金授权产品权限，当前仅支持沙箱渠道冻结',
      preauthCapture: '微信预授权需商户开通资金授权产品权限，当前仅支持沙箱渠道转支付',
      preauthRelease: '微信预授权需商户开通资金授权产品权限，当前仅支持沙箱渠道解冻',
    },
  }),
};
