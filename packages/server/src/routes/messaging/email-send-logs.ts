import { OpenAPIHono } from '@hono/zod-openapi';
import { emailSendLogContract } from '@zenith/shared/messaging';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { getClientIp } from '../../lib/request-helpers';
import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listEmailSendLogs, getEmailSendLog, deleteEmailSendLog, sendEmail } = lazyService(
  () => import('../../services/messaging/email-send-logs.service'),
);

const emailSendLogsRouter = new OpenAPIHono({ defaultHook: validationHook });

const sendRoute = defineContractRoute(emailSendLogContract.testSend, {
  handler: async (c) => {
    const ip = getClientIp(c);
    const result = await sendEmail(c.req.valid('json'), 'manual', ip);
    return c.json(okBody(result, result.status === 'success' ? '发送成功' : '发送失败'), 200);
  },
});

mountCrud(
  emailSendLogsRouter,
  emailSendLogContract,
  { list: listEmailSendLogs, get: getEmailSendLog, remove: deleteEmailSendLog },
  {},
  [sendRoute],
);

export default emailSendLogsRouter;
