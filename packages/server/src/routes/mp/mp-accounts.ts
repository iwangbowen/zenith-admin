import { OpenAPIHono } from '@hono/zod-openapi';
import { mpAccountContract } from '@zenith/shared/mp';
import { setAuditAfterData, setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listMpAccounts,
  getMpAccount,
  createMpAccount,
  updateMpAccount,
  deleteMpAccount,
  setMpAccountDefault,
  testMpAccountConnection,
  getMpAccountDefaultAudit,
  getMpServerConfig,
} = lazyService(() => import('../../services/mp/mp-account.service'));

const mpAccountsRouter = new OpenAPIHono({ defaultHook: validationHook });

const setDefaultRoute = defineContractRoute(mpAccountContract.setDefault, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getMpAccountDefaultAudit(id));
    const updated = await setMpAccountDefault(id);
    setAuditAfterData(c, await getMpAccountDefaultAudit(id));
    return c.json(okBody(updated, '操作成功'), 200);
  },
});

const testConnectionRoute = defineContractRoute(mpAccountContract.testConnection, {
  handler: async (c) => c.json(okBody(await testMpAccountConnection(c.req.valid('param').id), '连接成功'), 200),
});

const serverConfigRoute = defineContractRoute(mpAccountContract.serverConfig, {
  handler: async (c) => c.json(okBody(await getMpServerConfig(c.req.valid('param').id)), 200),
});

mountCrud(
  mpAccountsRouter,
  mpAccountContract,
  {
    list: listMpAccounts,
    get: getMpAccount,
    create: createMpAccount,
    update: updateMpAccount,
    remove: deleteMpAccount,
  },
  {},
  [setDefaultRoute, testConnectionRoute, serverConfigRoute],
);

export default mpAccountsRouter;
