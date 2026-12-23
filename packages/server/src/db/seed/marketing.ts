import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_MARKETING_CAMPAIGNS, SEED_MARKETING_PRIZES } from '@zenith/shared/seed';
import { marketingCampaigns, marketingPrizes } from '../schema';
import type { SeedContext } from './context';

export async function seedMarketing(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 营销活动 ────────────────────────────────────────────────────────────────
  await db
    .insert(marketingCampaigns)
    .overridingSystemValue()
    .values(
      SEED_MARKETING_CAMPAIGNS.map(
        ({ id, name, type, status, startAt, endAt, perMemberLimit, dailyPerMemberLimit, landingUrl, description }) => ({
          id,
          name,
          type,
          status,
          startAt: new Date(startAt),
          endAt: new Date(endAt),
          perMemberLimit,
          dailyPerMemberLimit,
          landingUrl,
          description,
        }),
      ),
    )
    .onConflictDoNothing({ target: marketingCampaigns.id });
  await db.execute(
    sql`SELECT setval('marketing_campaigns_id_seq', GREATEST((SELECT MAX(id) FROM marketing_campaigns), 1))`,
  );

  await db
    .insert(marketingPrizes)
    .overridingSystemValue()
    .values(
      SEED_MARKETING_PRIZES.map(
        ({ id, campaignId, name, prizeType, points, couponId, stock, totalStock, weight, sort }) => ({
          id,
          campaignId,
          name,
          prizeType,
          points,
          couponId,
          stock,
          totalStock,
          weight,
          sort,
        }),
      ),
    )
    .onConflictDoNothing({ target: marketingPrizes.id });
  await db.execute(sql`SELECT setval('marketing_prizes_id_seq', GREATEST((SELECT MAX(id) FROM marketing_prizes), 1))`);
  logger.info('  ✔ Marketing campaigns seeded (onConflictDoNothing)');
}
