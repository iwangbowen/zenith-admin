import { OpenAPIHono } from '@hono/zod-openapi';
import { workflowTriggerExecutionContract } from '@zenith/shared/workflow';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listTriggerExecutions, getTriggerExecution } = lazyService(
  () => import('../../services/workflow/workflow-trigger-executions.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(router, workflowTriggerExecutionContract, { list: listTriggerExecutions, get: getTriggerExecution });

export default router;
