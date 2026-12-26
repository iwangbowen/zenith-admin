import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import {
  MEMBER_RENEWAL_BIZ_TYPE,
  MEMBER_VIP_PURCHASE_BIZ_TYPE,
  MEMBER_WALLET_RECHARGE_BIZ_TYPE,
} from '@zenith/shared/member';
import {
  paymentChannelContract,
  paymentNotifyLogContract,
  paymentOrderContract,
  paymentRefundContract,
  paymentStatsContract,
} from '@zenith/shared/payment';
import { setAuditAfterData, setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { getClientIp } from '../../lib/request-helpers';

import { lazyService } from '../../lib/lazy-service';

const {
  listOrders,
  getOrderDetail,
  getOrderAttempts,
  getOrderWebhookDeliveries,
  getOrderDetailByNo,
  preparePaymentAttempt,
  refreshOrderById,
  closeOrderById,
  listOrderRefunds,
  prepareRefund,
  prepareApproveRefund,
  listRefunds,
  getRefundDetail,
  refreshRefundById,
  rejectRefund,
  listNotifyLogs,
  getNotifyLog,
  testChannelConnectivity,
} = lazyService(() => import('../../services/payment/payment.service'));
const {
  listAllChannelConfigs,
  listChannelConfigLookup,
  listChannelConfigs,
  getChannelConfig,
  getChannelDiagnostics,
  createChannelConfig,
  updateChannelConfig,
  deleteChannelConfig,
  setChannelAsDefault,
} = lazyService(() => import('../../services/payment/payment-channels.service'));
const { getPaymentStats, getPaymentTrend } = lazyService(() => import('../../services/payment/payment-stats.service'));

const paymentRouter = new OpenAPIHono({ defaultHook: validationHook });

// ─── 统计 ─────────────────────────────────────────────────────────────────────
const statsRoute = defineContractRoute(paymentStatsContract.stats, {
  handler: async (c) => c.json(okBody(await getPaymentStats(c.req.valid('query'))), 200),
});

const trendRoute = defineContractRoute(paymentStatsContract.trend, {
  handler: async (c) => c.json(okBody(await getPaymentTrend(c.req.valid('query'))), 200),
});

// ─── 渠道配置 ───────────────────────────────────────────────────────────────────
const channelLookupRoute = defineContractRoute(paymentChannelContract.channelOperationLookup, {
  handler: async (c) => c.json(okBody(await listChannelConfigLookup()), 200),
});

const channelsAllRoute = defineContractRoute(paymentChannelContract.channelsAll, {
  handler: async (c) => c.json(okBody(await listAllChannelConfigs()), 200),
});

const channelsListRoute = defineContractRoute(paymentChannelContract.channels, {
  handler: async (c) => c.json(okBody(await listChannelConfigs(c.req.valid('query'))), 200),
});

const channelGetRoute = defineContractRoute(paymentChannelContract.channelDetail, {
  handler: async (c) => c.json(okBody(await getChannelConfig(c.req.valid('param').id)), 200),
});

const channelDiagnosticsRoute = defineContractRoute(paymentChannelContract.diagnostics, {
  handler: async (c) => c.json(okBody(await getChannelDiagnostics(c.req.valid('param').id)), 200),
});

const channelCreateRoute = defineContractRoute(paymentChannelContract.createChannel, {
  handler: async (c) => c.json(okBody(await createChannelConfig(c.req.valid('json')), '创建成功'), 200),
});

const channelUpdateRoute = defineContractRoute(paymentChannelContract.updateChannel, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getChannelConfig(id));
    return c.json(okBody(await updateChannelConfig(id, c.req.valid('json')), '更新成功'), 200);
  },
});

const channelDeleteRoute = defineContractRoute(paymentChannelContract.removeChannel, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getChannelConfig(id));
    await deleteChannelConfig(id);
    return c.json(okBody(null, '删除成功'), 200);
  },
});

const channelTestRoute = defineContractRoute(paymentChannelContract.testChannel, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const result = await testChannelConnectivity(id);
    return c.json(okBody(result), 200);
  },
});

const channelSetDefaultRoute = defineContractRoute(paymentChannelContract.setDefaultChannel, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getChannelConfig(id));
    return c.json(okBody(await setChannelAsDefault(id), '已设为默认'), 200);
  },
});

// ─── 支付订单 ─────────────────────────────────────────────────────────────
const ordersListRoute = defineContractRoute(paymentOrderContract.orders, {
  handler: async (c) => c.json(okBody(await listOrders(c.req.valid('query'))), 200),
});

const orderCreateRoute = defineDurableContractRoute(paymentOrderContract.createOrder, {
  accept: async (c, ctx) => {
    const body = c.req.valid('json');
    if (
      [MEMBER_WALLET_RECHARGE_BIZ_TYPE, MEMBER_RENEWAL_BIZ_TYPE, MEMBER_VIP_PURCHASE_BIZ_TYPE].includes(body.bizType)
    ) {
      throw new HTTPException(400, { message: '请从会员业务入口发起该类型支付' });
    }
    const prepared = await preparePaymentAttempt({
      ...body,
      clientIp: getClientIp(c),
      allocationKey: `command:${ctx.commandId}`,
    });
    if (prepared.reviewNo) {
      throw new HTTPException(400, {
        message: `交易已触发风控人工审核（审核单 ${prepared.reviewNo}），审核通过后请重新发起支付`,
      });
    }
    const resourceRef = { type: 'payment.order', id: prepared.attemptId };
    if (prepared.replayed && prepared.payParams) return { resourceRef };
    return {
      resourceRef,
      effects: [
        {
          effectKey: `channel:${prepared.attemptId}`,
          effectType: 'payment.order.channel',
          payload: { attemptId: prepared.attemptId },
          retryPolicy: 'idempotent',
          maxAttempts: 3,
        },
      ],
    };
  },
});

const orderGetByNoRoute = defineContractRoute(paymentOrderContract.orderByNo, {
  handler: async (c) => c.json(okBody(await getOrderDetailByNo(c.req.valid('param').orderNo)), 200),
});

const orderGetRoute = defineContractRoute(paymentOrderContract.orderDetail, {
  handler: async (c) => c.json(okBody(await getOrderDetail(c.req.valid('param').id)), 200),
});

const orderRefundsRoute = defineContractRoute(paymentRefundContract.orderRefunds, {
  handler: async (c) => c.json(okBody(await listOrderRefunds(c.req.valid('param').id)), 200),
});

const orderAttemptsRoute = defineContractRoute(paymentOrderContract.orderAttempts, {
  handler: async (c) => c.json(okBody(await getOrderAttempts(c.req.valid('param').id)), 200),
});

const orderDeliveriesRoute = defineContractRoute(paymentOrderContract.orderDeliveries, {
  handler: async (c) => c.json(okBody(await getOrderWebhookDeliveries(c.req.valid('param').id)), 200),
});

const orderQueryRoute = defineContractRoute(paymentOrderContract.queryOrder, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getOrderDetail(id));
    return c.json(okBody(await refreshOrderById(id), '已同步'), 200);
  },
});

const orderCloseRoute = defineContractRoute(paymentOrderContract.closeOrder, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await getOrderDetail(id));
    await closeOrderById(id);
    setAuditAfterData(c, await getOrderDetail(id));
    return c.json(okBody(null, '订单已关闭'), 200);
  },
});

// ─── 退款 ───────────────────────────────────────────────────────────────────────
const refundCreateRoute = defineDurableContractRoute(paymentRefundContract.createRefund, {
  accept: async (c, ctx) => {
    // 退款按订单数据权限收敛，避免仅凭订单号越过部门/创建人范围。
    await getOrderDetailByNo(c.req.valid('json').orderNo);
    const prepared = await prepareRefund({
      ...c.req.valid('json'),
      allocationKey: `command:${ctx.commandId}`,
    });
    const resourceRef = { type: 'payment.refund', id: prepared.row.id };
    if (prepared.needApproval) return { resourceRef };
    return {
      resourceRef,
      effects: [
        {
          effectKey: `channel:${prepared.row.id}`,
          effectType: 'payment.refund.channel',
          payload: { refundId: prepared.row.id },
          retryPolicy: 'idempotent',
          maxAttempts: 3,
        },
      ],
    };
  },
});

const refundsListRoute = defineContractRoute(paymentRefundContract.refunds, {
  handler: async (c) => c.json(okBody(await listRefunds(c.req.valid('query'))), 200),
});

const refundGetRoute = defineContractRoute(paymentRefundContract.refundDetail, {
  handler: async (c) => c.json(okBody(await getRefundDetail(c.req.valid('param').id)), 200),
});

const refundQueryRoute = defineContractRoute(paymentRefundContract.queryRefund, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const refundRow = await getRefundDetail(id);
    setAuditBeforeData(c, refundRow);
    return c.json(okBody(await refreshRefundById(id), '已同步'), 200);
  },
});

const refundApproveRoute = defineDurableContractRoute(paymentRefundContract.approveRefund, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    const refundRow = await getRefundDetail(id);
    setAuditBeforeData(c, refundRow);
    const prepared = await prepareApproveRefund(id, c.req.valid('json').remark);
    return {
      resourceRef: { type: 'payment.refund', id: prepared.row.id },
      effects: [
        {
          effectKey: `channel:${prepared.row.id}`,
          effectType: 'payment.refund.channel',
          payload: { refundId: prepared.row.id },
          retryPolicy: 'idempotent',
          maxAttempts: 3,
        },
      ],
    };
  },
});

const refundRejectRoute = defineContractRoute(paymentRefundContract.rejectRefund, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const refundRow = await getRefundDetail(id);
    setAuditBeforeData(c, refundRow);
    await rejectRefund(id, c.req.valid('json').remark);
    setAuditAfterData(c, await getRefundDetail(id));
    return c.json(okBody(null, '已驳回'), 200);
  },
});

// ─── 回调日志 ─────────────────────────────────────────────────────────────────────
const logsListRoute = defineContractRoute(paymentNotifyLogContract.logs, {
  handler: async (c) => c.json(okBody(await listNotifyLogs(c.req.valid('query'))), 200),
});
const logDetailRoute = defineContractRoute(paymentNotifyLogContract.logDetail, {
  handler: async (c) => c.json(okBody(await getNotifyLog(c.req.valid('param').id)), 200),
});

// 注册顺序即匹配顺序：静态段（/channels/all、/orders/by-no）必须早于同级动态段（/{id}）
paymentRouter.openapiRoutes([
  statsRoute,
  trendRoute,
  channelLookupRoute,
  channelsAllRoute,
  channelsListRoute,
  channelGetRoute,
  channelDiagnosticsRoute,
  channelCreateRoute,
  channelUpdateRoute,
  channelDeleteRoute,
  channelTestRoute,
  channelSetDefaultRoute,
] as const);

paymentRouter.openapiRoutes([
  ordersListRoute,
  orderCreateRoute,
  orderGetByNoRoute,
  orderGetRoute,
  orderRefundsRoute,
  orderQueryRoute,
  orderAttemptsRoute,
  orderDeliveriesRoute,
  orderCloseRoute,
] as const);

paymentRouter.openapiRoutes([
  refundCreateRoute,
  refundsListRoute,
  refundGetRoute,
  refundQueryRoute,
  refundApproveRoute,
  refundRejectRoute,
  logsListRoute,
  logDetailRoute,
] as const);

export default paymentRouter;
