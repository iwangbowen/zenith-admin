/**
 * 支付链接公开端点（无需登录的 C 端用户：打开链接 / 下单 / 恢复收银台会话）。
 *
 * - 展示链接信息
 * - 创建收银台会话并下单
 * - 恢复收银台会话
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { eq } from 'drizzle-orm';
import { paymentLinkPublicContract } from '@zenith/shared/payment';
import { db } from '../../db';
import { paymentLinks } from '../../db/schema';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { buildCommandContext } from '../../lib/command-kernel/context';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';
import { getClientIp } from '../../lib/request-helpers';
import { namedRateLimit } from '../../middleware/rate-limit';
import { lazyService } from '../../lib/lazy-service';
const { getPublicLink } = lazyService(() => import('../../services/payment/payment-link.service'));
const { getPublicCashierSession } = lazyService(() => import('../../services/payment/payment-cashier-session.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const getRoute = defineContractRoute(paymentLinkPublicContract.detail, {
  middleware: [],
  handler: async (c) => c.json(okBody(await getPublicLink(c.req.valid('param').token)), 200),
});

const payRoute = defineDurableContractRoute(paymentLinkPublicContract.pay, {
  middleware: [namedRateLimit('payment_public_link_pay')],
  resolveContext: async (c) => {
    const token = c.req.valid('param').token;
    const [link] = await db
      .select({ id: paymentLinks.id, tenantId: paymentLinks.tenantId })
      .from(paymentLinks)
      .where(eq(paymentLinks.token, token))
      .limit(1);
    if (!link) throw new HTTPException(404, { message: '支付链接不存在或已失效' });
    // 公开链接支付以链接自身所属租户作为可信 RLS 作用域，不能落回默认 system scope。
    return buildCommandContext({
      tenantId: link.tenantId ?? null,
      kind: 'public',
      actorId: `payment-link:${link.id}`,
    });
  },
  accept: async (c) => {
    const { token } = c.req.valid('param');
    const body = c.req.valid('json');
    return {
      effects: [
        {
          effectKey: 'pay',
          effectType: 'payment.link.pay',
          retryPolicy: 'idempotent',
          maxAttempts: 3,
          payload: {
            token,
            input: { ...body, clientIp: getClientIp(c) },
            actor: captureCommandActor(),
          },
        },
      ],
    };
  },
});

const sessionRoute = defineContractRoute(paymentLinkPublicContract.session, {
  middleware: [namedRateLimit('payment_public_link_session')],
  handler: async (c) => {
    const { token, sessionToken } = c.req.valid('param');
    return c.json(okBody(await getPublicCashierSession(token, sessionToken)), 200);
  },
});

router.openapiRoutes([getRoute, payRoute, sessionRoute] as const);

export default router;
