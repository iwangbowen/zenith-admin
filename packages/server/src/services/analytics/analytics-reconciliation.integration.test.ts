import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { startOfDayAgo, formatDate } from '../../lib/datetime';
import { createPgClient } from '../../db/client';
import { withDbExecutor } from '../../db';
import type { DbTransaction } from '../../db/types';
import * as schema from '../../db/schema';
import { config } from '../../config';
import { runWithCurrentUser } from '../../lib/context';
import type { JwtPayload } from '../../middleware/auth';
import {
  batchInsertEvents,
  cleanAnalyticsEvents,
  getOverview,
  getSessionTimeline,
  getTrends,
  getUserStats,
} from './analytics.service';
import { getFunnel, getRetention } from './analytics-conversion.service';
import { drillUsers } from './analytics-drill.service';
import { getAcquisitionReport } from './analytics-acquisition.service';
import { getRollupSummary, rebuildRollup } from './analytics-rollup.service';
import { listSites } from './analytics-sites.service';
import { getErrorOverview } from './frontend-errors.service';
import { getReplaySegmentData, getReplaySessionDetail, ingestReplaySegment } from './session-replays.service';
import { resetSettingsCache } from '../../lib/settings';
import { countCampaignRecipients, freezeCampaignRecipients } from './analytics-campaign-recipients';
import {
  createExperiment,
  getExperimentReport,
  pauseExperiment,
  startExperiment,
  updateExperiment,
} from './analytics-experiments.service';
import { initNotificationAdapters } from '../../lib/notification/adapters';
import { runCampaignDeliveries, settleCampaignDeliveries } from './analytics-campaign-delivery';
import { materializeSegment } from './analytics-segments.service';
import { notifyWithin, processNotificationOutbox } from '../messaging/notification-outbox.service';

const url = process.env.TEST_ANALYTICS_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
    target.pathname !== '/zenith_analytics_review'
  ) {
    throw new Error('Analytics reconciliation requires a disposable local zenith_analytics_review database');
  }
  if (!config.multiTenantMode) throw new Error('Set MULTI_TENANT_MODE=true for analytics reconciliation');
}
const client = url ? createPgClient(url, { max: 1, onnotice: () => undefined }) : null;
const fixtureDb = client ? drizzle(client, { schema, casing: 'snake_case' }) : null;
afterAll(async () => {
  await client?.end();
});

async function rollbackFixture(work: (tx: DbTransaction) => Promise<void>) {
  const rollback = new Error('rollback analytics fixtures');
  await fixtureDb!
    .transaction((tx) =>
      withDbExecutor(tx, async () => {
        await work(tx);
        throw rollback;
      }),
    )
    .catch((error: unknown) => {
      if (error !== rollback) throw error;
    });
  resetSettingsCache();
}

async function testTenant(tx: DbTransaction, name: string) {
  const code = `qa-${randomUUID().slice(0, 8)}`;
  const [tenant] = await tx.insert(schema.tenants).values({ name, code }).returning();
  const [user] = await tx
    .insert(schema.users)
    .values({ username: code, nickname: name, password: 'unused', tenantId: tenant.id })
    .returning();
  const [site] = await tx
    .insert(schema.analyticsSites)
    .values({ siteKey: `zk_${randomUUID().replaceAll('-', '')}`, tenantId: tenant.id, name, appId: 'qa_shared' })
    .returning();
  const principal: JwtPayload = { userId: user.id, username: user.username, tenantId: tenant.id, roles: ['user'] };
  return { tenant, user, site, principal };
}

describe.skipIf(!url)('Analytics on PostgreSQL', () => {
  it('isolates tenant sessions, site usage and rollups and reconciles the funnel, attribution and events', async () => {
    await rollbackFixture(async (tx) => {
      const a = await testTenant(tx, 'Analytics QA A');
      const b = await testTenant(tx, 'Analytics QA B');
      const now = Date.now() - 5_000;
      const sharedSid = randomUUID();
      const person = randomUUID();
      const base = { sessionId: sharedSid, anonymousId: person, pagePath: '/qa/a', ts: now - 4_000 };
      const visit = { ...base, eventId: randomUUID(), eventType: 'page_view' as const, utmSource: 'paid-qa' };
      const step = {
        ...base,
        eventId: randomUUID(),
        eventType: 'custom' as const,
        eventName: `qa.step.${randomUUID()}`,
        ts: now - 3_000,
      };
      const aContext = { ip: '192.0.2.20', ua: 'test', siteKey: a.site.siteKey };
      const bContext = { ip: '192.0.2.21', ua: 'test', siteKey: b.site.siteKey };
      const receipt = await batchInsertEvents([step, visit, visit], aContext);
      expect(receipt.results.map((row) => row.status)).toEqual(['accepted', 'accepted', 'duplicate']);
      await batchInsertEvents([{ ...visit, eventId: randomUUID(), pagePath: '/qa/b' }], bContext);
      const [session] = await tx
        .select()
        .from(schema.analyticsSessions)
        .where(
          and(eq(schema.analyticsSessions.tenantId, a.tenant.id), eq(schema.analyticsSessions.sessionId, sharedSid)),
        );
      const [otherSession] = await tx
        .select()
        .from(schema.analyticsSessions)
        .where(
          and(eq(schema.analyticsSessions.tenantId, b.tenant.id), eq(schema.analyticsSessions.sessionId, sharedSid)),
        );
      expect(session).toMatchObject({ eventCount: 2, entryPage: '/qa/a', durationMs: 1_000 });
      expect(otherSession).toMatchObject({ eventCount: 1, entryPage: '/qa/b' });
      const steps = [
        { label: '开始', eventName: step.eventName },
        { label: '第二次', eventName: step.eventName },
      ];
      await runWithCurrentUser(a.principal, async () => {
        expect((await getFunnel({ steps, days: 2 })).series[0].steps.map((item) => item.users)).toEqual([1, 0]);
        expect(
          (
            await drillUsers({
              page: 1,
              pageSize: 20,
              context: {
                type: 'funnel',
                steps,
                days: 2,
                conversionWindowHours: 72,
                comparison: { type: 'none' },
                stepIndex: 1,
                outcome: 'dropped',
              },
            })
          ).matchedUsers,
        ).toBe(1);
        expect((await getSessionTimeline(session.id)).items).toHaveLength(2);
        await expect(getSessionTimeline(otherSession.id)).rejects.toMatchObject({ status: 404 });
      });
      await batchInsertEvents(
        [
          { ...step, eventId: randomUUID() },
          {
            ...visit,
            eventId: randomUUID(),
            sessionId: randomUUID(),
            ts: now,
            utmSource: 'post-conversion',
          },
        ],
        aContext,
      );
      await runWithCurrentUser(a.principal, async () => {
        expect((await getFunnel({ steps, days: 2 })).series[0].steps.map((item) => item.users)).toEqual([1, 1]);
        const report = await getAcquisitionReport({ days: 2, dimension: 'utmSource', conversionEvent: step.eventName });
        expect(report.rows).toEqual([
          expect.objectContaining({ key: 'paid-qa', conversions: 1, users: 1, sessions: 2 }),
        ]);
        expect((await listSites({ page: 1, pageSize: 10 })).list).toEqual([
          expect.objectContaining({ id: a.site.id, todayUsage: 4 }),
        ]);
        const overview = await getOverview({ days: 2 });
        const trends = await getTrends({ days: 2 });
        expect(trends.series.find((x) => x.key === 'sessions')?.data.reduce((sum, value) => sum + value, 0)).toBe(
          overview.sessions,
        );
        expect((await getUserStats({ days: 2, page: 1, pageSize: 20 })).list[0].distinctId).toBe(person);
      });

      const yesterday = new Date(startOfDayAgo(0).getTime() - 60_000);
      await tx.insert(schema.userEvents).values([
        {
          eventId: randomUUID(),
          eventType: 'page_view',
          pagePath: '/a',
          tenantId: a.tenant.id,
          distinctId: person,
          createdAt: yesterday,
        },
        {
          eventId: randomUUID(),
          eventType: 'page_view',
          pagePath: '/b',
          tenantId: b.tenant.id,
          distinctId: person,
          createdAt: yesterday,
        },
        {
          eventId: randomUUID(),
          eventType: 'page_view',
          pagePath: '/b',
          tenantId: b.tenant.id,
          distinctId: randomUUID(),
          createdAt: yesterday,
        },
      ]);
      await rebuildRollup(1, a.tenant.id);
      await rebuildRollup(1, b.tenant.id);
      expect((await runWithCurrentUser(a.principal, () => getRollupSummary(1))).items[0]).toMatchObject({
        pv: 1,
        uv: 1,
      });
      expect((await runWithCurrentUser(b.principal, () => getRollupSummary(1))).items[0]).toMatchObject({
        pv: 2,
        uv: 2,
      });
      await tx
        .delete(schema.userEvents)
        .where(and(eq(schema.userEvents.tenantId, a.tenant.id), eq(schema.userEvents.pagePath, '/a')));
      await rebuildRollup(1, a.tenant.id);
      expect((await runWithCurrentUser(a.principal, () => getRollupSummary(1))).items).toEqual([]);
      const retention = await runWithCurrentUser(a.principal, () => getRetention({ days: 3, mode: 'first_seen' }));
      expect(retention.series[0].cohorts.at(-1)).toMatchObject({ cohortDate: formatDate(new Date()), cohortSize: 1 });
      await tx
        .update(schema.analyticsUserProfiles)
        .set({ firstSeenAt: startOfDayAgo(10) })
        .where(
          and(
            eq(schema.analyticsUserProfiles.tenantId, a.tenant.id),
            eq(schema.analyticsUserProfiles.distinctId, person),
          ),
        );
      const retentionAfterExpiry = await runWithCurrentUser(a.principal, () =>
        getRetention({ days: 3, mode: 'first_seen' }),
      );
      expect(retentionAfterExpiry.series[0].totalUsers).toBe(0);
    });
  }, 30000);

  it('keeps error counts in-window and replay segments scoped, complete and masked', async () => {
    await rollbackFixture(async (tx) => {
      const a = await testTenant(tx, 'Analytics Replay QA');
      const b = await testTenant(tx, 'Analytics Replay Other QA');
      for (const tenantId of [a.tenant.id, b.tenant.id]) {
        const [setting] = await tx.insert(schema.systemSettings).values({ module: 'analytics', tenantId }).returning();
        const [rev] = await tx
          .insert(schema.systemSettingsRevisions)
          .values({
            settingsId: setting.id,
            version: 1,
            action: 'save',
            overrides: { trackReplay: true, replayMaskAllText: true },
            inherited: {},
            effective: {},
            definition: {},
            definitionHash: 'test',
          })
          .returning();
        await tx
          .update(schema.systemSettings)
          .set({ currentRevisionId: rev.id })
          .where(eq(schema.systemSettings.id, setting.id));
      }
      const fingerprint = randomUUID();
      const [group] = await tx
        .insert(schema.errorGroups)
        .values({
          tenantId: a.tenant.id,
          fingerprint,
          errorType: 'js_error',
          message: 'QA error',
          count: 30,
        })
        .returning();
      const err = {
        tenantId: a.tenant.id,
        fingerprint,
        groupId: group.id,
        errorType: 'js_error' as const,
        message: 'QA error',
      };
      await tx.insert(schema.errorEvents).values([err, { ...err, createdAt: startOfDayAgo(4) }]);
      const overview = await runWithCurrentUser(a.principal, () => getErrorOverview(2));
      expect(overview.totalOccurrences).toBe(1);
      expect(overview.topIssues[0].count).toBe(1);
      expect(overview.trend.reduce((sum, row) => sum + row.occurrences, 0)).toBe(1);

      const at = Date.now() - 3_000;
      const replayId = randomUUID();
      const base = {
        replayId,
        sessionId: randomUUID(),
        mode: 'stream' as const,
        triggers: [],
        startedAt: at,
        fromTs: at,
        toTs: at,
        eventCount: 1,
        hasFullSnapshot: false,
        pageCount: 0,
        clickCount: 0,
        pagePaths: [],
        clickLabels: [],
        clickPoints: [],
        final: false,
      };
      const data = Buffer.from(JSON.stringify([{ type: 3, timestamp: at, data: { source: 5, text: 'private' } }]));
      await runWithCurrentUser(a.principal, () =>
        ingestReplaySegment({ ...base, seq: 1, final: true }, data, { ua: 'test' }),
      );
      await runWithCurrentUser(a.principal, async () => {
        expect(await getReplaySessionDetail(replayId)).toMatchObject({ missingSegments: [0], status: 'recording' });
      });
      await expect(
        runWithCurrentUser(b.principal, () => ingestReplaySegment({ ...base, seq: 0 }, data, { ua: 'test' })),
      ).rejects.toMatchObject({ status: 409 });
      await runWithCurrentUser(a.principal, () => ingestReplaySegment({ ...base, seq: 0 }, data, { ua: 'test' }));
      await runWithCurrentUser(a.principal, async () => {
        expect(await getReplaySessionDetail(replayId)).toMatchObject({ missingSegments: [], status: 'completed' });
        const payload = JSON.parse(gunzipSync(await getReplaySegmentData(replayId, 0)).toString());
        expect(payload[0].data.text).toBe('*******');
      });
      await expect(runWithCurrentUser(b.principal, () => getReplaySegmentData(replayId, 0))).rejects.toMatchObject({
        status: 404,
      });

      const [segment] = await tx
        .insert(schema.analyticsUserSegments)
        .values({
          tenantId: a.tenant.id,
          name: 'QA campaign recipients',
          rules: { operator: 'AND', conditions: [] },
        })
        .returning();
      await tx.insert(schema.analyticsSegmentMembers).values([
        { segmentId: segment.id, tenantId: a.tenant.id, distinctId: 'a', identityType: 'admin', userId: a.user.id },
        { segmentId: segment.id, tenantId: a.tenant.id, distinctId: 'b', identityType: 'anonymous' },
      ]);
      const [campaign] = await tx
        .insert(schema.analyticsSegmentCampaigns)
        .values({
          tenantId: a.tenant.id,
          segmentId: segment.id,
          name: 'QA campaign',
          channel: 'in_app',
        })
        .returning();
      expect(await countCampaignRecipients(tx, campaign)).toEqual({ total: 2, eligible: 1, skipped: 1 });
      await freezeCampaignRecipients(tx, campaign);
      await tx.delete(schema.analyticsSegmentMembers).where(eq(schema.analyticsSegmentMembers.segmentId, segment.id));
      expect(
        await tx
          .select({ status: schema.analyticsCampaignDeliveries.status })
          .from(schema.analyticsCampaignDeliveries)
          .where(eq(schema.analyticsCampaignDeliveries.campaignId, campaign.id)),
      ).toEqual(expect.arrayContaining([{ status: 'pending' }, { status: 'skipped' }]));
    });
  }, 30000);

  it('counts each experiment identity once and preserves trusted CMS facts during analytics cleaning', async () => {
    await rollbackFixture(async (tx) => {
      const a = await testTenant(tx, 'Analytics Experiment QA');
      const subject = randomUUID();
      const expKey = `qa_${randomUUID().slice(0, 8)}`;
      const metricEventName = `${expKey}.converted`;
      const actor = a.principal;
      const experiment = await runWithCurrentUser(actor, async () => {
        const draft = await createExperiment({
          expKey,
          name: 'QA experiment',
          status: 'draft',
          trafficAllocation: 1,
          metricEventName,
          variants: [
            { key: 'control', name: 'Control', weight: 50 },
            { key: 'treatment', name: 'Treatment', weight: 50 },
          ],
        });
        await startExperiment(draft.id);
        await pauseExperiment(draft.id);
        await expect(updateExperiment(draft.id, { trafficAllocation: 100 })).rejects.toMatchObject({ status: 400 });
        return draft;
      });
      const at = new Date();
      const common = {
        tenantId: a.tenant.id,
        distinctId: subject,
        eventType: 'custom' as const,
        pagePath: '/qa',
        createdAt: at,
      };
      await tx.insert(schema.userEvents).values([
        {
          ...common,
          eventId: randomUUID(),
          eventName: '$experiment_exposure',
          properties: { experimentId: experiment.id, expKey, variantKey: 'control' },
        },
        {
          ...common,
          eventId: randomUUID(),
          eventName: '$experiment_exposure',
          properties: { experimentId: experiment.id, expKey, variantKey: 'treatment' },
        },
        { ...common, eventId: randomUUID(), eventName: metricEventName },
        {
          ...common,
          eventId: randomUUID(),
          eventName: 'cms.read',
          properties: { trustedCms: true, cmsSchemaVersion: 2 },
        },
      ]);
      const report = await runWithCurrentUser(actor, () => getExperimentReport(experiment.id, {}));
      expect(report.totalExposures).toBe(1);
      expect(report.variants.map((item) => [item.exposures, item.conversions])).toEqual([
        [1, 1],
        [0, 0],
      ]);
      const paused = await runWithCurrentUser(actor, () =>
        batchInsertEvents(
          [
            {
              eventId: randomUUID(),
              eventType: 'custom',
              eventName: '$experiment_exposure',
              sessionId: randomUUID(),
              pagePath: '/qa',
              properties: { expKey, experimentId: experiment.id, variantKey: 'control' },
            },
          ],
          { ua: 'test', ip: '192.0.2.44' },
        ),
      );
      expect(paused.results[0]).toMatchObject({ status: 'rejected', reason: 'invalid_experiment_exposure' });
      expect(await runWithCurrentUser(actor, () => cleanAnalyticsEvents(0))).toBe(3);
      expect(
        await tx
          .select({ eventName: schema.userEvents.eventName })
          .from(schema.userEvents)
          .where(eq(schema.userEvents.tenantId, a.tenant.id)),
      ).toEqual([{ eventName: 'cms.read' }]);
    });
  }, 30000);

  it('executes a real in-app notification only for failed recipients and settles the frozen campaign', async () => {
    initNotificationAdapters();
    await rollbackFixture(async (tx) => {
      const { tenant, user } = await testTenant(tx, 'Analytics Campaign QA');
      const [operator] = await tx
        .insert(schema.users)
        .values({
          username: `qa-admin-${randomUUID().slice(0, 8)}`,
          nickname: 'Analytics QA operator',
          password: 'unused',
        })
        .returning();
      const [segment] = await tx
        .insert(schema.analyticsUserSegments)
        .values({
          tenantId: tenant.id,
          name: 'QA delivery segment',
          estimatedSize: 3,
          rules: { operator: 'AND', conditions: [] },
        })
        .returning();
      const [template] = await tx
        .insert(schema.inAppTemplates)
        .values({
          tenantId: tenant.id,
          name: 'Analytics QA template',
          code: randomUUID(),
          title: 'QA {{name}}',
          content: 'QA internal delivery',
          type: 'info',
        })
        .returning();
      const [campaign] = await tx
        .insert(schema.analyticsSegmentCampaigns)
        .values({
          tenantId: tenant.id,
          segmentId: segment.id,
          name: 'QA delivery activity',
          channel: 'in_app',
          templateId: template.id,
          totalCount: 3,
          ruleVersion: 1,
          snapshotVersion: 1,
        })
        .returning();
      const [task] = await tx
        .insert(schema.asyncTasks)
        .values({
          tenantId: tenant.id,
          taskType: 'analytics-campaign-execute',
          title: 'QA retry',
          status: 'success',
          payload: { campaignId: campaign.id },
          retryDelayMs: 5_000,
        })
        .returning();
      await tx
        .update(schema.analyticsSegmentCampaigns)
        .set({ activeTaskId: task.id, status: 'running' })
        .where(eq(schema.analyticsSegmentCampaigns.id, campaign.id));
      await tx.insert(schema.analyticsCampaignDeliveries).values([
        {
          campaignId: campaign.id,
          distinctId: 'already-sent',
          identityType: 'admin',
          userId: user.id,
          status: 'sent',
          attempts: 1,
        },
        {
          campaignId: campaign.id,
          distinctId: 'retry',
          identityType: 'admin',
          userId: user.id,
          status: 'failed',
          attempts: 1,
        },
        { campaignId: campaign.id, distinctId: 'ineligible', identityType: 'anonymous', status: 'skipped' },
      ]);
      await runWithCurrentUser(
        {
          userId: operator.id,
          username: operator.username,
          tenantId: null,
          viewingTenantId: tenant.id,
          roles: ['super_admin'],
        },
        () =>
          runCampaignDeliveries({
            taskId: task.id,
            dispatchToken: task.dispatchToken,
            tenantId: tenant.id,
            payload: task.payload,
            attempt: 1,
            checkpoint: null,
            progress: async () => ({ cancelRequested: false }),
            isCancelRequested: async () => false,
            reportItems: async () => {},
            transaction: (work) => tx.transaction(work),
            signal: new AbortController().signal,
          }),
      );
      await settleCampaignDeliveries(tx, task);
      const [settled] = await tx
        .select()
        .from(schema.analyticsSegmentCampaigns)
        .where(eq(schema.analyticsSegmentCampaigns.id, campaign.id));
      expect(settled).toMatchObject({ status: 'completed', sentCount: 2, failedCount: 0, activeTaskId: null });
      const sent = await tx
        .select({ title: schema.inAppMessages.title })
        .from(schema.inAppMessages)
        .where(eq(schema.inAppMessages.userId, user.id));
      expect(sent).toEqual([{ title: 'QA Analytics Campaign QA' }]);
    });
  }, 30000);

  it('delivers to an untracked member while skipping soft-deleted, disabled and opted-out recipients', async () => {
    initNotificationAdapters();
    await rollbackFixture(async (tx) => {
      const { tenant, principal } = await testTenant(tx, 'Member campaign QA');
      const other = await testTenant(tx, 'Other member campaign tenant');
      const [operator] = await tx
        .insert(schema.users)
        .values({
          username: `qa-member-operator-${randomUUID().slice(0, 8)}`,
          nickname: 'Member campaign operator',
          password: 'unused',
        })
        .returning();
      const [eligible, optsOut, deleted, disabled, outside] = await tx.execute<{ id: number }>(sql`
        INSERT INTO ${schema.members} (nickname, tenant_id, status) VALUES
          ('Active QA', ${tenant.id}, 'active'),
          ('Opted out QA', ${tenant.id}, 'active'),
          ('Deleted after confirmation QA', ${tenant.id}, 'active'),
          ('Inactive QA', ${tenant.id}, 'inactive'),
          ('Different tenant QA', ${other.tenant.id}, 'active')
        RETURNING id
      `);
      await tx
        .insert(schema.memberPointAccounts)
        .values([eligible, optsOut, deleted, disabled, outside].map(({ id }) => ({ memberId: id, balance: 100 })));
      const [segment] = await tx
        .insert(schema.analyticsUserSegments)
        .values({
          tenantId: tenant.id,
          name: 'QA untracked members',
          rules: {
            operator: 'AND',
            conditions: [{ type: 'member', field: 'pointsBalance', op: 'gte', value: 100 }],
          },
        })
        .returning();
      await runWithCurrentUser(principal, async () => {
        expect(await materializeSegment(segment.id, tx)).toEqual({ estimatedSize: 3 });
        const members = await tx
          .select({
            memberId: schema.analyticsSegmentMembers.memberId,
            identityType: schema.analyticsSegmentMembers.identityType,
          })
          .from(schema.analyticsSegmentMembers)
          .where(eq(schema.analyticsSegmentMembers.segmentId, segment.id));
        expect(members).toHaveLength(3);
        expect(members).toEqual(
          expect.arrayContaining(
            [eligible, optsOut, deleted].map(({ id }) => ({ memberId: id, identityType: 'member' })),
          ),
        );
      });
      const [template] = await tx
        .insert(schema.inAppTemplates)
        .values({
          tenantId: tenant.id,
          name: 'QA member notice',
          code: randomUUID(),
          title: 'Member {{name}} · {{time}}',
          content: 'QA member inbox · {{duration}}',
          type: 'info',
        })
        .returning();
      const [campaign] = await tx
        .insert(schema.analyticsSegmentCampaigns)
        .values({
          tenantId: tenant.id,
          segmentId: segment.id,
          name: 'QA member operation',
          channel: 'in_app',
          templateId: template.id,
          totalCount: 3,
          ruleVersion: 1,
          snapshotVersion: 1,
        })
        .returning();
      expect(await countCampaignRecipients(tx, campaign)).toEqual({ total: 3, eligible: 3, skipped: 0 });
      await freezeCampaignRecipients(tx, campaign);
      await tx.update(schema.members).set({ deletedAt: new Date() }).where(eq(schema.members.id, deleted.id));
      await tx.insert(schema.notificationPreferences).values({
        recipientType: 'member',
        recipientId: optsOut.id,
        eventKey: 'analytics.segment.campaign',
        channel: 'inapp',
        enabled: false,
      });
      const [task] = await tx
        .insert(schema.asyncTasks)
        .values({
          tenantId: tenant.id,
          taskType: 'analytics-campaign-execute',
          title: 'QA member delivery',
          status: 'success',
          payload: { campaignId: campaign.id, templateVariables: { time: '22:00', duration: '30 minutes {{name}}' } },
          retryDelayMs: 5_000,
        })
        .returning();
      await tx
        .update(schema.analyticsSegmentCampaigns)
        .set({ activeTaskId: task.id, status: 'running' })
        .where(eq(schema.analyticsSegmentCampaigns.id, campaign.id));
      // The task center invokes settlement on claim before running the handler.
      await settleCampaignDeliveries(tx, { ...task, status: 'running' });
      await runWithCurrentUser(
        {
          userId: operator.id,
          username: operator.username,
          tenantId: null,
          viewingTenantId: tenant.id,
          roles: ['super_admin'],
        },
        () =>
          runCampaignDeliveries({
            taskId: task.id,
            dispatchToken: task.dispatchToken,
            tenantId: tenant.id,
            payload: task.payload,
            attempt: 1,
            checkpoint: null,
            progress: async () => ({ cancelRequested: false }),
            isCancelRequested: async () => false,
            reportItems: async () => {},
            transaction: (work) => tx.transaction(work),
            signal: new AbortController().signal,
          }),
      );
      await settleCampaignDeliveries(tx, task);
      const delivered = await tx
        .select({
          title: schema.memberNotifications.title,
          content: schema.memberNotifications.content,
          memberId: schema.memberNotifications.memberId,
        })
        .from(schema.memberNotifications)
        .where(
          inArray(schema.memberNotifications.memberId, [eligible.id, optsOut.id, deleted.id, disabled.id, outside.id]),
        );
      expect(delivered).toEqual([
        { title: 'Member Active QA · 22:00', content: 'QA member inbox · 30 minutes {{name}}', memberId: eligible.id },
      ]);
      const outcomes = await tx
        .select({
          status: schema.analyticsCampaignDeliveries.status,
          reason: schema.analyticsCampaignDeliveries.reason,
        })
        .from(schema.analyticsCampaignDeliveries)
        .where(eq(schema.analyticsCampaignDeliveries.campaignId, campaign.id));
      expect(outcomes).toEqual(
        expect.arrayContaining([
          { status: 'sent', reason: null },
          { status: 'skipped', reason: 'user_preference_off' },
          { status: 'skipped', reason: '收件人已不满足渠道条件' },
        ]),
      );

      for (const number of [2, 3, 4]) {
        const id = await notifyWithin(tx, 'analytics.segment.campaign', {
          recipients: [{ type: 'member', id: eligible.id }],
          tenantId: tenant.id,
          vars: { title: `Campaign ${number}`, content: 'QA member inbox', name: 'Active QA' },
          dedupeKey: `qa-campaign-cap:${campaign.id}:${number}`,
        });
        expect(id).not.toBeNull();
        await processNotificationOutbox(id!);
      }
      expect(await tx.$count(schema.memberNotifications, eq(schema.memberNotifications.memberId, eligible.id))).toBe(3);
      const capped = await tx
        .select({ decision: schema.notificationDispatches.decision, reason: schema.notificationDispatches.reasonCode })
        .from(schema.notificationDispatches)
        .where(
          and(
            eq(schema.notificationDispatches.recipientType, 'member'),
            eq(schema.notificationDispatches.recipientId, eligible.id),
            eq(schema.notificationDispatches.reasonCode, 'rate_limited'),
          ),
        );
      expect(capped).toEqual([{ decision: 'suppressed', reason: 'rate_limited' }]);
    });
  }, 30000);

  it('materializes recent registration and usable expiring assets from current member business facts', async () => {
    await rollbackFixture(async (tx) => {
      const { tenant, principal } = await testTenant(tx, 'Member window QA');
      const other = await testTenant(tx, 'Other member window tenant');
      const now = Date.now();
      const date = (days: number) => new Date(now + days * 86_400_000);
      const soon = date(2);
      const past = date(-1);
      const [hit, misses, deleted, foreign] = await tx
        .insert(schema.members)
        .values([
          { nickname: 'Matches all four conditions', tenantId: tenant.id, createdAt: past, vipExpireAt: soon },
          { nickname: 'Outside both windows', tenantId: tenant.id, createdAt: date(-10), vipExpireAt: date(10) },
          { nickname: 'Deleted', tenantId: tenant.id, createdAt: past, vipExpireAt: soon, deletedAt: past },
          { nickname: 'Other tenant', tenantId: other.tenant.id, createdAt: past, vipExpireAt: soon },
        ])
        .returning({ id: schema.members.id });
      const txs = await tx
        .insert(schema.memberPointTransactions)
        .values(
          [hit.id, hit.id, misses.id, misses.id, misses.id, deleted.id, foreign.id].map((memberId) => ({
            memberId,
            type: 'earn' as const,
            amount: 10,
            balanceAfter: 10,
          })),
        )
        .returning();
      await tx.insert(schema.memberPointBatches).values(
        txs.map((row, i) => ({
          grantTransactionId: row.id,
          memberId: row.memberId,
          remaining: i === 2 ? 0 : 10,
          expiresAt: i === 3 ? past : i === 4 ? null : soon,
        })),
      );
      const terms = {
        name: 'QA expiring coupon',
        type: 'amount' as const,
        faceValue: 100,
        threshold: 0,
        maxDiscount: null,
      };
      const [coupon] = await tx
        .insert(schema.coupons)
        .values({ ...terms, tenantId: tenant.id })
        .returning();
      const coupons: Pick<
        typeof schema.memberCoupons.$inferInsert,
        'memberId' | 'expireAt' | 'status' | 'validFrom' | 'reservedOrderNo'
      >[] = [
        { memberId: hit.id, expireAt: soon, status: 'unused' },
        { memberId: hit.id, expireAt: soon, status: 'unused' },
        { memberId: misses.id, expireAt: soon, status: 'used' },
        { memberId: misses.id, expireAt: soon, status: 'reserved', reservedOrderNo: randomUUID() },
        { memberId: misses.id, expireAt: soon, status: 'revoked' },
        { memberId: misses.id, expireAt: past, status: 'unused' },
        { memberId: misses.id, expireAt: null, status: 'unused' },
        { memberId: misses.id, expireAt: soon, validFrom: date(1), status: 'unused' },
        { memberId: deleted.id, expireAt: soon, status: 'unused' },
      ];
      await tx
        .insert(schema.memberCoupons)
        .values(coupons.map((row) => ({ ...row, terms, couponId: coupon.id, code: randomUUID().replaceAll('-', '') })));

      for (const field of [
        'registeredWithinDays',
        'pointsExpiringWithinDays',
        'couponExpiringWithinDays',
        'vipExpiringWithinDays',
      ] as const) {
        const [segment] = await tx
          .insert(schema.analyticsUserSegments)
          .values({
            tenantId: tenant.id,
            name: field,
            rules: { operator: 'AND', conditions: [{ type: 'member', field, op: 'eq', value: 3 }] },
          })
          .returning();
        await runWithCurrentUser(principal, async () => {
          expect(await materializeSegment(segment.id, tx)).toEqual({ estimatedSize: 1 });
          const matches = await tx
            .select({ memberId: schema.analyticsSegmentMembers.memberId })
            .from(schema.analyticsSegmentMembers)
            .where(eq(schema.analyticsSegmentMembers.segmentId, segment.id));
          expect(matches).toEqual([{ memberId: hit.id }]);
        });
      }
    });
  }, 30000);
});
