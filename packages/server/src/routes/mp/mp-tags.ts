import { OpenAPIHono } from '@hono/zod-openapi';
import { mpTagContract } from '@zenith/shared/mp';
import { defineAutoDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';
import { mpTagService } from '../../services/mp/mp-tag.service';
import { mountCrud } from '../_crud';

const mpTagsRouter = new OpenAPIHono({ defaultHook: validationHook });
const syncRoute = defineAutoDurableContractRoute(mpTagContract.sync, {});

mountCrud(mpTagsRouter, mpTagContract, mpTagService, {}, [syncRoute]);

export default mpTagsRouter;
