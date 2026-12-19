/**
 * App 推送发送记录（管理侧只读）。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { pushSendLogContract } from '@zenith/shared/messaging';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { getPushSendLogStats, listPushSendLogs } = lazyService(() => import('../../services/messaging/push-send-logs.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const statsRoute = defineContractRoute(pushSendLogContract.stats, {
  handler: async (c) => c.json(okBody(await getPushSendLogStats(c.req.valid('query').days)), 200),
});

mountCrud(router, pushSendLogContract,
  { list: listPushSendLogs },
  {},
  [statsRoute],
);

export default router;
