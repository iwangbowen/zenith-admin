import { OpenAPIHono } from '@hono/zod-openapi';
import { ipAccessLogContract } from '@zenith/shared/platform';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listIpAccessLogs } = lazyService(() => import('../../services/platform/ip-access-logs.service'));

const ipAccessLogsRoute = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(ipAccessLogsRoute, ipAccessLogContract,
  { list: listIpAccessLogs },
);

export default ipAccessLogsRoute;
