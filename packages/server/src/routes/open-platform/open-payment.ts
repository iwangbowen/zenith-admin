/** 支付开放 API：全部租户与应用上下文来自 openPrincipal。 */
import { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { openPaymentContract } from '@zenith/shared/payment';
import {
  defineContractRoute,
  defineDurableContractRoute,
  defineAutoDurableContractRoute,
} from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { requireOpenScope, requireOpenSignatureChannel, type OpenPrincipal } from '../../middleware/open-gateway';
import { getClientIp } from '../../lib/request-helpers';
import {
  getOpenPaymentCapabilities,
  getOpenPaymentIntent,
  getOpenPaymentIntentByBusiness,
  getOpenPaymentRefund,
  type OpenPaymentPrincipal,
} from '../../services/payment/payment-open.service';

const router = new OpenAPIHono({ defaultHook: validationHook });

/** 各端点所需 scope；同时供端点目录展示 */
const OPEN_PAYMENT_SCOPES = {
  createIntent: 'payment:intent:create',
  intentDetail: 'payment:intent:read',
  intentByBusiness: 'payment:intent:read',
  cancelIntent: 'payment:intent:create',
  createRefund: 'payment:refund:create',
  refundDetail: 'payment:refund:read',
  capabilities: 'payment:intent:read',
} as const satisfies Record<Exclude<keyof typeof openPaymentContract, 'basePath'>, string>;

function principalOf(c: Context): OpenPrincipal {
  const principal = c.get('openPrincipal');
  if (!principal) throw new HTTPException(401, { message: '缺少有效的开放应用身份' });
  return principal;
}

/** 仅保留可安全写入加密命令载荷的最小子集，不包含签名密钥。 */
function durablePrincipalOf(c: Context): OpenPaymentPrincipal {
  const principal = principalOf(c);
  return {
    app: { id: principal.app.id, environment: principal.app.environment, clientId: principal.app.clientId },
    tenantId: principal.tenantId,
    channel: principal.channel,
    userId: principal.userId,
  };
}

const createIntentRoute = defineDurableContractRoute(openPaymentContract.createIntent, {
  middleware: [requireOpenSignatureChannel, requireOpenScope(OPEN_PAYMENT_SCOPES.createIntent)],
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'create-intent',
        effectType: 'open.payment.intent.create',
        payload: {
          principal: durablePrincipalOf(c),
          data: c.req.valid('json'),
          clientIp: getClientIp(c),
        },
      },
    ],
  }),
});

const getIntentRoute = defineContractRoute(openPaymentContract.intentDetail, {
  middleware: [requireOpenScope(OPEN_PAYMENT_SCOPES.intentDetail)],
  handler: async (c) => c.json(okBody(await getOpenPaymentIntent(principalOf(c), c.req.valid('param').paymentNo)), 200),
});

const getIntentByBusinessRoute = defineContractRoute(openPaymentContract.intentByBusiness, {
  middleware: [requireOpenScope(OPEN_PAYMENT_SCOPES.intentByBusiness)],
  handler: async (c) => c.json(okBody(await getOpenPaymentIntentByBusiness(principalOf(c), c.req.valid('query'))), 200),
});

const cancelIntentRoute = defineAutoDurableContractRoute(openPaymentContract.cancelIntent, {
  middleware: [requireOpenSignatureChannel, requireOpenScope(OPEN_PAYMENT_SCOPES.cancelIntent)],
  prepare: async (c) => {
    await getOpenPaymentIntent(principalOf(c), c.req.valid('param').paymentNo);
  },
});

const createRefundRoute = defineDurableContractRoute(openPaymentContract.createRefund, {
  middleware: [requireOpenSignatureChannel, requireOpenScope(OPEN_PAYMENT_SCOPES.createRefund)],
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'create-refund',
        effectType: 'open.payment.refund.create',
        payload: {
          principal: durablePrincipalOf(c),
          data: c.req.valid('json'),
        },
      },
    ],
  }),
});

const getRefundRoute = defineContractRoute(openPaymentContract.refundDetail, {
  middleware: [requireOpenScope(OPEN_PAYMENT_SCOPES.refundDetail)],
  handler: async (c) => c.json(okBody(await getOpenPaymentRefund(principalOf(c), c.req.valid('param').refundNo)), 200),
});

const capabilitiesRoute = defineContractRoute(openPaymentContract.capabilities, {
  middleware: [requireOpenScope(OPEN_PAYMENT_SCOPES.capabilities)],
  handler: async (c) => c.json(okBody(await getOpenPaymentCapabilities(principalOf(c))), 200),
});

router.openapiRoutes([
  createIntentRoute,
  getIntentByBusinessRoute,
  getIntentRoute,
  cancelIntentRoute,
  createRefundRoute,
  getRefundRoute,
  capabilitiesRoute,
] as const);

/** 开放 API 控制台展示的端点目录（来自契约）。 */
export const OPEN_PAYMENT_ENDPOINTS: Array<{ method: string; path: string; summary: string; scope: string | null }> = (
  Object.keys(OPEN_PAYMENT_SCOPES) as Array<keyof typeof OPEN_PAYMENT_SCOPES>
).map((name) => {
  const operation = openPaymentContract[name];
  return {
    method: operation.method.toUpperCase(),
    path: operation.fullPath,
    summary: operation.summary,
    scope: OPEN_PAYMENT_SCOPES[name],
  };
});

export default router;
