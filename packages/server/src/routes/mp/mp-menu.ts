import { OpenAPIHono } from '@hono/zod-openapi';
import { mpMenuContract } from '@zenith/shared/mp';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const { getMpMenu, saveMpMenu } = lazyService(() => import('../../services/mp/mp-menu.service'));

const mpMenuRouter = new OpenAPIHono({ defaultHook: validationHook });

const getRoute = defineContractRoute(mpMenuContract.get, {
  handler: async (c) => c.json(okBody(await getMpMenu(c.req.valid('query').accountId)), 200),
});

const saveRoute = defineContractRoute(mpMenuContract.save, {
  handler: async (c) => {
    const { accountId, buttons } = c.req.valid('json');
    setAuditBeforeData(c, await getMpMenu(accountId));
    return c.json(okBody(await saveMpMenu(accountId, buttons), '保存成功'), 200);
  },
});

const publishRoute = defineAutoDurableContractRoute(mpMenuContract.publish, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getMpMenu(c.req.valid('json').accountId));
  },
});

const pullRoute = defineAutoDurableContractRoute(mpMenuContract.pull, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getMpMenu(c.req.valid('json').accountId));
  },
});

const deleteRoute = defineAutoDurableContractRoute(mpMenuContract.remove, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getMpMenu(c.req.valid('json').accountId));
  },
});

mpMenuRouter.openapiRoutes([getRoute, saveRoute, publishRoute, pullRoute, deleteRoute] as const);

export default mpMenuRouter;
