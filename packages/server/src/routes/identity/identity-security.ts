import { OpenAPIHono } from '@hono/zod-openapi';
import { identitySecurityContract } from '@zenith/shared/identity';
import { defineContractRoute } from '../../lib/contract-route';
import { validationHook, okBody } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const { listLoginRiskEvents } = lazyService(() => import('../../services/identity/identity-security.service'));

// 身份安全策略的读写已迁至 /api/settings/identity-security（运行时设置模块），本路由只保留风险事件查询
const identitySecurity = new OpenAPIHono({ defaultHook: validationHook });

const riskEventsRoute = defineContractRoute(identitySecurityContract.riskEvents, {
  handler: async (c) => c.json(okBody(await listLoginRiskEvents(c.req.valid('query'))), 200),
});

identitySecurity.openapiRoutes([riskEventsRoute] as const);

export default identitySecurity;
