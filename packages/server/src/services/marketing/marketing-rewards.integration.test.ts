import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import { createPgClient } from '../../db/client';
import { withDbExecutor } from '../../db';
import * as schema from '../../db/schema';
import { getEventConsumer, sealEventConsumerRegistry } from '../../lib/domain-events/registry';
import {
  drawMarketingLottery,
  getPublicMarketingCampaign,
  listPublicMarketingCampaigns,
  remainingLotteryEntries,
} from './marketing-campaigns.service';
import { registerMarketingRewardConsumer } from './marketing-rewards.service';

const url = process.env.TEST_MARKETING_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
    target.pathname !== '/zenith_marketing_review'
  ) {
    throw new Error('Marketing integration requires a disposable local zenith_marketing_review database');
  }
}
const client = url ? createPgClient(url, { max: 1, onnotice: () => undefined }) : null;
const fixtureDb = client ? drizzle(client, { schema, casing: 'snake_case' }) : null;
afterAll(async () => {
  await client?.end();
});

describe('lottery limits', () => {
  it('uses the tighter remaining daily or overall limit', () => {
    expect(remainingLotteryEntries(4, 1, 1, 1)).toBe(0);
    expect(remainingLotteryEntries(4, null, 2, 9)).toBe(2);
    expect(remainingLotteryEntries(4, 3, 3, 0)).toBe(1);
  });
});

describe.skipIf(!fixtureDb)('marketing rewards on PostgreSQL', () => {
  it('lists published activities, retains an admitted draw and delivers its reward once after recovery', async () => {
    registerMarketingRewardConsumer();
    sealEventConsumerRegistry();
    const rollback = new Error('rollback marketing fixtures');
    await expect(
      fixtureDb!.transaction((tx) =>
        withDbExecutor(tx, async () => {
          const [member] = await tx
            .insert(schema.members)
            .values({ nickname: 'Marketing QA' })
            .returning({ id: schema.members.id });
          const [campaign] = await tx
            .insert(schema.marketingCampaigns)
            .values({
              name: 'Marketing QA',
              status: 'published',
              perMemberLimit: 2,
              dailyPerMemberLimit: 1,
              startAt: new Date(Date.now() - 60_000),
              endAt: new Date(Date.now() + 60_000),
            })
            .returning();
          const [prize] = await tx
            .insert(schema.marketingPrizes)
            .values({
              campaignId: campaign.id,
              name: 'QA points',
              prizeType: 'points',
              points: 25,
              stock: 1,
              totalStock: 1,
            })
            .returning();
          expect(
            (await listPublicMarketingCampaigns({ page: 1, pageSize: 20 }, null)).list.map((row) => row.id),
          ).toContain(campaign.id);
          expect(await getPublicMarketingCampaign(campaign.id, null, member.id)).toMatchObject({
            active: true,
            eligible: true,
            remainingTimes: 1,
          });
          const draw = await drawMarketingLottery(campaign.id, member.id, null);
          expect(draw).toMatchObject({ prizeId: prize.id, remainingTimes: 0, awardStatus: 'pending' });
          await expect(drawMarketingLottery(campaign.id, member.id, null)).rejects.toMatchObject({ status: 400 });
          const [event] = await tx
            .select()
            .from(schema.eventOutbox)
            .where(eq(schema.eventOutbox.businessKey, String(draw.participationId)));
          const [delivery] = await tx
            .select()
            .from(schema.eventConsumerDeliveries)
            .where(eq(schema.eventConsumerDeliveries.eventId, event.id));
          const consumer = getEventConsumer('marketing.reward.fulfill');

          await tx.update(schema.members).set({ status: 'inactive' }).where(eq(schema.members.id, member.id));
          expect(await consumer.handle(tx, event, delivery)).toMatchObject({ outcome: 'skipped' });
          expect(
            await tx.$count(schema.memberPointTransactions, eq(schema.memberPointTransactions.memberId, member.id)),
          ).toBe(0);
          await tx.update(schema.members).set({ status: 'active' }).where(eq(schema.members.id, member.id));
          await tx.insert(schema.memberPointAccounts).values({ memberId: member.id }).onConflictDoNothing();
          await consumer.handle(tx, event, delivery);
          await consumer.handle(tx, event, delivery);
          const [account] = await tx
            .select()
            .from(schema.memberPointAccounts)
            .where(eq(schema.memberPointAccounts.memberId, member.id));
          const [participation] = await tx
            .select()
            .from(schema.marketingParticipations)
            .where(eq(schema.marketingParticipations.id, draw.participationId));
          expect(account.balance).toBe(25);
          expect(participation.grantStatus).toBe('granted');
          expect(
            await tx.$count(schema.memberPointTransactions, eq(schema.memberPointTransactions.memberId, member.id)),
          ).toBe(1);
          throw rollback;
        }),
      ),
    ).rejects.toBe(rollback);
  });
});
