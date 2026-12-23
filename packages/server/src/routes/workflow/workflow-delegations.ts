import { OpenAPIHono } from '@hono/zod-openapi';
import { workflowDelegationContract } from '@zenith/shared/workflow';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listWorkflowDelegations,
  createWorkflowDelegation,
  updateWorkflowDelegation,
  deleteWorkflowDelegation,
  getWorkflowDelegation,
} = lazyService(() => import('../../services/workflow/workflow-delegations.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(
  router,
  workflowDelegationContract,
  {
    list: listWorkflowDelegations,
    get: getWorkflowDelegation,
    create: createWorkflowDelegation,
    update: updateWorkflowDelegation,
    remove: deleteWorkflowDelegation,
  },
  {
    messages: { create: '已新增', update: '已更新', remove: '已删除' },
  },
);

export default router;
