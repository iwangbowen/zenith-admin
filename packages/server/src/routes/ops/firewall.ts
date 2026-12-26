import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { firewallContract } from '@zenith/shared/ops';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { setAuditBeforeData } from '../../middleware/guard';

import { assertRemoteHostAccess } from '../../lib/host-access';
import { lazyService } from '../../lib/lazy-service';
const { getFirewallStatus, listFirewallRules } = lazyService(() => import('../../services/ops/firewall.service'));

const firewallRouter = new OpenAPIHono({ defaultHook: validationHook });

function assertLocalFirewallWrite(hostId?: number): void {
  if (hostId != null) {
    throw new HTTPException(400, { message: '远端防火墙仅支持只读查看，禁止远程变更' });
  }
}

const statusRoute = defineContractRoute(firewallContract.status, {
  handler: async (c) => {
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    return c.json(okBody(await getFirewallStatus(hostId)), 200);
  },
});

const listRulesRoute = defineContractRoute(firewallContract.rules, {
  handler: async (c) => {
    const { hostId } = c.req.valid('query');
    await assertRemoteHostAccess(c, hostId);
    return c.json(okBody(await listFirewallRules(hostId)), 200);
  },
});

const addRuleRoute = defineAutoDurableContractRoute(firewallContract.addRule, {
  prepare: async (c) => {
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await listFirewallRules());
  },
});

const deleteRuleRoute = defineAutoDurableContractRoute(firewallContract.removeRule, {
  prepare: async (c) => {
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await listFirewallRules());
  },
});

const enableRoute = defineAutoDurableContractRoute(firewallContract.enable, {
  prepare: async (c) => {
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await getFirewallStatus());
  },
});

const disableRoute = defineAutoDurableContractRoute(firewallContract.disable, {
  prepare: async (c) => {
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await getFirewallStatus());
  },
});

firewallRouter.openapiRoutes([
  statusRoute,
  listRulesRoute,
  addRuleRoute,
  deleteRuleRoute,
  enableRoute,
  disableRoute,
] as const);

export default firewallRouter;
