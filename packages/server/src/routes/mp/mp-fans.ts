import { OpenAPIHono } from '@hono/zod-openapi';
import { mpFanContract } from '@zenith/shared/mp';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listMpFans, updateMpFan, getMpFanBeforeAudit, getMpFansBlacklistAudit, getMpBlacklistStateAudit } = lazyService(
  () => import('../../services/mp/mp-fan.service'),
);
const { createMemberForFan, bindFanToMember, unbindFanMember } = lazyService(
  () => import('../../services/mp/mp-member.service'),
);

const mpFansRouter = new OpenAPIHono({ defaultHook: validationHook });
const syncRoute = defineAutoDurableContractRoute(mpFanContract.sync, {});
const createMemberRoute = defineContractRoute(mpFanContract.createMember, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getMpFanBeforeAudit(id));
    return c.json(okBody(await createMemberForFan(id), '会员已创建并绑定'), 200);
  },
});

const bindMemberRoute = defineContractRoute(mpFanContract.bindMember, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getMpFanBeforeAudit(id));
    return c.json(okBody(await bindFanToMember(id, c.req.valid('json').memberId), '绑定成功'), 200);
  },
});

const unbindMemberRoute = defineContractRoute(mpFanContract.unbindMember, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getMpFanBeforeAudit(id));
    return c.json(okBody(await unbindFanMember(id), '已解绑'), 200);
  },
});

const blacklistRoute = defineAutoDurableContractRoute(mpFanContract.blacklist, {
  prepare: async (c) => {
    const b = c.req.valid('json');
    setAuditBeforeData(c, await getMpFansBlacklistAudit(b.accountId, b.openids));
  },
});

const unblacklistRoute = defineAutoDurableContractRoute(mpFanContract.unblacklist, {
  prepare: async (c) => {
    const b = c.req.valid('json');
    setAuditBeforeData(c, await getMpFansBlacklistAudit(b.accountId, b.openids));
  },
});

const syncBlacklistRoute = defineAutoDurableContractRoute(mpFanContract.syncBlacklist, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getMpBlacklistStateAudit(c.req.valid('json').accountId));
  },
});

mountCrud(mpFansRouter, mpFanContract, { list: listMpFans, get: getMpFanBeforeAudit, update: updateMpFan }, {}, [
  syncRoute,
  blacklistRoute,
  unblacklistRoute,
  syncBlacklistRoute,
  createMemberRoute,
  bindMemberRoute,
  unbindMemberRoute,
]);

export default mpFansRouter;
