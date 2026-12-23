import { OpenAPIHono } from '@hono/zod-openapi';
import { aiAgentContract } from '@zenith/shared/ai';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listMyAgents, listBuiltinAgents, createAgent, updateAgent, deleteAgent, getAgentDetail } = lazyService(
  () => import('../../services/ai/ai-agents.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

const builtin = defineContractRoute(aiAgentContract.builtin, {
  handler: async (c) => c.json(okBody(await listBuiltinAgents()), 200),
});

mountCrud(
  router,
  aiAgentContract,
  { get: getAgentDetail, create: createAgent, update: updateAgent, remove: deleteAgent, list: listMyAgents },
  {},
  [builtin],
);

export default router;
