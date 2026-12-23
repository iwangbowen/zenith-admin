import { uniquePositiveInts } from '@zenith/shared/core';
import type { QueryOutputOf } from '@zenith/shared/core';
import { buildListResult } from '../../lib/list-query';
import { desc, eq, gte, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { cmsAdContract, cmsAdEventSchema, parseCmsLink } from '@zenith/shared/cms';
import type { CmsAdEventType } from '@zenith/shared/cms';
import { db } from '../../db';
import { cmsAdEvents, cmsAds, cmsAdSlots, cmsAdStats, cmsSites } from '../../db/schema';
import type { CmsAdEventRow } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { formatDate } from '../../lib/datetime';
import { buildWhere, dateRangeConditions, withPagination } from '../../lib/where-helpers';
import { streamByDescendingId } from '../../lib/export-center/cursor-stream';
import { detectDeviceType } from './cms-stats.service';
import { assertSiteAccess, ensureCmsSiteExists } from './cms-sites.service';
import { hashCmsRequestKey, hashCmsVisitor, hashCmsIp } from './cms-visitor';
import { pickEntity } from '../../lib/entity-map';
import { resolveCmsLink } from './cms-link.service';
import { cmsGenerationContext } from './cms-generation-context';
import { withCmsPublicGeneration } from './cms-generation-storage.service';
import { localDate } from '../../lib/datetime-sql';

const EVENT_DEDUPE_SECONDS: Record<CmsAdEventType, number> = {
  impression: 60,
  click: 10,
};

export interface CmsAdEventMeta {
  ip: string | null;
  userAgent: string | null;
  referrer: string | null;
  path: string | null;
  memberId: number | null;
  occurredAt?: Date;
  host?: string | null;
  expectedSiteId: number;
}

export function normalizeCmsAdClickUrl(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value || value.length > 500) return null;
  const ref = parseCmsLink(value);
  if (!ref) return null;
  if (ref.kind !== 'external') return value;
  const url = new URL(ref.url);
  return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
}

export function activeCmsAdWhere(now: Date): SQL {
  const generation = cmsGenerationContext();
  return buildWhere(
    eq(cmsAds.status, 'enabled'),
    or(isNull(cmsAds.startAt), lte(cmsAds.startAt, now)),
    or(isNull(cmsAds.endAt), gte(cmsAds.endAt, now)),
    generation && !generation.candidate
      ? sql`EXISTS (SELECT 1 FROM public.cms_ads live WHERE live.id=${cmsAds.id} AND live.status='enabled')`
      : undefined,
  )!;
}

export function cmsAdEventDedupeKey(adId: number, type: CmsAdEventType, visitorHash: string, occurredAt: Date): string {
  const bucket = Math.floor(occurredAt.getTime() / (EVENT_DEDUPE_SECONDS[type] * 1000));
  return hashCmsRequestKey(`${type}:${adId}:${visitorHash}:${bucket}`);
}

async function applyAcceptedEventCounters(
  tx: DbTransaction,
  accepted: Array<{ adId: number; eventType: CmsAdEventType }>,
  statDate: string,
): Promise<void> {
  if (accepted.length === 0) return;
  const byAd = new Map<number, { impressions: number; clicks: number }>();
  for (const event of accepted) {
    const count = byAd.get(event.adId) ?? { impressions: 0, clicks: 0 };
    if (event.eventType === 'impression') count.impressions += 1;
    else count.clicks += 1;
    byAd.set(event.adId, count);
  }
  const rows = [...byAd].map(([adId, count]) => ({ adId, ...count }));
  const values = sql.join(
    rows.map((row) => sql`(${row.adId}::int, ${row.impressions}::int, ${row.clicks}::int)`),
    sql`, `,
  );
  await tx.execute(sql`
    update ${cmsAds} as ad
    set
      view_count = ad.view_count + delta.impressions,
      click_count = ad.click_count + delta.clicks
    from (values ${values}) as delta(ad_id, impressions, clicks)
    where ad.id = delta.ad_id
  `);
  await tx
    .insert(cmsAdStats)
    .values(
      rows.map((row) => ({
        adId: row.adId,
        statDate,
        views: row.impressions,
        clicks: row.clicks,
      })),
    )
    .onConflictDoUpdate({
      target: [cmsAdStats.adId, cmsAdStats.statDate],
      set: {
        views: sql`${cmsAdStats.views} + excluded.views`,
        clicks: sql`${cmsAdStats.clicks} + excluded.clicks`,
      },
    });
}

async function recordAcceptedEvents(
  ads: Array<{ id: number; siteId: number; slotId: number }>,
  eventType: CmsAdEventType,
  meta: CmsAdEventMeta,
): Promise<number> {
  if (ads.length === 0) return 0;
  const occurredAt = meta.occurredAt ?? new Date();
  const visitorHash = hashCmsVisitor(meta.ip, meta.userAgent);
  const ipHash = hashCmsIp(meta.ip);
  const device = detectDeviceType(meta.userAgent);
  const values = ads.map((ad) => ({
    siteId: ad.siteId,
    adId: ad.id,
    slotId: ad.slotId,
    eventType,
    occurredAt,
    visitorHash,
    ipHash,
    userAgent: meta.userAgent?.slice(0, 500) ?? null,
    device,
    referrer: meta.referrer?.slice(0, 1000) ?? null,
    path: meta.path?.slice(0, 500) ?? null,
    memberId: meta.memberId,
    dedupeKey: cmsAdEventDedupeKey(ad.id, eventType, visitorHash, occurredAt),
  }));
  return db.transaction(async (tx) => {
    const accepted = await tx
      .insert(cmsAdEvents)
      .values(values)
      .onConflictDoNothing({ target: cmsAdEvents.dedupeKey })
      .returning({ adId: cmsAdEvents.adId, eventType: cmsAdEvents.eventType });
    await applyAcceptedEventCounters(tx, accepted, formatDate(occurredAt));
    return accepted.length;
  });
}

export async function recordCmsAdImpressions(ids: number[], meta: CmsAdEventMeta): Promise<number> {
  const unique = uniquePositiveInts(ids).slice(0, 50);
  if (unique.length === 0) return 0;
  const now = meta.occurredAt ?? new Date();
  const rows = await withCmsPublicGeneration(meta.expectedSiteId, () =>
    db
      .select({ id: cmsAds.id, slotId: cmsAds.slotId, siteId: cmsAdSlots.siteId })
      .from(cmsAds)
      .innerJoin(cmsAdSlots, eq(cmsAds.slotId, cmsAdSlots.id))
      .innerJoin(cmsSites, eq(cmsAdSlots.siteId, cmsSites.id))
      .where(
        buildWhere(
          inArray(cmsAds.id, unique),
          activeCmsAdWhere(now),
          eq(cmsSites.status, 'enabled'),
          eq(cmsAdSlots.siteId, meta.expectedSiteId),
          sql`EXISTS (SELECT 1 FROM public.cms_sites live WHERE live.id=${meta.expectedSiteId} AND live.status='enabled')`,
        ),
      ),
  );
  return recordAcceptedEvents(rows, 'impression', meta);
}

async function loadCmsAdClickTarget(id: number, meta: CmsAdEventMeta) {
  return withCmsPublicGeneration(meta.expectedSiteId, async () => {
    const now = meta.occurredAt ?? new Date();
    const [row] = await db
      .select({
        id: cmsAds.id,
        slotId: cmsAds.slotId,
        siteId: cmsAdSlots.siteId,
        siteCode: cmsSites.code,
        linkUrl: cmsAds.linkUrl,
      })
      .from(cmsAds)
      .innerJoin(cmsAdSlots, eq(cmsAds.slotId, cmsAdSlots.id))
      .innerJoin(cmsSites, eq(cmsAdSlots.siteId, cmsSites.id))
      .where(
        buildWhere(
          eq(cmsAds.id, id),
          activeCmsAdWhere(now),
          eq(cmsSites.status, 'enabled'),
          eq(cmsAdSlots.siteId, meta.expectedSiteId),
          sql`EXISTS (SELECT 1 FROM public.cms_sites live WHERE live.id=${meta.expectedSiteId} AND live.status='enabled')`,
        ),
      )
      .limit(1);
    if (!row || !normalizeCmsAdClickUrl(row.linkUrl)) return null;
    const previewBase = `/__cms/${row.siteCode}`;
    const baseUrl = meta.path === previewBase || meta.path?.startsWith(`${previewBase}/`) ? previewBase : '';
    const target = await resolveCmsLink(row.siteId, baseUrl, row.linkUrl);
    return target && normalizeCmsAdClickUrl(target.url) ? { row, url: target.url } : null;
  });
}

/** 公开导航与事件计数分离：旧页面可抵达仍有效的目标，但不能补记过期/重复事件。 */
export async function getCmsAdClickTarget(id: number, meta: CmsAdEventMeta): Promise<string | null> {
  return (await loadCmsAdClickTarget(id, meta))?.url ?? null;
}

export async function recordCmsAdClick(id: number, meta: CmsAdEventMeta): Promise<string | null> {
  const target = await loadCmsAdClickTarget(id, meta);
  if (!target) return null;
  await recordAcceptedEvents([target.row], 'click', meta);
  return target.url;
}

export type CmsAdEventListFilter = Omit<QueryOutputOf<typeof cmsAdContract.events>, 'page' | 'pageSize'>;

export function buildCmsAdEventWhere(q: CmsAdEventListFilter): SQL | undefined {
  return buildWhere(
    eq(cmsAdEvents.siteId, q.siteId),
    q.adId ? eq(cmsAdEvents.adId, q.adId) : undefined,
    q.slotId ? eq(cmsAdEvents.slotId, q.slotId) : undefined,
    q.eventType ? eq(cmsAdEvents.eventType, q.eventType) : undefined,
    q.device ? eq(cmsAdEvents.device, q.device) : undefined,
    ...dateRangeConditions(cmsAdEvents.occurredAt, q.startTime, q.endTime),
  );
}

export function mapCmsAdEvent(
  row: CmsAdEventRow,
  extra?: {
    siteName?: string | null;
    adName?: string | null;
    slotName?: string | null;
    publishChannelName?: string | null;
  },
) {
  return pickEntity(cmsAdEventSchema, row, {
    siteName: extra?.siteName ?? null,
    adName: extra?.adName ?? null,
    slotName: extra?.slotName ?? null,
  });
}

export async function listCmsAdEvents(q: QueryOutputOf<typeof cmsAdContract.events>) {
  await ensureCmsSiteExists(q.siteId);
  await assertSiteAccess(q.siteId);
  const where = buildCmsAdEventWhere(q);
  const base = db
    .select({
      event: cmsAdEvents,
      siteName: cmsSites.name,
      adName: cmsAds.name,
      slotName: cmsAdSlots.name,
    })
    .from(cmsAdEvents)
    .innerJoin(cmsSites, eq(cmsAdEvents.siteId, cmsSites.id))
    .leftJoin(cmsAds, eq(cmsAdEvents.adId, cmsAds.id))
    .leftJoin(cmsAdSlots, eq(cmsAdEvents.slotId, cmsAdSlots.id))
    .where(where)
    .orderBy(desc(cmsAdEvents.occurredAt), desc(cmsAdEvents.id));
  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(cmsAdEvents, where),
    rows: () => withPagination(base.$dynamic(), q.page, q.pageSize),
    map: (row) => mapCmsAdEvent(row.event, row),
  });
}

export async function* streamCmsAdEvents(q: CmsAdEventListFilter) {
  await ensureCmsSiteExists(q.siteId);
  await assertSiteAccess(q.siteId);
  const baseWhere = buildCmsAdEventWhere(q);
  yield* streamByDescendingId(async (beforeId, limit) => {
    const rows = await db
      .select({
        event: cmsAdEvents,
        siteName: cmsSites.name,
        adName: cmsAds.name,
        slotName: cmsAdSlots.name,
      })
      .from(cmsAdEvents)
      .innerJoin(cmsSites, eq(cmsAdEvents.siteId, cmsSites.id))
      .leftJoin(cmsAds, eq(cmsAdEvents.adId, cmsAds.id))
      .leftJoin(cmsAdSlots, eq(cmsAdEvents.slotId, cmsAdSlots.id))
      .where(buildWhere(baseWhere, beforeId === null ? undefined : lt(cmsAdEvents.id, beforeId)))
      .orderBy(desc(cmsAdEvents.id))
      .limit(limit);
    return rows.map((row) => mapCmsAdEvent(row.event, row));
  });
}

export async function getCmsAdEventStats(q: CmsAdEventListFilter) {
  await ensureCmsSiteExists(q.siteId);
  await assertSiteAccess(q.siteId);
  const where = buildCmsAdEventWhere(q);
  const date = localDate(cmsAdEvents.occurredAt);
  const rows = await db
    .select({
      date,
      impressions: sql<number>`count(*) filter (where ${cmsAdEvents.eventType} = 'impression')::int`,
      clicks: sql<number>`count(*) filter (where ${cmsAdEvents.eventType} = 'click')::int`,
    })
    .from(cmsAdEvents)
    .where(where)
    .groupBy(date)
    .orderBy(date);
  const trend = rows.map((row) => ({
    ...row,
    ctr: row.impressions > 0 ? Math.round((row.clicks / row.impressions) * 10_000) / 100 : 0,
  }));
  const impressions = trend.reduce((sum, row) => sum + row.impressions, 0);
  const clicks = trend.reduce((sum, row) => sum + row.clicks, 0);
  return {
    summary: {
      impressions,
      clicks,
      ctr: impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 100 : 0,
    },
    trend,
  };
}

/** 广告事件保留天数：与 `data-retention` 的清理口径共用同一配置，避免手动与定时清理不一致 */
export async function getCmsAdEventRetentionDays(): Promise<number> {
  const { getPolicyRetentionDays } = await import('../../lib/retention');
  return getPolicyRetentionDays('cms_ad_events');
}

export async function cleanupCmsAdEventsBatch(input: {
  siteId?: number;
  retentionDays?: number;
  afterId?: number;
  limit?: number;
}): Promise<{ deleted: number; lastId: number | null; threshold: Date }> {
  const retentionDays = input.retentionDays ?? (await getCmsAdEventRetentionDays());
  if (retentionDays <= 0) return { deleted: 0, lastId: null, threshold: new Date(0) };
  if (input.siteId) {
    await ensureCmsSiteExists(input.siteId);
    await assertSiteAccess(input.siteId);
  }
  const threshold = new Date(Date.now() - retentionDays * 86_400_000);
  const where = buildWhere(
    lte(cmsAdEvents.occurredAt, threshold),
    input.siteId ? eq(cmsAdEvents.siteId, input.siteId) : undefined,
    input.afterId ? sql`${cmsAdEvents.id} > ${input.afterId}` : undefined,
  );
  const ids = await db
    .select({ id: cmsAdEvents.id })
    .from(cmsAdEvents)
    .where(where)
    .orderBy(cmsAdEvents.id)
    .limit(Math.min(Math.max(input.limit ?? 1000, 1), 5000));
  if (ids.length === 0) return { deleted: 0, lastId: null, threshold };
  const deleted = await db
    .delete(cmsAdEvents)
    .where(
      inArray(
        cmsAdEvents.id,
        ids.map((row) => row.id),
      ),
    )
    .returning({ id: cmsAdEvents.id });
  return { deleted: deleted.length, lastId: ids.at(-1)?.id ?? null, threshold };
}

export async function ensureCmsAdEventSiteAccess(siteId: number): Promise<void> {
  if (!Number.isInteger(siteId) || siteId <= 0) throw new HTTPException(400, { message: '站点参数无效' });
  await ensureCmsSiteExists(siteId);
  await assertSiteAccess(siteId);
}
