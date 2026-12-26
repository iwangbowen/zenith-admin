import { OpenAPIHono } from '@hono/zod-openapi';
import { mpTemplateContract } from '@zenith/shared/mp';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineAutoDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listMpTemplates,
  deleteMpTemplate,
  listMpTemplateSendLogs,
  getMpTemplateIndustry,
  getMpTemplateBeforeAudit,
  getMpTemplateIndustryBeforeAudit,
} = lazyService(() => import('../../services/mp/mp-template.service'));

const mpTemplatesRouter = new OpenAPIHono({ defaultHook: validationHook });

async function getTemplateIndustryAuditSafe(accountId: number) {
  try {
    return await getMpTemplateIndustryBeforeAudit(accountId);
  } catch (err) {
    return {
      accountId,
      industry: null,
      auditError: err instanceof Error ? err.message : '获取行业信息失败',
    };
  }
}
const logsRoute = defineContractRoute(mpTemplateContract.logs, {
  handler: async (c) => c.json(okBody(await listMpTemplateSendLogs(c.req.valid('query'))), 200),
});

const syncRoute = defineAutoDurableContractRoute(mpTemplateContract.sync, {});

const sendRoute = defineAutoDurableContractRoute(mpTemplateContract.send, {});
const industryGetRoute = defineContractRoute(mpTemplateContract.industry, {
  handler: async (c) => c.json(okBody(await getMpTemplateIndustry(c.req.valid('query').accountId)), 200),
});

const industrySetRoute = defineAutoDurableContractRoute(mpTemplateContract.setIndustry, {
  prepare: async (c) => {
    setAuditBeforeData(c, await getTemplateIndustryAuditSafe(c.req.valid('json').accountId));
  },
});

const batchSendRoute = defineAutoDurableContractRoute(mpTemplateContract.batchSend, {});

mountCrud(
  mpTemplatesRouter,
  mpTemplateContract,
  { list: listMpTemplates, get: getMpTemplateBeforeAudit, remove: deleteMpTemplate },
  {},
  [logsRoute, industryGetRoute, industrySetRoute, batchSendRoute, syncRoute, sendRoute],
);

export default mpTemplatesRouter;
