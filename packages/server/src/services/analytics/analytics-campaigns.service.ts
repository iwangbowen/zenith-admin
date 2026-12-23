import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { buildListResult } from '../../lib/list-query';
import { HTTPException } from 'hono/http-exception';
import type { BodyOf, QueryOutputOf } from '@zenith/shared/core';
import { analyticsCampaignContract } from '@zenith/shared/analytics';
import type { CreateAnalyticsCampaignInput, UpdateAnalyticsCampaignInput } from '@zenith/shared/analytics';
import { db } from '../../db';
import {
  analyticsCampaignDeliveries,
  analyticsSegmentCampaigns,
  analyticsUserSegments,
  shortLinks,
} from '../../db/schema';
import type { AnalyticsSegmentCampaignRow } from '../../db/schema';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { exactTenantCondition, tenantScope } from '../../lib/tenant';
import { buildWhere, withPagination } from '../../lib/where-helpers';
import { persistAsyncTask } from '../../lib/task-center';
import { flushTransactionEffects } from '../../lib/transaction-effects';
import { buildShortUrl } from '../short-link/short-link.service';
import { ensureSegmentExists } from './analytics-segments.service';
import { countCampaignRecipients, freezeCampaignRecipients } from './analytics-campaign-recipients';
import {
  campaignDeliveryOutcome,
  campaignDeliveryReason,
  loadCampaignMessage,
  reconcileCampaignDeliveries,
  resolveCampaignTemplateValues,
} from './analytics-campaign-delivery';

export const ANALYTICS_CAMPAIGN_EXECUTE_TASK_TYPE = 'analytics-campaign-execute';

interface CampaignJoinedRow {
  campaign: AnalyticsSegmentCampaignRow;
  segmentName: string | null;
}

interface CampaignShortLinkInfo {
  shortUrl: string;
  clickCount: number;
}

export function mapCampaign(
  row: AnalyticsSegmentCampaignRow,
  segmentName: string | null = null,
  shortLink: CampaignShortLinkInfo | null = null,
) {
  return {
    id: row.id,
    tenantId: row.tenantId,
    segmentId: row.segmentId,
    segmentName,
    name: row.name,
    channel: row.channel,
    templateId: row.templateId,
    webhookUrl: row.webhookUrl,
    landingUrl: row.landingUrl ?? null,
    shortUrl: shortLink?.shortUrl ?? null,
    clickCount: shortLink?.clickCount ?? null,
    conversionEvent: row.conversionEvent ?? null,
    attributionWindowHours: row.attributionWindowHours,
    status: row.status,
    totalCount: row.totalCount,
    sentCount: row.sentCount,
    failedCount: row.failedCount,
    lastRunAt: formatNullableDateTime(row.lastRunAt),
    lastError: row.lastError ?? null,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    ...formatTimestamps(row),
  };
}

/** 批量取触达活动的落地页短链（执行时按 bizType=campaign 幂等生成） */
async function loadCampaignShortLinks(ids: number[]): Promise<Map<number, CampaignShortLinkInfo>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ bizRef: shortLinks.bizRef, code: shortLinks.code, totalPv: shortLinks.totalPv })
    .from(shortLinks)
    .where(
      buildWhere(
        eq(shortLinks.bizType, 'campaign'),
        inArray(shortLinks.bizRef, ids.map(String)),
        tenantScope(shortLinks),
      ),
    );
  return new Map(
    rows
      .filter((r): r is typeof r & { bizRef: string } => r.bizRef !== null)
      .map((r) => [Number(r.bizRef), { shortUrl: buildShortUrl(r.code), clickCount: r.totalPv }]),
  );
}

function mapJoined(row: CampaignJoinedRow, shortLinkMap: Map<number, CampaignShortLinkInfo>) {
  return mapCampaign(row.campaign, row.segmentName, shortLinkMap.get(row.campaign.id) ?? null);
}

function buildCampaignWhere(q: QueryOutputOf<typeof analyticsCampaignContract.campaigns>): SQL | undefined {
  return buildWhere(
    q.segmentId ? eq(analyticsSegmentCampaigns.segmentId, q.segmentId) : undefined,
    q.status ? eq(analyticsSegmentCampaigns.status, q.status) : undefined,
    tenantScope(analyticsSegmentCampaigns),
  );
}

/** 投递后归因窗口内完成目标事件的去重人数（按 distinctId 去重，只统计已送达收件人）。 */
async function loadCampaignConversions(campaigns: AnalyticsSegmentCampaignRow[]): Promise<Map<number, number>> {
  const eligible = campaigns.filter((campaign) => campaign.conversionEvent);
  if (eligible.length === 0) return new Map();
  const ids = eligible.map((campaign) => campaign.id);
  const rows = (await db.execute(sql`
    SELECT c.id, COUNT(DISTINCT d.distinct_id)::int AS converted
    FROM analytics_segment_campaigns c
    JOIN analytics_campaign_deliveries d
      ON d.campaign_id = c.id AND d.status = 'sent' AND d.sent_at IS NOT NULL
    JOIN user_events e
      ON e.distinct_id = d.distinct_id
     AND e.tenant_id IS NOT DISTINCT FROM c.tenant_id
     AND e.is_test = false
     AND e.event_name = c.conversion_event
     AND e.created_at >= d.sent_at
     AND e.created_at <= d.sent_at + make_interval(hours => c.attribution_window_hours)
    WHERE c.id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})
    GROUP BY c.id
  `)) as unknown as Array<{ id: number; converted: number }>;
  return new Map(rows.map((row) => [Number(row.id), Number(row.converted)]));
}

export async function listCampaigns(q: QueryOutputOf<typeof analyticsCampaignContract.campaigns>) {
  const { page, pageSize } = q;
  if (q.segmentId) await ensureSegmentExists(q.segmentId);
  const where = buildCampaignWhere(q);
  const base = db
    .select({
      campaign: analyticsSegmentCampaigns,
      segmentName: analyticsUserSegments.name,
    })
    .from(analyticsSegmentCampaigns)
    .leftJoin(analyticsUserSegments, eq(analyticsSegmentCampaigns.segmentId, analyticsUserSegments.id))
    .where(where)
    .orderBy(desc(analyticsSegmentCampaigns.id));
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(analyticsSegmentCampaigns, where),
    rows: async () => {
      const rows = await withPagination(base.$dynamic(), page, pageSize);
      if (!rows.length) return [];
      const ids = rows.map((row) => row.campaign.id);
      const outcomes = db
        .select({
          campaignId: analyticsCampaignDeliveries.campaignId,
          status: campaignDeliveryOutcome().as('delivery_status'),
        })
        .from(analyticsCampaignDeliveries)
        .where(inArray(analyticsCampaignDeliveries.campaignId, ids))
        .as('delivery_outcomes');
      const [shortLinkMap, counts] = await Promise.all([
        loadCampaignShortLinks(ids),
        db
          .select({
            id: outcomes.campaignId,
            sentCount: sql<number>`COUNT(*) FILTER (WHERE ${outcomes.status} = 'sent')::int`,
            failedCount: sql<number>`COUNT(*) FILTER (WHERE ${outcomes.status} = 'failed')::int`,
            queuedCount: sql<number>`COUNT(*) FILTER (WHERE ${outcomes.status} = 'queued')::int`,
            skippedCount: sql<number>`COUNT(*) FILTER (WHERE ${outcomes.status} = 'skipped')::int`,
          })
          .from(outcomes)
          .groupBy(outcomes.campaignId),
      ]);
      const countsById = new Map(counts.map(({ id, ...result }) => [id, result]));
      const conversions = await loadCampaignConversions(rows.map((row) => row.campaign));
      return rows.map((row) => {
        const result = { ...mapJoined(row, shortLinkMap), ...countsById.get(row.campaign.id) };
        const converted = conversions.get(row.campaign.id) ?? 0;
        const sentCount = result.sentCount ?? row.campaign.sentCount ?? 0;
        return {
          ...result,
          convertedCount: converted,
          conversionRate: sentCount > 0 ? Math.round((converted / sentCount) * 1000) / 10 : 0,
        };
      });
    },
  });
}

export async function ensureCampaignExists(id: number): Promise<AnalyticsSegmentCampaignRow> {
  return requireFirstRow(
    db
      .select()
      .from(analyticsSegmentCampaigns)
      .where(buildWhere(eq(analyticsSegmentCampaigns.id, id), tenantScope(analyticsSegmentCampaigns)))
      .limit(1),
    '触达活动不存在',
  );
}

export async function createCampaign(input: CreateAnalyticsCampaignInput) {
  const segment = await ensureSegmentExists(input.segmentId);
  const config = {
    tenantId: segment.tenantId,
    channel: input.channel,
    templateId: input.channel === 'webhook' ? null : (input.templateId ?? null),
    webhookUrl: input.channel === 'webhook' ? (input.webhookUrl ?? null) : null,
    landingUrl: input.landingUrl ?? null,
  };
  await loadCampaignMessage(config, db);
  const [row] = await db
    .insert(analyticsSegmentCampaigns)
    .values({
      ...config,
      segmentId: segment.id,
      name: input.name,
      conversionEvent: input.conversionEvent ?? null,
      attributionWindowHours: input.attributionWindowHours,
    })
    .returning();
  return mapCampaign(row, segment.name);
}

export async function updateCampaign(id: number, input: UpdateAnalyticsCampaignInput) {
  const current = await ensureCampaignExists(id);
  if (current.status !== 'draft') throw new HTTPException(400, { message: '仅草稿状态可修改' });
  const nextChannel = input.channel ?? current.channel;
  const nextTemplateId = input.templateId === undefined ? current.templateId : input.templateId;
  const nextWebhookUrl = input.webhookUrl === undefined ? current.webhookUrl : input.webhookUrl;
  const nextLandingUrl = input.landingUrl === undefined ? current.landingUrl : input.landingUrl;
  await loadCampaignMessage(
    {
      channel: nextChannel,
      tenantId: current.tenantId,
      templateId: nextTemplateId,
      webhookUrl: nextWebhookUrl,
      landingUrl: nextLandingUrl,
    },
    db,
  );
  const [row] = await db
    .update(analyticsSegmentCampaigns)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      ...(input.channel === 'webhook'
        ? { templateId: null }
        : input.templateId !== undefined
          ? { templateId: input.templateId }
          : {}),
      ...(input.channel && input.channel !== 'webhook'
        ? { webhookUrl: null }
        : input.webhookUrl !== undefined
          ? { webhookUrl: input.webhookUrl }
          : {}),
      ...(input.landingUrl !== undefined ? { landingUrl: input.landingUrl } : {}),
      ...(input.conversionEvent !== undefined ? { conversionEvent: input.conversionEvent } : {}),
      ...(input.attributionWindowHours !== undefined ? { attributionWindowHours: input.attributionWindowHours } : {}),
    })
    .where(and(eq(analyticsSegmentCampaigns.id, id), eq(analyticsSegmentCampaigns.status, 'draft')))
    .returning();
  requireRow(row, '触达活动已开始执行', 409);
  const segment = await ensureSegmentExists(row.segmentId);
  return mapCampaign(row, segment.name);
}

export async function deleteCampaign(id: number) {
  const row = await ensureCampaignExists(id);
  if (row.status === 'running') throw new HTTPException(400, { message: '执行中的触达活动不可删除' });
  await db.delete(analyticsSegmentCampaigns).where(eq(analyticsSegmentCampaigns.id, id));
}

async function campaignAudience(executor: DbExecutor, row: AnalyticsSegmentCampaignRow, lock: boolean) {
  if (row.ruleVersion !== null && row.snapshotVersion !== null) {
    const [counts] = await executor
      .select({
        total: sql<number>`count(*)::int`,
        eligible: sql<number>`count(*) filter (where ${campaignDeliveryOutcome()} in ('pending', 'failed'))::int`,
        skipped: sql<number>`count(*) filter (where ${campaignDeliveryOutcome()} = 'skipped')::int`,
      })
      .from(analyticsCampaignDeliveries)
      .where(eq(analyticsCampaignDeliveries.campaignId, row.id));
    return { ruleVersion: row.ruleVersion, snapshotVersion: row.snapshotVersion, snapshotAt: null, ...counts };
  }
  const select = executor
    .select()
    .from(analyticsUserSegments)
    .where(
      and(
        eq(analyticsUserSegments.id, row.segmentId),
        exactTenantCondition(analyticsUserSegments.tenantId, row.tenantId),
      ),
    )
    .limit(1);
  const [segment] = await (lock ? select.for('update') : select);
  if (
    !segment ||
    segment.status !== 'enabled' ||
    segment.snapshotRuleVersion !== segment.ruleVersion ||
    !segment.snapshotAt
  ) {
    throw new HTTPException(409, { message: '分群快照未就绪，请先重算成员' });
  }
  return {
    ruleVersion: segment.ruleVersion,
    snapshotVersion: segment.snapshotVersion,
    snapshotAt: formatNullableDateTime(segment.snapshotAt),
    ...(await countCampaignRecipients(executor, row)),
  };
}

export async function previewCampaign(id: number) {
  const row = await ensureCampaignExists(id);
  const { templateVariables } = await loadCampaignMessage(row, db);
  return { ...(await campaignAudience(db, row, false)), templateVariables };
}

export async function listCampaignDeliveries(
  id: number,
  { page, pageSize }: QueryOutputOf<typeof analyticsCampaignContract.campaignDeliveries>,
) {
  const campaign = await ensureCampaignExists(id);
  const where = eq(analyticsCampaignDeliveries.campaignId, campaign.id);
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(analyticsCampaignDeliveries, where),
    rows: () =>
      withPagination(
        db
          .select({
            id: analyticsCampaignDeliveries.id,
            distinctId: analyticsCampaignDeliveries.distinctId,
            status: campaignDeliveryOutcome(),
            attempts: analyticsCampaignDeliveries.attempts,
            reason: campaignDeliveryReason(),
          })
          .from(analyticsCampaignDeliveries)
          .where(where)
          .orderBy(analyticsCampaignDeliveries.id)
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (row) => row,
  });
}

export async function executeCampaign(id: number, expected: BodyOf<typeof analyticsCampaignContract.executeCampaign>) {
  let committed: DbTransaction | undefined;
  const task = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(analyticsSegmentCampaigns)
      .where(buildWhere(eq(analyticsSegmentCampaigns.id, id), tenantScope(analyticsSegmentCampaigns)))
      .for('update');
    requireRow(row, '触达活动不存在');
    if (row.status === 'running') throw new HTTPException(409, { message: '触达活动正在执行中' });
    const { templateVariables } = await loadCampaignMessage(row, tx);
    const templateValues = resolveCampaignTemplateValues(templateVariables, expected.templateVariables);
    await reconcileCampaignDeliveries(tx, row.id);
    const audience = await campaignAudience(tx, row, true);
    if (audience.ruleVersion !== expected.ruleVersion || audience.snapshotVersion !== expected.snapshotVersion) {
      throw new HTTPException(409, { message: '分群快照已更新，请重新预览' });
    }
    if (audience.eligible === 0) throw new HTTPException(400, { message: '当前没有符合渠道条件的待投递成员' });
    if (row.ruleVersion === null) await freezeCampaignRecipients(tx, row);
    const task = await persistAsyncTask(tx, {
      taskType: ANALYTICS_CAMPAIGN_EXECUTE_TASK_TYPE,
      title: `分群触达 #${id}`,
      tenantId: row.tenantId,
      payload: { campaignId: id, templateVariables: templateValues },
    });
    await tx
      .update(analyticsSegmentCampaigns)
      .set({
        status: 'running',
        ruleVersion: audience.ruleVersion,
        snapshotVersion: audience.snapshotVersion,
        activeTaskId: task.id,
        totalCount: audience.total,
        lastError: null,
      })
      .where(eq(analyticsSegmentCampaigns.id, id));
    committed = tx;
    return task;
  });
  if (committed) await flushTransactionEffects(committed);
  return task;
}
