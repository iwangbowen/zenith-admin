import { OpenAPIHono } from '@hono/zod-openapi';
import { memberLevelContract } from '@zenith/shared/member';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listLevels, getLevel, createLevel, updateLevel, deleteLevel } = lazyService(
  () => import('../../services/member/member-levels.service'),
);

const levelsRouter = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(levelsRouter, memberLevelContract, {
  get: getLevel,
  create: createLevel,
  update: updateLevel,
  remove: deleteLevel,
  list: listLevels,
});

export default levelsRouter;
