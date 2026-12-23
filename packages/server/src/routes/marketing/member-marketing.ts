/**
 * 营销活动 C 端（会员登录态）：
 * 活动详情 / 抽奖 / 我的记录，供会员前台或外部 H5 活动页对接。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { memberMarketingContract } from '@zenith/shared/marketing';
import { memberAuthMiddleware } from '../../middleware/member-auth';
import { optionalMemberSessionMiddleware } from '../../middleware/optional-member-session';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { currentMember, currentMemberOrNull } from '../../lib/member-context';
import { idempotencyGuard } from '../../middleware/idempotency';
import { lazyService } from '../../lib/lazy-service';
const { drawMarketingLottery, getPublicMarketingCampaign, listMyParticipations, listPublicMarketingCampaigns } =
  lazyService(() => import('../../services/marketing/marketing-campaigns.service'));

const memberMarketing = new OpenAPIHono({ defaultHook: validationHook });

const member = [memberAuthMiddleware] as const;

function memberForPublicActivity(authorization: string | undefined) {
  const session = currentMemberOrNull();
  if (authorization && !session) throw new HTTPException(401, { message: '会员登录已失效' });
  return session;
}

const listRoute = defineContractRoute(memberMarketingContract.listPublic, {
  middleware: [optionalMemberSessionMiddleware],
  handler: async (c) => {
    const session = memberForPublicActivity(c.req.header('Authorization'));
    c.header('Cache-Control', 'private, no-store');
    return c.json(okBody(await listPublicMarketingCampaigns(c.req.valid('query'), session?.tenantId ?? null)), 200);
  },
});

const detailRoute = defineContractRoute(memberMarketingContract.campaign, {
  middleware: [optionalMemberSessionMiddleware],
  handler: async (c) => {
    const session = memberForPublicActivity(c.req.header('Authorization'));
    c.header('Cache-Control', 'private, no-store');
    return c.json(
      okBody(await getPublicMarketingCampaign(c.req.valid('param').id, session?.tenantId ?? null, session?.memberId)),
      200,
    );
  },
});

const drawRoute = defineContractRoute(memberMarketingContract.draw, {
  middleware: [memberAuthMiddleware, idempotencyGuard({ ttlSeconds: 10 })],
  handler: async (c) => {
    const session = currentMember();
    return c.json(
      okBody(await drawMarketingLottery(c.req.valid('param').id, session.memberId, session.tenantId ?? null)),
      200,
    );
  },
});

const myRecordsRoute = defineContractRoute(memberMarketingContract.myRecords, {
  middleware: member,
  handler: async (c) => {
    const session = currentMember();
    return c.json(
      okBody(await listMyParticipations(c.req.valid('param').id, session.memberId, session.tenantId ?? null)),
      200,
    );
  },
});

memberMarketing.openapiRoutes([listRoute, detailRoute, drawRoute, myRecordsRoute] as const);

export default memberMarketing;
