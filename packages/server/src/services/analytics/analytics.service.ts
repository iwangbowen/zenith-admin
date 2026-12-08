import { and, asc, eq, gte, lt, lte, isNotNull, sql, countDistinct, desc, inArray, type SQL } from 'drizzle-orm';
import { type PgColumn } from 'drizzle-orm/pg-core';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { buildListResult } from '../../lib/list-query';
import { userEvents, analyticsSessions, analyticsDailyRollup, analyticsUserProfiles, analyticsSites } from '../../db/schema';
import type { DbExecutor, DbTransaction } from '../../db/types';
import type { PaginationQuery, QueryOutputOf } from '@zenith/shared/core';
import type { TrackEventInput, AnalyticsEventSource, AnalyticsIdentityType, AnalyticsDeviceType, AnalyticsEnvironment, AnalyticsIngestReceipt } from '@zenith/shared/analytics';
import { ANALYTICS_RAGE_CLICK_EVENT, ANALYTICS_PATH_EXIT_PAGE, analyticsContract, allowsAnalyticsCollection, allowsAnalyticsEvent, redactAnalyticsText, stripAnalyticsUrl, ANALYTICS_SERVER_PAYMENT_EVENT_NAMES, ANALYTICS_SERVER_WORKFLOW_EVENT_NAMES, ANALYTICS_SERVER_MEMBER_EVENT_NAMES, ANALYTICS_SERVER_SHORTLINK_EVENT_NAMES, isAnalyticsTestEvent, ANALYTICS_DEVICE_TYPE_LABELS, ANALYTICS_ENVIRONMENT_LABELS } from '@zenith/shared/analytics';
import { currentUserOrNull } from '../../lib/context';
import { currentMemberOrNull } from '../../lib/member-context';
import { exactTenantCondition, tenantScope, getCreateTenantId } from '../../lib/tenant';
import { requireRow } from '../../lib/db-assert';
import { buildWhere, dateRangeConditions, withPagination, keywordCondition } from '../../lib/where-helpers';
import { formatNullableDateTime, formatDateTime, formatDate, APP_TIME_ZONE, parseDateRangeStart, parseDateRangeEnd, startOfRecentDays, startOfDayAgo, buildDateAxis } from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';
import { parseClientEnv, lookupIpGeo, clampDays, clampLimit, startOfDaysAgo, anonymizeIpAddr, resolveIngestPlatformFields } from '../../lib/analytics-helpers';
import { touchEventMeta } from './analytics-event-meta.service';
import { upsertUserProfilesBatch, type ProfileUpsertInput } from './analytics-profile.service';
import { processIdentityBindings, resolveAnonymousMappings, type IdentityBinding } from './analytics-identity.service';
import { evaluateEvents, recordQualityIssue, recordSchemaIssues } from './analytics-governance.service';
import { getIngestPolicy } from './analytics-settings.service';
import { isSiteOriginAllowed, resolveSiteByKey, type ResolvedAnalyticsSite } from './analytics-sites.service';
import { checkAndConsumeSiteQuota, refundSiteQuota } from './analytics-quota.service';
import { rollupTenantScope, invalidateAnalyticsRollupDates } from './analytics-rollup.service';
import { broadcast } from '../../lib/ws-manager';
import { config } from '../../config';
import { invalidExperimentExposures } from './analytics-experiments.service';
import { recordIngestDiagnosticsBestEffort } from './analytics-ingest-diagnostics.service';
import { analyticsEventScope, analyticsSessionScope, analyticsEventScopeFilters, analyticsSessionScopeFilters } from './analytics-scope';
import { rangeUniqueVisitorsSql, dailyUniqueVisitorsSql } from './analytics-unique-visitors';
import logger from '../../lib/logger';

// ════════════════════════════════════════════════════════════════════════════
// 采集（ingest）
// ════════════════════════════════════════════════════════════════════════════

export interface IngestReqCtx { ip: string; ua: string; siteKey?: string | null; origin?: string | null; dnt?: boolean; /** Set only by the signed CMS collector, never request JSON. */ cmsVerified?: boolean; onInserted?: (eventIds: string[]) => void; onRejected?: (reason: string) => void; onPersisted?: (tx: DbTransaction, eventIds: string[]) => Promise<void> }
type NormalizedTrackEvent = TrackEventInput & { eventId: string };
const serverEventNames = new Set<string>([
  ...ANALYTICS_SERVER_PAYMENT_EVENT_NAMES,
  ...ANALYTICS_SERVER_WORKFLOW_EVENT_NAMES,
  ...ANALYTICS_SERVER_MEMBER_EVENT_NAMES,
  ...ANALYTICS_SERVER_SHORTLINK_EVENT_NAMES,
]);
const uniqueVisitors = sql<number>`(COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.distinctId}))
  FILTER (WHERE ${userEvents.distinctId} IS NOT NULL))::int`;
const uniqueEventSessions = sql<number>`(COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.sessionId}))
  FILTER (WHERE ${userEvents.sessionId} IS NOT NULL))::int`;

class SiteQuotaExceededError extends Error {}

export function resolveDistinctId(e: TrackEventInput, userId: number | null, memberId?: number | null): string {
  if (userId != null) return `u:${userId}`;
  if (memberId != null) return `m:${memberId}`;
  if (e.distinctId && !e.distinctId.startsWith('u:') && !e.distinctId.startsWith('m:')) return e.distinctId.slice(0, 64);
  if (e.anonymousId) return e.anonymousId.slice(0, 64);
  return e.sessionId;
}

function firstQualityEventName(events: TrackEventInput[]): string {
  const named = events.find((event) => event.eventName)?.eventName;
  return named ?? events[0]?.eventType ?? 'unknown';
}

async function recordSiteRejection(site: ResolvedAnalyticsSite, events: TrackEventInput[], issueType: 'origin_rejected' | 'quota_exceeded'): Promise<void> {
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

export async function batchInsertEvents(rawEvents: TrackEventInput[], reqCtx: IngestReqCtx): Promise<AnalyticsIngestReceipt> {
  if (rawEvents.length === 0) return { results: [] };
  const input = rawEvents.map(event => {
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
  const site = (reqCtx.cmsVerified || (!user && !member)) ? await resolveSiteByKey(reqCtx.siteKey) : null;
  if (reqCtx.siteKey && !site && !user && !member) return rejectBatch('site_unavailable');
  if (site && !reqCtx.cmsVerified && !isSiteOriginAllowed(reqCtx.origin, site.allowedOrigins)) {
    await recordSiteRejection(site, rawEvents, 'origin_rejected');
    const result = rejectBatch('origin_rejected');
    recordIngestDiagnosticsBestEffort({ tenantId: site.tenantId ?? 0, site, rawEvents: input, results: result.results, receivedAt, hasAdmin: !!user, hasMember: !!member });
    return result;
  }
  const tenantId = user ? getCreateTenantId(user) : member ? (member.tenantId ?? null) : (site?.tenantId ?? null);
  const policy = await getIngestPolicy(tenantId);
  if (!allowsAnalyticsCollection(policy, reqCtx.dnt === true)) {
    const result = rejectBatch('collection_disabled');
    recordIngestDiagnosticsBestEffort({ tenantId, site, rawEvents: input, results: result.results, receivedAt, hasAdmin: !!user, hasMember: !!member });
    return result;
  }
  const candidates = new Map<string, NormalizedTrackEvent>();
  for (const event of input) {
    if (candidates.has(event.eventId) || rejected.has(event.eventId)) continue;
    const pagePath = stripAnalyticsUrl(event.pagePath) || '/';
    const clean = { ...event, pagePath };
    if (!reqCtx.cmsVerified && event.eventName && (serverEventNames.has(event.eventName) || event.eventName.startsWith('cms.'))) {
      rejected.set(event.eventId, 'reserved_event');
    } else if (!reqCtx.cmsVerified && event.ts && (event.ts < receivedAt.getTime() - 24 * 60 * 60_000 || event.ts > receivedAt.getTime() + 5 * 60_000)) {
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
  const invalidExposures = await invalidExperimentExposures([...candidates.values()], tenantId,
    event => resolveDistinctId(event, user?.userId ?? null, member?.memberId ?? null));
  for (const event of invalidExposures) {
    if (!event.eventId) continue;
    candidates.delete(event.eventId);
    rejected.set(event.eventId, 'invalid_experiment_exposure');
  }
  const governed = await evaluateEvents([...candidates.values()], tenantId);
  for (const [eventId, reason] of governed.rejected ?? []) rejected.set(eventId, reason);
  const events: NormalizedTrackEvent[] = governed.accepted.map(event => ({ ...event, eventId: event.eventId! }));
  if (events.length === 0) {
    const result = receipt();
    recordIngestDiagnosticsBestEffort({ tenantId, site, rawEvents: input, results: result.results, receivedAt, hasAdmin: !!user, hasMember: !!member });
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
  const rows = events.map(e => buildIngestRow(e, identityCtx));

  // 前向身份合并：匿名批次中命中 identity_map 的事件，入库前把 distinctId 改写为权威身份，
  // 让同一真人的后续匿名浏览（清了 token 但 anonymousId 未变）直接归属既有身份
  if (!user && !member) {
    const anonIds = [...new Set(rows.map((r) => r.anonymousId).filter((v): v is string => !!v))];
    if (anonIds.length > 0) {
      const mappings = await resolveAnonymousMappings(anonIds, tenantId).catch(() => new Map<string, { distinctId: string }>());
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
      const insertedIds = new Set(inserted.flatMap((row) => row.eventId ? [row.eventId] : []));
      const insertedRowIds = new Map(inserted.map(row => [row.eventId, row.id]));
      const freshEvents = events.filter((event) => insertedIds.has(event.eventId));
      const freshRows = rows.filter((row) => insertedIds.has(row.eventId)).map(row => ({ ...row, id: insertedRowIds.get(row.eventId)! }));
      if (site?.dailyEventQuota != null && freshEvents.length > 0) {
        const quota = await checkAndConsumeSiteQuota(site.id, site.dailyEventQuota, freshEvents.length);
        if (!quota.allowed) throw new SiteQuotaExceededError();
        consumedQuotaCount = freshEvents.length;
      }
      await reqCtx.onPersisted?.(tx, [...insertedIds]);
      await upsertSessions(tx, freshRows, { tenantId, userId: identityCtx.userId, memberId: identityCtx.memberId, username: displayName, env, geo });
      await upsertUserProfiles(tx, freshRows, { identityType, userId: identityCtx.userId, memberId: identityCtx.memberId, displayName });
      const today = formatDate(receivedAt);
      const pastDates = [...new Set(freshRows.map(row => formatDate(row.createdAt)).filter(date => date < today))];
      if (pastDates.length) await invalidateAnalyticsRollupDates(tx, tenantId, pastDates);
      return freshEvents;
    });
  } catch (err) {
    if (err instanceof SiteQuotaExceededError && site) {
      await recordSiteRejection(site, events, 'quota_exceeded');
      const result = rejectBatch('quota_exceeded');
      recordIngestDiagnosticsBestEffort({ tenantId, site, rawEvents: input, results: result.results, receivedAt, hasAdmin: !!user, hasMember: !!member });
      return result;
    }
    if (site && consumedQuotaCount > 0) await refundSiteQuota(site.id, consumedQuotaCount);
    throw err;
  }
  reqCtx.onInserted?.(insertedEvents.map(event => event.eventId));
  if (governed.pendingSchemaIssues.length > 0) {
    // 只对真正新鲜落库（未被 onConflictDoNothing 去重）的事件计入质量问题，避免重放批次重复计数
    const freshEventIds = new Set(insertedEvents.map((e) => e.eventId));
    const freshPending = governed.pendingSchemaIssues.filter(p => p.event.eventId && freshEventIds.has(p.event.eventId));
    await Promise.allSettled(
      freshPending.map((p) => recordSchemaIssues(p.tenantId, p.event.eventName as string, p.issues)),
    );
  }
  if (insertedEvents.length === 0) {
    const result = receipt();
    recordIngestDiagnosticsBestEffort({ tenantId, site, rawEvents: input, results: result.results, receivedAt, hasAdmin: !!user, hasMember: !!member });
    return result;
  }

  // 回溯身份合并：$identify 落库后，把该匿名 ID 的历史事件 / 会话 / 画像并入权威身份。
  // best-effort：失败仅记日志，下次 identify 幂等重试，不阻塞采集响应。
  if (user || member) {
    const identifyAnonIds = [...new Set(
      insertedEvents
        .filter((e) => e.eventType === 'identify' && e.anonymousId)
        .map((e) => e.anonymousId as string),
    )];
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
  void touchEventMeta(insertedEvents, tenantId).catch(() => { /* ignore */ });
  notifyIngest(insertedEvents.length);
  const result = receipt(new Set(insertedEvents.map(event => event.eventId)));
  recordIngestDiagnosticsBestEffort({ tenantId, site, rawEvents: input, results: result.results, receivedAt, hasAdmin: !!user, hasMember: !!member });
  return result;
}

// 实时看板推送：节流广播「有新事件」信号，前端收到后即时刷新（轮询兜底仍在）
let lastIngestBroadcastAt = 0;
const INGEST_BROADCAST_MIN_INTERVAL_MS = 5000;

function notifyIngest(count: number): void {
  const nowMs = Date.now();
  if (nowMs - lastIngestBroadcastAt < INGEST_BROADCAST_MIN_INTERVAL_MS) return;
  lastIngestBroadcastAt = nowMs;
  try { broadcast({ type: 'analytics:ingest', payload: { count } }); } catch { /* ignore */ }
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
  const eventOrder = (a: IngestEventRow, b: IngestEventRow) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id;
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
  identity: { identityType: AnalyticsIdentityType; userId: number | null; memberId: number | null; displayName: string | null },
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

// ════════════════════════════════════════════════════════════════════════════
// 概览 / 趋势
// ════════════════════════════════════════════════════════════════════════════

function pctDelta(cur: number, prev: number): number | null {
  if (prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

export interface OverviewRangeInput { days?: unknown; startDate?: string; endDate?: string; siteId?: number; appId?: string; environment?: AnalyticsEnvironment }

/** 概览和趋势共享同一组业务日及环比日。 */
function resolveRange(input: OverviewRangeInput) {
  const days = clampDays(input.days, 30);
  const today = formatDate(new Date());
  if (!!input.startDate !== !!input.endDate) throw new HTTPException(400, { message: '请选择完整的统计日期区间' });
  const dates = input.startDate && input.endDate
    ? dateAxisRange(input.startDate, input.endDate < today ? input.endDate : today)
    : dateAxis(days);
  if (dates.length === 0) throw new HTTPException(400, { message: '统计日期区间无效' });
  const previousStart = new Date(Date.parse(dates[0]) - dates.length * DAY_MS).toISOString().slice(0, 10);
  const prevDates = buildDateAxis(previousStart, dates.length);
  const start = parseDateRangeStart(dates[0])!;
  const last = dates.at(-1)!;
  const endExclusive = last === today ? new Date() : new Date(parseDateRangeEnd(last)!.getTime() + 1);
  return { start, endExclusive, prevStart: parseDateRangeStart(previousStart)!, dates, prevDates };
}

/**
 * 带站点 / 应用 / 环境范围的新用户：按该范围内首次事件时间判断，避免画像全局口径污染筛选结果。
 *
 * 1M 事件 / 90 天压测：全历史 `MIN(created_at)` 约 0.25–0.30s；改为“窗口扫描 + NOT EXISTS”
 * 会为每个用户增加一次历史探测，反而约 0.67s。因此保留全历史聚合；到 10M 级或
 * 单用户事件密度显著上升时再评估按范围维护首见时间表。
 */
async function countScopedNewUsers(start: Date, end: Date, scope: OverviewRangeInput): Promise<number> {
  const where = buildWhere(
    ...analyticsEventScopeFilters(scope),
    isNotNull(userEvents.distinctId),
    analyticsEventScope(),
  );
  const rows = (await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM (
      SELECT ${userEvents.tenantId} AS tenant_id, ${userEvents.distinctId} AS distinct_id, MIN(${userEvents.createdAt}) AS first_at
      FROM ${userEvents}
      WHERE ${where}
      GROUP BY 1, 2
    ) u
    WHERE u.first_at >= ${start.toISOString()}::timestamptz
      AND u.first_at < ${end.toISOString()}::timestamptz
  `)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

export async function getOverview(input: OverviewRangeInput) {
  const { start, endExclusive, prevStart } = resolveRange(input);
  const now = new Date();
  const scoped = Boolean(input.siteId || input.appId || input.environment);

  const evScope = (s: Date, e: Date) =>
    buildWhere(and(gte(userEvents.createdAt, s), lt(userEvents.createdAt, e)), ...analyticsEventScopeFilters(input), analyticsEventScope());
  const sessScope = (s: Date, e: Date) =>
    buildWhere(and(gte(analyticsSessions.startedAt, s), lt(analyticsSessions.startedAt, e)), ...analyticsSessionScopeFilters(input), analyticsSessionScope());

  const eventAgg = (s: Date, e: Date) => {
    const where = evScope(s, e);
    return db
      .select({
        pv: sql<number>`COUNT(*) FILTER (WHERE ${userEvents.eventType} = 'page_view')::int`,
        uv: rangeUniqueVisitorsSql(where!),
        events: sql<number>`COUNT(*)::int`,
      })
      .from(userEvents)
      .where(where);
  };

  const sessionAgg = (s: Date, e: Date) =>
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        bounce: sql<number>`COUNT(*) FILTER (WHERE ${analyticsSessions.isBounce})::int`,
        avgDuration: sql<number | null>`AVG(${analyticsSessions.durationMs})::int`,
        avgPages: sql<number | null>`AVG(${analyticsSessions.pageCount})::numeric(10,2)`,
      })
      .from(analyticsSessions)
      .where(sessScope(s, e));

  const [cur, prev, sessCur, sessPrevRows, newUsers, activeRow] = await Promise.all([
    eventAgg(start, endExclusive),
    eventAgg(prevStart, start),
    sessionAgg(start, endExclusive),
    sessionAgg(prevStart, start),
    scoped
      ? countScopedNewUsers(start, endExclusive, input)
      : db.$count(analyticsUserProfiles, buildWhere(
          gte(analyticsUserProfiles.firstSeenAt, start), lt(analyticsUserProfiles.firstSeenAt, endExclusive),
          eq(analyticsUserProfiles.isTest, false),
          tenantScope(analyticsUserProfiles),
        )),
    db
      .select({ n: uniqueVisitors })
      .from(userEvents)
      .where(buildWhere(gte(userEvents.createdAt, new Date(now.getTime() - 5 * 60_000)), ...analyticsEventScopeFilters(input), analyticsEventScope())),
  ]);

  const c = cur[0];
  const p = prev[0];
  const sc = sessCur[0];
  const bounceRate = sc.total > 0 ? Math.round((Number(sc.bounce) / Number(sc.total)) * 1000) / 10 : 0;

  // 上一周期跳出率
  const [sessPrev] = sessPrevRows;
  const prevBounce = Number(sessPrev.total) > 0 ? (Number(sessPrev.bounce) / Number(sessPrev.total)) * 100 : 0;

  return {
    pv: Number(c.pv),
    uv: Number(c.uv),
    sessions: Number(sc.total),
    events: Number(c.events),
    newUsers,
    avgSessionMs: Number(sc.avgDuration ?? 0),
    bounceRate,
    avgPagesPerSession: Number(sc.avgPages ?? 0),
    pvDelta: pctDelta(Number(c.pv), Number(p.pv)),
    uvDelta: pctDelta(Number(c.uv), Number(p.uv)),
    sessionsDelta: pctDelta(Number(sc.total), Number(sessPrev.total)),
    bounceRateDelta: Math.round((bounceRate - prevBounce) * 10) / 10,
    activeNow: Number(activeRow[0]?.n ?? 0),
  };
}

const DAY_MS = 86_400_000;

/**
 * 近 5 分钟活跃的登录管理员数（与实时看板 activeNow 同窗口，只数登录用户）。
 * 供首页 dashboard「当前在线」使用，替代 Redis 令牌会话计数
 * （令牌会话在重复登录/未登出时持续累积，数值与真实在线严重背离）。
 */
export async function getActiveAdminUserCount(): Promise<number> {
  const [row] = await db
    .select({ n: countDistinct(userEvents.userId) })
    .from(userEvents)
    .where(buildWhere(
      and(gte(userEvents.createdAt, new Date(Date.now() - 5 * 60_000)), isNotNull(userEvents.userId)),
      analyticsEventScope(),
    ));
  return Number(row?.n ?? 0);
}

/** 分析范围下拉：站点列表 + 事件中实际出现的应用 ID（不需要数据分析明细权限）。 */
export async function getScopeOptions() {
  const [sites, appRows] = await Promise.all([
    db.select({ id: analyticsSites.id, name: analyticsSites.name, appId: analyticsSites.appId })
      .from(analyticsSites)
      .where(tenantScope(analyticsSites))
      .orderBy(analyticsSites.name)
      .limit(200),
    db.select({ appId: userEvents.appId })
      .from(userEvents)
      .where(analyticsEventScope())
      .groupBy(userEvents.appId)
      .orderBy(userEvents.appId)
      .limit(100),
  ]);
  return {
    sites,
    appIds: [...new Set([...sites.map((site) => site.appId), ...appRows.map((row) => row.appId)])].sort(),
  };
}

export function dateAxis(days: number): string[] {
  return buildDateAxis(startOfRecentDays(days), days);
}

const TREND_METRICS = ['pv', 'uv', 'sessions', 'events'] as const;
type TrendMetric = (typeof TREND_METRICS)[number];
type TrendPoint = Record<TrendMetric, number>;

/** 起止日期（含端点）展开为日期轴，超长自动截断。 */
function dateAxisRange(startDate: string, endDate: string, maxDays = 365): string[] {
  const start = parseDateRangeStart(startDate);
  const end = parseDateRangeStart(endDate);
  if (!start || !end || end < start) return [];
  const n = (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS + 1;
  if (n > maxDays) throw new HTTPException(400, { message: `统计日期最多 ${maxDays} 天` });
  return buildDateAxis(start, n);
}

/** 按日期轴取每日指标：历史完整日读预聚合，今天与缺失日期回退原始表。 */
async function trendPointsForDates(dates: string[], scope?: { siteId?: number; appId?: string; environment?: AnalyticsEnvironment }): Promise<Map<string, TrendPoint>> {
  const byDay = new Map<string, TrendPoint>();
  if (dates.length === 0) return byDay;
  const today = formatDate(new Date());
  const endExclusive = dates.at(-1) === today ? new Date() : new Date(parseDateRangeEnd(dates.at(-1)!)!.getTime() + 1);
  const scoped = Boolean(scope?.siteId || scope?.appId || scope?.environment);

  const rollupScope = rollupTenantScope();
  // 平台合计可能包含不同租户的缺失日期，按原始事实计算完整结果；站点/应用/环境筛选无法走 overall 聚合。
  const rollupRows = scoped || (config.multiTenantMode && !rollupScope) ? [] : await db
    .select({
      statDate: analyticsDailyRollup.statDate,
      metric: analyticsDailyRollup.metric,
      value: sql<number>`SUM(${analyticsDailyRollup.value})`,
    })
    .from(analyticsDailyRollup)
    .where(buildWhere(
      and(
        eq(analyticsDailyRollup.dimType, 'overall'),
        gte(analyticsDailyRollup.statDate, dates[0]),
        lte(analyticsDailyRollup.statDate, dates[dates.length - 1]),
        inArray(analyticsDailyRollup.metric, [...TREND_METRICS]),
      ),
      rollupScope,
    ))
    .groupBy(analyticsDailyRollup.statDate, analyticsDailyRollup.metric);

  for (const r of rollupRows) {
    const item = byDay.get(r.statDate) ?? { pv: 0, uv: 0, sessions: 0, events: 0 };
    item[r.metric as TrendMetric] = Number(r.value);
    byDay.set(r.statDate, item);
  }

  const missing = dates.filter((d) => d === today || !byDay.has(d));
  if (missing.length > 0) {
    const rawStart = parseDateRangeStart(missing[0]) ?? new Date();
    const where = buildWhere(
      and(gte(userEvents.createdAt, rawStart), lt(userEvents.createdAt, endExclusive)),
      ...analyticsEventScopeFilters(scope ?? {}),
      analyticsEventScope(),
    );
    const missingSet = new Set(missing);
    // UV 单独做「日 + tenant + distinct」哈希聚合：与 PV/事件数混在一个 Aggregate 时
    // 会退化为排序聚合，30 天范围需要排序数十万字符串。tenant_id 保留在分组里，
    // 与 uniqueVisitors 的平台跨租户口径一致。
    const [rows, uvRows, sessions] = await Promise.all([
      db
        .select({
          day: localDate(userEvents.createdAt),
          pv: sql<number>`COUNT(*) FILTER (WHERE ${userEvents.eventType} = 'page_view')::int`,
          events: sql<number>`COUNT(*)::int`,
        })
        .from(userEvents)
        .where(where)
        .groupBy(sql`1`),
      db.execute(dailyUniqueVisitorsSql(where!)) as unknown as Promise<Array<{ day: string; uv: number }>>,
      db.select({ day: localDate(analyticsSessions.startedAt), n: sql<number>`COUNT(*)::int` })
        .from(analyticsSessions)
        .where(buildWhere(
          gte(analyticsSessions.startedAt, rawStart),
          lt(analyticsSessions.startedAt, endExclusive),
          ...analyticsSessionScopeFilters(scope ?? {}),
          analyticsSessionScope(),
        ))
        .groupBy(sql`1`),
    ]);

    for (const r of rows) {
      if (!missingSet.has(r.day)) continue;
      byDay.set(r.day, { pv: Number(r.pv), uv: 0, sessions: 0, events: Number(r.events) });
    }
    for (const r of uvRows) {
      if (!missingSet.has(r.day)) continue;
      const item = byDay.get(r.day) ?? { pv: 0, uv: 0, sessions: 0, events: 0 };
      byDay.set(r.day, { ...item, uv: Number(r.uv) });
    }
    for (const r of sessions) {
      if (!missingSet.has(r.day)) continue;
      const item = byDay.get(r.day) ?? { pv: 0, uv: 0, sessions: 0, events: 0 };
      byDay.set(r.day, { ...item, sessions: Number(r.n) });
    }
  }
  return byDay;
}

function buildTrendSeries(dates: string[], byDay: Map<string, TrendPoint>) {
  const pick = (key: TrendMetric) => dates.map((d) => Number(byDay.get(d)?.[key] ?? 0));
  return [
    { key: 'pv', name: '浏览量(PV)', data: pick('pv') },
    { key: 'uv', name: '访客数(UV)', data: pick('uv') },
    { key: 'sessions', name: '会话数', data: pick('sessions') },
    { key: 'events', name: '事件数', data: pick('events') },
  ];
}

export interface TrendsInput { days?: unknown; startDate?: string; endDate?: string; compare?: boolean; siteId?: number; appId?: string; environment?: AnalyticsEnvironment }

export async function getTrends(input: TrendsInput) {
  const { dates, prevDates } = resolveRange(input);

  const byDay = await trendPointsForDates(dates, input);
  const result: {
    dates: string[];
    series: ReturnType<typeof buildTrendSeries>;
    compare?: { dates: string[]; series: ReturnType<typeof buildTrendSeries> };
  } = { dates, series: buildTrendSeries(dates, byDay) };

  if (input.compare) {
    const prevByDay = await trendPointsForDates(prevDates, input);
    result.compare = { dates: prevDates, series: buildTrendSeries(prevDates, prevByDay) };
  }
  return result;
}

// ════════════════════════════════════════════════════════════════════════════
// 页面停留 / 功能使用 / 热力图 / 用户统计
// ════════════════════════════════════════════════════════════════════════════

/**
 * 分组总数：分页列表的 total 必须是**分组后的行数**，而不是 db.$count 的原始事件数。
 * 直接用事件数会让页码算多出十几倍，翻到后面全是空页。
 */
async function countGroups(groupExpr: SQL, where?: SQL): Promise<number> {
  const rows = (await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM (
      SELECT 1 FROM ${userEvents} ${where ? sql`WHERE ${where}` : sql``} GROUP BY ${groupExpr}
    ) g
  `)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

function countDistinctGroups(column: PgColumn, where?: SQL): Promise<number> {
  return countGroups(sql`${column}`, where);
}

export async function getPageStats(q: QueryOutputOf<typeof analyticsContract.pageStats>) {
  const days = clampDays(q.days, 30);
  const { page, pageSize } = q;
  const start = startOfDaysAgo(days);
  const where = buildWhere(
    and(eq(userEvents.eventType, 'page_leave'), isNotNull(userEvents.durationMs), gte(userEvents.createdAt, start)),
    analyticsEventScope(),
  );

  const pageStatsMetrics = {
    visits: sql<number>`COUNT(*)::integer`,
    avgMs: sql<number | null>`ROUND(AVG(${userEvents.durationMs}))::integer`,
    medianMs: sql<number | null>`(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${userEvents.durationMs}))::integer`,
    p90Ms: sql<number | null>`(PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY ${userEvents.durationMs}))::integer`,
  };
  const pageStatsOrder = q.sortBy
    ? sql`${pageStatsMetrics[q.sortBy]} ${q.sortOrder === 'asc' ? sql`ASC` : sql`DESC`} NULLS LAST`
    : sql`COUNT(*) DESC`;

  const [rows, totals, total] = await Promise.all([
    withPagination(
      db
        .select({
          pagePath: userEvents.pagePath,
          pageTitle: sql<string | null>`MAX(${userEvents.pageTitle})`,
          ...pageStatsMetrics,
        })
        .from(userEvents)
        .where(where)
        .groupBy(userEvents.pagePath)
        .orderBy(pageStatsOrder, userEvents.pagePath).$dynamic(),
      page,
      pageSize,
    ),
    db
      .select({
        totalVisits: sql<number>`COUNT(*)::int`,
        avgDwellMs: sql<number | null>`ROUND(AVG(${userEvents.durationMs}))::int`,
      })
      .from(userEvents)
      .where(where),
    countDistinctGroups(userEvents.pagePath, where),
  ]);

  const list = rows.map((r) => ({
    pagePath: r.pagePath,
    pageTitle: r.pageTitle,
    visits: Number(r.visits),
    avgMs: r.avgMs == null ? null : Number(r.avgMs),
    medianMs: r.medianMs == null ? null : Number(r.medianMs),
    p90Ms: r.p90Ms == null ? null : Number(r.p90Ms),
  }));
  return {
    list,
    total,
    page,
    pageSize,
    totalVisits: Number(totals[0]?.totalVisits ?? 0),
    avgDwellMs: totals[0]?.avgDwellMs == null ? null : Number(totals[0].avgDwellMs),
  };
}

export async function getFeatureStats(q: QueryOutputOf<typeof analyticsContract.featureStats>) {
  const days = clampDays(q.days, 30);
  const { page, pageSize } = q;
  const start = startOfDaysAgo(days);
  const where = buildWhere(
    eq(userEvents.eventType, 'feature_use'),
    isNotNull(userEvents.elementKey),
    gte(userEvents.createdAt, start),
    q.pagePath ? eq(userEvents.pagePath, q.pagePath) : undefined,
    analyticsEventScope(),
  );

  const [rows, totalEvents, total] = await Promise.all([
    withPagination(
      db
        .select({
          pagePath: userEvents.pagePath,
          elementKey: sql<string>`MAX(${userEvents.elementKey})`,
          elementLabel: sql<string | null>`MAX(${userEvents.elementLabel})`,
          componentArea: sql<string | null>`MAX(${userEvents.componentArea})`,
          count: sql<number>`COUNT(*)::integer`,
        })
        .from(userEvents)
        .where(where)
        .groupBy(userEvents.pagePath, userEvents.elementKey)
        .orderBy(q.sortBy === 'count' && q.sortOrder === 'asc' ? sql`COUNT(*) ASC` : sql`COUNT(*) DESC`, userEvents.pagePath, userEvents.elementKey).$dynamic(),
      page,
      pageSize,
    ),
    db.$count(userEvents, where),
    countGroups(sql`${userEvents.pagePath}, ${userEvents.elementKey}`, where),
  ]);

  const list = rows.map((r) => ({
    pagePath: r.pagePath,
    elementKey: r.elementKey,
    elementLabel: r.elementLabel,
    componentArea: r.componentArea,
    count: Number(r.count),
  }));
  return { list, total, page, pageSize, totalEvents };
}

const HEATMAP_EVENT_TYPES = ['area_click', 'feature_use'] as const;
const HEATMAP_BINS = 50;
const HEATMAP_BIN_SIZE = 100 / HEATMAP_BINS;
const HEATMAP_TOP_ELEMENT_LIMIT = 10;
const HEATMAP_RAGE_CLICK_LIMIT = 10;

export interface HeatmapQuery {
  pagePath: string;
  componentArea?: string;
  days?: number;
  deviceType?: AnalyticsDeviceType;
  source?: AnalyticsEventSource;
  siteId?: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
}

export async function getHeatmapData(q: HeatmapQuery) {
  const days = clampDays(q.days, 30);
  const start = startOfDaysAgo(days);
  // 页面级基础条件：设备/来源筛选同时作用于点击落点与挫败点击。
  // 落点坐标是视口百分比，桌面与移动端混算会让分布失真，因此设备筛选是正确性需求而非装饰。
  const pageConditions = [eq(userEvents.pagePath, q.pagePath), gte(userEvents.createdAt, start)];
  if (q.deviceType) pageConditions.push(eq(userEvents.deviceType, q.deviceType));
  if (q.source) pageConditions.push(eq(userEvents.source, q.source));

  // componentArea 为空 = 全页模式：聚合该页所有带坐标的点击（含 autocapture 视口坐标）
  const clickConditions = [
    ...pageConditions,
    inArray(userEvents.eventType, [...HEATMAP_EVENT_TYPES]),
    isNotNull(userEvents.clickX),
    isNotNull(userEvents.clickY),
  ];
  if (q.componentArea) clickConditions.push(eq(userEvents.componentArea, q.componentArea));
  const clickWhere = buildWhere(...clickConditions, ...analyticsEventScopeFilters(q), analyticsEventScope());

  // 元素排行不依赖坐标（与「功能使用」统计同口径）：无坐标的点击也计入榜单，
  // avgX/avgY 仅对有坐标的行取平均（FILTER），全部无坐标时为 null
  const elementConditions = [
    ...pageConditions,
    inArray(userEvents.eventType, [...HEATMAP_EVENT_TYPES]),
    isNotNull(userEvents.elementKey),
  ];
  if (q.componentArea) elementConditions.push(eq(userEvents.componentArea, q.componentArea));
  const elementWhere = buildWhere(...elementConditions, ...analyticsEventScopeFilters(q), analyticsEventScope());

  const binX = sql<number>`LEAST(FLOOR(${userEvents.clickX} / ${HEATMAP_BIN_SIZE}), ${HEATMAP_BINS - 1})::int`;
  const binY = sql<number>`LEAST(FLOOR(${userEvents.clickY} / ${HEATMAP_BIN_SIZE}), ${HEATMAP_BINS - 1})::int`;
  // 分组内出现最多的取值；MODE 对 NULL 的处理依版本而异，显式 FILTER 保证只统计非空行
  const dominant = (col: PgColumn) =>
    sql<string | null>`MODE() WITHIN GROUP (ORDER BY ${col}) FILTER (WHERE ${col} IS NOT NULL)`;
  const dominantLabel = dominant(userEvents.elementLabel);

  const [binRows, totalRows, elementRows, rageRows] = await Promise.all([
    // 分箱在 SQL 侧完成，避免取前 N 行再内存分箱在数据量大时静默丢点。
    // GROUP BY 用序号引用 select 列：drizzle 在 select 与 groupBy 中渲染的列限定不一致，
    // 重复表达式会被 PG 判为「未出现在 GROUP BY 中」（42803）
    db
      .select({
        cx: binX,
        cy: binY,
        value: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        topLabel: dominantLabel,
        topElementKey: dominant(userEvents.elementKey),
        topArea: dominant(userEvents.componentArea),
      })
      .from(userEvents)
      .where(clickWhere)
      .groupBy(sql`1, 2`),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        uniqueSessions: uniqueEventSessions,
      })
      .from(userEvents)
      .where(clickWhere),
    db
      .select({
        elementKey: userEvents.elementKey,
        elementLabel: dominantLabel,
        componentArea: sql<string | null>`MAX(${userEvents.componentArea})`,
        count: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        avgX: sql<number | null>`ROUND(AVG(${userEvents.clickX}) FILTER (WHERE ${userEvents.clickX} IS NOT NULL)::numeric, 1)::float8`,
        avgY: sql<number | null>`ROUND(AVG(${userEvents.clickY}) FILTER (WHERE ${userEvents.clickY} IS NOT NULL)::numeric, 1)::float8`,
      })
      .from(userEvents)
      .where(elementWhere)
      .groupBy(userEvents.elementKey)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(HEATMAP_TOP_ELEMENT_LIMIT),
    // 挫败点击事件不带坐标与区域，只按页面 + 设备/来源筛选
    db
      .select({
        elementKey: userEvents.elementKey,
        elementLabel: dominantLabel,
        count: sql<number>`COUNT(*)::int`,
        uniqueUsers: uniqueVisitors,
        lastAt: sql<Date | null>`MAX(${userEvents.createdAt})`,
      })
      .from(userEvents)
      .where(
        buildWhere(
          and(...pageConditions, eq(userEvents.eventType, 'custom'), eq(userEvents.eventName, ANALYTICS_RAGE_CLICK_EVENT)),
          analyticsEventScope(),
        ),
      )
      .groupBy(userEvents.elementKey)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(HEATMAP_RAGE_CLICK_LIMIT),
  ]);

  // rage click 事件不带坐标，无法直接落到分箱；按主元素 key 关联，把榜单与落点图对上
  const rageElementKeys = new Set(rageRows.map((r) => r.elementKey).filter((key): key is string => !!key));

  const points = binRows.map((r) => {
    const value = Number(r.value);
    const binUsers = Number(r.uniqueUsers);
    return {
      x: Number(r.cx) * HEATMAP_BIN_SIZE + HEATMAP_BIN_SIZE / 2,
      y: Number(r.cy) * HEATMAP_BIN_SIZE + HEATMAP_BIN_SIZE / 2,
      value,
      topLabel: r.topLabel,
      topElementKey: r.topElementKey,
      topArea: r.topArea,
      uniqueUsers: binUsers,
      repeatRate: binUsers > 0 ? Math.round((value / binUsers) * 10) / 10 : 0,
      rage: !!r.topElementKey && rageElementKeys.has(r.topElementKey),
    };
  });

  const total = Number(totalRows[0]?.total ?? 0);
  const uniqueUsers = Number(totalRows[0]?.uniqueUsers ?? 0);
  const uniqueSessions = Number(totalRows[0]?.uniqueSessions ?? 0);

  return {
    pagePath: q.pagePath,
    componentArea: q.componentArea ?? '',
    points,
    total,
    uniqueUsers,
    uniqueSessions,
    avgClicksPerUser: uniqueUsers > 0 ? Math.round((total / uniqueUsers) * 10) / 10 : 0,
    topElements: elementRows.map((r) => ({
      elementKey: r.elementKey ?? '',
      elementLabel: r.elementLabel,
      componentArea: r.componentArea,
      count: Number(r.count),
      uniqueUsers: Number(r.uniqueUsers),
      avgX: r.avgX == null ? null : Number(r.avgX),
      avgY: r.avgY == null ? null : Number(r.avgY),
    })),
    rageClicks: rageRows.map((r) => ({
      elementKey: r.elementKey,
      elementLabel: r.elementLabel,
      count: Number(r.count),
      uniqueUsers: Number(r.uniqueUsers),
      lastAt: formatNullableDateTime(r.lastAt),
    })),
  };
}

export async function getHeatmapPageList(q: QueryOutputOf<typeof analyticsContract.heatmapPages>) {
  const days = clampDays(q.days, 30);
  const start = startOfDaysAgo(days);
  const where = buildWhere(
    and(inArray(userEvents.eventType, [...HEATMAP_EVENT_TYPES]), isNotNull(userEvents.clickX), isNotNull(userEvents.pagePath), gte(userEvents.createdAt, start)),
    analyticsEventScope(),
  );
  const rows = await db
    .select({ pagePath: userEvents.pagePath, pageTitle: sql<string | null>`MAX(${userEvents.pageTitle})`, componentArea: userEvents.componentArea })
    .from(userEvents)
    .where(where)
    .groupBy(userEvents.pagePath, userEvents.componentArea)
    .orderBy(userEvents.pagePath);

  const pageMap = new Map<string, { pagePath: string; pageTitle: string | null; areas: Set<string> }>();
  for (const r of rows) {
    if (!pageMap.has(r.pagePath)) pageMap.set(r.pagePath, { pagePath: r.pagePath, pageTitle: r.pageTitle, areas: new Set() });
    if (r.componentArea) pageMap.get(r.pagePath)!.areas.add(r.componentArea);
  }
  return { pages: Array.from(pageMap.values()).map((p) => ({ pagePath: p.pagePath, pageTitle: p.pageTitle, areas: Array.from(p.areas) })) };
}

export async function getUserStats(q: QueryOutputOf<typeof analyticsContract.userStats>) {
  const days = clampDays(q.days, 30);
  const { page, pageSize } = q;
  const start = startOfDaysAgo(days);
  const where = buildWhere(gte(userEvents.createdAt, start), isNotNull(userEvents.distinctId), ...analyticsEventScopeFilters(q), analyticsEventScope());
  // 聚合指标单点定义：select 投影与 ORDER BY 共用同一表达式，分页在排序后截取
  const userStatsMetrics = {
    totalEvents: sql<number>`COUNT(*)::integer`,
    pageViews: sql<number>`SUM(CASE WHEN ${userEvents.eventType} = 'page_view' THEN 1 ELSE 0 END)::integer`,
    uniquePages: sql<number>`COUNT(DISTINCT ${userEvents.pagePath}) FILTER (WHERE ${userEvents.eventType} = 'page_view')::int`,
    featureUses: sql<number>`SUM(CASE WHEN ${userEvents.eventType} = 'feature_use' THEN 1 ELSE 0 END)::integer`,
    totalDwellMs: sql<number | null>`SUM(CASE WHEN ${userEvents.eventType} = 'page_leave' THEN ${userEvents.durationMs} ELSE NULL END)::bigint`,
    lastActiveAt: sql<Date | null>`MAX(${userEvents.createdAt})`,
  };
  const userStatsOrder = q.sortBy
    ? sql`${userStatsMetrics[q.sortBy]} ${q.sortOrder === 'asc' ? sql`ASC` : sql`DESC`} NULLS LAST`
    : sql`COUNT(*) DESC`;

  return buildListResult({
    page,
    pageSize,
    count: () => db
      .select({
        total: sql<number>`COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.distinctId}))::int`,
      })
      .from(userEvents)
      .where(where)
      .then((r) => Number(r[0]?.total ?? 0)),
    rows: () => withPagination(
      db
        .select({
          tenantId: userEvents.tenantId,
          distinctId: userEvents.distinctId,
          userId: sql<number | null>`COALESCE(MAX(${analyticsUserProfiles.userId}), MAX(${userEvents.userId}))`,
          memberId: sql<number | null>`COALESCE(MAX(${analyticsUserProfiles.memberId}), MAX(${userEvents.memberId}))`,
          username: sql<string | null>`COALESCE(MAX(${analyticsUserProfiles.displayName}), MAX(${userEvents.username}))`,
          ...userStatsMetrics,
        })
        .from(userEvents)
        .leftJoin(analyticsUserProfiles, sql`${analyticsUserProfiles.tenantId} IS NOT DISTINCT FROM ${userEvents.tenantId}
          AND ${analyticsUserProfiles.distinctId} = ${userEvents.distinctId}`)
        .where(where)
        .groupBy(userEvents.tenantId, userEvents.distinctId)
        .orderBy(userStatsOrder, userEvents.tenantId, userEvents.distinctId).$dynamic(),
      page,
      pageSize,
    ),
    map: (r) => ({
      tenantId: r.tenantId,
      distinctId: r.distinctId!,
      memberId: r.memberId,
      userId: r.userId,
      username: r.username,
      totalEvents: Number(r.totalEvents),
      pageViews: Number(r.pageViews),
      uniquePages: Number(r.uniquePages),
      featureUses: Number(r.featureUses),
      totalDwellMs: r.totalDwellMs == null ? null : Number(r.totalDwellMs),
      lastActiveAt: formatNullableDateTime(r.lastActiveAt),
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// 会话列表
// ════════════════════════════════════════════════════════════════════════════

export async function listSessions(q: QueryOutputOf<typeof analyticsContract.sessions>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    keywordCondition(q.username, [analyticsSessions.username]),
    q.deviceType ? eq(analyticsSessions.deviceType, q.deviceType) : undefined,
    analyticsSessionScope(),
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(analyticsSessions, where),
    rows: () => withPagination(db
      .select()
      .from(analyticsSessions)
      .where(where)
      .orderBy(...(q.sortBy
        ? [sql`${q.sortOrder === 'asc' ? asc(analyticsSessions[q.sortBy]) : desc(analyticsSessions[q.sortBy])} nulls last`, desc(analyticsSessions.id)]
        : [desc(analyticsSessions.startedAt), desc(analyticsSessions.id)])).$dynamic(), page, pageSize),
    map: (r) => ({
      id: r.id,
      sessionId: r.sessionId,
      userId: r.userId,
      username: r.username,
      startedAt: formatDateTime(r.startedAt),
      endedAt: formatDateTime(r.endedAt),
      durationMs: r.durationMs,
      pageCount: r.pageCount,
      eventCount: r.eventCount,
      entryPage: r.entryPage,
      exitPage: r.exitPage,
      referrer: r.referrer,
      browser: r.browser,
      os: r.os,
      deviceType: r.deviceType,
      region: r.region,
      isBounce: r.isBounce,
      memberId: r.memberId,
      source: r.source,
      appId: r.appId,
      environment: r.environment,
    }),
  });
}

// ════════════════════════════════════════════════════════════════════════════
// 漏斗 / 留存分析见 analytics-conversion.service.ts（有序转化漏斗 + 双口径留存）
// ════════════════════════════════════════════════════════════════════════════
// 路径分析（页面跳转 Sankey）
// ════════════════════════════════════════════════════════════════════════════

const PATH_LINK_LIMIT_DEFAULT = 30;

/**
 * 路径分析：聚合会话内**全部相邻跳转**（页面级节点）。
 *
 * 不做会话步序锚定 —— 后台 SPA 一个会话常有几十次跳转，按「会话第 N 步」截断会让
 * 除开头几步之外的所有跳转永远不可见。
 *
 * 代价是跳转图天然带环（`/ ⇄ /profile` 互跳），而桑基布局无法表达回边，
 * 因此这里用 DFS 挑出一组反馈弧标记 `cyclic`：图只渲染非回边，明细表仍是完整数据。
 */
export async function getPathAnalysis(input: { days?: number; limit?: number; startPage?: string; siteId?: number; appId?: string; environment?: AnalyticsEnvironment }) {
  const days = clampDays(input.days, 30);
  const limit = clampLimit(input.limit, PATH_LINK_LIMIT_DEFAULT, 100);
  const start = startOfDaysAgo(days);
  // sessionId 为空的事件无法还原会话内顺序，纳入会把不相关访问串成假路径
  const where = buildWhere(
    and(eq(userEvents.eventType, 'page_view'), gte(userEvents.createdAt, start), isNotNull(userEvents.sessionId)),
    analyticsEventScope(),
  )!;

  const rows = (await db.execute(sql`
    WITH seq AS (
      SELECT ${userEvents.tenantId} AS tenant_id, ${userEvents.sessionId} AS session_id,
             ${userEvents.pagePath} AS page_path,
             ROW_NUMBER() OVER (PARTITION BY ${userEvents.tenantId}, ${userEvents.sessionId} ORDER BY ${userEvents.createdAt}, ${userEvents.id}) AS rn,
             LAG(${userEvents.pagePath}) OVER (PARTITION BY ${userEvents.tenantId}, ${userEvents.sessionId} ORDER BY ${userEvents.createdAt}, ${userEvents.id}) AS prev_page
      FROM ${userEvents}
      WHERE ${where}
    ),
    cleaned AS (
      -- 折叠连续重复页面（刷新、局部跳转），否则会产生自环
      SELECT tenant_id, session_id, page_path, rn
      FROM seq
      WHERE prev_page IS NULL OR prev_page <> page_path
    ),
    pairs AS (
      SELECT page_path AS source,
             LEAD(page_path) OVER (PARTITION BY tenant_id, session_id ORDER BY rn) AS next_page
      FROM cleaned
    )
    -- 会话在此结束（next_page 为空）归入退出节点：丢掉这部分流量会让桑基图凭空变细
    SELECT source, COALESCE(next_page, ${ANALYTICS_PATH_EXIT_PAGE}) AS target, COUNT(*)::int AS value
    FROM pairs
    GROUP BY 1, 2
    ORDER BY value DESC, source, target
  `)) as unknown as Array<{ source: string; target: string; value: number }>;

  const allLinks = rows.map((r) => ({ source: r.source, target: r.target, value: Number(r.value) }));
  const scoped = input.startPage ? reachableFrom(allLinks, input.startPage) : allLinks;
  // The page filter defines the visible subgraph; keep the summary card on the same scope.
  const totalTransitions = scoped.reduce((sum, l) => sum + l.value, 0);
  const kept = scoped.slice(0, limit);
  const cyclicSet = findFeedbackArcs(kept);

  const nodeAcc = new Map<string, { id: string; out: number; in: number }>();
  const touch = (id: string) => {
    let node = nodeAcc.get(id);
    if (!node) {
      node = { id, out: 0, in: 0 };
      nodeAcc.set(id, node);
    }
    return node;
  };
  const links = kept.map((l) => {
    touch(l.source).out += l.value;
    touch(l.target).in += l.value;
    return { ...l, cyclic: cyclicSet.has(linkKey(l)) };
  });

  const nodes = [...nodeAcc.values()]
    // 节点体量取进出流量的较大值：入口没有入流、退出没有出流，取和会让两端偏小
    .map((n) => ({ id: n.id, label: n.id, value: Math.max(n.out, n.in) }))
    .sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));

  return {
    nodes,
    links,
    totalTransitions,
    cyclicValue: links.filter((l) => l.cyclic).reduce((sum, l) => sum + l.value, 0),
  };
}

interface RawPathLink { source: string; target: string; value: number }

function linkKey(l: RawPathLink): string {
  return `${l.source}\u0000${l.target}`;
}

/** 从起点页出发按前向边可达的子图（含起点自身的出边） */
function reachableFrom(links: readonly RawPathLink[], startPage: string): RawPathLink[] {
  const outgoing = new Map<string, RawPathLink[]>();
  for (const l of links) {
    const bucket = outgoing.get(l.source);
    if (bucket) bucket.push(l);
    else outgoing.set(l.source, [l]);
  }
  const seen = new Set<string>([startPage]);
  const queue = [startPage];
  const picked: RawPathLink[] = [];
  while (queue.length > 0) {
    for (const l of outgoing.get(queue.shift()!) ?? []) {
      picked.push(l);
      if (!seen.has(l.target)) {
        seen.add(l.target);
        queue.push(l.target);
      }
    }
  }
  return picked;
}

/**
 * 挑一组反馈弧（回边），移除后剩余图必然无环。
 *
 * 用 Eades–Lin–Smyth 贪心：反复摘掉汇点（排到队尾）与源点（排到队头），
 * 都没有时取「出流 − 入流」最大的节点排到队头；最后按该线性序，凡是从后指向前的边即回边。
 *
 * 不用朴素 DFS：像 /analytics/behavior 这种进出都很重的枢纽页会被 DFS 最先访问，
 * 于是所有回指它的边统统变成回边（实测 55 次跳转里被判掉 13 次，近四分之一流量凭空消失）。
 * 贪心序会把枢纽排在中间，两侧的边各自成为前向边。
 */
function findFeedbackArcs(links: readonly RawPathLink[]): Set<string> {
  const remaining = new Set<string>();
  for (const l of links) {
    remaining.add(l.source);
    remaining.add(l.target);
  }

  const outW = new Map<string, number>();
  const inW = new Map<string, number>();
  const recompute = () => {
    outW.clear();
    inW.clear();
    for (const id of remaining) {
      outW.set(id, 0);
      inW.set(id, 0);
    }
    for (const l of links) {
      if (!remaining.has(l.source) || !remaining.has(l.target)) continue;
      outW.set(l.source, (outW.get(l.source) ?? 0) + l.value);
      inW.set(l.target, (inW.get(l.target) ?? 0) + l.value);
    }
  };

  const head: string[] = [];
  const tail: string[] = [];
  while (remaining.size > 0) {
    recompute();
    const sinks = [...remaining].filter((id) => (outW.get(id) ?? 0) === 0);
    if (sinks.length > 0) {
      for (const id of sinks) {
        tail.unshift(id);
        remaining.delete(id);
      }
      continue;
    }
    const sources = [...remaining].filter((id) => (inW.get(id) ?? 0) === 0);
    if (sources.length > 0) {
      for (const id of sources) {
        head.push(id);
        remaining.delete(id);
      }
      continue;
    }
    let best = '';
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const id of remaining) {
      const score = (outW.get(id) ?? 0) - (inW.get(id) ?? 0);
      if (score > bestScore) {
        bestScore = score;
        best = id;
      }
    }
    head.push(best);
    remaining.delete(best);
  }

  const order = new Map([...head, ...tail].map((id, index) => [id, index]));
  const back = new Set<string>();
  for (const l of links) {
    if ((order.get(l.source) ?? 0) >= (order.get(l.target) ?? 0)) back.add(linkKey(l));
  }
  return back;
}

// ════════════════════════════════════════════════════════════════════════════
// 用户行为时间线
// ════════════════════════════════════════════════════════════════════════════

export async function getUserTimeline(input: QueryOutputOf<typeof analyticsContract.userTimeline>) {
  const limit = clampLimit(input.limit, 100, 500);
  const where = buildWhere(
    eq(userEvents.distinctId, input.distinctId),
    exactTenantCondition(userEvents.tenantId, input.tenantId ?? null),
    tenantScope(userEvents),
  );

  const [rows, summary, profiles] = await Promise.all([
    db
      .select({
        id: userEvents.id,
        eventType: userEvents.eventType,
        eventName: userEvents.eventName,
        pagePath: userEvents.pagePath,
        pageTitle: userEvents.pageTitle,
        elementLabel: userEvents.elementLabel,
        componentArea: userEvents.componentArea,
        durationMs: userEvents.durationMs,
        sessionId: userEvents.sessionId,
        properties: userEvents.properties,
        createdAt: userEvents.createdAt,
        userId: userEvents.userId,
        memberId: userEvents.memberId,
        username: userEvents.username,
      })
      .from(userEvents)
      .where(where)
      .orderBy(desc(userEvents.createdAt), desc(userEvents.id))
      .limit(limit),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        first: sql<Date | null>`MIN(${userEvents.createdAt})`,
        last: sql<Date | null>`MAX(${userEvents.createdAt})`,
      })
      .from(userEvents)
      .where(where),
    db.select({
      userId: analyticsUserProfiles.userId,
      memberId: analyticsUserProfiles.memberId,
      username: analyticsUserProfiles.displayName,
      firstSeenAt: analyticsUserProfiles.firstSeenAt,
      lastSeenAt: analyticsUserProfiles.lastSeenAt,
    }).from(analyticsUserProfiles).where(buildWhere(
      eq(analyticsUserProfiles.distinctId, input.distinctId),
      exactTenantCondition(analyticsUserProfiles.tenantId, input.tenantId ?? null),
      tenantScope(analyticsUserProfiles),
    )).limit(1),
  ]);

  const profile = profiles[0];
  return {
    distinctId: input.distinctId,
    userId: profile?.userId ?? rows[0]?.userId ?? null,
    memberId: profile?.memberId ?? rows[0]?.memberId ?? null,
    username: profile?.username ?? rows[0]?.username ?? null,
    totalEvents: Number(summary[0]?.total ?? 0),
    firstSeenAt: formatNullableDateTime(profile?.firstSeenAt ?? summary[0]?.first ?? null),
    lastSeenAt: formatNullableDateTime(profile?.lastSeenAt ?? summary[0]?.last ?? null),
    items: rows.map((r) => ({
      id: r.id,
      eventType: r.eventType,
      eventName: r.eventName,
      pagePath: r.pagePath,
      pageTitle: r.pageTitle,
      elementLabel: r.elementLabel,
      componentArea: r.componentArea,
      durationMs: r.durationMs,
      sessionId: r.sessionId,
      properties: null,
      createdAt: formatDateTime(r.createdAt),
    })),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 会话时间轴（单会话事件序列回放）
// ════════════════════════════════════════════════════════════════════════════

export async function getSessionTimeline(id: number, limitRaw?: number) {
  const limit = clampLimit(limitRaw, 300, 1000);
  const [session] = await db
    .select()
    .from(analyticsSessions)
    .where(buildWhere(eq(analyticsSessions.id, id), tenantScope(analyticsSessions)))
    .limit(1);
  requireRow(session, '会话不存在');
  const { sessionId } = session;

  const rows = await db
    .select({
      id: userEvents.id,
      eventType: userEvents.eventType,
      eventName: userEvents.eventName,
      pagePath: userEvents.pagePath,
      pageTitle: userEvents.pageTitle,
      elementLabel: userEvents.elementLabel,
      componentArea: userEvents.componentArea,
      durationMs: userEvents.durationMs,
      properties: userEvents.properties,
      createdAt: userEvents.createdAt,
    })
    .from(userEvents)
    .where(buildWhere(eq(userEvents.sessionId, sessionId), exactTenantCondition(userEvents.tenantId, session.tenantId), tenantScope(userEvents)))
    .orderBy(userEvents.createdAt, userEvents.id)
    .limit(limit);

  return {
    sessionId,
    username: session?.username ?? null,
    userId: session?.userId ?? null,
    startedAt: session ? formatDateTime(session.startedAt) : null,
    durationMs: session?.durationMs ?? null,
    entryPage: session?.entryPage ?? null,
    deviceType: session?.deviceType ?? null,
    browser: session?.browser ?? null,
    os: session?.os ?? null,
    items: rows.map((r) => ({
      id: r.id,
      eventType: r.eventType,
      eventName: r.eventName,
      pagePath: r.pagePath,
      pageTitle: r.pageTitle,
      elementLabel: r.elementLabel,
      componentArea: r.componentArea,
      durationMs: r.durationMs,
      properties: null,
      createdAt: formatDateTime(r.createdAt),
    })),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 性能（Web Vitals）
// ════════════════════════════════════════════════════════════════════════════

export async function getPerfStats(q: QueryOutputOf<typeof analyticsContract.perfStats>) {
  const days = clampDays(q.days, 30);
  const start = startOfDaysAgo(days);
  const baseWhere = buildWhere(
    and(eq(userEvents.eventType, 'perf'), isNotNull(userEvents.metricName), isNotNull(userEvents.metricValue), gte(userEvents.createdAt, start)),
    q.siteId ? eq(userEvents.siteId, q.siteId) : undefined,
    q.appId ? eq(userEvents.appId, q.appId) : undefined,
    q.environment ? eq(userEvents.environment, q.environment) : undefined,
    q.deviceType ? eq(userEvents.deviceType, q.deviceType) : undefined,
    q.pagePath ? eq(userEvents.pagePath, q.pagePath) : undefined,
    analyticsEventScope(),
  );
  const groupExpr = q.groupBy === 'route'
    ? sql<string>`COALESCE(${userEvents.pagePath}, '')`
    : q.groupBy === 'device'
      ? sql<string>`COALESCE(${userEvents.deviceType}::text, 'unknown')`
      : q.groupBy === 'app'
        ? sql<string>`${userEvents.appId}`
        : q.groupBy === 'environment'
          ? sql<string>`${userEvents.environment}`
          : sql<string>`COALESCE(${userEvents.sdkVersion}, 'unknown')`;

  const groupMetrics = {
    count: sql<number>`COUNT(*)::int`,
    p75: sql<number | null>`ROUND((PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
    p90: sql<number | null>`ROUND((PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
    p99: sql<number | null>`ROUND((PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
  };
  const groupOrder = q.sortOrder === 'asc' ? sql`ASC` : sql`DESC`;

  const [rows, groupRows, seriesRows] = await Promise.all([
    db
      .select({
        metricName: userEvents.metricName,
        count: sql<number>`COUNT(*)::int`,
        avg: sql<number | null>`ROUND(AVG(${userEvents.metricValue})::numeric, 2)`,
        p75: sql<number | null>`ROUND((PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
        p90: sql<number | null>`ROUND((PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
        p99: sql<number | null>`ROUND((PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
      })
      .from(userEvents)
      .where(baseWhere)
      .groupBy(userEvents.metricName),
    db
      .select({
        key: groupExpr,
        ...groupMetrics,
        avg: sql<number | null>`ROUND(AVG(${userEvents.metricValue})::numeric, 2)`,
      })
      .from(userEvents)
      .where(buildWhere(baseWhere, eq(userEvents.metricName, q.metric)))
      .groupBy(groupExpr)
      .orderBy(sql`${groupMetrics[q.sortBy ?? 'count']} ${groupOrder} NULLS LAST`, groupExpr)
      .limit(30),
    db
      .select({
        date: localDate(userEvents.createdAt),
        count: sql<number>`COUNT(*)::int`,
        p75: sql<number | null>`ROUND((PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${userEvents.metricValue}))::numeric, 2)`,
      })
      .from(userEvents)
      .where(buildWhere(baseWhere, eq(userEvents.metricName, q.metric)))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
  ]);

  const { perfRating } = await import('../../lib/analytics-helpers');
  const toNumber = (value: number | string | null) => value == null ? null : Number(value);
  return {
    items: rows.map((r) => {
      const p75 = toNumber(r.p75);
      return {
        metricName: r.metricName ?? '',
        count: Number(r.count),
        avg: toNumber(r.avg),
        p75,
        p90: toNumber(r.p90),
        p99: toNumber(r.p99),
        rating: perfRating(r.metricName ?? '', p75 ?? 0),
      };
    }),
    metric: q.metric,
    groupBy: q.groupBy,
    groups: groupRows.map((r) => {
      const key = r.key ?? '';
      const p75 = toNumber(r.p75);
      return {
        key,
        label: perfGroupLabel(q.groupBy, key),
        count: Number(r.count),
        avg: toNumber(r.avg),
        p75,
        p90: toNumber(r.p90),
        p99: toNumber(r.p99),
        rating: perfRating(q.metric, p75 ?? 0),
      };
    }),
    series: seriesRows.map((r) => ({
      date: r.date,
      count: Number(r.count),
      p75: toNumber(r.p75),
    })),
  };
}

export function perfGroupLabel(groupBy: QueryOutputOf<typeof analyticsContract.perfStats>['groupBy'], key: string): string {
  if (groupBy === 'device') return ANALYTICS_DEVICE_TYPE_LABELS[key as keyof typeof ANALYTICS_DEVICE_TYPE_LABELS] ?? key;
  if (groupBy === 'environment') return ANALYTICS_ENVIRONMENT_LABELS[key as keyof typeof ANALYTICS_ENVIRONMENT_LABELS] ?? key;
  if (groupBy === 'route') return key || '/';
  if (groupBy === 'version') return key === 'unknown' ? '未知版本' : key;
  return key;
}

// ════════════════════════════════════════════════════════════════════════════
// 实时
// ════════════════════════════════════════════════════════════════════════════

export async function getRealtime(q: { siteId?: number; appId?: string; environment?: AnalyticsEnvironment } = {}) {
  const now = Date.now();
  const last5 = new Date(now - 5 * 60_000);
  const last30 = new Date(now - 30 * 60_000);
  const last1 = new Date(now - 60_000);

  const [active, pv30, ev1, topPages, recent, perMin] = await Promise.all([
    db.select({ n: uniqueVisitors }).from(userEvents).where(buildWhere(gte(userEvents.createdAt, last5), ...analyticsEventScopeFilters(q), analyticsEventScope())),
    db.$count(userEvents, buildWhere(and(eq(userEvents.eventType, 'page_view'), gte(userEvents.createdAt, last30)), ...analyticsEventScopeFilters(q), analyticsEventScope())),
    db.$count(userEvents, buildWhere(gte(userEvents.createdAt, last1), ...analyticsEventScopeFilters(q), analyticsEventScope())),
    db
      .select({ pagePath: userEvents.pagePath, pageTitle: sql<string | null>`MAX(${userEvents.pageTitle})`, active: uniqueEventSessions })
      .from(userEvents)
      .where(buildWhere(and(eq(userEvents.eventType, 'page_view'), gte(userEvents.createdAt, last30)), analyticsEventScope()))
      .groupBy(userEvents.pagePath)
      .orderBy(desc(uniqueEventSessions))
      .limit(8),
    db
      .select({ eventType: userEvents.eventType, eventName: userEvents.eventName, pagePath: userEvents.pagePath, username: userEvents.username, createdAt: userEvents.createdAt })
      .from(userEvents)
      .where(buildWhere(gte(userEvents.createdAt, last30), analyticsEventScope()))
      .orderBy(desc(userEvents.createdAt))
      .limit(20),
    db
      .select({ minute: sql<string>`to_char(timezone(${APP_TIME_ZONE}, ${userEvents.createdAt}), 'HH24:MI')`, events: sql<number>`COUNT(*)::int` })
      .from(userEvents)
      .where(buildWhere(gte(userEvents.createdAt, last30), analyticsEventScope()))
      .groupBy(sql`1`)
      .orderBy(sql`min(${userEvents.createdAt})`),
  ]);

  return {
    activeUsers: Number(active[0]?.n ?? 0),
    pageViewsLast30Min: pv30,
    eventsLastMinute: ev1,
    topPages: topPages.map((p) => ({ pagePath: p.pagePath, pageTitle: p.pageTitle, active: Number(p.active) })),
    recentEvents: recent.map((r) => ({ eventType: r.eventType, eventName: r.eventName, pagePath: r.pagePath, username: r.username, createdAt: formatDateTime(r.createdAt) })),
    perMinute: perMin.map((m) => ({ minute: m.minute, events: Number(m.events) })),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 事件列表 / 详情 / 清理
// ════════════════════════════════════════════════════════════════════════════

/** 事件列表筛选：字段由契约派生，时间范围由路由 / 导出定义经 parseDateRangeStart / End 预解析为 Date */
export type EventListFilter = Omit<QueryOutputOf<typeof analyticsContract.events>, 'page' | 'pageSize' | 'startTime' | 'endTime'> & { startTime?: Date; endTime?: Date };

export type EventListQuery = EventListFilter & PaginationQuery;

function buildEventListWhere(q: EventListFilter) {
  return buildWhere(
    q.eventType ? eq(userEvents.eventType, q.eventType) : undefined,
    q.eventName ? eq(userEvents.eventName, q.eventName) : undefined,
    keywordCondition(q.username, [userEvents.username]),
    keywordCondition(q.pagePath, [userEvents.pagePath]),
    q.deviceType ? eq(userEvents.deviceType, q.deviceType) : undefined,
    ...dateRangeConditions(userEvents.createdAt, q.startTime, q.endTime),
    tenantScope(userEvents),
  );
}

export async function listAnalyticsEvents(q: EventListQuery) {
  const { page, pageSize } = q;
  const where = buildEventListWhere(q);

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(userEvents, where),
    rows: () => withPagination(db
      .select({
        id: userEvents.id,
        userId: userEvents.userId,
        username: userEvents.username,
        eventType: userEvents.eventType,
        eventName: userEvents.eventName,
        pagePath: userEvents.pagePath,
        pageTitle: userEvents.pageTitle,
        elementKey: userEvents.elementKey,
        elementLabel: userEvents.elementLabel,
        componentArea: userEvents.componentArea,
        durationMs: userEvents.durationMs,
        browser: userEvents.browser,
        os: userEvents.os,
        deviceType: userEvents.deviceType,
        region: userEvents.region,
        sessionId: userEvents.sessionId,
        createdAt: userEvents.createdAt,
        memberId: userEvents.memberId,
        source: userEvents.source,
        appId: userEvents.appId,
        environment: userEvents.environment,
        isTest: userEvents.isTest,
        properties: userEvents.properties,
      })
      .from(userEvents)
      .where(where)
      .orderBy(...(q.sortBy
        ? [sql`${q.sortOrder === 'asc' ? asc(userEvents[q.sortBy]) : desc(userEvents[q.sortBy])} nulls last`, desc(userEvents.id)]
        : [desc(userEvents.createdAt), desc(userEvents.id)])).$dynamic(), page, pageSize),
    map: ({ properties, ...r }) => {
      // $api 事件行内摘要：免去逐条点开详情排查接口问题
      const props = (properties ?? null) as { url?: unknown; status?: unknown } | null;
      const isApi = r.eventType === 'api_request';
      return {
        ...r,
        createdAt: formatDateTime(r.createdAt),
        apiUrl: isApi && typeof props?.url === 'string' ? props.url.slice(0, 512) : null,
        apiStatus: isApi && typeof props?.status === 'number' ? props.status : null,
      };
    },
  });
}

export async function getEventDetail(id: number) {
  const where = buildWhere(eq(userEvents.id, id), tenantScope(userEvents));
  const [r] = await db.select().from(userEvents).where(where).limit(1);
  if (!r) return null;
  return {
    id: r.id,
    userId: r.userId,
    username: r.username,
    eventType: r.eventType,
    eventName: r.eventName,
    pagePath: r.pagePath,
    pageTitle: r.pageTitle,
    elementKey: r.elementKey,
    elementLabel: r.elementLabel,
    componentArea: r.componentArea,
    durationMs: r.durationMs,
    browser: r.browser,
    os: r.os,
    deviceType: r.deviceType,
    region: r.region,
    sessionId: r.sessionId,
    createdAt: formatDateTime(r.createdAt),
    distinctId: r.distinctId,
    anonymousId: r.anonymousId,
    scrollDepth: r.scrollDepth,
    properties: r.properties ?? null,
    referrer: r.referrer,
    utmSource: r.utmSource,
    utmMedium: r.utmMedium,
    utmCampaign: r.utmCampaign,
    browserVersion: r.browserVersion,
    osVersion: r.osVersion,
    screenW: r.screenW,
    screenH: r.screenH,
    language: r.language,
    userAgent: r.userAgent,
    ip: r.ip,
    country: r.country,
    city: r.city,
    metricName: r.metricName,
    metricValue: r.metricValue,
    memberId: r.memberId,
    source: r.source,
    appId: r.appId,
    environment: r.environment,
    isTest: r.isTest,
    sdkVersion: r.sdkVersion,
  };
}

export async function listEventsForExport(q: EventListFilter, max = 50_000) {
  const where = buildEventListWhere(q);
  const rows = await db
    .select({
      id: userEvents.id,
      username: userEvents.username,
      eventType: userEvents.eventType,
      eventName: userEvents.eventName,
      pagePath: userEvents.pagePath,
      pageTitle: userEvents.pageTitle,
      elementLabel: userEvents.elementLabel,
      componentArea: userEvents.componentArea,
      durationMs: userEvents.durationMs,
      browser: userEvents.browser,
      os: userEvents.os,
      deviceType: userEvents.deviceType,
      region: userEvents.region,
      createdAt: userEvents.createdAt,
      memberId: userEvents.memberId,
      source: userEvents.source,
      appId: userEvents.appId,
      environment: userEvents.environment,
    })
    .from(userEvents)
    .where(where)
    .orderBy(desc(userEvents.createdAt))
    .limit(max + 1);
  return rows.map((r) => ({ ...r, createdAt: formatDateTime(r.createdAt) }));
}

export async function countEventsForExport(q: EventListFilter): Promise<number> {
  return db.$count(userEvents, buildEventListWhere(q));
}

export async function cleanAnalyticsEvents(days: number): Promise<number> {
  const cutoff = days > 0 ? startOfDayAgo(days) : null;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('zenith:analytics-rollup'))`);
    const result = await tx.delete(userEvents).where(buildWhere(
      cutoff ? lt(userEvents.createdAt, cutoff) : undefined,
      tenantScope(userEvents),
      sql`NOT COALESCE(${userEvents.properties} @> '{"cmsSchemaVersion":2,"trustedCms":true}'::jsonb, false)`,
    ));
    await tx.delete(analyticsSessions).where(buildWhere(
      cutoff ? lt(analyticsSessions.endedAt, cutoff) : undefined,
      tenantScope(analyticsSessions),
      sql`NOT EXISTS (SELECT 1 FROM ${userEvents}
        WHERE ${userEvents.tenantId} IS NOT DISTINCT FROM ${analyticsSessions.tenantId}
        AND ${userEvents.sessionId} = ${analyticsSessions.sessionId})`,
    ));
    await tx.delete(analyticsDailyRollup).where(buildWhere(
      cutoff ? lt(analyticsDailyRollup.statDate, formatDate(cutoff)) : undefined,
      rollupTenantScope(),
    ));
    return (result as unknown as { count: number }).count ?? 0;
  });
}
