import { OpenAPIHono } from '@hono/zod-openapi';
import { bizPayDemoContract } from '@zenith/shared/biz';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { getClientIp } from '../../lib/request-helpers';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listBizPayDemos, getBizPayDemo, createBizPayDemo, deleteBizPayDemo, simulateBizPayDemoPaid } = lazyService(
  () => import('../../services/payment/biz-pay-demo.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });
const payRoute = defineDurableContractRoute(bizPayDemoContract.pay, {
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'pay',
        effectType: 'biz.pay-demo.pay',
        payload: {
          id: c.req.valid('param').id,
          input: c.req.valid('json'),
          clientIp: getClientIp(c),
          actor: captureCommandActor(),
        },
      },
    ],
  }),
});

const simulateRoute = defineContractRoute(bizPayDemoContract.simulatePaid, {
  handler: async (c) => c.json(okBody(await simulateBizPayDemoPaid(c.req.valid('param').id), '已模拟支付成功'), 200),
});

mountCrud(
  router,
  bizPayDemoContract,
  { list: listBizPayDemos, get: getBizPayDemo, create: createBizPayDemo, remove: deleteBizPayDemo },
  { messages: { remove: '已删除' } },
  [payRoute, simulateRoute],
);

export default router;
