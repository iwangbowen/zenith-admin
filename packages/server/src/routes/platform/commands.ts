import { OpenAPIHono } from '@hono/zod-openapi';
import { commandContract } from '@zenith/shared/platform';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { resolveCommandContext } from '../../lib/command-kernel';
import {
  getCommandStatus,
  redeliverDeadCommandEffects,
  retryFailedCommand,
} from '../../services/platform/commands.service';

const router = new OpenAPIHono({ defaultHook: validationHook });

const detailRoute = defineContractRoute(commandContract.detail, {
  handler: async (c) => {
    const context = resolveCommandContext(c);
    return c.json(okBody(await getCommandStatus(c.req.valid('param').id, context)), 200);
  },
});

const retryRoute = defineContractRoute(commandContract.retry, {
  handler: async (c) => c.json(okBody(await retryFailedCommand(c.req.valid('param').id), '已重新提交执行'), 200),
});

const redeliverRoute = defineContractRoute(commandContract.redeliver, {
  handler: async (c) =>
    c.json(okBody(await redeliverDeadCommandEffects(c.req.valid('param').id), '死信副作用已重新投递'), 200),
});

router.openapiRoutes([detailRoute, retryRoute, redeliverRoute] as const);

export default router;
