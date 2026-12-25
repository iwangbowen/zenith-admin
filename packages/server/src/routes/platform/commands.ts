import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { commandContract } from '@zenith/shared/platform';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { resolveCommandContext } from '../../lib/command-kernel';
import { commandStatusAuthMiddleware } from '../../middleware/command-status-auth';
import {
  getCommandStatus,
  getPublicCommandStatus,
  redeliverDeadCommandEffects,
  retryFailedCommand,
} from '../../services/platform/commands.service';

const router = new OpenAPIHono({ defaultHook: validationHook });

const detailRoute = defineContractRoute(commandContract.detail, {
  middleware: [commandStatusAuthMiddleware],
  handler: async (c) => {
    const id = c.req.valid('param').id;
    const context = resolveCommandContext(c);
    let view;
    if (context.kind === 'public') {
      view = await getPublicCommandStatus(id);
    } else {
      try {
        view = await getCommandStatus(id, context);
      } catch (error) {
        // 公开页面可能同时携带浏览器里已有的登录凭证，作用域未命中时仅回退到 public scope。
        if (!(error instanceof HTTPException && error.status === 404)) throw error;
        view = await getPublicCommandStatus(id);
      }
    }
    return c.json(okBody(view), 200);
  },
});

const retryRoute = defineContractRoute(commandContract.retry, {
  handler: async (c) => c.json(okBody(await retryFailedCommand(c.req.valid('param').id), '命令已重新提交执行'), 200),
});

const redeliverRoute = defineContractRoute(commandContract.redeliver, {
  handler: async (c) =>
    c.json(okBody(await redeliverDeadCommandEffects(c.req.valid('param').id), '死信副作用已重新投递'), 200),
});

router.openapiRoutes([detailRoute, retryRoute, redeliverRoute] as const);

export default router;
