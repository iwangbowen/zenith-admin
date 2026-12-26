/**
 * 转账/代付管理路由。
 * 发起转账（微信零钱 / 支付宝账户）、四眼审批、查单同步、列表与汇总。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentTransferContract } from '@zenith/shared/payment';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  prepareTransfer,
  prepareApproveTransfer,
  getTransfer,
  getTransferSummary,
  listTransfers,
  rejectTransfer,
  syncTransferStatus,
} = lazyService(() => import('../../services/payment/payment-transfer.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });
const summaryRoute = defineContractRoute(paymentTransferContract.summary, {
  handler: async (c) => c.json(okBody(await getTransferSummary(c.req.valid('query'))), 200),
});
const createTransferRoute = defineDurableContractRoute(paymentTransferContract.create, {
  accept: async (c, ctx) => {
    const prepared = await prepareTransfer({
      ...c.req.valid('json'),
      allocationKey: `command:${ctx.commandId}`,
    });
    const resourceRef = { type: 'payment.transfer', id: prepared.row.id };
    if (prepared.needApproval) return { resourceRef };
    return {
      resourceRef,
      effects: [
        {
          effectKey: `channel:${prepared.row.id}`,
          effectType: 'payment.transfer.channel',
          payload: { transferId: prepared.row.id },
          retryPolicy: 'idempotent',
          maxAttempts: 3,
        },
      ],
    };
  },
});

const approveRoute = defineDurableContractRoute(paymentTransferContract.approve, {
  accept: async (c) => {
    const prepared = await prepareApproveTransfer(c.req.valid('param').id, c.req.valid('json'));
    return {
      resourceRef: { type: 'payment.transfer', id: prepared.row.id },
      effects: [
        {
          effectKey: `channel:${prepared.row.id}`,
          effectType: 'payment.transfer.channel',
          payload: { transferId: prepared.row.id },
          retryPolicy: 'idempotent',
          maxAttempts: 3,
        },
      ],
    };
  },
});

const rejectRoute = defineContractRoute(paymentTransferContract.reject, {
  handler: async (c) =>
    c.json(okBody(await rejectTransfer(c.req.valid('param').id, c.req.valid('json')), '转账已驳回'), 200),
});

const queryRoute = defineContractRoute(paymentTransferContract.query, {
  handler: async (c) => c.json(okBody(await syncTransferStatus(c.req.valid('param').id), '查单完成'), 200),
});

mountCrud(router, paymentTransferContract, { list: listTransfers, get: getTransfer }, { exclude: ['create'] }, [
  summaryRoute,
  createTransferRoute,
  approveRoute,
  rejectRoute,
  queryRoute,
]);

export default router;
