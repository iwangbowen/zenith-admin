import { OpenAPIHono } from '@hono/zod-openapi';
import { commandContract } from '@zenith/shared/platform';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { resolveCommandContext } from '../../lib/command-kernel';
import { getCommandStatus } from '../../services/platform/commands.service';

const router = new OpenAPIHono({ defaultHook: validationHook });

const detailRoute = defineContractRoute(commandContract.detail, {
  handler: async (c) => {
    const context = resolveCommandContext(c);
    return c.json(okBody(await getCommandStatus(c.req.valid('param').id, context)), 200);
  },
});

router.openapiRoutes([detailRoute] as const);

export default router;
