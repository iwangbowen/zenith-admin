import { OpenAPIHono } from '@hono/zod-openapi';
import { mpMessageContract } from '@zenith/shared/mp';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listMessages, listConversations } = lazyService(() => import('../../services/mp/mp-message.service'));

const mpMessagesRouter = new OpenAPIHono({ defaultHook: validationHook });

const conversationsRoute = defineContractRoute(mpMessageContract.conversations, {
  handler: async (c) => c.json(okBody(await listConversations(c.req.valid('query').accountId)), 200),
});
const sendRoute = defineAutoDurableContractRoute(mpMessageContract.send, {});

mountCrud(mpMessagesRouter, mpMessageContract, { list: listMessages }, {}, [conversationsRoute, sendRoute]);

export default mpMessagesRouter;
