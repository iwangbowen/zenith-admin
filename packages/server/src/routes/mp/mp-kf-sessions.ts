import { OpenAPIHono } from '@hono/zod-openapi';
import { mpKfSessionContract } from '@zenith/shared/mp';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listMpKfSessions,
  getMpKfSessionDetail,
  getMpKfSessionStats,
  getMpKfRoutingConfig,
  updateMpKfRoutingConfig,
  rateMpKfSession,
  getMpKfSessionReport,
  getMpKfRoutingConfigBeforeAudit,
  getMpKfSessionBeforeAudit,
} = lazyService(() => import('../../services/mp/mp-kf-session.service'));

const mpKfSessionRouter = new OpenAPIHono({ defaultHook: validationHook });

const statsRoute = defineContractRoute(mpKfSessionContract.stats, {
  handler: async (c) => c.json(okBody(await getMpKfSessionStats(c.req.valid('query').accountId)), 200),
});

const getConfigRoute = defineContractRoute(mpKfSessionContract.config, {
  handler: async (c) => c.json(okBody(await getMpKfRoutingConfig(c.req.valid('query').accountId)), 200),
});

const updateConfigRoute = defineContractRoute(mpKfSessionContract.updateConfig, {
  handler: async (c) => {
    const { accountId } = c.req.valid('query');
    setAuditBeforeData(c, await getMpKfRoutingConfigBeforeAudit(accountId));
    return c.json(okBody(await updateMpKfRoutingConfig(accountId, c.req.valid('json')), '保存成功'), 200);
  },
});

const acceptRoute = defineAutoDurableContractRoute(mpKfSessionContract.accept, {
  prepare: async (c) => {
    const before = await getMpKfSessionBeforeAudit(c.req.valid('param').id);
    if (before) setAuditBeforeData(c, before);
  },
});

const transferRoute = defineAutoDurableContractRoute(mpKfSessionContract.transfer, {
  prepare: async (c) => {
    const before = await getMpKfSessionBeforeAudit(c.req.valid('param').id);
    if (before) setAuditBeforeData(c, before);
  },
});

const closeRoute = defineAutoDurableContractRoute(mpKfSessionContract.close, {
  prepare: async (c) => {
    const before = await getMpKfSessionBeforeAudit(c.req.valid('param').id);
    if (before) setAuditBeforeData(c, before);
  },
});

const replyRoute = defineAutoDurableContractRoute(mpKfSessionContract.reply, {
  prepare: async (c) => {
    const before = await getMpKfSessionBeforeAudit(c.req.valid('param').id);
    if (before) setAuditBeforeData(c, before);
  },
});

const reportRoute = defineContractRoute(mpKfSessionContract.report, {
  handler: async (c) => {
    const q = c.req.valid('query');
    return c.json(okBody(await getMpKfSessionReport(q.accountId, q.days)), 200);
  },
});

const rateRoute = defineContractRoute(mpKfSessionContract.rate, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const b = c.req.valid('json');
    const before = await getMpKfSessionBeforeAudit(id);
    if (before) setAuditBeforeData(c, before);
    return c.json(okBody(await rateMpKfSession(id, b.rating, b.remark), '已记录'), 200);
  },
});

mountCrud(mpKfSessionRouter, mpKfSessionContract, { list: listMpKfSessions, get: getMpKfSessionDetail }, {}, [
  statsRoute,
  reportRoute,
  getConfigRoute,
  updateConfigRoute,
  acceptRoute,
  transferRoute,
  closeRoute,
  replyRoute,
  rateRoute,
]);

export default mpKfSessionRouter;
