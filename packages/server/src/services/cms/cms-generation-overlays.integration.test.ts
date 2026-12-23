import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { afterAll, describe, expect, it } from 'vitest';
import { createPgClient } from '../../db/client';
import * as schema from '../../db/schema';
import { withDbExecutor } from '../../db';
import { runWithCurrentUser } from '../../lib/context';
import { createCmsContent } from './cms-contents-write.service';
import {
  createCmsGenerationStorage,
  readCmsGenerationConfigurationRows,
  sealCmsGenerationStorage,
} from './cms-generation-storage.service';
import { cmsGenerationReadSearchPath } from './cms-generation-layers';
import { captureCmsConfiguration } from './cms-configuration-snapshot.service';
import { flattenCmsGenerationChildren } from './cms-generation-compaction';

const connection = process.env.TEST_DATABASE_URL;
const client = connection ? createPgClient(connection, { max: 1, onnotice: () => undefined }) : null;
afterAll(async () => {
  await client?.end();
});
describe.skipIf(!connection)('CMS layered generations', () => {
  it('reuses config tables for content layers and changed config tables for overlays, then flattens before ancestor purge', async () => {
    const target = new URL(connection!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || target.pathname !== '/zenith_review')
      throw new Error('Requires disposable local zenith_review database');
    const testDb = drizzle(client!, { schema, casing: 'snake_case' });
    const rollback = new Error('rollback layered fixture');
    try {
      await testDb.transaction(async (tx) =>
        withDbExecutor(tx, async () => {
          const code = randomUUID().slice(0, 8);
          const [actor] = await tx
            .insert(schema.users)
            .values({ username: `qa-layer-${code}`, password: 'unused', nickname: 'QA', userDataScope: 'all' })
            .returning();
          await runWithCurrentUser(
            { userId: actor.id, username: actor.username, roles: ['super_admin'], tenantId: null },
            async () => {
              const [site] = await tx
                .insert(schema.cmsSites)
                .values({ name: 'QA layers', code: `qa-layer-${code}` })
                .returning();
              const [channel] = await tx
                .insert(schema.cmsChannels)
                .values({ siteId: site.id, name: 'News', code: 'news', slug: 'news', path: 'news' })
                .returning();
              const article = await createCmsContent({
                siteId: site.id,
                channelId: channel.id,
                title: 'Layered article',
                body: '<p>body</p>',
              });
              const [baseRelease] = await tx
                .insert(schema.cmsReleases)
                .values({ siteId: site.id, name: 'Base', status: 'active' })
                .returning();
              const [base] = await tx
                .insert(schema.cmsDeployments)
                .values({ siteId: site.id, releaseId: baseRelease.id, status: 'active' })
                .returning();
              await tx
                .update(schema.cmsReleases)
                .set({ deploymentId: base.id })
                .where(eq(schema.cmsReleases.id, baseRelease.id));
              await createCmsGenerationStorage(tx, site.id, base.id);
              await sealCmsGenerationStorage(tx, base.id, []);
              const [contentRelease] = await tx
                .insert(schema.cmsReleases)
                .values({
                  siteId: site.id,
                  name: 'Content layer',
                  source: 'content',
                  status: 'active',
                  baseGenerationId: base.id,
                })
                .returning();
              const emptySnapshot = {
                tables: {},
                revisions: [],
                sitePublicRevision: 0,
                createdAt: new Date().toISOString(),
              };
              const [contentLayer] = await tx
                .insert(schema.cmsDeployments)
                .values({
                  siteId: site.id,
                  releaseId: contentRelease.id,
                  status: 'active',
                  contentOnly: true,
                  configGenerationId: base.id,
                  snapshot: emptySnapshot,
                })
                .returning();
              await tx
                .update(schema.cmsReleases)
                .set({ deploymentId: contentLayer.id })
                .where(eq(schema.cmsReleases.id, contentRelease.id));
              await createCmsGenerationStorage(
                tx,
                site.id,
                contentLayer.id,
                base.id,
                { tables: {}, replaceAll: [] },
                { contentOnly: true },
              );
              await sealCmsGenerationStorage(tx, contentLayer.id, []);
              const contentRelations = await tx.execute<{ count: number }>(
                sql`select count(*)::int as count from information_schema.tables where table_schema=${`cms_generation_${contentLayer.id}`}`,
              );
              expect(contentRelations[0].count).toBeLessThan(15);
              const [title] = await tx.execute<{ title: string }>(
                sql`select title from ${sql.identifier(`cms_generation_${contentLayer.id}`)}.cms_contents where id=${article.id}`,
              );
              expect(title.title).toBe('Layered article');
              await tx
                .update(schema.cmsSites)
                .set({ title: 'Updated site title' })
                .where(eq(schema.cmsSites.id, site.id));
              const configuration = await captureCmsConfiguration(tx, site.id, { includeSiteConfiguration: true });
              const [overlayRelease] = await tx
                .insert(schema.cmsReleases)
                .values({
                  siteId: site.id,
                  name: 'Config overlay',
                  status: 'active',
                  baseGenerationId: contentLayer.id,
                })
                .returning();
              const [overlay] = await tx
                .insert(schema.cmsDeployments)
                .values({
                  siteId: site.id,
                  releaseId: overlayRelease.id,
                  status: 'active',
                  configGenerationId: base.id,
                  snapshot: emptySnapshot,
                })
                .returning();
              await tx
                .update(schema.cmsReleases)
                .set({ deploymentId: overlay.id })
                .where(eq(schema.cmsReleases.id, overlayRelease.id));
              await createCmsGenerationStorage(tx, site.id, overlay.id, contentLayer.id, configuration.snapshot, {
                overlayConfig: true,
              });
              await sealCmsGenerationStorage(tx, overlay.id, []);
              const overlayRelations = await tx.execute<{ count: number }>(
                sql`select count(*)::int as count from information_schema.tables where table_schema=${`cms_generation_${overlay.id}`}`,
              );
              expect(overlayRelations[0].count).toBeLessThan(contentRelations[0].count + 10);
              const siteRows = await readCmsGenerationConfigurationRows(tx, overlay.id, 'cms_sites', ['id', 'title']);
              expect(siteRows).toContainEqual({ id: site.id, title: 'Updated site title' });
              await tx.execute(
                sql`select set_config('search_path', ${await cmsGenerationReadSearchPath(tx, overlay.id)}, true)`,
              );
              const [visible] = await tx.execute<{ title: string; channel: string }>(
                sql`select c.title, ch.name as channel from cms_contents c join cms_channels ch on ch.id=c.channel_id where c.id=${article.id}`,
              );
              expect(visible).toEqual({ title: 'Layered article', channel: 'News' });
              expect(await flattenCmsGenerationChildren(tx, base.id)).toBe(2);
              const [flattened] = await tx
                .select({
                  contentOnly: schema.cmsDeployments.contentOnly,
                  configGenerationId: schema.cmsDeployments.configGenerationId,
                  snapshot: schema.cmsDeployments.snapshot,
                })
                .from(schema.cmsDeployments)
                .where(eq(schema.cmsDeployments.id, overlay.id));
              expect(flattened.configGenerationId).toBeNull();
              expect(flattened.snapshot?.configGenerationId).toBeNull();
              await tx.execute(sql`drop schema ${sql.identifier(`cms_generation_${base.id}`)} cascade`);
              await tx.execute(
                sql`select set_config('search_path', ${await cmsGenerationReadSearchPath(tx, overlay.id)}, true)`,
              );
              const [stillVisible] = await tx.execute<{ title: string; channel: string }>(
                sql`select c.title, ch.name as channel from cms_contents c join cms_channels ch on ch.id=c.channel_id where c.id=${article.id}`,
              );
              expect(stillVisible).toEqual({ title: 'Layered article', channel: 'News' });
            },
          );
          throw rollback;
        }),
      );
    } catch (error) {
      if (error !== rollback) throw error;
    }
  }, 90_000);
});
