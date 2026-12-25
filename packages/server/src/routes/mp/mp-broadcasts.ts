import { OpenAPIHono } from '@hono/zod-openapi';
import { mpBroadcastContract } from '@zenith/shared/mp';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';
import {
  mpBroadcastService,
  getMpBroadcastBeforeAudit,
  getMpBroadcastResult,
} from '../../services/mp/mp-broadcast.service';
import { mountCrud } from '../_crud';

const mpBroadcastsRouter = new OpenAPIHono({ defaultHook: validationHook });

const sendRoute = defineDurableContractRoute(mpBroadcastContract.send, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getMpBroadcastBeforeAudit(id));
    return {
      resourceRef: { type: 'mp.broadcast', id },
      effects: [
        {
          effectKey: 'send',
          effectType: 'mp.broadcast.send',
          payload: { id, actor: captureCommandActor() },
        },
      ],
    };
  },
});
const previewRoute = defineDurableContractRoute(mpBroadcastContract.preview, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getMpBroadcastBeforeAudit(id));
    return {
      resourceRef: { type: 'mp.broadcast', id },
      effects: [
        {
          effectKey: 'preview',
          effectType: 'mp.broadcast.preview',
          payload: { id, openid: c.req.valid('json').openid, actor: captureCommandActor() },
        },
      ],
    };
  },
});

const resultRoute = defineContractRoute(mpBroadcastContract.result, {
  handler: async (c) => c.json(okBody(await getMpBroadcastResult(c.req.valid('param').id)), 200),
});

mountCrud(mpBroadcastsRouter, mpBroadcastContract, mpBroadcastService, { messages: { create: '已创建群发草稿' } }, [
  sendRoute,
  previewRoute,
  resultRoute,
]);

export default mpBroadcastsRouter;
