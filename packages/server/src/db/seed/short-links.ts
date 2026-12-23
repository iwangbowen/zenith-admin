import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_SHORT_LINKS } from '@zenith/shared/seed';
import { shortLinks } from '../schema';
import type { SeedContext } from './context';

export async function seedShortLinks(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 短链服务 ────────────────────────────────────────────────────────────────
  await db
    .insert(shortLinks)
    .overridingSystemValue()
    .values(
      SEED_SHORT_LINKS.map(
        ({
          id,
          code,
          targetUrl,
          title,
          redirectType,
          status,
          maxVisits,
          password,
          utmSource,
          utmMedium,
          utmCampaign,
          utmTerm,
          utmContent,
          bizType,
          bizRef,
          remark,
        }) => ({
          id,
          code,
          targetUrl,
          title,
          redirectType,
          status,
          maxVisits,
          password,
          utmSource,
          utmMedium,
          utmCampaign,
          utmTerm,
          utmContent,
          bizType,
          bizRef,
          remark,
        }),
      ),
    )
    .onConflictDoNothing({ target: shortLinks.id });
  await db.execute(sql`SELECT setval('short_links_id_seq', GREATEST((SELECT MAX(id) FROM short_links), 1))`);
  logger.info('  ✔ Short links seeded (onConflictDoNothing)');
}
