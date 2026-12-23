import { OpenAPIHono } from '@hono/zod-openapi';
import { smsConfigContract } from '@zenith/shared/messaging';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listSmsConfigs,
  getSmsConfig,
  createSmsConfig,
  updateSmsConfig,
  deleteSmsConfig,
  getSmsConfigBeforeAudit,
  setSmsConfigDefault,
} = lazyService(() => import('../../services/messaging/sms-configs.service'));

const smsConfigsRouter = new OpenAPIHono({ defaultHook: validationHook });

const setDefaultRoute = defineContractRoute(smsConfigContract.setDefault, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getSmsConfigBeforeAudit(id));
    return c.json(okBody(await setSmsConfigDefault(id), '操作成功'), 200);
  },
});

mountCrud(
  smsConfigsRouter,
  smsConfigContract,
  {
    list: listSmsConfigs,
    get: getSmsConfig,
    create: createSmsConfig,
    update: updateSmsConfig,
    remove: deleteSmsConfig,
  },
  {},
  [setDefaultRoute],
);

export default smsConfigsRouter;
