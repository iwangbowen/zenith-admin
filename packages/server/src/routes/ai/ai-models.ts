import { OpenAPIHono } from '@hono/zod-openapi';
import { aiChatModelContract } from '@zenith/shared/ai';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listChatModels } = lazyService(() => import('../../services/ai/ai-providers.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(router, aiChatModelContract,
  { list: listChatModels },
);

export default router;
