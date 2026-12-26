import { OpenAPIHono } from '@hono/zod-openapi';
import { systemSchedulerContract } from '@zenith/shared/platform';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const {
  acknowledgeSystemSchedulerRunAlert,
  cleanupSystemSchedulerRuns,
  getSystemSchedulerRun,
  getSystemSchedulerRuntime,
  listSystemQueueFailedJobs,
  listSystemSchedulerNodes,
  listSystemSchedulerRuns,
  listSystemSchedulerTasks,
  pauseSystemQueue,
  redriveSystemQueue,
  resumeSystemQueue,
  updateSystemSchedulerTaskConfig,
} = lazyService(() => import('../../services/tasks/system-scheduler.service'));

const systemSchedulerRoutes = new OpenAPIHono({ defaultHook: validationHook });

const tasksRoute = defineContractRoute(systemSchedulerContract.tasks, {
  handler: async (c) => c.json(okBody(await listSystemSchedulerTasks()), 200),
});

const runsRoute = defineContractRoute(systemSchedulerContract.runs, {
  handler: async (c) => c.json(okBody(await listSystemSchedulerRuns(c.req.valid('query'))), 200),
});

const runDetailRoute = defineContractRoute(systemSchedulerContract.runDetail, {
  handler: async (c) => c.json(okBody(await getSystemSchedulerRun(c.req.valid('param').id)), 200),
});

const acknowledgeAlertRoute = defineContractRoute(systemSchedulerContract.acknowledgeAlert, {
  handler: async (c) =>
    c.json(okBody(await acknowledgeSystemSchedulerRunAlert(c.req.valid('param').id, c.req.valid('json').note)), 200),
});

const nodesRoute = defineContractRoute(systemSchedulerContract.nodes, {
  handler: async (c) => c.json(okBody(await listSystemSchedulerNodes(c.req.valid('query'))), 200),
});

const runRoute = defineAutoDurableContractRoute(systemSchedulerContract.runTask, {});

const updateConfigRoute = defineContractRoute(systemSchedulerContract.updateTaskConfig, {
  handler: async (c) =>
    c.json(okBody(await updateSystemSchedulerTaskConfig(c.req.valid('param').name, c.req.valid('json'))), 200),
});

const cleanupRunsRoute = defineContractRoute(systemSchedulerContract.cleanupRuns, {
  handler: async (c) => c.json(okBody(await cleanupSystemSchedulerRuns(c.req.valid('query')), '清理完成'), 200),
});

const runtimeRoute = defineContractRoute(systemSchedulerContract.runtime, {
  handler: async (c) => c.json(okBody(await getSystemSchedulerRuntime()), 200),
});

const pauseQueueRoute = defineContractRoute(systemSchedulerContract.pauseQueue, {
  handler: async (c) => {
    const data = await pauseSystemQueue(c.req.valid('param').name);
    return c.json(okBody(data, data.message), 200);
  },
});

const resumeQueueRoute = defineContractRoute(systemSchedulerContract.resumeQueue, {
  handler: async (c) => {
    const data = await resumeSystemQueue(c.req.valid('param').name);
    return c.json(okBody(data, data.message), 200);
  },
});

const redriveQueueRoute = defineContractRoute(systemSchedulerContract.redriveQueue, {
  handler: async (c) => {
    const data = await redriveSystemQueue(c.req.valid('param').name, c.req.valid('json'));
    return c.json(okBody(data, data.message), 200);
  },
});

const failedJobsRoute = defineContractRoute(systemSchedulerContract.failedJobs, {
  handler: async (c) =>
    c.json(okBody(await listSystemQueueFailedJobs(c.req.valid('param').name, c.req.valid('query').limit)), 200),
});

systemSchedulerRoutes.openapiRoutes([
  tasksRoute,
  runsRoute,
  cleanupRunsRoute,
  runDetailRoute,
  acknowledgeAlertRoute,
  nodesRoute,
  runtimeRoute,
  pauseQueueRoute,
  resumeQueueRoute,
  redriveQueueRoute,
  failedJobsRoute,
  runRoute,
  updateConfigRoute,
] as const);

export default systemSchedulerRoutes;
