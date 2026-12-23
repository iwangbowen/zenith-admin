import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentSettlementContract } from '@zenith/shared/payment';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listSettlements,
  getSettlement,
  listSettlementItems,
  generateSettlement,
  transitionSettlement,
  deleteSettlement,
  listPayoutEvidence,
  confirmSettlementPayout,
} = lazyService(() => import('../../services/payment/payment-settlement.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });
const itemsRoute = defineContractRoute(paymentSettlementContract.items, {
  handler: async (c) => c.json(okBody(await listSettlementItems(c.req.valid('param').id)), 200),
});

const generateRoute = defineContractRoute(paymentSettlementContract.generate, {
  handler: async (c) => c.json(okBody(await generateSettlement(c.req.valid('json')), '生成成功'), 200),
});

const transitionRoute = defineContractRoute(paymentSettlementContract.transition, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getSettlement(id));
    return c.json(okBody(await transitionSettlement(id, c.req.valid('json')), '流转成功'), 200);
  },
});

const payoutCandidatesRoute = defineContractRoute(paymentSettlementContract.payoutCandidates, {
  handler: async (c) => c.json(okBody(await listPayoutEvidence(c.req.valid('param').id)), 200),
});

const confirmPayoutRoute = defineContractRoute(paymentSettlementContract.confirmPayout, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getSettlement(id));
    return c.json(okBody(await confirmSettlementPayout(id, c.req.valid('json').entryId), '渠道出款已核验'), 200);
  },
});

mountCrud(
  router,
  paymentSettlementContract,
  { list: listSettlements, get: getSettlement, remove: deleteSettlement },
  {},
  [itemsRoute, generateRoute, transitionRoute, payoutCandidatesRoute, confirmPayoutRoute],
);

export default router;
