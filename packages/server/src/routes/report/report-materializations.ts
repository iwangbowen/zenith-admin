import { OpenAPIHono } from '@hono/zod-openapi';
import { reportMaterializationContract } from '@zenith/shared/report';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const { submitDatasetMaterializeTask } = lazyService(() => import('../../services/report/report-dataset-tasks'));
const { getCurrentMaterializationSnapshot, listMaterializationSnapshots, purgeDatasetMaterializationSnapshots, purgeMaterializationSnapshot } = lazyService(() => import('../../services/report/report-materialization.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const listRoute = defineContractRoute(reportMaterializationContract.snapshots, {
  handler: async (c) => c.json(okBody(await listMaterializationSnapshots(c.req.valid('param').id, c.req.valid('query'))), 200),
});

const currentRoute = defineContractRoute(reportMaterializationContract.current, {
  handler: async (c) => c.json(okBody(await getCurrentMaterializationSnapshot(c.req.valid('param').id)), 200),
});

const refreshRoute = defineContractRoute(reportMaterializationContract.refresh, {
  handler: async (c) => c.json(okBody(
    await submitDatasetMaterializeTask(c.req.valid('param').id, c.req.valid('json')),
    '任务已提交',
  ), 200),
});

const purgeRoute = defineContractRoute(reportMaterializationContract.purge, {
  handler: async (c) => {
    await purgeMaterializationSnapshot(c.req.valid('param').id);
    return c.json(okBody(null, '清除成功'), 200);
  },
});

const purgeDatasetRoute = defineContractRoute(reportMaterializationContract.purgeDataset, {
  handler: async (c) => {
    const count = await purgeDatasetMaterializationSnapshots(c.req.valid('param').id);
    return c.json(okBody(null, `已清除 ${count} 个快照`), 200);
  },
});

router.openapiRoutes([listRoute, currentRoute, refreshRoute, purgeRoute, purgeDatasetRoute] as const);

export default router;
