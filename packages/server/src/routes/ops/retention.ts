import { OpenAPIHono } from '@hono/zod-openapi';
import { retentionPolicyContract } from '@zenith/shared/ops';
import { setAuditAfterData, setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listPolicies, listPolicyRows, previewPolicyPending, runPolicyNow, updatePolicy } = lazyService(
  () => import('../../services/ops/retention.service'),
);

const retentionRouter = new OpenAPIHono({ defaultHook: validationHook });

const updateRoute = defineContractRoute(retentionPolicyContract.update, {
  handler: async (c) => {
    const { key } = c.req.valid('param');
    const list = await listPolicies();
    setAuditBeforeData(
      c,
      list.find((item) => item.key === key),
    );
    const updated = await updatePolicy(key, c.req.valid('json'));
    setAuditAfterData(c, updated);
    return c.json(okBody(updated), 200);
  },
});

const previewRoute = defineContractRoute(retentionPolicyContract.preview, {
  handler: async (c) => c.json(okBody(await previewPolicyPending(c.req.valid('param').key)), 200),
});

const rowsRoute = defineContractRoute(retentionPolicyContract.rows, {
  handler: async (c) => {
    const { key } = c.req.valid('param');
    return c.json(okBody(await listPolicyRows(key, c.req.valid('query'))), 200);
  },
});

const runRoute = defineContractRoute(retentionPolicyContract.run, {
  handler: async (c) => {
    const { key } = c.req.valid('param');
    setAuditBeforeData(c, await previewPolicyPending(key));
    const deleted = await runPolicyNow(key);
    setAuditAfterData(c, { key, deleted });
    return c.json(okBody({ key, deleted }, `已清理 ${deleted} 行`), 200);
  },
});

mountCrud(retentionRouter, retentionPolicyContract, { list: listPolicies }, { exclude: ['update'] }, [
  updateRoute,
  previewRoute,
  rowsRoute,
  runRoute,
]);

export default retentionRouter;
