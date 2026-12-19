import { OpenAPIHono } from '@hono/zod-openapi';
import { cmsSubscriptionContract } from '@zenith/shared/cms';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listCmsSubscriptionAggregates, listCmsSubscriptions } = lazyService(() => import('../../services/cms/cms-subscriptions.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const aggregateRoute = defineContractRoute(cmsSubscriptionContract.aggregates, {
  handler: async (c) => c.json(okBody(await listCmsSubscriptionAggregates(c.req.valid('query'))), 200),
});

mountCrud(router, cmsSubscriptionContract,
  { list: listCmsSubscriptions },
  {},
  [aggregateRoute],
);

export default router;
