import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentMethodContract } from '@zenith/shared/payment';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listMethodConfigs, listEnabledMethodConfigs, getMethodConfig, updateMethodConfig } = lazyService(
  () => import('../../services/payment/payment-method.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

const enabledRoute = defineContractRoute(paymentMethodContract.enabled, {
  handler: async (c) => c.json(okBody(await listEnabledMethodConfigs()), 200),
});

mountCrud(
  router,
  paymentMethodContract,
  { get: getMethodConfig, update: updateMethodConfig, list: listMethodConfigs },
  {},
  [enabledRoute],
);

export default router;
