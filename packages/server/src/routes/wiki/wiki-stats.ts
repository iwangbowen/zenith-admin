import { OpenAPIHono } from '@hono/zod-openapi';
import { wikiStatsContract } from '@zenith/shared/wiki';
import { defineContractRoute } from '../../lib/contract-route';
import { validationHook, okBody } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const { getWikiStatsOverview, listWikiContributors, listWikiHotDocs, listWikiStaleDocs } = lazyService(() => import('../../services/wiki/stats.service'));
const { getWikiOpsStats } = lazyService(() => import('../../services/wiki/governance.service'));

const statsRouter = new OpenAPIHono({ defaultHook: validationHook });

const overviewRoute = defineContractRoute(wikiStatsContract.overview, {
  handler: async (c) => c.json(okBody(await getWikiStatsOverview()), 200),
});

const hotDocsRoute = defineContractRoute(wikiStatsContract.hotDocs, {
  handler: async (c) => {
    const { limit } = c.req.valid('query');
    return c.json(okBody(await listWikiHotDocs(limit)), 200);
  },
});

const contributorsRoute = defineContractRoute(wikiStatsContract.contributors, {
  handler: async (c) => {
    const { limit } = c.req.valid('query');
    return c.json(okBody(await listWikiContributors(limit)), 200);
  },
});

const staleDocsRoute = defineContractRoute(wikiStatsContract.staleDocs, {
  handler: async (c) => {
    const { limit } = c.req.valid('query');
    return c.json(okBody(await listWikiStaleDocs(limit)), 200);
  },
});

const opsStatsRoute = defineContractRoute(wikiStatsContract.ops, {
  handler: async (c) => c.json(okBody(await getWikiOpsStats()), 200),
});

statsRouter.openapiRoutes([
  overviewRoute,
  hotDocsRoute,
  contributorsRoute,
  staleDocsRoute,
  opsStatsRoute,
] as const);

export default statsRouter;
