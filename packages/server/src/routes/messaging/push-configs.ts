/**
 * App 推送配置（管理侧）。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { pushConfigContract } from '@zenith/shared/messaging';
import { defineAutoDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { createPushConfig, deletePushConfig, getPushConfig, listPushConfigs, updatePushConfig } = lazyService(
  () => import('../../services/messaging/push-configs.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

const testSendRoute = defineAutoDurableContractRoute(pushConfigContract.testSend, {});

mountCrud(
  router,
  pushConfigContract,
  {
    list: listPushConfigs,
    get: getPushConfig,
    create: createPushConfig,
    update: updatePushConfig,
    remove: deletePushConfig,
  },
  {},
  [testSendRoute],
);

export default router;
