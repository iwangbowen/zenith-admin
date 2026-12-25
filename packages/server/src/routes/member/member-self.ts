import { OpenAPIHono } from '@hono/zod-openapi';
import { memberSelfContract } from '@zenith/shared/member';
import { memberAuthMiddleware } from '../../middleware/member-auth';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { currentMember } from '../../lib/member-context';
import { getClientInfo } from '../../lib/request-helpers';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';
import { getMyPointAccount, listMyPointTransactions } from '../../services/member/member-points.service';
import { getMyWallet, listMyWalletTransactions } from '../../services/member/member-wallet.service';

import { listMyMemberPaymentOrders } from '../../services/member/member-payment-orders.service';
import { lazyService } from '../../lib/lazy-service';
const { getEnabledLevels } = lazyService(() => import('../../services/member/member-levels.service'));
const { listMyCoupons, getAvailableCoupons, receiveCoupon, getExchangeableCoupons, exchangePointsForCoupon } =
  lazyService(() => import('../../services/member/coupons.service'));
const { doCheckin, getMemberCheckinStatus, getMyCheckinHistory, doMyMakeupCheckin, getMyMilestones } = lazyService(
  () => import('../../services/member/member-checkin.service'),
);
const { getMyBenefits } = lazyService(() => import('../../services/member/member-benefits.service'));
const { listMyNotifications, getMyUnreadCount, markMyNotificationRead, markAllMyNotificationsRead } = lazyService(
  () => import('../../services/member/member-notifications.service'),
);
const { getMyInviteSummary } = lazyService(() => import('../../services/member/member-invite.service'));
const { listMyLoginLogs } = lazyService(() => import('../../services/member/member-auth.service'));
const { listMemberPaymentOptions, quoteMemberRecharge } = lazyService(
  () => import('../../services/member/member-payment-options.service'),
);

const memberSelf = new OpenAPIHono({ defaultHook: validationHook });

const member = [memberAuthMiddleware] as const;

const pointAccountRoute = defineContractRoute(memberSelfContract.pointAccount, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyPointAccount()), 200),
});

const pointTxRoute = defineContractRoute(memberSelfContract.pointTransactions, {
  middleware: member,
  handler: async (c) => c.json(okBody(await listMyPointTransactions(c.req.valid('query'))), 200),
});

const walletRoute = defineContractRoute(memberSelfContract.wallet, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyWallet()), 200),
});

const paymentOptionsRoute = defineContractRoute(memberSelfContract.paymentOptions, {
  middleware: member,
  handler: async (c) => c.json(okBody(await listMemberPaymentOptions()), 200),
});

const paymentOrdersRoute = defineContractRoute(memberSelfContract.paymentOrders, {
  middleware: member,
  handler: async (c) => c.json(okBody(await listMyMemberPaymentOrders(c.req.valid('query'))), 200),
});

const rechargeQuoteRoute = defineContractRoute(memberSelfContract.rechargeQuote, {
  middleware: member,
  handler: async (c) => c.json(okBody(await quoteMemberRecharge(c.req.valid('query').amount)), 200),
});

const walletTxRoute = defineContractRoute(memberSelfContract.walletTransactions, {
  middleware: member,
  handler: async (c) => c.json(okBody(await listMyWalletTransactions(c.req.valid('query'))), 200),
});

const rechargeRoute = defineDurableContractRoute(memberSelfContract.recharge, {
  middleware: [memberAuthMiddleware],
  accept: async (c) => {
    const input = c.req.valid('json');
    const { ip } = getClientInfo(c);
    const memberInfo = currentMember();
    return {
      effects: [
        {
          effectKey: 'recharge',
          effectType: 'member.self.recharge',
          payload: {
            memberId: memberInfo.memberId,
            input,
            clientIp: ip,
            actor: captureCommandActor(),
          },
        },
      ],
    };
  },
});

const levelsRoute = defineContractRoute(memberSelfContract.levels, {
  middleware: [] as const,
  handler: async (c) => c.json(okBody(await getEnabledLevels()), 200),
});

const myCouponsRoute = defineContractRoute(memberSelfContract.coupons, {
  middleware: member,
  handler: async (c) => c.json(okBody(await listMyCoupons(c.req.valid('query'))), 200),
});

const availableCouponsRoute = defineContractRoute(memberSelfContract.availableCoupons, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getAvailableCoupons()), 200),
});

const receiveCouponRoute = defineContractRoute(memberSelfContract.receiveCoupon, {
  middleware: [memberAuthMiddleware],
  handler: async (c) => {
    const { couponId, requestId } = c.req.valid('json');
    return c.json(okBody(await receiveCoupon(couponId, requestId), '领取成功'), 200);
  },
});

const exchangeableCouponsRoute = defineContractRoute(memberSelfContract.exchangeableCoupons, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getExchangeableCoupons()), 200),
});

const exchangeCouponRoute = defineContractRoute(memberSelfContract.exchangeCoupon, {
  middleware: [memberAuthMiddleware],
  handler: async (c) => {
    const { couponId, requestId } = c.req.valid('json');
    return c.json(okBody(await exchangePointsForCoupon(couponId, requestId), '兑换成功'), 200);
  },
});

const checkinStatusRoute = defineContractRoute(memberSelfContract.checkinStatus, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMemberCheckinStatus()), 200),
});

const checkinRoute = defineContractRoute(memberSelfContract.checkin, {
  middleware: [memberAuthMiddleware],
  handler: async (c) => c.json(okBody(await doCheckin(), '签到成功'), 200),
});

const checkinHistoryRoute = defineContractRoute(memberSelfContract.checkinHistory, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyCheckinHistory(c.req.valid('query'))), 200),
});

const checkinMakeupRoute = defineContractRoute(memberSelfContract.makeupCheckin, {
  middleware: [memberAuthMiddleware],
  handler: async (c) => c.json(okBody(await doMyMakeupCheckin(c.req.valid('json').date), '补签成功'), 200),
});

const checkinMilestonesRoute = defineContractRoute(memberSelfContract.checkinMilestones, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyMilestones()), 200),
});

const loginLogsRoute = defineContractRoute(memberSelfContract.loginLogs, {
  middleware: member,
  handler: async (c) => c.json(okBody(await listMyLoginLogs(c.req.valid('query'))), 200),
});

const benefitsRoute = defineContractRoute(memberSelfContract.benefits, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyBenefits()), 200),
});

const notificationsRoute = defineContractRoute(memberSelfContract.notifications, {
  middleware: member,
  handler: async (c) => c.json(okBody(await listMyNotifications(c.req.valid('query'))), 200),
});

const unreadCountRoute = defineContractRoute(memberSelfContract.unreadCount, {
  middleware: member,
  handler: async (c) => c.json(okBody({ count: await getMyUnreadCount() }), 200),
});

const markReadRoute = defineContractRoute(memberSelfContract.markRead, {
  middleware: member,
  handler: async (c) => {
    await markMyNotificationRead(c.req.valid('param').id);
    return c.json(okBody(null, '已读'), 200);
  },
});

const markAllReadRoute = defineContractRoute(memberSelfContract.markAllRead, {
  middleware: member,
  handler: async (c) => {
    const n = await markAllMyNotificationsRead();
    return c.json(okBody(null, `已读 ${n} 条`), 200);
  },
});

const inviteSummaryRoute = defineContractRoute(memberSelfContract.inviteSummary, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyInviteSummary()), 200),
});

// 静态段（/coupons/available、/notifications/read-all 等）先于同级动态段注册
memberSelf.openapiRoutes([
  pointAccountRoute,
  pointTxRoute,
  walletRoute,
  paymentOptionsRoute,
  paymentOrdersRoute,
  rechargeQuoteRoute,
  walletTxRoute,
  rechargeRoute,
  levelsRoute,
  benefitsRoute,
  checkinStatusRoute,
  checkinRoute,
  checkinHistoryRoute,
  checkinMakeupRoute,
  checkinMilestonesRoute,
  availableCouponsRoute,
  exchangeableCouponsRoute,
  myCouponsRoute,
  receiveCouponRoute,
  exchangeCouponRoute,
  loginLogsRoute,
  notificationsRoute,
  unreadCountRoute,
  markAllReadRoute,
  markReadRoute,
  inviteSummaryRoute,
] as const);

export default memberSelf;
