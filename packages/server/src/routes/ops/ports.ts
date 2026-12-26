import { OpenAPIHono } from '@hono/zod-openapi';
import { portContract } from '@zenith/shared/ops';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { assertRemoteHostAccess } from '../../lib/host-access';
import { lazyService } from '../../lib/lazy-service';
const { getListeningPorts } = lazyService(() => import('../../services/ops/ports.service'));
const { getProcessDetail } = lazyService(() => import('../../services/ops/processes.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const listRoute = defineContractRoute(portContract.list, {
  handler: async (c) => {
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    const ports = await getListeningPorts(hostId);
    return c.json(okBody(ports), 200);
  },
});

const killRoute = defineAutoDurableContractRoute(portContract.kill, {
  prepare: async (c) => {
    const { pid } = c.req.valid('param');
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    const [ports, process] = await Promise.all([getListeningPorts(hostId), getProcessDetail(pid, hostId)]);
    setAuditBeforeData(c, { process, ports: ports.filter((item) => item.pid === pid) });
  },
});

router.openapiRoutes([listRoute, killRoute] as const);

export default router;
