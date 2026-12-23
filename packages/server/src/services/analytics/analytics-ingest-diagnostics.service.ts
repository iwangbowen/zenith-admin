/**
 * 采集接入诊断：回执账本 + 日聚合查询 + 按 eventId 串联接收 / 入库 / 拒收。
 *
 * 写入走 best-effort：诊断数据缺失不能让采集响应失败；accepted 事件不在这里落账，
 * 直接从 user_events 按 event_id 回查，避免把全量明细复制一份。
 */
import { and, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import {
  analyticsIngestDaily,
  analyticsIngestReceipts,
  analyticsIngestRejectionDaily,
  analyticsSites,
  userEvents,
} from '../../db/schema';
import { analyticsContract } from '@zenith/shared/analytics';
import type {
  AnalyticsIngestReceipt,
  AnalyticsEnvironment,
  AnalyticsEventSource,
  TrackEventInput,
} from '@zenith/shared/analytics';
import { isAnalyticsTestEvent } from '@zenith/shared/analytics';
import type { QueryOutputOf } from '@zenith/shared/core';
import { buildListResult } from '../../lib/list-query';
import { buildWhere, withPagination } from '../../lib/where-helpers';
import { config } from '../../config';
import { currentUser } from '../../lib/context';
import { getEffectiveTenantId, isPlatformAdmin, tenantScope } from '../../lib/tenant';
import { clampDays, resolveIngestPlatformFields, startOfDaysAgo } from '../../lib/analytics-helpers';
import { formatDate, formatDateTime, formatNullableDateTime } from '../../lib/datetime';
import logger from '../../lib/logger';

interface IngestDiagnosticsContext {
  tenantId: number | null;
  site: { id: number; appId: string; tenantId: number | null } | null;
  rawEvents: TrackEventInput[];
  results: AnalyticsIngestReceipt['results'];
  receivedAt: Date;
  hasAdmin: boolean;
  hasMember: boolean;
}

interface GroupKey {
  appId: string;
  environment: AnalyticsEnvironment;
  source: AnalyticsEventSource;
  isTest: boolean;
}

interface IngestGroup extends GroupKey {
  tenantId: number;
  siteId: number | null;
  received: number;
  inserted: number;
  duplicate: number;
  rejected: number;
  latencyCount: number;
  latencySumMs: number;
  latencyMaxMs: number;
  lastReceivedAt: Date;
  reasons: Map<string, number>;
}

function platformFor(raw: TrackEventInput | undefined, ctx: IngestDiagnosticsContext): GroupKey {
  if (!raw) {
    return { appId: ctx.site?.appId ?? 'admin', environment: 'production', source: 'web_admin', isTest: false };
  }
  const platform = resolveIngestPlatformFields(raw, { hasAdmin: ctx.hasAdmin, hasMember: ctx.hasMember });
  return {
    // 站点采集覆盖 appId，与 buildIngestRow 保持一致
    appId: ctx.site?.appId ?? platform.appId,
    environment: platform.environment,
    source: platform.source,
    isTest: isAnalyticsTestEvent(raw.properties),
  };
}

function latencyOf(raw: TrackEventInput | undefined, receivedAt: Date): number | null {
  if (!raw?.ts || !Number.isFinite(raw.ts)) return null;
  const latency = receivedAt.getTime() - raw.ts;
  // 未来时间 / 超过 24 小时的客户端时钟不参与平均，避免一条错时钟拉爆指标
  if (latency < 0 || latency > 24 * 60 * 60_000) return null;
  return Math.round(latency);
}

/** 接收回执后写入诊断账本；失败只记日志，不影响采集主流程。 */
export async function recordIngestDiagnostics(ctx: IngestDiagnosticsContext): Promise<void> {
  if (ctx.results.length === 0) return;
  const rawById = new Map<string, TrackEventInput>();
  for (const raw of ctx.rawEvents) {
    if (raw.eventId) rawById.set(raw.eventId.toLowerCase(), raw);
  }

  const groups = new Map<string, IngestGroup>();
  const receipts: Array<{
    raw: TrackEventInput | undefined;
    eventId: string;
    status: 'duplicate' | 'rejected';
    reason: string | null;
    key: GroupKey;
    latencyMs: number | null;
  }> = [];

  for (const result of ctx.results) {
    const raw = rawById.get(result.eventId);
    const key = platformFor(raw, ctx);
    const groupKey = `${key.appId}\u0001${key.environment}\u0001${key.source}\u0001${key.isTest ? 1 : 0}`;
    const group = groups.get(groupKey) ?? {
      ...key,
      tenantId: ctx.tenantId ?? ctx.site?.tenantId ?? 0,
      siteId: ctx.site?.id ?? null,
      received: 0,
      inserted: 0,
      duplicate: 0,
      rejected: 0,
      latencyCount: 0,
      latencySumMs: 0,
      latencyMaxMs: 0,
      lastReceivedAt: ctx.receivedAt,
      reasons: new Map<string, number>(),
    };
    group.received += 1;
    if (result.status === 'accepted') group.inserted += 1;
    else if (result.status === 'duplicate') group.duplicate += 1;
    else {
      group.rejected += 1;
      const reason = result.reason ?? 'unknown';
      group.reasons.set(reason, (group.reasons.get(reason) ?? 0) + 1);
    }
    const latencyMs = latencyOf(raw, ctx.receivedAt);
    if (latencyMs != null) {
      group.latencyCount += 1;
      group.latencySumMs += latencyMs;
      group.latencyMaxMs = Math.max(group.latencyMaxMs, latencyMs);
    }
    groups.set(groupKey, group);

    if (result.status !== 'accepted') {
      receipts.push({
        raw,
        eventId: result.eventId,
        status: result.status,
        reason: result.reason ?? null,
        key,
        latencyMs,
      });
    }
  }

  const statDate = formatDate(ctx.receivedAt);
  await Promise.all([
    ...[...groups.values()].map((group) =>
      db
        .insert(analyticsIngestDaily)
        .values({
          tenantId: group.tenantId,
          statDate,
          siteId: group.siteId,
          appId: group.appId,
          environment: group.environment,
          source: group.source,
          isTest: group.isTest,
          received: group.received,
          inserted: group.inserted,
          duplicate: group.duplicate,
          rejected: group.rejected,
          latencyCount: group.latencyCount,
          latencySumMs: group.latencySumMs,
          latencyMaxMs: group.latencyMaxMs,
          lastReceivedAt: group.lastReceivedAt,
        })
        .onConflictDoUpdate({
          target: [
            analyticsIngestDaily.tenantId,
            analyticsIngestDaily.statDate,
            analyticsIngestDaily.siteId,
            analyticsIngestDaily.appId,
            analyticsIngestDaily.environment,
            analyticsIngestDaily.source,
            analyticsIngestDaily.isTest,
          ],
          set: {
            received: sql`${analyticsIngestDaily.received} + excluded.received`,
            inserted: sql`${analyticsIngestDaily.inserted} + excluded.inserted`,
            duplicate: sql`${analyticsIngestDaily.duplicate} + excluded.duplicate`,
            rejected: sql`${analyticsIngestDaily.rejected} + excluded.rejected`,
            latencyCount: sql`${analyticsIngestDaily.latencyCount} + excluded.latency_count`,
            latencySumMs: sql`${analyticsIngestDaily.latencySumMs} + excluded.latency_sum_ms`,
            latencyMaxMs: sql`GREATEST(${analyticsIngestDaily.latencyMaxMs}, excluded.latency_max_ms)`,
            lastReceivedAt: sql`GREATEST(${analyticsIngestDaily.lastReceivedAt}, excluded.last_received_at)`,
            updatedAt: new Date(),
          },
        }),
    ),
    ...[...groups.values()].flatMap((group) =>
      [...group.reasons].map(([reason, count]) =>
        db
          .insert(analyticsIngestRejectionDaily)
          .values({
            tenantId: group.tenantId,
            statDate,
            siteId: group.siteId,
            appId: group.appId,
            environment: group.environment,
            source: group.source,
            isTest: group.isTest,
            reason,
            count,
            lastReceivedAt: group.lastReceivedAt,
          })
          .onConflictDoUpdate({
            target: [
              analyticsIngestRejectionDaily.tenantId,
              analyticsIngestRejectionDaily.statDate,
              analyticsIngestRejectionDaily.siteId,
              analyticsIngestRejectionDaily.appId,
              analyticsIngestRejectionDaily.environment,
              analyticsIngestRejectionDaily.source,
              analyticsIngestRejectionDaily.isTest,
              analyticsIngestRejectionDaily.reason,
            ],
            set: {
              count: sql`${analyticsIngestRejectionDaily.count} + excluded.count`,
              lastReceivedAt: sql`GREATEST(${analyticsIngestRejectionDaily.lastReceivedAt}, excluded.last_received_at)`,
              updatedAt: new Date(),
            },
          }),
      ),
    ),
    receipts.length === 0
      ? Promise.resolve()
      : db
          .insert(analyticsIngestReceipts)
          .values(
            receipts.map((receipt) => ({
              tenantId: ctx.tenantId ?? ctx.site?.tenantId ?? 0,
              eventId: receipt.eventId,
              status: receipt.status,
              reason: receipt.reason,
              eventName: receipt.raw?.eventName ?? receipt.raw?.eventType ?? null,
              siteId: ctx.site?.id ?? null,
              appId: receipt.key.appId,
              environment: receipt.key.environment,
              source: receipt.key.source,
              sdkVersion: receipt.raw?.sdkVersion ?? null,
              isTest: receipt.key.isTest,
              clientTimestamp: receipt.raw?.ts ? new Date(receipt.raw.ts) : null,
              latencyMs: receipt.latencyMs,
              firstReceivedAt: ctx.receivedAt,
              lastReceivedAt: ctx.receivedAt,
            })),
          )
          .onConflictDoUpdate({
            target: [analyticsIngestReceipts.tenantId, analyticsIngestReceipts.eventId],
            set: {
              status: sql`excluded.status`,
              reason: sql`excluded.reason`,
              eventName: sql`excluded.event_name`,
              appId: sql`excluded.app_id`,
              environment: sql`excluded.environment`,
              source: sql`excluded.source`,
              sdkVersion: sql`excluded.sdk_version`,
              isTest: sql`excluded.is_test`,
              clientTimestamp: sql`excluded.client_timestamp`,
              latencyMs: sql`excluded.latency_ms`,
              attempts: sql`${analyticsIngestReceipts.attempts} + 1`,
              lastReceivedAt: sql`excluded.last_received_at`,
              updatedAt: new Date(),
            },
          }),
  ]);
}

/** 诊断日聚合的租户过滤：0 = 平台 / 无租户哨兵；平台超管未选择租户时跨租户汇总。 */
function ingestTenantScope(): SQL | undefined {
  if (!config.multiTenantMode) return undefined;
  const user = currentUser();
  const effective = getEffectiveTenantId(user);
  if (isPlatformAdmin(user) && effective === null) return undefined;
  return eq(analyticsIngestDaily.tenantId, effective ?? 0);
}

function ingestRejectionTenantScope(): SQL | undefined {
  if (!config.multiTenantMode) return undefined;
  const user = currentUser();
  const effective = getEffectiveTenantId(user);
  if (isPlatformAdmin(user) && effective === null) return undefined;
  return eq(analyticsIngestRejectionDaily.tenantId, effective ?? 0);
}

function ingestReceiptTenantScope(): SQL | undefined {
  if (!config.multiTenantMode) return undefined;
  const user = currentUser();
  const effective = getEffectiveTenantId(user);
  if (isPlatformAdmin(user) && effective === null) return undefined;
  return eq(analyticsIngestReceipts.tenantId, effective ?? 0);
}

type DiagnosticsQuery = QueryOutputOf<typeof analyticsContract.ingestDiagnostics>;

export async function getIngestDiagnostics(q: DiagnosticsQuery) {
  const days = clampDays(q.days, 7, 90);
  const startDate = formatDate(startOfDaysAgo(days));
  const endDate = formatDate(new Date());
  const where = buildWhere(
    gte(analyticsIngestDaily.statDate, startDate),
    lte(analyticsIngestDaily.statDate, endDate),
    q.siteId ? eq(analyticsIngestDaily.siteId, q.siteId) : undefined,
    q.appId ? eq(analyticsIngestDaily.appId, q.appId) : undefined,
    q.environment ? eq(analyticsIngestDaily.environment, q.environment) : undefined,
    q.includeTest ? undefined : eq(analyticsIngestDaily.isTest, false),
    ingestTenantScope(),
  );

  const [summaryRows, series, breakdown, rejectionRows] = await Promise.all([
    db
      .select({
        received: sql<number>`COALESCE(SUM(${analyticsIngestDaily.received}), 0)::int`,
        inserted: sql<number>`COALESCE(SUM(${analyticsIngestDaily.inserted}), 0)::int`,
        duplicate: sql<number>`COALESCE(SUM(${analyticsIngestDaily.duplicate}), 0)::int`,
        rejected: sql<number>`COALESCE(SUM(${analyticsIngestDaily.rejected}), 0)::int`,
        latencyCount: sql<number>`COALESCE(SUM(${analyticsIngestDaily.latencyCount}), 0)::int`,
        latencySumMs: sql<number>`COALESCE(SUM(${analyticsIngestDaily.latencySumMs}), 0)::bigint`,
        latencyMaxMs: sql<number | null>`MAX(${analyticsIngestDaily.latencyMaxMs})`,
        lastReceivedAt: sql<Date | null>`MAX(${analyticsIngestDaily.lastReceivedAt})`,
      })
      .from(analyticsIngestDaily)
      .where(where),
    db
      .select({
        statDate: analyticsIngestDaily.statDate,
        siteId: analyticsIngestDaily.siteId,
        appId: analyticsIngestDaily.appId,
        environment: analyticsIngestDaily.environment,
        source: analyticsIngestDaily.source,
        isTest: analyticsIngestDaily.isTest,
        received: sql<number>`SUM(${analyticsIngestDaily.received})::int`,
        inserted: sql<number>`SUM(${analyticsIngestDaily.inserted})::int`,
        duplicate: sql<number>`SUM(${analyticsIngestDaily.duplicate})::int`,
        rejected: sql<number>`SUM(${analyticsIngestDaily.rejected})::int`,
        latencyCount: sql<number>`SUM(${analyticsIngestDaily.latencyCount})::int`,
        latencySumMs: sql<number>`SUM(${analyticsIngestDaily.latencySumMs})::bigint`,
        latencyMaxMs: sql<number | null>`MAX(${analyticsIngestDaily.latencyMaxMs})`,
      })
      .from(analyticsIngestDaily)
      .where(where)
      .groupBy(
        analyticsIngestDaily.statDate,
        analyticsIngestDaily.siteId,
        analyticsIngestDaily.appId,
        analyticsIngestDaily.environment,
        analyticsIngestDaily.source,
        analyticsIngestDaily.isTest,
      )
      .orderBy(analyticsIngestDaily.statDate),
    db
      .select({
        siteId: analyticsIngestDaily.siteId,
        appId: analyticsIngestDaily.appId,
        environment: analyticsIngestDaily.environment,
        received: sql<number>`SUM(${analyticsIngestDaily.received})::int`,
        inserted: sql<number>`SUM(${analyticsIngestDaily.inserted})::int`,
        duplicate: sql<number>`SUM(${analyticsIngestDaily.duplicate})::int`,
        rejected: sql<number>`SUM(${analyticsIngestDaily.rejected})::int`,
        latencyCount: sql<number>`SUM(${analyticsIngestDaily.latencyCount})::int`,
        latencySumMs: sql<number>`SUM(${analyticsIngestDaily.latencySumMs})::bigint`,
        lastReceivedAt: sql<Date | null>`MAX(${analyticsIngestDaily.lastReceivedAt})`,
      })
      .from(analyticsIngestDaily)
      .where(where)
      .groupBy(analyticsIngestDaily.siteId, analyticsIngestDaily.appId, analyticsIngestDaily.environment)
      .orderBy(desc(sql`SUM(${analyticsIngestDaily.received})`))
      .limit(50),
    db
      .select({
        reason: analyticsIngestRejectionDaily.reason,
        count: sql<number>`SUM(${analyticsIngestRejectionDaily.count})::int`,
        lastSeenAt: sql<Date | null>`MAX(${analyticsIngestRejectionDaily.lastReceivedAt})`,
      })
      .from(analyticsIngestRejectionDaily)
      .where(
        buildWhere(
          gte(analyticsIngestRejectionDaily.statDate, startDate),
          lte(analyticsIngestRejectionDaily.statDate, endDate),
          q.siteId ? eq(analyticsIngestRejectionDaily.siteId, q.siteId) : undefined,
          q.appId ? eq(analyticsIngestRejectionDaily.appId, q.appId) : undefined,
          q.environment ? eq(analyticsIngestRejectionDaily.environment, q.environment) : undefined,
          q.includeTest ? undefined : eq(analyticsIngestRejectionDaily.isTest, false),
          ingestRejectionTenantScope(),
        ),
      )
      .groupBy(analyticsIngestRejectionDaily.reason)
      .orderBy(desc(sql`SUM(${analyticsIngestRejectionDaily.count})`)),
  ]);

  const summary = summaryRows[0];
  const received = Number(summary?.received ?? 0);
  const duplicate = Number(summary?.duplicate ?? 0);
  const rejected = Number(summary?.rejected ?? 0);
  const latencyCount = Number(summary?.latencyCount ?? 0);
  const siteIds = [...new Set(breakdown.flatMap((row) => (row.siteId == null ? [] : [row.siteId])))];
  const siteNames = new Map<number, string>();
  if (siteIds.length > 0) {
    const sites = await db
      .select({ id: analyticsSites.id, name: analyticsSites.name })
      .from(analyticsSites)
      .where(inArray(analyticsSites.id, siteIds));
    for (const site of sites) siteNames.set(site.id, site.name);
  }

  return {
    summary: {
      received,
      inserted: Number(summary?.inserted ?? 0),
      duplicate,
      rejected,
      duplicateRate: received > 0 ? Math.round((duplicate / received) * 1000) / 10 : 0,
      rejectionRate: received > 0 ? Math.round((rejected / received) * 1000) / 10 : 0,
      avgLatencyMs: latencyCount > 0 ? Math.round(Number(summary?.latencySumMs ?? 0) / latencyCount) : null,
      maxLatencyMs: summary?.latencyMaxMs == null ? null : Number(summary.latencyMaxMs),
      lastReceivedAt: formatNullableDateTime(summary?.lastReceivedAt ?? null),
    },
    series: series.map((row) => {
      const rowReceived = Number(row.received);
      return {
        statDate: row.statDate,
        siteId: row.siteId,
        siteName: row.siteId == null ? null : (siteNames.get(row.siteId) ?? null),
        appId: row.appId,
        environment: row.environment,
        source: row.source,
        isTest: row.isTest,
        received: rowReceived,
        inserted: Number(row.inserted),
        duplicate: Number(row.duplicate),
        rejected: Number(row.rejected),
        avgLatencyMs:
          Number(row.latencyCount) > 0 ? Math.round(Number(row.latencySumMs) / Number(row.latencyCount)) : null,
        maxLatencyMs: row.latencyMaxMs == null ? null : Number(row.latencyMaxMs),
      };
    }),
    breakdown: breakdown.map((row) => {
      const rowReceived = Number(row.received);
      const rowDuplicate = Number(row.duplicate);
      const rowRejected = Number(row.rejected);
      return {
        siteId: row.siteId,
        siteName: row.siteId == null ? null : (siteNames.get(row.siteId) ?? null),
        appId: row.appId,
        environment: row.environment,
        received: rowReceived,
        inserted: Number(row.inserted),
        duplicate: rowDuplicate,
        rejected: rowRejected,
        duplicateRate: rowReceived > 0 ? Math.round((rowDuplicate / rowReceived) * 1000) / 10 : 0,
        rejectionRate: rowReceived > 0 ? Math.round((rowRejected / rowReceived) * 1000) / 10 : 0,
        avgLatencyMs:
          Number(row.latencyCount) > 0 ? Math.round(Number(row.latencySumMs) / Number(row.latencyCount)) : null,
        lastReceivedAt: formatNullableDateTime(row.lastReceivedAt),
      };
    }),
    rejections: rejectionRows.map((row) => ({
      reason: row.reason,
      count: Number(row.count),
      lastSeenAt: formatNullableDateTime(row.lastSeenAt),
    })),
    startDate,
    endDate,
  };
}

type ReceiptsQuery = QueryOutputOf<typeof analyticsContract.ingestReceipts>;

export async function listIngestReceipts(q: ReceiptsQuery) {
  const { page, pageSize } = q;
  const where = buildWhere(
    q.status ? eq(analyticsIngestReceipts.status, q.status) : undefined,
    q.reason ? eq(analyticsIngestReceipts.reason, q.reason) : undefined,
    q.includeTest ? undefined : eq(analyticsIngestReceipts.isTest, false),
    ingestReceiptTenantScope(),
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(analyticsIngestReceipts, where),
    rows: async () => {
      const rows = await withPagination(
        db
          .select()
          .from(analyticsIngestReceipts)
          .where(where)
          .orderBy(desc(analyticsIngestReceipts.lastReceivedAt))
          .$dynamic(),
        page,
        pageSize,
      );
      return rows.map((row) => ({
        id: row.id,
        eventId: row.eventId,
        status: row.status,
        reason: row.reason,
        eventName: row.eventName,
        siteId: row.siteId,
        appId: row.appId,
        environment: row.environment,
        source: row.source,
        isTest: row.isTest,
        clientTimestamp: formatNullableDateTime(row.clientTimestamp),
        firstReceivedAt: formatDateTime(row.firstReceivedAt),
        lastReceivedAt: formatDateTime(row.lastReceivedAt),
        attempts: row.attempts,
      }));
    },
  });
}

export async function getIngestEventLookup(eventId: string) {
  const normalized = eventId.toLowerCase();
  const [event] = await db
    .select({
      eventId: userEvents.eventId,
      eventName: userEvents.eventName,
      eventType: userEvents.eventType,
      appId: userEvents.appId,
      environment: userEvents.environment,
      source: userEvents.source,
      isTest: userEvents.isTest,
      siteId: userEvents.siteId,
      createdAt: userEvents.createdAt,
      receivedAt: userEvents.receivedAt,
    })
    .from(userEvents)
    .where(and(eq(userEvents.eventId, normalized), tenantScope(userEvents)))
    .limit(1);
  if (event) {
    return {
      eventId: normalized,
      status: 'accepted' as const,
      reason: null,
      eventName: event.eventName ?? event.eventType,
      siteId: event.siteId,
      appId: event.appId,
      environment: event.environment,
      source: event.source,
      isTest: event.isTest,
      receivedAt: formatDateTime(event.receivedAt),
      clientTimestamp: formatDateTime(event.createdAt),
      latencyMs: Math.max(0, event.receivedAt.getTime() - event.createdAt.getTime()),
      attempts: 1,
      sourceTable: 'events' as const,
    };
  }

  const [receipt] = await db
    .select()
    .from(analyticsIngestReceipts)
    .where(and(eq(analyticsIngestReceipts.eventId, normalized), ingestReceiptTenantScope()))
    .limit(1);
  if (!receipt) throw new HTTPException(404, { message: '未找到该 eventId 的采集记录' });

  return {
    eventId: normalized,
    status: receipt.status,
    reason: receipt.reason,
    eventName: receipt.eventName,
    siteId: receipt.siteId,
    appId: receipt.appId,
    environment: receipt.environment,
    source: receipt.source,
    isTest: receipt.isTest,
    receivedAt: formatDateTime(receipt.lastReceivedAt),
    clientTimestamp: formatNullableDateTime(receipt.clientTimestamp),
    latencyMs: receipt.latencyMs,
    attempts: receipt.attempts,
    sourceTable: 'receipts' as const,
  };
}

/** 采集主流程调用：吞掉诊断写入异常，避免诊断账本影响上报。 */
export function recordIngestDiagnosticsBestEffort(ctx: IngestDiagnosticsContext): void {
  void recordIngestDiagnostics(ctx).catch((err) => {
    logger.warn('[analytics] record ingest diagnostics failed', err);
  });
}
