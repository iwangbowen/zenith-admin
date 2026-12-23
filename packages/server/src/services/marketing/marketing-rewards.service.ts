import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { MARKETING_REWARD_REQUESTED, marketingRewardRequestedSchema } from '@zenith/shared/marketing';
import { db } from '../../db';
import { marketingCampaigns, marketingParticipations, members } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { requireRow } from '../../lib/db-assert';
import { registerEventConsumer } from '../../lib/domain-events';
import { exactTenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { grantCouponInTx } from '../member/coupons.service';
import { changePointsInTransaction } from '../member/member-points.service';
import { notifyWithin } from '../messaging/notification-outbox.service';
import { ensureMarketingCampaignExists, mapParticipation } from './marketing-campaigns.service';

async function fulfillRewardWithin(
  tx: DbTransaction,
  campaignId: number,
  participationId: number,
  tenantId: number | null,
  memberId?: number,
) {
  const [campaign] = await tx
    .select({ name: marketingCampaigns.name })
    .from(marketingCampaigns)
    .where(and(eq(marketingCampaigns.id, campaignId), exactTenantCondition(marketingCampaigns.tenantId, tenantId)))
    .for('share');
  const [record] = await tx
    .select()
    .from(marketingParticipations)
    .where(
      buildWhere(
        eq(marketingParticipations.id, participationId),
        eq(marketingParticipations.campaignId, campaignId),
        memberId === undefined ? undefined : eq(marketingParticipations.memberId, memberId),
      ),
    )
    .for('update');
  if (!campaign || !record) throw new HTTPException(404, { message: '参与记录不存在' });
  if (record.grantStatus !== 'pending' && record.grantStatus !== 'failed') return record;
  let grantNote: string;
  try {
    grantNote = await tx.transaction(async (rewardTx) => {
      const [recipient] = await rewardTx
        .select({ status: members.status, deletedAt: members.deletedAt })
        .from(members)
        .where(and(eq(members.id, record.memberId), exactTenantCondition(members.tenantId, tenantId)))
        .for('update');
      if (!recipient || recipient.status !== 'active' || recipient.deletedAt) {
        throw new HTTPException(409, { message: '会员当前无法接收奖励' });
      }
      const source = { bizType: 'marketing_lottery', bizId: String(record.id) };
      if (record.prizeType === 'points' && record.rewardPoints) {
        await changePointsInTransaction(
          {
            memberId: record.memberId,
            type: 'earn',
            amount: record.rewardPoints,
            ...source,
            allowClosing: true,
            remark: `营销活动「${campaign.name}」中奖发放`,
          },
          rewardTx,
        );
        return `已发放 ${record.rewardPoints} 积分`;
      }
      if (record.prizeType === 'coupon' && record.rewardCouponId) {
        await grantCouponInTx(rewardTx, record.rewardCouponId, record.memberId, { ...source, allowClosing: true });
        return '优惠券已发放至会员账户';
      }
      throw new HTTPException(409, { message: '活动奖励配置不完整' });
    });
  } catch (error) {
    if (!(error instanceof HTTPException) || error.status >= 500) throw error;
    const [failed] = await tx
      .update(marketingParticipations)
      .set({ grantStatus: 'failed', grantNote: error.message.slice(0, 256) })
      .where(eq(marketingParticipations.id, record.id))
      .returning();
    return failed;
  }
  await notifyWithin(tx, 'marketing.award.won', {
    recipients: [{ type: 'member', id: record.memberId }],
    vars: { campaignName: campaign.name, prizeName: record.prizeName ?? '活动奖励' },
    tenantId,
    dedupeKey: `marketing-award:${record.id}`,
    subjectRefs: [{ type: 'member.member', key: String(record.memberId), role: 'primary' }],
  });
  const [granted] = await tx
    .update(marketingParticipations)
    .set({ grantStatus: 'granted', grantNote })
    .where(eq(marketingParticipations.id, record.id))
    .returning();
  return granted;
}

let registered = false;
export function registerMarketingRewardConsumer(): void {
  if (registered) return;
  registerEventConsumer({
    key: 'marketing.reward.fulfill',
    matches: (event) => event.domain === 'marketing' && event.eventType === MARKETING_REWARD_REQUESTED,
    handle: async (tx, event) => {
      const { campaignId, participationId, memberId } = marketingRewardRequestedSchema.parse(event.payload);
      const record = await fulfillRewardWithin(tx, campaignId, participationId, event.tenantId, memberId);
      return record.grantStatus === 'failed'
        ? { outcome: 'skipped', reason: record.grantNote ?? '奖励发放失败' }
        : { outcome: 'completed', refs: { participationId } };
    },
  });
  registered = true;
}

export async function retryMarketingReward(campaignId: number, participationId: number) {
  const campaign = await ensureMarketingCampaignExists(campaignId);
  const result = await db.transaction((tx) => fulfillRewardWithin(tx, campaignId, participationId, campaign.tenantId));
  return mapParticipation(requireRow(result, '参与记录不存在'));
}
