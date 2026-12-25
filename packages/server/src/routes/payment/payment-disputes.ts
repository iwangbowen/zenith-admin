/**
 * 交易投诉/争议管理路由。
 * 工单列表/详情/统计、商户回复、完结、投诉退款（复用退款审批链路）、模拟投诉（演示）。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentDisputeContract } from '@zenith/shared/payment';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { ensureDispute, getDisputeDetail, getDisputeStats, listDisputes, simulateDispute } = lazyService(
  () => import('../../services/payment/payment-dispute.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

const statsRoute = defineContractRoute(paymentDisputeContract.stats, {
  handler: async (c) => c.json(okBody(await getDisputeStats()), 200),
});

const replyRoute = defineDurableContractRoute(paymentDisputeContract.reply, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await ensureDispute(id));
    return {
      effects: [
        {
          effectKey: 'reply',
          effectType: 'payment.dispute.reply',
          payload: { id, content: c.req.valid('json').content, actor: captureCommandActor() },
        },
      ],
    };
  },
});

const resolveRoute = defineDurableContractRoute(paymentDisputeContract.resolve, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await ensureDispute(id));
    return {
      effects: [
        {
          effectKey: 'resolve',
          effectType: 'payment.dispute.resolve',
          payload: { id, remark: c.req.valid('json').remark, actor: captureCommandActor() },
        },
      ],
    };
  },
});

const refundRoute = defineDurableContractRoute(paymentDisputeContract.refund, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await ensureDispute(id));
    return {
      effects: [
        {
          effectKey: 'refund',
          effectType: 'payment.dispute.refund',
          payload: { id, input: c.req.valid('json'), actor: captureCommandActor() },
        },
      ],
    };
  },
});

const simulateRoute = defineContractRoute(paymentDisputeContract.simulate, {
  handler: async (c) => c.json(okBody(await simulateDispute(c.req.valid('json').orderNo), '模拟投诉已生成'), 200),
});

mountCrud(router, paymentDisputeContract, { list: listDisputes, get: getDisputeDetail }, {}, [
  statsRoute,
  replyRoute,
  resolveRoute,
  refundRoute,
  simulateRoute,
]);

export default router;
