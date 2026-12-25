/**
 * 会员自动续费路由（memberAuthMiddleware 保护）。
 * 可选计划 / 我的续费状态 / 签约 / 解约 / 手动续费一期。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { memberRenewalContract } from '@zenith/shared/member';
import { memberAuthMiddleware } from '../../middleware/member-auth';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { currentMember, currentMemberId } from '../../lib/member-context';
import { getClientIp } from '../../lib/request-helpers';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';
import { lazyService } from '../../lib/lazy-service';
const { getMyVipStatus, getVipPurchaseOffer } = lazyService(
  () => import('../../services/member/member-vip-purchase.service'),
);
const { getMyRenewal, listRenewalPlans } = lazyService(() => import('../../services/member/member-renewal.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const member = [memberAuthMiddleware] as const;

const purchaseOfferRoute = defineContractRoute(memberRenewalContract.purchaseOffer, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getVipPurchaseOffer()), 200),
});

const purchaseRoute = defineDurableContractRoute(memberRenewalContract.purchase, {
  middleware: member,
  accept: async (c) => {
    const input = c.req.valid('json');
    return {
      effects: [
        {
          effectKey: 'purchase',
          effectType: 'member.vip.purchase',
          payload: {
            input,
            clientIp: getClientIp(c),
            actor: captureCommandActor(),
          },
        },
      ],
    };
  },
});

const vipStatusRoute = defineContractRoute(memberRenewalContract.status, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyVipStatus()), 200),
});

const plansRoute = defineContractRoute(memberRenewalContract.plans, {
  middleware: member,
  handler: async (c) => {
    const plans = await listRenewalPlans(c.req.valid('query').applicationId, currentMemberId());
    return c.json(
      okBody(
        plans.map((p) => ({
          id: p.id,
          name: p.name,
          period: p.period,
          customDays: p.customDays ?? null,
          amount: p.amount,
          remark: p.remark ?? null,
        })),
      ),
      200,
    );
  },
});

const myRenewalRoute = defineContractRoute(memberRenewalContract.info, {
  middleware: member,
  handler: async (c) => c.json(okBody(await getMyRenewal(currentMemberId(), c.req.valid('query').applicationId)), 200),
});

const signRoute = defineDurableContractRoute(memberRenewalContract.sign, {
  middleware: member,
  accept: async (c) => {
    const memberInfo = currentMember();
    return {
      effects: [
        {
          effectKey: 'sign',
          effectType: 'member.renewal.sign',
          payload: {
            memberId: memberInfo.memberId,
            input: c.req.valid('json'),
            actor: captureCommandActor(),
          },
        },
      ],
    };
  },
});

const terminateRoute = defineDurableContractRoute(memberRenewalContract.terminate, {
  middleware: member,
  accept: async (c) => {
    const memberInfo = currentMember();
    return {
      effects: [
        {
          effectKey: 'terminate',
          effectType: 'member.renewal.terminate',
          payload: {
            memberId: memberInfo.memberId,
            applicationId: c.req.valid('query').applicationId,
            actor: captureCommandActor(),
          },
        },
      ],
    };
  },
});

const deductNowRoute = defineDurableContractRoute(memberRenewalContract.deduct, {
  middleware: member,
  accept: async (c) => {
    const memberInfo = currentMember();
    return {
      effects: [
        {
          effectKey: 'deduct',
          effectType: 'member.renewal.deduct',
          payload: {
            memberId: memberInfo.memberId,
            applicationId: c.req.valid('query').applicationId,
            actor: captureCommandActor(),
          },
        },
      ],
    };
  },
});

router.openapiRoutes([
  purchaseOfferRoute,
  purchaseRoute,
  vipStatusRoute,
  plansRoute,
  myRenewalRoute,
  signRoute,
  terminateRoute,
  deductNowRoute,
] as const);

export default router;
