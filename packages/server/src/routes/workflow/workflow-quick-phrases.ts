import { OpenAPIHono } from '@hono/zod-openapi';
import { workflowQuickPhraseContract } from '@zenith/shared/workflow';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listMyQuickPhrases, createMyQuickPhrase, updateMyQuickPhrase, deleteMyQuickPhrase, getMyQuickPhrase } =
  lazyService(() => import('../../services/workflow/workflow-quick-phrases.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(
  router,
  workflowQuickPhraseContract,
  {
    list: listMyQuickPhrases,
    get: getMyQuickPhrase,
    create: createMyQuickPhrase,
    update: updateMyQuickPhrase,
    remove: deleteMyQuickPhrase,
  },
  {
    messages: { create: '已新增', update: '已更新', remove: '已删除' },
  },
);

export default router;
