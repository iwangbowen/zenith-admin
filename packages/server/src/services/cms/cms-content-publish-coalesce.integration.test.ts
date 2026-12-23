import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createPgClient } from '../../db/client';
import * as schema from '../../db/schema';
import { withDbExecutor } from '../../db';
import { runWithCurrentUser } from '../../lib/context';
import { getCmsContent } from './cms-contents-query.service';
import { createCmsContent, publishCmsContent } from './cms-contents-write.service';
import { registerCmsReleaseTaskHandler } from './cms-releases.service';

const mocks = vi.hoisted(() => ({ enqueueAsyncTask: vi.fn(async () => undefined) }));
vi.mock('../../lib/task-center', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/task-center')>()),
  enqueueAsyncTask: mocks.enqueueAsyncTask,
}));
const connection = process.env.TEST_DATABASE_URL;
const client = connection ? createPgClient(connection, { max: 1, onnotice: () => undefined }) : null;
afterAll(async () => {
  await client?.end();
});
describe.skipIf(!connection)('CMS content publish coalescing', () => {
  it('merges rapid immediate content publishes into one delayed build and starts a new release after claim', async () => {
    const target = new URL(connection!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || target.pathname !== '/zenith_review')
      throw new Error('Requires disposable local zenith_review database');
    registerCmsReleaseTaskHandler();
    const testDb = drizzle(client!, { schema, casing: 'snake_case' });
    const rollback = new Error('rollback coalesce fixture');
    try {
      await testDb.transaction(async (tx) =>
        withDbExecutor(tx, async () => {
          const code = randomUUID().slice(0, 8);
          const [actor] = await tx
            .insert(schema.users)
            .values({ username: `qa-coalesce-${code}`, password: 'unused', nickname: 'QA', userDataScope: 'all' })
            .returning();
          await runWithCurrentUser(
            { userId: actor.id, username: actor.username, roles: ['super_admin'], tenantId: null },
            async () => {
              const [site] = await tx
                .insert(schema.cmsSites)
                .values({ name: 'QA coalesce', code: `qa-coalesce-${code}` })
                .returning();
              const [channel] = await tx
                .insert(schema.cmsChannels)
                .values({ siteId: site.id, name: 'News', code: 'news', slug: 'news', path: 'news' })
                .returning();
              const create = async (title: string) => {
                const content = await createCmsContent({
                  siteId: site.id,
                  channelId: channel.id,
                  title,
                  body: `<p>${title}</p>`,
                });
                return getCmsContent(content.id);
              };
              const first = await create('First');
              const second = await create('Second');
              await publishCmsContent(first.id, { expectedVersion: first.version });
              await publishCmsContent(second.id, { expectedVersion: second.version });
              const releases = await tx.select().from(schema.cmsReleases).where(eq(schema.cmsReleases.siteId, site.id));
              expect(releases).toHaveLength(2);
              expect(releases.find((row) => row.status === 'cancelled')).toMatchObject({ deploymentId: null });
              const building = releases.find((row) => row.status === 'building')!;
              expect(building).toMatchObject({ source: 'content', autoActivate: true });
              expect(building.items.map((item) => item.contentId).sort((a, b) => a - b)).toEqual(
                [first.id, second.id].sort((a, b) => a - b),
              );
              const deployments = await tx
                .select()
                .from(schema.cmsDeployments)
                .where(eq(schema.cmsDeployments.siteId, site.id));
              expect(deployments).toHaveLength(1);
              expect(deployments[0].id).toBe(building.deploymentId);
              const tasks = await tx
                .select()
                .from(schema.asyncTasks)
                .where(
                  sql`${schema.asyncTasks.taskType}='cms-release-build' and ${schema.asyncTasks.payload}->>'siteId'=${String(site.id)}`,
                );
              expect(tasks).toHaveLength(2);
              const latestTask = tasks.find((task) => task.payload.releaseId === building.id)!;
              expect(latestTask.attempts).toBe(0);
              expect(latestTask.status).toBe('pending');
              expect(latestTask.nextRunAt).toBeInstanceOf(Date);
              expect(latestTask.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
              await tx
                .update(schema.asyncTasks)
                .set({ status: 'running', attempts: 1, nextRunAt: null })
                .where(eq(schema.asyncTasks.id, latestTask.id));
              const third = await create('Third');
              await publishCmsContent(third.id, { expectedVersion: third.version });
              expect(
                await tx
                  .select()
                  .from(schema.cmsReleases)
                  .where(sql`${schema.cmsReleases.siteId}=${site.id} and ${schema.cmsReleases.status}='building'`),
              ).toHaveLength(2);
              expect(
                await tx.select().from(schema.cmsDeployments).where(eq(schema.cmsDeployments.siteId, site.id)),
              ).toHaveLength(2);
            },
          );
          throw rollback;
        }),
      );
    } catch (error) {
      if (error !== rollback) throw error;
    }
  }, 60_000);
});
