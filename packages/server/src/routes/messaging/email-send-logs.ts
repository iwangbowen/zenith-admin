import { OpenAPIHono } from '@hono/zod-openapi';
import { emailSendLogContract } from '@zenith/shared/messaging';
import { defineAutoDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listEmailSendLogs, getEmailSendLog, deleteEmailSendLog } = lazyService(
  () => import('../../services/messaging/email-send-logs.service'),
);

const emailSendLogsRouter = new OpenAPIHono({ defaultHook: validationHook });

const sendRoute = defineAutoDurableContractRoute(emailSendLogContract.testSend, {});

mountCrud(
  emailSendLogsRouter,
  emailSendLogContract,
  { list: listEmailSendLogs, get: getEmailSendLog, remove: deleteEmailSendLog },
  {},
  [sendRoute],
);

export default emailSendLogsRouter;
