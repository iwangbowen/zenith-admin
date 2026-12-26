import { OpenAPIHono } from '@hono/zod-openapi';
import { mpDraftContract } from '@zenith/shared/mp';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineAutoDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';
import { getMpDraft, mpDraftService } from '../../services/mp/mp-draft.service';
import { mountCrud } from '../_crud';

const mpDraftsRouter = new OpenAPIHono({ defaultHook: validationHook });

const pushRoute = defineAutoDurableContractRoute(mpDraftContract.push, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getMpDraft(c.req.valid('param').id));
  },
});

mountCrud(mpDraftsRouter, mpDraftContract, mpDraftService, {}, [pushRoute]);

export default mpDraftsRouter;
