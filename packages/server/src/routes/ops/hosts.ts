import { OpenAPIHono } from '@hono/zod-openapi';
import { opsHostContract } from '@zenith/shared/ops';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { platformHostOnly } from '../../lib/host-access';

import { currentUser } from '../../lib/context';
import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { createOpsHost, deleteOpsHost, getOpsHost, importOpsHostFromSshProfile, listOpsHosts, updateOpsHost } =
  lazyService(() => import('../../services/ops/hosts.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const testRoute = defineAutoDurableContractRoute(opsHostContract.test, {
  middleware: [platformHostOnly],
  prepare: async (c) => {
    await getOpsHost(c.req.valid('param').id);
  },
});

const probeRoute = defineAutoDurableContractRoute(opsHostContract.probe, {
  middleware: [platformHostOnly],
  prepare: async (c) => {
    await getOpsHost(c.req.valid('param').id);
  },
});

const probeAllRoute = defineAutoDurableContractRoute(opsHostContract.probeAll, {
  middleware: [platformHostOnly],
});

const resetKeyRoute = defineAutoDurableContractRoute(opsHostContract.resetHostKey, {
  middleware: [platformHostOnly],
  prepare: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getOpsHost(id));
  },
});

const importSshProfileRoute = defineContractRoute(opsHostContract.importSshProfile, {
  middleware: [platformHostOnly],
  handler: async (c) => {
    const host = await importOpsHostFromSshProfile(c.req.valid('param').profileId, currentUser().userId);
    return c.json(okBody(host, '已导入'), 200);
  },
});

mountCrud(
  router,
  opsHostContract,
  { list: listOpsHosts, get: getOpsHost, create: createOpsHost, update: updateOpsHost, remove: deleteOpsHost },
  {
    messages: { create: '已创建', update: '已更新', remove: '已删除' },
    middleware: [platformHostOnly],
  },
  [testRoute, probeRoute, probeAllRoute, resetKeyRoute, importSshProfileRoute],
);

export default router;
