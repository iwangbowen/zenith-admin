import { MOCK_ORIGIN } from '@/mocks/utils/origin';
import { SEED_MARKETING_CAMPAIGNS, SEED_MARKETING_PRIZES } from '@zenith/shared/seed';
import type { MarketingCampaign, MarketingParticipation, MarketingPrize } from '@zenith/shared/marketing';
import { mockDateTime, mockDateTimeOffset } from '@/mocks/utils/date';
import { nextIdFrom } from '@/mocks/utils/handlers';

export const mockMarketingCampaigns: MarketingCampaign[] = SEED_MARKETING_CAMPAIGNS.map((c) => ({
  ...c,
  startAt: mockDateTimeOffset(-7 * 86_400_000),
  endAt: mockDateTimeOffset(30 * 86_400_000),
  participationCount: 128,
  awardCount: 45,
  shortUrl: `${MOCK_ORIGIN}/s/lot2026`,
}));

export const mockMarketingPrizes: MarketingPrize[] = SEED_MARKETING_PRIZES.map((p) => ({ ...p }));

export const mockMarketingParticipations: MarketingParticipation[] = Array.from({ length: 23 }, (_, i) => {
  const won = i % 3 === 0;
  const prize = mockMarketingPrizes[i % mockMarketingPrizes.length];
  const isWonPrize = won && prize.prizeType !== 'none';
  return {
    id: i + 1,
    campaignId: 1,
    memberId: 100 + i,
    memberNickname: `演示会员${100 + i}`,
    prizeId: isWonPrize ? prize.id : null,
    prizeName: isWonPrize ? prize.name : null,
    grantStatus: isWonPrize ? (prize.prizeType === 'physical' ? 'manual' : 'granted') : 'none',
    grantNote: isWonPrize ? (prize.prizeType === 'physical' ? '实物奖品待线下发放' : '已自动发放') : null,
    createdAt: mockDateTime(),
  };
});

mockMarketingParticipations.push({
  id: nextIdFrom(mockMarketingParticipations),
  campaignId: 1,
  memberId: 1,
  memberNickname: '演示会员',
  prizeId: 1,
  prizeName: '100 积分',
  grantStatus: 'failed',
  grantNote: '积分发放暂时失败，可重试',
  createdAt: mockDateTimeOffset(-86_400_000),
});

let nextCampaignId = nextIdFrom(mockMarketingCampaigns);
export function getNextMarketingCampaignId(): number {
  return nextCampaignId++;
}

let nextPrizeId = nextIdFrom(mockMarketingPrizes);
export function getNextMarketingPrizeId(): number {
  return nextPrizeId++;
}
