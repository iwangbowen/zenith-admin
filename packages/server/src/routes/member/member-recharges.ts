import { OpenAPIHono } from '@hono/zod-openapi';
import { memberRechargeContract } from '@zenith/shared/member';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listMemberRecharges } = lazyService(() => import('../../services/member/member-recharge.service'));

const memberRechargesRouter = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(memberRechargesRouter, memberRechargeContract,
  { list: listMemberRecharges },
);

export default memberRechargesRouter;
