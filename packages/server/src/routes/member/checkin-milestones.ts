import { OpenAPIHono } from '@hono/zod-openapi';
import { checkinMilestoneContract } from '@zenith/shared/member';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listCheckinMilestones, createCheckinMilestone, updateCheckinMilestone, deleteCheckinMilestone, ensureMilestoneExists } = lazyService(() => import('../../services/member/checkin-milestones.service'));

const checkinMilestonesRouter = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(checkinMilestonesRouter, checkinMilestoneContract,
  {
    create: createCheckinMilestone,
    list: listCheckinMilestones,
    get: ensureMilestoneExists,
    update: updateCheckinMilestone,
    remove: deleteCheckinMilestone,
  },
);

export default checkinMilestonesRouter;
