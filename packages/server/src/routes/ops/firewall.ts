import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { firewallContract } from '@zenith/shared/ops';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { setAuditAfterData, setAuditBeforeData } from '../../middleware/guard';

import { assertRemoteHostAccess } from '../../lib/host-access';
import { lazyService } from '../../lib/lazy-service';
const { addFirewallRule, deleteFirewallRule, getFirewallStatus, listFirewallRules, setFirewallEnabled } = lazyService(
  () => import('../../services/ops/firewall.service'),
);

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

const addRuleRoute = defineContractRoute(firewallContract.addRule, {
  handler: async (c) => {
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await listFirewallRules());
    await addFirewallRule(c.req.valid('json'));
    setAuditAfterData(c, await listFirewallRules());
    return c.json(okBody(null, '规则已添加'), 200);
  },
});

const deleteRuleRoute = defineContractRoute(firewallContract.removeRule, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await listFirewallRules());
    await deleteFirewallRule(id);
    setAuditAfterData(c, await listFirewallRules());
    return c.json(okBody(null, '规则已删除'), 200);
  },
});

const enableRoute = defineContractRoute(firewallContract.enable, {
  handler: async (c) => {
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await getFirewallStatus());
    await setFirewallEnabled(true);
    setAuditAfterData(c, await getFirewallStatus());
    return c.json(okBody(null, '防火墙已启用'), 200);
  },
});

const disableRoute = defineContractRoute(firewallContract.disable, {
  handler: async (c) => {
    assertLocalFirewallWrite(c.req.valid('query').hostId);
    setAuditBeforeData(c, await getFirewallStatus());
    await setFirewallEnabled(false);
    setAuditAfterData(c, await getFirewallStatus());
    return c.json(okBody(null, '防火墙已关闭'), 200);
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
