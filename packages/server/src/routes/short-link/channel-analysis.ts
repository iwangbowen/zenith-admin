/**
 * 渠道推广分析（纯读）
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { channelAnalysisContract } from '@zenith/shared/short-link';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const { getChannelAnalysis } = lazyService(() => import('../../services/short-link/channel-analysis.service'));

const channelAnalysisRouter = new OpenAPIHono({ defaultHook: validationHook });

const analysisRoute = defineContractRoute(channelAnalysisContract.analyze, {
  handler: async (c) => c.json(okBody(await getChannelAnalysis(c.req.valid('query'))), 200),
});

channelAnalysisRouter.openapiRoutes([analysisRoute] as const);

export default channelAnalysisRouter;
