import { OpenAPIHono } from '@hono/zod-openapi';
import { sqlMonitorContract } from '@zenith/shared/platform';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const {
  getSqlMonitorHistory,
  getSqlMonitorOverview,
  listSqlMonitorLocks,
  listSqlMonitorQueries,
  listSqlMonitorSessions,
} = lazyService(() => import('../../services/platform/sql-monitor.service'));

const sqlMonitorRouter = new OpenAPIHono({ defaultHook: validationHook });

const overviewRoute = defineContractRoute(sqlMonitorContract.overview, {
  handler: async (c) => c.json(okBody(await getSqlMonitorOverview(), 'success'), 200),
});

const queriesRoute = defineContractRoute(sqlMonitorContract.queries, {
  handler: async (c) => c.json(okBody(await listSqlMonitorQueries(c.req.valid('query')), 'success'), 200),
});

const sessionsRoute = defineContractRoute(sqlMonitorContract.sessions, {
  handler: async (c) => c.json(okBody(await listSqlMonitorSessions(), 'success'), 200),
});

const locksRoute = defineContractRoute(sqlMonitorContract.locks, {
  handler: async (c) => c.json(okBody(await listSqlMonitorLocks(), 'success'), 200),
});

const historyRoute = defineContractRoute(sqlMonitorContract.history, {
  handler: async (c) => c.json(okBody(await getSqlMonitorHistory(c.req.valid('query')), 'success'), 200),
});

const sessionActionRoute = defineAutoDurableContractRoute(sqlMonitorContract.sessionAction, {});

const resetRoute = defineAutoDurableContractRoute(sqlMonitorContract.reset, {});

sqlMonitorRouter.openapiRoutes([
  overviewRoute,
  queriesRoute,
  sessionsRoute,
  locksRoute,
  historyRoute,
  sessionActionRoute,
  resetRoute,
] as const);

export default sqlMonitorRouter;
