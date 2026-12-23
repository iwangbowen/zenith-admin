import { MOCK_ORIGIN } from '@/mocks/utils/origin';
import { marketingCampaignContract, memberMarketingContract } from '@zenith/shared/marketing';
import type {
  MarketingCampaign,
  MarketingDrawResult,
  MarketingParticipation,
  MarketingPrize,
  MarketingPublicCampaign,
} from '@zenith/shared/marketing';
import { mock } from '@/mocks/utils/contract';
import { requireItem } from '@/mocks/utils/crud';
import { badRequest, forbidden, nextIdFrom, notFound, unauthorized } from '@/mocks/utils/handlers';
import {
  mockCoupons,
  mockMemberCoupons,
  mockMemberNotifications,
  mockMemberPointAccount,
  mockMemberPointTxs,
  mockMembers,
} from '@/mocks/data/members';
import {
  getNextMarketingPrizeId,
  mockMarketingCampaigns,
  mockMarketingParticipations,
  mockMarketingPrizes,
} from '../data/marketing';
import { mockDate, mockDateTime, mockDateTimeOffset } from '../utils/date';
import { filterByKeyword } from '@/mocks/utils/filter';
import { mockResource } from '@/mocks/utils/resource';

/** 优惠券名称按模板关联回填（与服务端 leftJoin coupons 口径一致） */
function withCouponName(prize: MarketingPrize): MarketingPrize {
  return {
    ...prize,
    couponName: prize.couponId ? (mockCoupons.find((c) => c.id === prize.couponId)?.name ?? null) : null,
  };
}

const demoMember = mockMembers[0];
const drawReplay = new Map<string, { expiresAt: number; result: MarketingDrawResult }>();
const rewardSnapshots = new Map<number, Pick<MarketingPrize, 'prizeType' | 'points' | 'couponId'>>();

function memberFromRequest(request: Request) {
  return request.headers.get('Authorization') === 'Bearer mock-member-token-demo' ? demoMember : null;
}

function publicCampaign(campaign: MarketingCampaign) {
  const { id, name, type, startAt, endAt, perMemberLimit, dailyPerMemberLimit, description } = campaign;
  return { id, name, type, startAt, endAt, perMemberLimit, dailyPerMemberLimit, description };
}

function isActiveCampaign(campaign: MarketingCampaign) {
  const now = mockDateTime();
  return campaign.status === 'published' && campaign.startAt <= now && campaign.endAt >= now;
}

function memberRecords(campaignId: number, memberId: number) {
  return mockMarketingParticipations.filter((row) => row.campaignId === campaignId && row.memberId === memberId);
}

function remainingTimes(campaign: MarketingCampaign, memberId: number) {
  const records = memberRecords(campaign.id, memberId);
  const today = mockDate();
  const dailyUsed = records.filter((row) => row.createdAt.startsWith(today)).length;
  return Math.max(
    0,
    Math.min(
      campaign.perMemberLimit - records.length,
      campaign.dailyPerMemberLimit === null ? Infinity : campaign.dailyPerMemberLimit - dailyUsed,
    ),
  );
}

function getVisibleCampaign(id: number) {
  return mockMarketingCampaigns.find((row) => row.id === id && row.status !== 'draft');
}

function awardStatus(status: MarketingParticipation['grantStatus']): MarketingDrawResult['awardStatus'] {
  return status === 'none' ? 'not_applicable' : status;
}

function pickPrize(campaignId: number) {
  const pool = mockMarketingPrizes.filter(
    (prize) => prize.campaignId === campaignId && prize.weight > 0 && (prize.prizeType === 'none' || prize.stock > 0),
  );
  let roll = Math.random() * pool.reduce((total, prize) => total + prize.weight, 0);
  return pool.find((prize) => (roll -= prize.weight) < 0);
}

function settleReward(record: MarketingParticipation) {
  if (record.grantStatus !== 'pending' && record.grantStatus !== 'failed') return record;
  const member = mockMembers.find(({ id }) => id === record.memberId);
  const reward = rewardSnapshots.get(record.id) ?? mockMarketingPrizes.find(({ id }) => id === record.prizeId);
  const campaign = mockMarketingCampaigns.find(({ id }) => id === record.campaignId);
  const failReward = (grantNote: string) => Object.assign(record, { grantStatus: 'failed' as const, grantNote });
  if (!member || member.status !== 'active') return failReward('会员账户不可用');
  if (!reward || !campaign) return failReward('奖励配置不可用');
  const now = mockDateTime();
  if (reward.prizeType === 'points' && reward.points) {
    member.pointBalance =
      member.id === demoMember.id
        ? mockMemberPointAccount.balance + reward.points
        : (member.pointBalance ?? 0) + reward.points;
    if (member.id === demoMember.id) {
      mockMemberPointAccount.balance = member.pointBalance;
      mockMemberPointAccount.totalEarned += reward.points;
    }
    mockMemberPointTxs.unshift({
      id: nextIdFrom(mockMemberPointTxs),
      memberId: member.id,
      memberName: member.nickname,
      type: 'earn',
      amount: reward.points,
      balanceAfter: member.pointBalance,
      bizType: 'marketing_lottery',
      bizId: String(record.id),
      remark: `营销活动「${campaign.name}」中奖发放`,
      createdAt: now,
    });
    record.grantNote = `已发放 ${reward.points} 积分`;
  } else if (reward.prizeType === 'coupon' && reward.couponId) {
    const coupon = mockCoupons.find(({ id }) => id === reward.couponId);
    if (!coupon || coupon.status !== 'active' || (coupon.validEnd && coupon.validEnd <= now))
      return failReward('优惠券不可发放');
    if (coupon.totalQuantity > 0 && coupon.issuedQuantity >= coupon.totalQuantity) return failReward('优惠券库存不足');
    if (
      coupon.perLimit > 0 &&
      mockMemberCoupons.filter((item) => item.memberId === member.id && item.couponId === coupon.id).length >=
        coupon.perLimit
    ) {
      return failReward('该会员已达优惠券限领次数');
    }
    coupon.issuedQuantity += 1;
    mockMemberCoupons.unshift({
      id: nextIdFrom(mockMemberCoupons),
      memberId: member.id,
      memberName: member.nickname,
      couponId: coupon.id,
      code: `CPDEMO${record.id}`,
      status: 'unused',
      receivedAt: now,
      usedAt: null,
      createdAt: now,
      coupon,
      expireAt:
        coupon.validType === 'fixed'
          ? coupon.validEnd
          : coupon.validDays
            ? mockDateTimeOffset(coupon.validDays * 86_400_000)
            : null,
    });
    record.grantNote = '优惠券已发放至会员账户';
  } else {
    return failReward('奖励配置不可用');
  }
  record.grantStatus = 'granted';
  rewardSnapshots.delete(record.id);
  if (member.id === demoMember.id) {
    mockMemberNotifications.unshift({
      id: nextIdFrom(mockMemberNotifications),
      memberId: member.id,
      type: 'system',
      title: '营销活动中奖',
      content: `${campaign.name}：${record.grantNote}`,
      readAt: null,
      createdAt: now,
    });
  }
  return record;
}

export const marketingHandlers = [
  mock(memberMarketingContract.listPublic, ({ request, ok, paginate }) => {
    if (request.headers.has('Authorization') && !memberFromRequest(request))
      return unauthorized('会员登录已失效', { status: 401 });
    const list = mockMarketingCampaigns
      .filter(isActiveCampaign)
      .sort((a, b) => b.startAt.localeCompare(a.startAt) || b.id - a.id)
      .map(publicCampaign);
    return ok(paginate(list));
  }),
  mock(memberMarketingContract.campaign, ({ params, request, ok }) => {
    const member = memberFromRequest(request);
    if (request.headers.has('Authorization') && !member) return unauthorized('会员登录已失效', { status: 401 });
    const campaign = getVisibleCampaign(params.id);
    if (!campaign) return notFound('活动不存在', { status: 404 });
    const active = isActiveCampaign(campaign);
    const remaining = member ? remainingTimes(campaign, member.id) : null;
    const prizes = mockMarketingPrizes
      .filter((prize) => prize.campaignId === campaign.id && prize.prizeType !== 'none')
      .sort((a, b) => a.sort - b.sort || a.id - b.id)
      .map(({ id, name, prizeType }) => ({ id, name, prizeType }));
    const item: MarketingPublicCampaign = {
      ...publicCampaign(campaign),
      active,
      remainingTimes: remaining,
      eligible: remaining === null ? null : active && remaining > 0,
      prizes,
    };
    return ok(item);
  }),
  mock(memberMarketingContract.draw, ({ params, headers, request, ok }) => {
    const member = memberFromRequest(request);
    if (!member) return unauthorized('请先登录', { status: 401 });
    if (member.status !== 'active') return forbidden('会员当前无法参与活动', { status: 403 });
    const campaign = getVisibleCampaign(params.id);
    if (!campaign) return notFound('活动不存在', { status: 404 });
    const idempotencyKey = headers['x-idempotency-key'];
    const replayKey = idempotencyKey ? `${member.id}:${campaign.id}:${idempotencyKey}` : null;
    for (const [key, replay] of drawReplay) {
      if (replay.expiresAt <= Date.now()) drawReplay.delete(key);
    }
    const replay = replayKey ? drawReplay.get(replayKey) : undefined;
    if (replay) return ok(replay.result);
    if (!isActiveCampaign(campaign)) return badRequest('活动未开始或已结束', { status: 400 });
    if (!remainingTimes(campaign, member.id)) return badRequest('可参与次数已用完', { status: 400 });
    const picked = pickPrize(campaign.id);
    const prize = picked?.prizeType === 'none' ? undefined : picked;
    if (prize) prize.stock -= 1;
    const record: MarketingParticipation = {
      id: nextIdFrom(mockMarketingParticipations),
      campaignId: campaign.id,
      memberId: member.id,
      memberNickname: member.nickname,
      prizeId: prize?.id ?? null,
      prizeName: prize?.name ?? null,
      grantStatus: !prize ? 'none' : prize.prizeType === 'physical' ? 'manual' : 'pending',
      grantNote: prize?.prizeType === 'physical' ? '实物奖品待线下发放' : null,
      createdAt: mockDateTime(),
    };
    mockMarketingParticipations.unshift(record);
    campaign.participationCount += 1;
    if (prize) campaign.awardCount += 1;
    if (prize && record.grantStatus === 'pending') {
      const { prizeType, points, couponId } = prize;
      rewardSnapshots.set(record.id, { prizeType, points, couponId });
      setTimeout(() => settleReward(record), 700);
    }
    const result: MarketingDrawResult = {
      participationId: record.id,
      awardStatus: awardStatus(record.grantStatus),
      won: !!prize,
      prizeId: record.prizeId,
      prizeName: record.prizeName,
      prizeType: prize?.prizeType ?? null,
      remainingTimes: remainingTimes(campaign, member.id),
    };
    if (replayKey) drawReplay.set(replayKey, { expiresAt: Date.now() + 10_000, result });
    return ok(result);
  }),
  mock(memberMarketingContract.myRecords, ({ params, request, ok }) => {
    const member = memberFromRequest(request);
    if (!member) return unauthorized('请先登录', { status: 401 });
    if (!getVisibleCampaign(params.id)) return notFound('活动不存在', { status: 404 });
    return ok(
      memberRecords(params.id, member.id)
        .sort((a, b) => b.id - a.id)
        .slice(0, 50)
        .map(({ grantNote: _internal, ...row }) => ({
          ...row,
          memberNickname: null,
          awardStatus: awardStatus(row.grantStatus),
        })),
    );
  }),
  // ─── 活动列表 ────────────────────────────────────────────────────────────────
  mock(marketingCampaignContract.list, ({ query, ok, paginate }) => {
    let list = [...mockMarketingCampaigns].sort((a, b) => b.id - a.id);
    if (query.keyword) {
      const keyword = query.keyword;
      list = filterByKeyword(list, keyword, [(c) => c.name, (c) => c.description]);
    }
    if (query.status) list = list.filter((c) => c.status === query.status);
    return ok(paginate(list));
  }),

  // ─── 奖品子资源（静态段先于 /{id} 注册）──────────────────────────────────────
  mock(marketingCampaignContract.listPrizes, ({ params, ok }) => {
    if (!mockMarketingCampaigns.some((c) => c.id === params.campaignId))
      return notFound('营销活动不存在', { status: 404 });
    return ok(
      mockMarketingPrizes
        .filter((p) => p.campaignId === params.campaignId)
        .sort((a, b) => a.sort - b.sort || a.id - b.id)
        .map(withCouponName),
    );
  }),
  mock(marketingCampaignContract.createPrize, ({ params, body, ok }) => {
    if (!mockMarketingCampaigns.some((c) => c.id === params.campaignId))
      return notFound('营销活动不存在', { status: 404 });
    const now = mockDateTime();
    const prize: MarketingPrize = {
      id: getNextMarketingPrizeId(),
      campaignId: params.campaignId,
      name: body.name,
      prizeType: body.prizeType,
      points: body.prizeType === 'points' ? (body.points ?? null) : null,
      couponId: body.prizeType === 'coupon' ? (body.couponId ?? null) : null,
      couponName: null,
      stock: body.stock,
      totalStock: body.stock,
      weight: body.weight,
      sort: body.sort,
      createdAt: now,
      updatedAt: now,
    };
    mockMarketingPrizes.push(prize);
    return ok(withCouponName(prize), '创建成功');
  }),
  mock(marketingCampaignContract.updatePrize, ({ params, body, ok }) => {
    const current = mockMarketingPrizes.find((p) => p.id === params.prizeId && p.campaignId === params.campaignId);
    if (!current) return notFound('奖品不存在', { status: 404 });
    // 编辑库存：按增量同步调整剩余库存，已发放部分不受影响
    const delta = body.stock - current.totalStock;
    const nextStock = current.stock + delta;
    if (nextStock < 0)
      return badRequest(`库存不可低于已发放数量（已发放 ${current.totalStock - current.stock}）`, { status: 400 });
    Object.assign(current, {
      name: body.name,
      prizeType: body.prizeType,
      points: body.prizeType === 'points' ? (body.points ?? null) : null,
      couponId: body.prizeType === 'coupon' ? (body.couponId ?? null) : null,
      weight: body.weight,
      sort: body.sort,
      totalStock: body.stock,
      stock: nextStock,
      updatedAt: mockDateTime(),
    });
    return ok(withCouponName(current), '更新成功');
  }),
  mock(marketingCampaignContract.removePrize, ({ params, ok }) => {
    const campaign = requireItem(mockMarketingCampaigns, params.campaignId, '营销活动不存在', { status: 404 });
    if (campaign.status === 'published') return badRequest('进行中的活动不可删除奖品', { status: 400 });
    const idx = mockMarketingPrizes.findIndex((p) => p.id === params.prizeId && p.campaignId === params.campaignId);
    if (idx === -1) return notFound('奖品不存在', { status: 404 });
    mockMarketingPrizes.splice(idx, 1);
    return ok(null, '删除成功');
  }),

  // ─── 参与记录 ────────────────────────────────────────────────────────────────
  mock(marketingCampaignContract.listParticipations, ({ params, query, ok, paginate }) => {
    if (!mockMarketingCampaigns.some((c) => c.id === params.campaignId))
      return notFound('营销活动不存在', { status: 404 });
    let list = mockMarketingParticipations.filter((r) => r.campaignId === params.campaignId);
    if (query.memberId !== undefined) list = list.filter((r) => r.memberId === query.memberId);
    if (query.wonOnly) list = list.filter((r) => r.prizeId !== null);
    return ok(paginate([...list].sort((a, b) => b.id - a.id)));
  }),
  mock(marketingCampaignContract.retryReward, ({ params, ok }) => {
    const record = mockMarketingParticipations.find(
      (row) => row.id === params.participationId && row.campaignId === params.campaignId,
    );
    if (!record) return notFound('参与记录不存在', { status: 404 });
    return ok(settleReward(record));
  }),

  // ─── 发布 / 结束 ────────────────────────────────────────────────────────────
  mock(marketingCampaignContract.publish, ({ params, ok }) => {
    const campaign = requireItem(mockMarketingCampaigns, params.id, '营销活动不存在', { status: 404 });
    if (campaign.status === 'published') return badRequest('活动已是进行中状态', { status: 400 });
    if (!mockMarketingPrizes.some((p) => p.campaignId === params.id))
      return badRequest('请先配置奖品再发布', { status: 400 });
    campaign.status = 'published';
    if (campaign.landingUrl) campaign.shortUrl = `${MOCK_ORIGIN}/s/act${params.id}x`;
    campaign.updatedAt = mockDateTime();
    return ok(campaign, '发布成功');
  }),
  mock(marketingCampaignContract.end, ({ params, ok }) => {
    const campaign = requireItem(mockMarketingCampaigns, params.id, '营销活动不存在', { status: 404 });
    if (campaign.status !== 'published') return badRequest('仅进行中的活动可结束', { status: 400 });
    campaign.status = 'ended';
    campaign.updatedAt = mockDateTime();
    return ok(campaign, '活动已结束');
  }),
  ...mockResource(marketingCampaignContract, {
    store: mockMarketingCampaigns,
    notFound: '营销活动不存在',
    create: (body, id, now): MarketingCampaign => ({
      id,
      name: body.name,
      type: 'lottery',
      status: 'draft',
      startAt: body.startAt,
      endAt: body.endAt,
      perMemberLimit: body.perMemberLimit,
      dailyPerMemberLimit: body.dailyPerMemberLimit ?? null,
      landingUrl: body.landingUrl ?? null,
      shortUrl: null,
      description: body.description ?? null,
      participationCount: 0,
      awardCount: 0,
      createdAt: now,
      updatedAt: now,
    }),
    exclude: ['list', 'update', 'remove'],
  }),
  mock(marketingCampaignContract.update, ({ params, body, ok }) => {
    const campaign = requireItem(mockMarketingCampaigns, params.id, '营销活动不存在', { status: 404 });
    if (campaign.status === 'ended') return badRequest('已结束的活动不可修改', { status: 400 });
    Object.assign(campaign, body, { updatedAt: mockDateTime() });
    return ok(campaign, '更新成功');
  }),
  mock(marketingCampaignContract.remove, ({ params, ok }) => {
    const campaign = requireItem(mockMarketingCampaigns, params.id, '营销活动不存在', { status: 404 });
    if (campaign.status === 'published') return badRequest('进行中的活动不可删除，请先结束', { status: 400 });
    if (mockMarketingParticipations.some((row) => row.campaignId === campaign.id))
      return badRequest('已有参与记录的活动不可删除', { status: 400 });
    mockMarketingCampaigns.splice(mockMarketingCampaigns.indexOf(campaign), 1);
    return ok(null, '删除成功');
  }),
];
