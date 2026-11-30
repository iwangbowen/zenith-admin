import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { captureRawBody } from '../../lib/raw-body-cache';
import { handleNotify } from '../../services/payment/payment.service';
import { handleWechatComplaintNotification } from '../../services/payment/payment-dispute.service';
import paymentPublicRoutes from './payment-public';

vi.mock('../../services/payment/payment.service', () => ({ handleNotify: vi.fn() }));
vi.mock('../../services/payment/payment-dispute.service', () => ({ handleWechatComplaintNotification: vi.fn() }));

const callbackPath = '/api/public/payment/notify';
const callbackToken = 'test-channel-token-for-http-regression';

function buildApp(capture = true) {
  const app = new Hono();
  if (capture) app.use(`${callbackPath}/*`, captureRawBody);
  app.use('*', async (c, next) => {
    await c.req.json();
    await next();
  });
  return app.route(callbackPath, paymentPublicRoutes);
}

beforeEach(() => vi.clearAllMocks());

describe('public payment callback', () => {
  const body = '{ "event_type": "退款", "resource": { "amount": 100 } }';
  const request = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body };

  it('passes the original text to the adapter after middleware parses JSON', async () => {
    vi.mocked(handleNotify).mockResolvedValue({
      ack: { status: 200, contentType: 'application/json', body: '{"code":"SUCCESS"}' },
    });
    const response = await buildApp().request(`${callbackPath}/wechat/${callbackToken}`, request);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(handleNotify).toHaveBeenCalledWith('wechat', callbackToken, body, expect.any(Headers), expect.any(String));
  });

  it('rejects the callback when its original text is unavailable', async () => {
    const response = await buildApp(false).request(`${callbackPath}/wechat/${callbackToken}`, request);
    expect(response.status).toBe(400);
    expect(handleNotify).not.toHaveBeenCalled();
  });

  it('passes the verified merchant path and original complaint body to the complaint service', async () => {
    const response = await buildApp().request(`${callbackPath}/wechat/${callbackToken}/complaints`, request);
    expect(response.status).toBe(204);
    expect(handleWechatComplaintNotification).toHaveBeenCalledWith(callbackToken, body, expect.any(Headers));
  });
});
