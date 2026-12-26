import { OpenAPIHono } from '@hono/zod-openapi';
import { emailConfigContract } from '@zenith/shared/messaging';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const { getEmailConfig, updateEmailConfig, getEmailConfigBeforeAudit } = lazyService(
  () => import('../../services/messaging/email-config.service'),
);

const emailConfigRouter = new OpenAPIHono({ defaultHook: validationHook });

const getRoute = defineContractRoute(emailConfigContract.get, {
  handler: async (c) => c.json(okBody(await getEmailConfig(), 'success'), 200),
});

const updateRoute = defineContractRoute(emailConfigContract.save, {
  handler: async (c) => {
    const before = await getEmailConfigBeforeAudit();
    if (before) setAuditBeforeData(c, before);
    return c.json(okBody(await updateEmailConfig(c.req.valid('json')), '保存成功'), 200);
  },
});

const testRoute = defineAutoDurableContractRoute(emailConfigContract.test, {});

emailConfigRouter.openapiRoutes([getRoute, updateRoute, testRoute] as const);

export default emailConfigRouter;
