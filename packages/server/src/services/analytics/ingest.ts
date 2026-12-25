import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { userEvents, analyticsSessions } from '../../db/schema';
import type { DbExecutor, DbTransaction } from '../../db/types';
import type { TrackEventInput, AnalyticsIdentityType, AnalyticsIngestReceipt } from '@zenith/shared/analytics';
import {
  allowsAnalyticsCollection,
  allowsAnalyticsEvent,
  redactAnalyticsText,
  stripAnalyticsUrl,
  ANALYTICS_SERVER_PAYMENT_EVENT_NAMES,
  ANALYTICS_SERVER_WORKFLOW_EVENT_NAMES,
  ANALYTICS_SERVER_MEMBER_EVENT_NAMES,
  ANALYTICS_SERVER_SHORTLINK_EVENT_NAMES,
  isAnalyticsTestEvent,
} from '@zenith/shared/analytics';
import { currentUserOrNull } from '../../lib/context';
import { currentMemberOrNull } from '../../lib/member-context';
import { getCreateTenantId } from '../../lib/tenant';
import { formatDate } from '../../lib/datetime';
import { parseClientEnv, lookupIpGeo, anonymizeIpAddr, resolveIngestPlatformFields } from '../../lib/analytics-helpers';
import { touchEventMeta } from './analytics-event-meta.service';
import { upsertUserProfilesBatch, type ProfileUpsertInput } from './analytics-profile.service';
import { processIdentityBindings, resolveAnonymousMappings, type IdentityBinding } from './analytics-identity.service';
import { evaluateEvents, recordQualityIssue, recordSchemaIssues } from './analytics-governance.service';
import { getIngestPolicy } from './analytics-settings.service';
import { isSiteOriginAllowed, resolveSiteByKey, type ResolvedAnalyticsSite } from './analytics-sites.service';
import { checkAndConsumeSiteQuota, refundSiteQuota } from './analytics-quota.service';
import { invalidateAnalyticsRollupDates } from './analytics-rollup.service';
import { broadcastScoped } from '../../lib/ws-manager';
import { invalidExperimentExposures } from './analytics-experiments.service';
import { recordIngestDiagnosticsBestEffort } from './analytics-ingest-diagnostics.service';
import logger from '../../lib/logger';

// ════════════════════════════════════════════════════════════════════════════
// 采集（ingest）
// ════════════════════════════════════════════════════════════════════════════

export interface IngestReqCtx {
  ip: string;
  ua: string;
  siteKey?: string | null;
  origin?: string | null;
  dnt?: boolean;
  /** Set only by the signed CMS collector, never request JSON. */ cmsVerified?: boolean;
  onInserted?: (eventIds: string[]) => void;
  onRejected?: (reason: string) => void;
  onPersisted?: (tx: DbTransaction, eventIds: string[]) => Promise<void>;
}
type NormalizedTrackEvent = TrackEventInput & { eventId: string };
const serverEventNames = new Set<string>([
  ...ANALYTICS_SERVER_PAYMENT_EVENT_NAMES,
  ...ANALYTICS_SERVER_WORKFLOW_EVENT_NAMES,
  ...ANALYTICS_SERVER_MEMBER_EVENT_NAMES,
  ...ANALYTICS_SERVER_SHORTLINK_EVENT_NAMES,
]);
export const uniqueVisitors = sql<number>`(COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.distinctId}))
  FILTER (WHERE ${userEvents.distinctId} IS NOT NULL))::int`;
export const uniqueEventSessions = sql<number>`(COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.sessionId}))
  FILTER (WHERE ${userEvents.sessionId} IS NOT NULL))::int`;

class SiteQuotaExceededError extends Error {}

export function resolveDistinctId(e: TrackEventInput, userId: number | null, memberId?: number | null): string {
  if (userId != null) return `u:${userId}`;
  if (memberId != null) return `m:${memberId}`;
  if (e.distinctId && !e.distinctId.startsWith('u:') && !e.distinctId.startsWith('m:'))
    return e.distinctId.slice(0, 64);
  if (e.anonymousId) return e.anonymousId.slice(0, 64);
  return e.sessionId;
}

function firstQualityEventName(events: TrackEventInput[]): string {
  const named = events.find((event) => event.eventName)?.eventName;
  return named ?? events[0]?.eventType ?? 'unknown';
}

async function recordSiteRejection(
  site: ResolvedAnalyticsSite,
  events: TrackEventInput[],
  issueType: 'origin_rejected' | 'quota_exceeded',
): Promise<void> {
  const tenantId = site.tenantId ?? 0;
  const eventName = firstQualityEventName(events);
  await recordQualityIssue(tenantId, eventName, issueType).catch((err) => {
    logger.warn('[analytics] record site rejection quality issue failed', err);
  });
}

interface IngestIdentityCtx {
  tenantId: number | null;
  userId: number | null;
  memberId: number | null;
  displayName: string | null;
  hasAdmin: boolean;
  hasMember: boolean;
  env: ReturnType<typeof parseClientEnv>;
  geo: ReturnType<typeof lookupIpGeo>;
  storedIp: string;
  ua: string;
  site: ResolvedAnalyticsSite | null;
  cmsVerified?: boolean;
  receivedAt: Date;
}

/** 组装单条事件的入库行：身份 / 平台字段解析在此统一收口，供 session/画像聚合复用同一份解析结果。 */
function buildIngestRow(e: NormalizedTrackEvent, ctx: IngestIdentityCtx) {
  const platform = resolveIngestPlatformFields(e, { hasAdmin: ctx.hasAdmin, hasMember: ctx.hasMember });
  if (ctx.site && (ctx.cmsVerified || (!ctx.hasAdmin && !ctx.hasMember))) platform.appId = ctx.site.appId;
  return {
    eventId: e.eventId,
    tenantId: ctx.tenantId,
    distinctId: resolveDistinctId(e, ctx.userId, ctx.memberId),
    anonymousId: e.anonymousId ?? null,
    userId: ctx.userId,
    username: ctx.displayName,
    sessionId: e.sessionId,
    eventType: e.eventType,
    eventName: e.eventName ?? null,
    pagePath: e.pagePath,
    pageTitle: e.pageTitle ? redactAnalyticsText(e.pageTitle) : null,
    elementKey: e.elementKey ?? null,
    elementLabel: e.elementLabel ? redactAnalyticsText(e.elementLabel) : null,
    componentArea: e.componentArea ?? null,
    clickX: e.clickX ?? null,
    clickY: e.clickY ?? null,
    scrollDepth: e.scrollDepth ?? null,
    durationMs: e.durationMs ?? null,
    properties: e.properties ?? null,
    referrer: e.referrer ? stripAnalyticsUrl(e.referrer) : null,
    utmSource: e.utmSource ? redactAnalyticsText(e.utmSource) : null,
    utmMedium: e.utmMedium ? redactAnalyticsText(e.utmMedium) : null,
    utmCampaign: e.utmCampaign ? redactAnalyticsText(e.utmCampaign) : null,
    utmTerm: e.utmTerm ? redactAnalyticsText(e.utmTerm) : null,
    utmContent: e.utmContent ? redactAnalyticsText(e.utmContent) : null,
    browser: ctx.env.browser,
    browserVersion: ctx.env.browserVersion,
    os: ctx.env.os,
    osVersion: ctx.env.osVersion,
    deviceType: ctx.env.deviceType,
    screenW: e.screenW ?? null,
    screenH: e.screenH ?? null,
    language: e.language ?? null,
    userAgent: ctx.ua.slice(0, 512),
    ip: ctx.storedIp,
    country: ctx.geo.country,
    region: ctx.geo.region,
    city: ctx.geo.city,
    metricName: e.metricName ?? null,
    metricValue: e.metricValue ?? null,
    source: platform.source,
    appId: platform.appId,
    siteId: ctx.site?.id ?? null,
    environment: platform.environment,
    sdkVersion: e.sdkVersion ?? null,
    isTest: isAnalyticsTestEvent(e.properties),
    memberId: ctx.memberId,
    createdAt: e.ts && e.ts < ctx.receivedAt.getTime() ? new Date(e.ts) : ctx.receivedAt,
    receivedAt: ctx.receivedAt,
  };
}

type IngestEventRow = ReturnType<typeof buildIngestRow> & { id: number };

export async function batchInsertEvents(
  rawEvents: TrackEventInput[],
  reqCtx: IngestReqCtx,
): Promise<AnalyticsIngestReceipt> {
  if (rawEvents.length === 0) return { results: [] };
  const input = rawEvents.map((event) => {
    if (!event.eventId) throw new HTTPException(400, { message: '事件缺少 eventId' });
    return { ...event, eventId: event.eventId.toLowerCase() };
  });
  const receivedAt = new Date();
  const rejected = new Map<string, string>();
  const receipt = (inserted = new Set<string>()): AnalyticsIngestReceipt => ({
    results: input.map(({ eventId }) => {
      const reason = rejected.get(eventId);
      if (reason) return { eventId, status: 'rejected', reason };
      return { eventId, status: inserted.delete(eventId) ? 'accepted' : 'duplicate' };
    }),
  });
  const rejectBatch = (reason: string) => {
    reqCtx.onRejected?.(reason);
    for (const event of input) if (!rejected.has(event.eventId)) rejected.set(event.eventId, reason);
    return receipt();
  };
  // Generic telemetry cannot impersonate a verified CMS fact, even with a public site key.
  const user = reqCtx.cmsVerified ? null : currentUserOrNull();
  // 管理员 / 会员身份互斥：单次请求只会经过其中一种认证中间件
  const member = user ? undefined : currentMemberOrNull();
  const site = reqCtx.cmsVerified || (!user && !member) ? await resolveSiteByKey(reqCtx.siteKey) : null;
  if (reqCtx.siteKey && !site && !user && !member) return rejectBatch('site_unavailable');
  if (site && !reqCtx.cmsVerified && !isSiteOriginAllowed(reqCtx.origin, site.allowedOrigins)) {
    await recordSiteRejection(site, rawEvents, 'origin_rejected');
    const result = rejectBatch('origin_rejected');
    recordIngestDiagnosticsBestEffort({
      tenantId: site.tenantId ?? 0,
      site,
      rawEvents: input,
      results: result.results,
      receivedAt,
      hasAdmin: !!user,
      hasMember: !!member,
    });
    return result;
  }
  const tenantId = user ? getCreateTenantId(user) : member ? (member.tenantId ?? null) : (site?.tenantId ?? null);
  const policy = await getIngestPolicy(tenantId);
  if (!allowsAnalyticsCollection(policy, reqCtx.dnt === true)) {
    const result = rejectBatch('collection_disabled');
    recordIngestDiagnosticsBestEffort({
      tenantId,
      site,
      rawEvents: input,
      results: result.results,
      receivedAt,
      hasAdmin: !!user,
      hasMember: !!member,
    });
    return result;
  }
  const candidates = new Map<string, NormalizedTrackEvent>();
  for (const event of input) {
    if (candidates.has(event.eventId) || rejected.has(event.eventId)) continue;
    const pagePath = stripAnalyticsUrl(event.pagePath) || '/';
    const clean = { ...event, pagePath };
    if (
      !reqCtx.cmsVerified &&
      event.eventName &&
      (serverEventNames.has(event.eventName) || event.eventName.startsWith('cms.'))
    ) {
      rejected.set(event.eventId, 'reserved_event');
    } else if (
      !reqCtx.cmsVerified &&
      event.ts &&
      (event.ts < receivedAt.getTime() - 24 * 60 * 60_000 || event.ts > receivedAt.getTime() + 5 * 60_000)
    ) {
      rejected.set(event.eventId, 'event_time_out_of_range');
    } else if (event.eventType === 'identify' && !user && !member) {
      rejected.set(event.eventId, 'identity_required');
    } else if (!allowsAnalyticsEvent(policy, clean)) {
      rejected.set(event.eventId, 'event_disabled');
    } else {
      if (!reqCtx.cmsVerified && clean.properties) {
        const { trustedCms: _trustedCms, cmsSchemaVersion: _cmsSchemaVersion, ...properties } = clean.properties;
        clean.properties = properties;
      }
      candidates.set(event.eventId, clean);
    }
  }
  const invalidExposures = await invalidExperimentExposures([...candidates.values()], tenantId, (event) =>
    resolveDistinctId(event, user?.userId ?? null, member?.memberId ?? null),
  );
  for (const event of invalidExposures) {
    if (!event.eventId) continue;
    candidates.delete(event.eventId);
    rejected.set(event.eventId, 'invalid_experiment_exposure');
  }
  const governed = await evaluateEvents([...candidates.values()], tenantId);
  for (const [eventId, reason] of governed.rejected ?? []) rejected.set(eventId, reason);
  const events: NormalizedTrackEvent[] = governed.accepted.map((event) => ({ ...event, eventId: event.eventId! }));
  if (events.length === 0) {
    const result = receipt();
    recordIngestDiagnosticsBestEffort({
      tenantId,
      site,
      rawEvents: input,
      results: result.results,
      receivedAt,
      hasAdmin: !!user,
      hasMember: !!member,
    });
    return result;
  }

  const env = parseClientEnv(reqCtx.ua);
  const geo = lookupIpGeo(reqCtx.ip); // 先地理解析，再按策略匿名化存储
  const storedIp = (policy.anonymizeIp ? anonymizeIpAddr(reqCtx.ip) : reqCtx.ip).slice(0, 64);
  const identityType: AnalyticsIdentityType = user ? 'admin' : member ? 'member' : 'anonymous';
  const identityName = user?.username ?? member?.identifier;
  const displayName = identityName ? redactAnalyticsText(identityName).slice(0, 64) : null;

  const identityCtx: IngestIdentityCtx = {
    tenantId,
    userId: user?.userId ?? null,
    memberId: member?.memberId ?? null,
    displayName,
    hasAdmin: !!user,
    hasMember: !!member,
    env,
    geo,
    storedIp,
    ua: reqCtx.ua,
    site,
    cmsVerified: reqCtx.cmsVerified,
    receivedAt,
  };
  const rows = events.map((e) => buildIngestRow(e, identityCtx));

  // 前向身份合并：匿名批次中命中 identity_map 的事件，入库前把 distinctId 改写为权威身份，
  // 让同一真人的后续匿名浏览（清了 token 但 anonymousId 未变）直接归属既有身份
  if (!user && !member) {
    const anonIds = [...new Set(rows.map((r) => r.anonymousId).filter((v): v is string => !!v))];
    if (anonIds.length > 0) {
      const mappings = await resolveAnonymousMappings(anonIds, tenantId).catch(
        () => new Map<string, { distinctId: string }>(),
      );
      if (mappings.size > 0) {
        for (const row of rows) {
          const mapped = row.anonymousId ? mappings.get(row.anonymousId) : undefined;
          if (mapped) row.distinctId = mapped.distinctId;
        }
      }
    }
  }

  let insertedEvents: NormalizedTrackEvent[];
  let consumedQuotaCount = 0;
  try {
    insertedEvents = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(userEvents)
        .values(rows)
        .onConflictDoNothing(reqCtx.cmsVerified ? undefined : { target: userEvents.eventId })
        .returning({ id: userEvents.id, eventId: userEvents.eventId });
      const insertedIds = new Set(inserted.flatMap((row) => (row.eventId ? [row.eventId] : [])));
      const insertedRowIds = new Map(inserted.map((row) => [row.eventId, row.id]));
      const freshEvents = events.filter((event) => insertedIds.has(event.eventId));
      const freshRows = rows
        .filter((row) => insertedIds.has(row.eventId))
        .map((row) => ({ ...row, id: insertedRowIds.get(row.eventId)! }));
      if (site?.dailyEventQuota != null && freshEvents.length > 0) {
        const quota = await checkAndConsumeSiteQuota(site.id, site.dailyEventQuota, freshEvents.length);
        if (!quota.allowed) throw new SiteQuotaExceededError();
        consumedQuotaCount = freshEvents.length;
      }
      await reqCtx.onPersisted?.(tx, [...insertedIds]);
      await upsertSessions(tx, freshRows, {
        tenantId,
        userId: identityCtx.userId,
        memberId: identityCtx.memberId,
        username: displayName,
        env,
        geo,
      });
      await upsertUserProfiles(tx, freshRows, {
        identityType,
        userId: identityCtx.userId,
        memberId: identityCtx.memberId,
        displayName,
      });
      const today = formatDate(receivedAt);
      const pastDates = [...new Set(freshRows.map((row) => formatDate(row.createdAt)).filter((date) => date < today))];
      if (pastDates.length) await invalidateAnalyticsRollupDates(tx, tenantId, pastDates);
      return freshEvents;
    });
  } catch (err) {
    if (err instanceof SiteQuotaExceededError && site) {
      await recordSiteRejection(site, events, 'quota_exceeded');
      const result = rejectBatch('quota_exceeded');
      recordIngestDiagnosticsBestEffort({
        tenantId,
        site,
        rawEvents: input,
        results: result.results,
        receivedAt,
        hasAdmin: !!user,
        hasMember: !!member,
      });
      return result;
    }
    if (site && consumedQuotaCount > 0) await refundSiteQuota(site.id, consumedQuotaCount);
    throw err;
  }
  reqCtx.onInserted?.(insertedEvents.map((event) => event.eventId));
  if (governed.pendingSchemaIssues.length > 0) {
    // 只对真正新鲜落库（未被 onConflictDoNothing 去重）的事件计入质量问题，避免重放批次重复计数
    const freshEventIds = new Set(insertedEvents.map((e) => e.eventId));
    const freshPending = governed.pendingSchemaIssues.filter(
      (p) => p.event.eventId && freshEventIds.has(p.event.eventId),
    );
    await Promise.allSettled(
      freshPending.map((p) => recordSchemaIssues(p.tenantId, p.event.eventName as string, p.issues)),
    );
  }
  if (insertedEvents.length === 0) {
    const result = receipt();
    recordIngestDiagnosticsBestEffort({
      tenantId,
      site,
      rawEvents: input,
      results: result.results,
      receivedAt,
      hasAdmin: !!user,
      hasMember: !!member,
    });
    return result;
  }

  // 回溯身份合并：$identify 落库后，把该匿名 ID 的历史事件 / 会话 / 画像并入权威身份。
  // best-effort：失败仅记日志，下次 identify 幂等重试，不阻塞采集响应。
  if (user || member) {
    const identifyAnonIds = [
      ...new Set(
        insertedEvents.filter((e) => e.eventType === 'identify' && e.anonymousId).map((e) => e.anonymousId as string),
      ),
    ];
    if (identifyAnonIds.length > 0) {
      const canonical = member ? `m:${member.memberId}` : `u:${user!.userId}`;
      const bindings: IdentityBinding[] = identifyAnonIds.map((anonymousId) => ({
        tenantId,
        anonymousId,
        distinctId: canonical,
        identityType: member ? 'member' : 'admin',
        userId: user?.userId ?? null,
        memberId: member?.memberId ?? null,
        displayName,
      }));
      void processIdentityBindings(bindings);
    }
  }

  // 事件字典登记（best-effort，不阻塞）
  void touchEventMeta(insertedEvents, tenantId).catch(() => {
    /* ignore */
  });
  notifyIngest(tenantId, insertedEvents.length);
  const result = receipt(new Set(insertedEvents.map((event) => event.eventId)));
  recordIngestDiagnosticsBestEffort({
    tenantId,
    site,
    rawEvents: input,
    results: result.results,
    receivedAt,
    hasAdmin: !!user,
    hasMember: !!member,
  });
  return result;
}

// 实时看板推送：按租户分别节流广播「有新事件」信号，前端收到后即时刷新（轮询兜底仍在）
const lastIngestBroadcastAt = new Map<string, number>();
const INGEST_BROADCAST_MIN_INTERVAL_MS = 5000;

function notifyIngest(tenantId: number | null, count: number): void {
  const nowMs = Date.now();
  const scopeKey = tenantId == null ? 'platform' : String(tenantId);
  if (nowMs - (lastIngestBroadcastAt.get(scopeKey) ?? 0) < INGEST_BROADCAST_MIN_INTERVAL_MS) return;
  lastIngestBroadcastAt.set(scopeKey, nowMs);
  try {
    broadcastScoped(tenantId, { type: 'analytics:ingest', payload: { count } });
  } catch {
    /* ignore */
  }
}

async function upsertSessions(
  executor: DbExecutor,
  rows: IngestEventRow[],
  ctx: {
    tenantId: number | null;
    userId: number | null;
    memberId: number | null;
    username: string | null;
    env: ReturnType<typeof parseClientEnv>;
    geo: ReturnType<typeof lookupIpGeo>;
  },
): Promise<void> {
  interface Agg {
    events: number;
    pageviews: number;
    first: IngestEventRow;
    last: IngestEventRow;
    allTest: boolean;
  }
  const bySession = new Map<string, Agg>();
  const eventOrder = (a: IngestEventRow, b: IngestEventRow) =>
    a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id;
  for (const r of rows) {
    const cur = bySession.get(r.sessionId) ?? { events: 0, pageviews: 0, first: r, last: r, allTest: true };
    cur.events += 1;
    if (r.eventType === 'page_view') cur.pageviews += 1;
    if (!r.isTest) cur.allTest = false;
    if (eventOrder(r, cur.first) < 0) cur.first = r;
    if (eventOrder(r, cur.last) > 0) cur.last = r;
    bySession.set(r.sessionId, cur);
  }

  const values = [...bySession].map(([sessionId, s]) => ({
    tenantId: ctx.tenantId,
    sessionId,
    distinctId: s.first.distinctId,
    userId: ctx.userId,
    username: ctx.username,
    memberId: ctx.memberId,
    source: s.first.source,
    appId: s.first.appId,
    environment: s.first.environment,
    siteId: s.first.siteId,
    isTest: s.allTest,
    startedAt: s.first.createdAt,
    endedAt: s.last.createdAt,
    firstEventId: s.first.id,
    lastEventId: s.last.id,
    durationMs: Math.min(2_147_483_647, s.last.createdAt.getTime() - s.first.createdAt.getTime()),
    pageCount: s.pageviews,
    eventCount: s.events,
    entryPage: s.first.pagePath,
    exitPage: s.last.pagePath,
    referrer: s.first.referrer,
    utmSource: s.first.utmSource,
    browser: ctx.env.browser,
    os: ctx.env.os,
    deviceType: ctx.env.deviceType,
    country: ctx.geo.country,
    region: ctx.geo.region,
    isBounce: s.pageviews <= 1,
  }));
  if (values.length === 0) return;

  // 事件时间与库内事件序号共同确定入口、出口，批次乱序或同毫秒不会改变归属。
  const earlier = sql`(excluded.started_at, excluded.first_event_id) < (${analyticsSessions.startedAt}, coalesce(${analyticsSessions.firstEventId}, 2147483647))`;
  const later = sql`(excluded.ended_at, excluded.last_event_id) > (${analyticsSessions.endedAt}, coalesce(${analyticsSessions.lastEventId}, 0))`;
  await executor
    .insert(analyticsSessions)
    .values(values)
    .onConflictDoUpdate({
      target: [analyticsSessions.tenantId, analyticsSessions.sessionId],
      set: {
        startedAt: sql`LEAST(${analyticsSessions.startedAt}, excluded.started_at)`,
        endedAt: sql`GREATEST(${analyticsSessions.endedAt}, excluded.ended_at)`,
        firstEventId: sql`case when ${earlier} then excluded.first_event_id else ${analyticsSessions.firstEventId} end`,
        lastEventId: sql`case when ${later} then excluded.last_event_id else ${analyticsSessions.lastEventId} end`,
        entryPage: sql`case when ${earlier} then excluded.entry_page else ${analyticsSessions.entryPage} end`,
        exitPage: sql`case when ${later} then excluded.exit_page else ${analyticsSessions.exitPage} end`,
        referrer: sql`case when ${earlier} then excluded.referrer else ${analyticsSessions.referrer} end`,
        utmSource: sql`case when ${earlier} then excluded.utm_source else ${analyticsSessions.utmSource} end`,
        source: sql`case when ${earlier} then excluded.source else ${analyticsSessions.source} end`,
        appId: sql`case when ${earlier} then excluded.app_id else ${analyticsSessions.appId} end`,
        environment: sql`case when ${earlier} then excluded.environment else ${analyticsSessions.environment} end`,
        siteId: sql`COALESCE(${analyticsSessions.siteId}, excluded.site_id)`,
        isTest: sql`${analyticsSessions.isTest} AND excluded.is_test`,
        pageCount: sql`${analyticsSessions.pageCount} + excluded.page_count`,
        eventCount: sql`${analyticsSessions.eventCount} + excluded.event_count`,
        durationMs: sql`LEAST(2147483647, EXTRACT(EPOCH FROM (GREATEST(${analyticsSessions.endedAt}, excluded.ended_at) - LEAST(${analyticsSessions.startedAt}, excluded.started_at))) * 1000)::integer`,
        isBounce: sql`(${analyticsSessions.pageCount} + excluded.page_count) <= 1`,
        userId: sql`COALESCE(${analyticsSessions.userId}, excluded.user_id)`,
        username: sql`COALESCE(${analyticsSessions.username}, excluded.username)`,
        memberId: sql`COALESCE(${analyticsSessions.memberId}, excluded.member_id)`,
        distinctId: sql`case when ${analyticsSessions.userId} is null and ${analyticsSessions.memberId} is null
          and (excluded.user_id is not null or excluded.member_id is not null)
          then excluded.distinct_id else ${analyticsSessions.distinctId} end`,
      },
    });
}

/**
 * 统一用户画像 upsert（tenant + distinctId 唯一）。
 *
 * 唯一索引为表达式索引（coalesce(tenant_id, 0), distinct_id），Drizzle 的
 * onConflictDoUpdate 难以直接指定该 target；改用「插入忽略冲突 + 逐条更新」，
 * 竞态安全：并发请求即使同时插入也不会因唯一键冲突而报错，更新语句在插入是否
 * 命中冲突的两种情形下都会执行，保证画像最终一致。
 */
async function upsertUserProfiles(
  executor: DbExecutor,
  rows: IngestEventRow[],
  identity: {
    identityType: AnalyticsIdentityType;
    userId: number | null;
    memberId: number | null;
    displayName: string | null;
  },
): Promise<void> {
  // 首事件优先：同一批次同一 distinctId 只取第一条事件的平台字段写入画像属性
  const byDistinct = new Map<string, { first: IngestEventRow; last: Date; allTest: boolean }>();
  for (const row of rows) {
    const existing = byDistinct.get(row.distinctId);
    if (!existing) {
      byDistinct.set(row.distinctId, { first: row, last: row.createdAt, allTest: row.isTest });
    } else {
      if (row.createdAt < existing.first.createdAt) existing.first = row;
      if (row.createdAt > existing.last) existing.last = row.createdAt;
      if (!row.isTest) existing.allTest = false;
    }
  }
  if (byDistinct.size === 0) return;

  const values: ProfileUpsertInput[] = [...byDistinct.values()].map(({ first: row, last, allTest }) => ({
    tenantId: row.tenantId,
    distinctId: row.distinctId,
    identityType: identity.identityType,
    userId: identity.userId,
    memberId: identity.memberId,
    displayName: identity.displayName,
    firstSeenAt: row.createdAt,
    lastSeenAt: last,
    isTest: allTest,
    properties: { source: row.source, appId: row.appId, environment: row.environment } as Record<string, unknown>,
  }));

  await upsertUserProfilesBatch(executor, values);
}
