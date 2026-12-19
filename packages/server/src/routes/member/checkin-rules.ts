import { OpenAPIHono } from '@hono/zod-openapi';
import { checkinRuleContract } from '@zenith/shared/member';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listCheckinRules, createCheckinRule, updateCheckinRule, deleteCheckinRule, ensureCheckinRuleExists } = lazyService(() => import('../../services/member/checkin-rules.service'));

const checkinRulesRouter = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(checkinRulesRouter, checkinRuleContract,
  {
    create: createCheckinRule,
    list: listCheckinRules,
    get: ensureCheckinRuleExists,
    update: updateCheckinRule,
    remove: deleteCheckinRule,
  },
);

export default checkinRulesRouter;
