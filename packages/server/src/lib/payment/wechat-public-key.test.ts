import { generateKeyPairSync, createCipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { verifyWechatSignature } from './wechat-certs';
import { readWechatComplaintNotification } from './wechat-complaints';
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
  config: { wechatPublicKeyId: keyId, wechatPublicKey: keys.publicKey },
  secrets: { wechatApiV3Key: apiV3Key },
} as AdapterContext;

function signedHeaders(body: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = 'sample';
  return new Headers({
    'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': nonce, 'Wechatpay-Serial': keyId,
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
    const ciphertext = Buffer.concat([cipher.update('{"complaint_id":"wechat-test-123"}'), cipher.final(), cipher.getAuthTag()]).toString('base64');
    const body = JSON.stringify({ resource: { algorithm: 'AEAD_AES_256_GCM', ciphertext, nonce, associated_data: associatedData } }, null, 2);
    await expect(readWechatComplaintNotification(context, body, signedHeaders(body))).resolves.toBe('wechat-test-123');
  });
});
