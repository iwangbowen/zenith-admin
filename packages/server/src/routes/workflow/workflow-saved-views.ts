import { OpenAPIHono } from '@hono/zod-openapi';
import { workflowSavedViewContract } from '@zenith/shared/workflow';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listSavedViews, createSavedView, updateSavedView, deleteSavedView, getSavedView } = lazyService(
  () => import('../../services/workflow/workflow-saved-views.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(
  router,
  workflowSavedViewContract,
  {
    list: listSavedViews,
    get: getSavedView,
    create: createSavedView,
    update: updateSavedView,
    remove: deleteSavedView,
  },
  {
    messages: { create: '已保存', update: '已更新', remove: '已删除' },
  },
);

export default router;
