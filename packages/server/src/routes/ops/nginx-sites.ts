import { OpenAPIHono } from '@hono/zod-openapi';
import { nginxSiteContract } from '@zenith/shared/ops';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { setAuditBeforeData } from '../../middleware/guard';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { getNginxInfo, listNginxSites, getNginxSiteDetail } = lazyService(
  () => import('../../services/ops/nginx-sites.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

const infoRoute = defineContractRoute(nginxSiteContract.info, {
  handler: async (c) => c.json(okBody(await getNginxInfo()), 200),
});

const testRoute = defineAutoDurableContractRoute(nginxSiteContract.test, {});

const reloadRoute = defineAutoDurableContractRoute(nginxSiteContract.reload, {});

const detailRoute = defineContractRoute(nginxSiteContract.detail, {
  handler: async (c) => c.json(okBody(await getNginxSiteDetail(c.req.valid('param').name)), 200),
});

const createRouteDef = defineAutoDurableContractRoute(nginxSiteContract.create, {});

const updateRoute = defineAutoDurableContractRoute(nginxSiteContract.update, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getNginxSiteDetail(c.req.valid('param').name));
  },
});

const deleteRoute = defineAutoDurableContractRoute(nginxSiteContract.remove, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getNginxSiteDetail(c.req.valid('param').name));
  },
});

const enableRoute = defineAutoDurableContractRoute(nginxSiteContract.enable, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getNginxSiteDetail(c.req.valid('param').name));
  },
});

const disableRoute = defineAutoDurableContractRoute(nginxSiteContract.disable, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getNginxSiteDetail(c.req.valid('param').name));
  },
});

// 静态 /info /test /reload 先于动态 /{name} 注册
mountCrud(router, nginxSiteContract, { list: listNginxSites }, { exclude: ['detail', 'create', 'update', 'remove'] }, [
  infoRoute,
  testRoute,
  reloadRoute,
  detailRoute,
  createRouteDef,
  updateRoute,
  deleteRoute,
  enableRoute,
  disableRoute,
]);

export default router;
