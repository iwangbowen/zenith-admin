import { generateKeyPairSync, createCipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { verifyWechatSignature } from './wechat-certs';
import {
  getWechatComplaint,
  readWechatComplaintNotification,
  updateWechatComplaintRefundApproval,
} from './wechat-complaints';
import { httpGet, httpPost, type HttpResponse } from '../http-client';
import { rsaSign } from './signing';
import type { AdapterContext } from './types';

vi.mock('../http-client', () => ({ httpGet: vi.fn(), httpPost: vi.fn() }));

const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const keyId = 'PUB_KEY_ID_QA';
const apiV3Key = 'a'.repeat(32);
const context = {
  config: {
    wechatPublicKeyId: keyId,
    wechatPublicKey: keys.publicKey,
    wechatMchId: '1900000001',
    wechatSerialNo: 'TEST-SERIAL',
  },
  secrets: { wechatApiV3Key: apiV3Key, wechatPrivateKey: keys.privateKey },
} as AdapterContext;

function signedHeaders(body: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = 'sample';
  return new Headers({
    'Wechatpay-Timestamp': timestamp,
    'Wechatpay-Nonce': nonce,
    'Wechatpay-Serial': keyId,
    'Wechatpay-Signature': rsaSign(`${timestamp}\n${nonce}\n${body}\n`, keys.privateKey),
  });
}

describe('微信支付公钥', () => {
  it('按公钥 ID 校验包含空白和中文的原始报文', async () => {
    const body = '{ "data": "支付" }';
    const headers = signedHeaders(body);
    expect(await verifyWechatSignature(context, headers, body)).toBe(true);
    expect(await verifyWechatSignature(context, headers, '{"data":"支付"}')).toBe(false);
    headers.set('Wechatpay-Serial', 'PUB_KEY_ID_OTHER');
    expect(await verifyWechatSignature(context, headers, body)).toBe(false);
  });

  it('验签后解密并读取消费者投诉单号', async () => {
    const nonce = '01bcde012345';
    const associatedData = 'complaint';
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(apiV3Key), Buffer.from(nonce));
    cipher.setAAD(Buffer.from(associatedData));
    const ciphertext = Buffer.concat([
      cipher.update('{"complaint_id":"wechat-test-123"}'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64');
    const body = JSON.stringify(
      { resource: { algorithm: 'AEAD_AES_256_GCM', ciphertext, nonce, associated_data: associatedData } },
      null,
      2,
    );
    await expect(readWechatComplaintNotification(context, body, signedHeaders(body))).resolves.toBe('wechat-test-123');
  });

  it('按直连商户回包核验投诉，并发送退款审批', async () => {
    const complaintId = 'test-complaint-1';
    const body = JSON.stringify({
      complaint_id: complaintId,
      complaint_time: '2026-01-01T00:00:00+08:00',
      complaint_state: 'PENDING',
      problem_type: 'REFUND',
      apply_refund_amount: 300,
      complaint_order_info: [{ out_trade_no: 'merchant-attempt-1', amount: 500 }],
    });
    vi.mocked(httpGet).mockImplementation(
      async () => new Response(body, { headers: signedHeaders(body) }) as unknown as HttpResponse,
    );
    vi.mocked(httpPost).mockResolvedValue(new Response(null, { status: 204 }) as unknown as HttpResponse);

    await expect(getWechatComplaint(context, complaintId)).resolves.toMatchObject({
      problem_type: 'REFUND',
      apply_refund_amount: 300,
    });
    await expect(getWechatComplaint(context, 'another-complaint')).rejects.toMatchObject({ status: 409 });
    await updateWechatComplaintRefundApproval(context, complaintId, 'APPROVE');
    expect(httpPost).toHaveBeenCalledWith(
      `https://api.mch.weixin.qq.com/v3/merchant-service/complaints-v2/${complaintId}/update-refund-progress`,
      JSON.stringify({ action: 'APPROVE', launch_refund_day: 1 }),
      expect.objectContaining({ headers: expect.objectContaining({ 'Wechatpay-Serial': keyId }) }),
    );
  });
});
