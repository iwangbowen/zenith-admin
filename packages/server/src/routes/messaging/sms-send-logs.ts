import { OpenAPIHono } from '@hono/zod-openapi';
import { smsSendLogContract } from '@zenith/shared/messaging';
import { defineAutoDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listSmsSendLogs, getSmsSendLog, deleteSmsSendLog } = lazyService(
  () => import('../../services/messaging/sms-send-logs.service'),
);

const smsSendLogsRouter = new OpenAPIHono({ defaultHook: validationHook });

const sendRoute = defineAutoDurableContractRoute(smsSendLogContract.testSend, {});

mountCrud(
  smsSendLogsRouter,
  smsSendLogContract,
  { list: listSmsSendLogs, get: getSmsSendLog, remove: deleteSmsSendLog },
  {},
  [sendRoute],
);

export default smsSendLogsRouter;
