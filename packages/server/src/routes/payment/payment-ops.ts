import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentOpsContract } from '@zenith/shared/payment';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { getClientIp } from '../../lib/request-helpers';

import { lazyService } from '../../lib/lazy-service';

const { getOrderDetail } = lazyService(() => import('../../services/payment/payment.service'));
const {
  getPaymentEvent,
  getPaymentHealth,
  listPaymentEventAttempts,
  listPaymentEvents,
  redispatchEvent,
  simulateOrderPaid,
} = lazyService(() => import('../../services/payment/payment-ops.service'));
const { listPaymentExceptionActions, listPaymentExceptions, resolvePaymentException } = lazyService(
  () => import('../../services/payment/payment-exception.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

const listEventsRoute = defineContractRoute(paymentOpsContract.events, {
  handler: async (c) => c.json(okBody(await listPaymentEvents(c.req.valid('query'))), 200),
});

const eventAttemptsRoute = defineContractRoute(paymentOpsContract.eventAttempts, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    return c.json(okBody(await listPaymentEventAttempts(id)), 200);
  },
});

const redispatchRoute = defineContractRoute(paymentOpsContract.redispatchEvent, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getPaymentEvent(id));
    const event = await redispatchEvent(id);
    return c.json(okBody(event, '已提交消费者重试'), 200);
  },
});

const simulateRoute = defineContractRoute(paymentOpsContract.simulateOrderPaid, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getOrderDetail(id));
    return c.json(okBody(await simulateOrderPaid(id, getClientIp(c)), '已模拟支付成功'), 200);
  },
});

const healthRoute = defineContractRoute(paymentOpsContract.health, {
  handler: async (c) => c.json(okBody(await getPaymentHealth()), 200),
});

const exceptionsRoute = defineContractRoute(paymentOpsContract.exceptions, {
  handler: async (c) => c.json(okBody(await listPaymentExceptions(c.req.valid('query'))), 200),
});

const handleExceptionRoute = defineContractRoute(paymentOpsContract.handleException, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    return c.json(okBody(await resolvePaymentException(id, body), '处理动作已记录'), 200);
  },
});

const exceptionActionsRoute = defineContractRoute(paymentOpsContract.exceptionActions, {
  handler: async (c) => c.json(okBody(await listPaymentExceptionActions(c.req.valid('param').id)), 200),
});

router.openapiRoutes([
  listEventsRoute,
  eventAttemptsRoute,
  healthRoute,
  redispatchRoute,
  simulateRoute,
  exceptionsRoute,
  exceptionActionsRoute,
  handleExceptionRoute,
] as const);

export default router;
