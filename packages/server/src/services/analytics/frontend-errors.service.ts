import { and, asc, eq, gte, desc, inArray, ne, sql, countDistinct } from 'drizzle-orm';
import { createRequire } from 'node:module';
import { HTTPException } from 'hono/http-exception';
import type { RawSourceMap, SourceMapConsumer } from 'source-map';

// 惰性加载：source-map 模块图只在首次上传 / 还原 sourcemap 时加载
type SourceMapModule = typeof import('source-map');
const require = createRequire(import.meta.url);
let sourceMapModule: SourceMapModule | null = null;
function loadSourceMapModule(): SourceMapModule {
  sourceMapModule ??= require('source-map') as SourceMapModule;
  return sourceMapModule;
}
import { db } from '../../db';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { buildListResult, listRows } from '../../lib/list-query';
import { errorGroups, errorEvents, sourceMaps, users } from '../../db/schema';
import type { ErrorGroupRow, ErrorEventRow } from '../../db/schema';
import type { QueryOutputOf } from '@zenith/shared/core';
import {
  allowsAnalyticsCollection,
  frontendErrorContract,
  redactAnalyticsText,
  stripAnalyticsUrl,
} from '@zenith/shared/analytics';
import type {
  FrontendErrorType,
  ErrorLevel,
  ErrorBreadcrumb,
  ErrorGroupSort,
  UpdateErrorGroupInput,
  SourceMapUploadInput,
  AnalyticsEventSource,
  AnalyticsEnvironment,
} from '@zenith/shared/analytics';
import { currentUserOrNull } from '../../lib/context';
import { currentMemberOrNull } from '../../lib/member-context';
import { exactTenantCondition, tenantScope, getCreateTenantId } from '../../lib/tenant';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import {
  APP_TIME_ZONE,
  formatDate,
  formatDateTime,
  formatNullableDateTime,
  formatTimestamps,
  parseDateRangeStart,
  buildDateAxis,
  startOfToday,
} from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';
import {
  parseClientEnv,
  computeErrorFingerprint,
  startOfDaysAgo,
  clampDays,
  resolveIngestPlatformFields,
} from '../../lib/analytics-helpers';
import { recordErrorEvent } from '../../lib/error-tracking/store';
import { clearSymbolicateCache, symbolicateStack } from '../../lib/source-map-symbolicate';
import { evaluateAlertsForError } from './error-alert.service';
import { isSiteOriginAllowed, resolveSiteByKey } from './analytics-sites.service';
import { recordQualityIssue } from './analytics-governance.service';
import { getIngestPolicy, isErrorIgnored } from './analytics-settings.service';
import { scrubAnalyticsProperties } from './analytics-privacy';
import { bumpReplayErrorCount } from './session-replays.service';
import { notify } from '../messaging/notification-outbox.service';
import logger from '../../lib/logger';

export interface ErrorReqCtx {
  ip: string;
  ua: string;
  siteKey?: string | null;
  origin?: string | null;
  dnt?: boolean;
}

function defaultLevel(type: FrontendErrorType): ErrorLevel {
  if (type === 'resource_error' || type === 'console_error') return 'warning';
  if (type === 'crash' || type === 'white_screen') return 'fatal';
  return 'error';
}

export function mapGroup(row: ErrorGroupRow) {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    source: row.source,
    errorType: row.errorType,
    level: row.level,
    message: row.message,
    status: row.status,
    assigneeId: row.assigneeId,
    assigneeName: row.assigneeName,
    release: row.release,
    note: row.note,
    environment: row.environment,
    count: Number(row.count),
    affectedUsers: row.affectedUsers,
    firstSeenAt: formatDateTime(row.firstSeenAt),
    lastSeenAt: formatDateTime(row.lastSeenAt),
    resolvedAt: formatNullableDateTime(row.resolvedAt),
  };
}

export function mapEvent(row: ErrorEventRow) {
  return {
    id: row.id,
    groupId: row.groupId,
    fingerprint: row.fingerprint,
    errorType: row.errorType,
    level: row.level,
    message: row.message,
    stack: row.stack,
    sourceUrl: row.sourceUrl,
    lineNo: row.lineNo,
    colNo: row.colNo,
    pageUrl: row.pageUrl,
    release: row.release,
    userAgent: row.userAgent,
    browser: row.browser,
    browserVersion: row.browserVersion,
    os: row.os,
    deviceType: row.deviceType,
    userId: row.userId,
    username: row.username,
    sessionId: row.sessionId,
    breadcrumbs: (row.breadcrumbs as ErrorBreadcrumb[] | null) ?? null,
    context: row.context ?? null,
    httpStatus: row.httpStatus,
    httpMethod: row.httpMethod,
    httpUrl: row.httpUrl,
    source: row.source,
    appId: row.appId,
    environment: row.environment,
    memberId: row.memberId,
    replayId: row.replayId,
    correlationId: row.correlationId,
    route: row.route,
    errorName: row.errorName,
    errorCode: row.errorCode,
    jobType: row.jobType,
    jobId: row.jobId,
    processRole: row.processRole,
    hostname: row.hostname,
    pid: row.pid,
    affectedTenantId: row.affectedTenantId,
    createdAt: formatDateTime(row.createdAt),
  };
}

const DAY_MS = 86_400_000;

/**
 * 本模块只管浏览器端错误：服务端异常（source = 'server'）归平台「异常日志」，从列表 / 概览 / 详情 / 批量处理 / 清理里全部排除，
 * 租户管理员即使持有 monitor:error:* 也看不到服务端堆栈。
 */
const browserGroups = () => ne(errorGroups.source, 'server');
const browserEvents = () => ne(errorEvents.source, 'server');

const affectedIdentity = sql<string>`
  CASE
    WHEN ${errorEvents.userId} IS NOT NULL THEN 'u:' || ${errorEvents.userId}::text
    WHEN ${errorEvents.memberId} IS NOT NULL THEN 'm:' || ${errorEvents.memberId}::text
    WHEN ${errorEvents.sessionId} IS NOT NULL THEN 'a:' || ${errorEvents.sessionId}
    ELSE NULL
  END
`;

function dateAxis(days: number): string[] {
  const todayStart = parseDateRangeStart(formatDate(new Date())) ?? new Date();
  const firstDay = todayStart.getTime() - (days - 1) * DAY_MS;
  return Array.from({ length: days }, (_, index) => formatDate(new Date(firstDay + index * DAY_MS)));
}

// ─── 上报 ─────────────────────────────────────────────────────────────────────
export async function reportError(
  input: {
    errorType: FrontendErrorType;
    level?: ErrorLevel;
    message: string;
    stack?: string;
    sourceUrl?: string;
    lineNo?: number;
    colNo?: number;
    pageUrl?: string;
    release?: string;
    sessionId?: string;
    breadcrumbs?: unknown[];
    context?: Record<string, unknown>;
    httpStatus?: number;
    httpMethod?: string;
    httpUrl?: string;
    source?: AnalyticsEventSource;
    appId?: string;
    environment?: AnalyticsEnvironment;
    replayId?: string;
    correlationId?: string;
  },
  reqCtx: ErrorReqCtx,
): Promise<void> {
  const user = currentUserOrNull();
  // 管理员 / 会员身份互斥：单次请求只会经过其中一种认证中间件
  const member = user ? undefined : currentMemberOrNull();
  // 匿名错误上报凭 site key 归属租户（与事件采集 batchInsertEvents 同一规则；登录态忽略 siteKey）
  const site = !user && !member ? await resolveSiteByKey(reqCtx.siteKey) : null;
  if (reqCtx.siteKey && !site && !user && !member) return;
  if (site && !isSiteOriginAllowed(reqCtx.origin, site.allowedOrigins)) {
    await recordQualityIssue(site.tenantId ?? 0, '$frontend_error', 'origin_rejected').catch((err) => {
      logger.warn('[frontend-errors] record origin rejection quality issue failed', err);
    });
    return;
  }
  const tenantId = user ? getCreateTenantId(user) : member ? (member.tenantId ?? null) : (site?.tenantId ?? null);
  const policy = await getIngestPolicy(tenantId);
  if (!allowsAnalyticsCollection(policy, reqCtx.dnt === true) || !policy.trackErrors) return;
  const pageUrl = input.pageUrl ? stripAnalyticsUrl(input.pageUrl) : null;
  const pagePath = pageUrl?.replace(/^https?:\/\/[^/]+/i, '') ?? '';
  if (policy.blacklistPaths.some((path) => path && pagePath.startsWith(path))) return;
  const env = parseClientEnv(reqCtx.ua);
  const level = input.level ?? defaultLevel(input.errorType);
  const message = redactAnalyticsText(input.message).slice(0, 2000);
  const stack = input.stack ? redactAnalyticsText(input.stack) : null;
  const sourceUrl = input.sourceUrl ? stripAnalyticsUrl(input.sourceUrl) : null;
  const platform = resolveIngestPlatformFields(input, { hasAdmin: !!user, hasMember: !!member });
  if (!user && !member && site) platform.appId = site.appId;

  // 忽略规则：命中租户配置的正则即丢弃（压制 dev-only 框架告警 / 插件噪音等已知无价值错误）
  if (await isErrorIgnored(tenantId, message)) return;

  const fingerprint = computeErrorFingerprint({
    tenantId,
    errorType: input.errorType,
    message,
    sourceUrl,
    stack,
    environment: platform.environment,
  });
  const now = new Date();
  const identityName = user?.username ?? member?.identifier;
  const displayName = identityName ? redactAnalyticsText(identityName).slice(0, 64) : null;
  const identity =
    user?.userId != null
      ? `u:${user.userId}`
      : member?.memberId != null
        ? `m:${member.memberId}`
        : input.sessionId
          ? `a:${input.sessionId}`
          : null;

  // 分组 upsert / 事件行 / 影响面身份去重与服务端异常采集共用同一段落库内核
  const recorded = await recordErrorEvent({
    tenantId,
    fingerprint,
    source: platform.source,
    appId: platform.appId,
    environment: platform.environment,
    errorType: input.errorType,
    level,
    message,
    release: input.release ?? null,
    occurredAt: now,
    identity,
    event: {
      stack,
      sourceUrl,
      lineNo: input.lineNo ?? null,
      colNo: input.colNo ?? null,
      pageUrl,
      userAgent: reqCtx.ua.slice(0, 512),
      browser: env.browser,
      browserVersion: env.browserVersion,
      os: env.os,
      deviceType: env.deviceType,
      userId: user?.userId ?? null,
      username: displayName,
      sessionId: input.sessionId ?? null,
      breadcrumbs: input.breadcrumbs ? scrubAnalyticsProperties(input.breadcrumbs) : null,
      context: input.context ? scrubAnalyticsProperties(input.context) : null,
      httpStatus: input.httpStatus ?? null,
      httpMethod: input.httpMethod ?? null,
      httpUrl: input.httpUrl ? stripAnalyticsUrl(input.httpUrl) : null,
      memberId: member?.memberId ?? null,
      replayId: input.replayId ?? null,
      // 前端接口错误在能读到响应头 X-Request-Id 时带上，与服务端异常事件按同一列互查
      correlationId: input.correlationId ?? null,
    },
  });

  // 实时告警联动（best-effort，不阻塞上报响应）
  void evaluateAlertsForError({
    tenantId,
    source: platform.source,
    errorType: input.errorType,
    level,
    isNewGroup: recorded.isNewGroup,
  }).catch(() => {
    /* cron 保底，评估失败不影响上报 */
  });

  // 回放会话错误计数回填（best-effort：回放会话可能尚未创建，首分片稍后才到）
  if (input.replayId) {
    void bumpReplayErrorCount(input.replayId, tenantId).catch(() => {
      /* 首分片到达时会重新对账 */
    });
  }
}

// ─── 分组列表 ─────────────────────────────────────────────────────────────────
export function errorGroupOrderBy({ sortBy = 'lastSeenAt', sortOrder = 'desc' }: ErrorGroupSort) {
  const direction = sortOrder === 'asc' ? asc : desc;
  return [direction(errorGroups[sortBy]), desc(errorGroups.id)];
}

export async function listGroups(q: QueryOutputOf<typeof frontendErrorContract.groups>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    q.status ? eq(errorGroups.status, q.status) : undefined,
    q.errorType ? eq(errorGroups.errorType, q.errorType) : undefined,
    q.level ? eq(errorGroups.level, q.level) : undefined,
    q.assigneeId ? eq(errorGroups.assigneeId, q.assigneeId) : undefined,
    keywordCondition(q.keyword, [errorGroups.message]),
    q.environment ? eq(errorGroups.environment, q.environment) : undefined,
    browserGroups(),
    tenantScope(errorGroups),
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(errorGroups, where),
    rows: async () => {
      const list = await withPagination(
        db
          .select()
          .from(errorGroups)
          .where(where)
          .orderBy(...errorGroupOrderBy(q))
          .$dynamic(),
        page,
        pageSize,
      );
      // 页内分组的近 7 日发生趋势（迷你曲线），一次查询批量取回
      const trendByGroup = new Map<number, Map<string, number>>();
      if (list.length > 0) {
        const trendStart = startOfDaysAgo(7);
        const rows = await db
          .select({
            groupId: errorEvents.groupId,
            date: sql<string>`to_char(timezone(${APP_TIME_ZONE}, ${errorEvents.createdAt}), 'YYYY-MM-DD')`,
            count: sql<number>`COUNT(*)::int`,
          })
          .from(errorEvents)
          .where(
            and(
              inArray(
                errorEvents.groupId,
                list.map((g) => g.id),
              ),
              gte(errorEvents.createdAt, trendStart),
            ),
          )
          .groupBy(errorEvents.groupId, sql`2`);
        for (const r of rows) {
          if (!trendByGroup.has(r.groupId)) trendByGroup.set(r.groupId, new Map());
          trendByGroup.get(r.groupId)!.set(r.date, Number(r.count));
        }
      }
      const axis = dateAxis(7);
      return list.map((g) => ({
        ...mapGroup(g),
        trend: axis.map((d) => trendByGroup.get(g.id)?.get(d) ?? 0),
      }));
    },
  });
}

export async function ensureGroupExists(id: number) {
  return requireFirstRow(
    db
      .select()
      .from(errorGroups)
      .where(buildWhere(eq(errorGroups.id, id), browserGroups(), tenantScope(errorGroups)))
      .limit(1),
    '错误分组不存在',
  );
}

// ─── 分组详情（趋势 / 分布 / 最近事件 / 堆栈还原）────────────────────────────
export async function getGroupDetail(id: number) {
  const group = await ensureGroupExists(id);
  const start = startOfDaysAgo(14);

  const [trendRows, browserRows, osRows, recent] = await Promise.all([
    db
      .select({
        date: sql<string>`to_char(timezone(${APP_TIME_ZONE}, ${errorEvents.createdAt}), 'YYYY-MM-DD')`,
        count: sql<number>`COUNT(*)::int`,
      })
      .from(errorEvents)
      .where(and(eq(errorEvents.groupId, id), gte(errorEvents.createdAt, start)))
      .groupBy(sql`1`),
    db
      .select({ name: errorEvents.browser, value: sql<number>`COUNT(*)::int` })
      .from(errorEvents)
      .where(eq(errorEvents.groupId, id))
      .groupBy(errorEvents.browser)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(6),
    db
      .select({ name: errorEvents.os, value: sql<number>`COUNT(*)::int` })
      .from(errorEvents)
      .where(eq(errorEvents.groupId, id))
      .groupBy(errorEvents.os)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(6),
    db.select().from(errorEvents).where(eq(errorEvents.groupId, id)).orderBy(desc(errorEvents.createdAt)).limit(20),
  ]);

  // 堆栈还原：取最近事件 stack + 该 release 的 source maps
  let symbolicatedStack: string | null = null;
  const latest = recent[0];
  if (latest?.stack && latest.release) {
    const maps = await db
      .select({
        id: sourceMaps.id,
        updatedAt: sourceMaps.updatedAt,
        fileName: sourceMaps.fileName,
        content: sourceMaps.content,
      })
      .from(sourceMaps)
      .where(
        buildWhere(
          eq(sourceMaps.release, latest.release),
          exactTenantCondition(sourceMaps.tenantId, group.tenantId),
          tenantScope(sourceMaps),
        ),
      );
    if (maps.length > 0) {
      symbolicatedStack = await symbolicateStack(
        latest.stack,
        // 缓存键含 id+updatedAt：replace（先删后插）产生新 id，旧缓存自然失效
        maps.map((m) => ({ fileName: m.fileName, content: m.content, cacheKey: `${m.id}:${m.updatedAt.getTime()}` })),
      );
    }
  }

  // 趋势补轴
  const axis = dateAxis(14);
  const trendMap = new Map(trendRows.map((r) => [r.date, Number(r.count)]));

  return {
    group: mapGroup(group),
    symbolicatedStack,
    trend: axis.map((date) => ({ date, count: trendMap.get(date) ?? 0 })),
    browsers: browserRows.map((r) => ({ name: r.name ?? '未知', value: Number(r.value) })),
    os: osRows.map((r) => ({ name: r.name ?? '未知', value: Number(r.value) })),
    recentEvents: recent.map(mapEvent),
  };
}

// ─── 处理（更新 Issue）────────────────────────────────────────────────────────
export async function updateGroup(id: number, input: UpdateErrorGroupInput) {
  const prev = await ensureGroupExists(id);
  let assigneeName: string | null | undefined;
  if (input.assigneeId !== undefined) {
    if (input.assigneeId === null) assigneeName = null;
    else {
      const [u] = await db
        .select({ nickname: users.nickname, username: users.username })
        .from(users)
        .where(buildWhere(eq(users.id, input.assigneeId), tenantScope(users)))
        .limit(1);
      requireRow(u, '指派用户不存在或不属于当前租户', 400);
      assigneeName = u.nickname || u.username;
    }
  }
  const setResolved = input.status === 'resolved';
  const [row] = await db
    .update(errorGroups)
    .set({
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.level !== undefined ? { level: input.level } : {}),
      ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId, assigneeName: assigneeName ?? null } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.status !== undefined ? { resolvedAt: setResolved ? new Date() : null } : {}),
    })
    .where(eq(errorGroups.id, id))
    .returning();

  // 指派变更时通知被指派人（重复指派同一人、自派自不通知）；失败不阻断主流程
  const operator = currentUserOrNull();
  if (input.assigneeId != null && input.assigneeId !== prev.assigneeId && input.assigneeId !== operator?.userId) {
    try {
      const [op] = operator
        ? await db.select({ nickname: users.nickname }).from(users).where(eq(users.id, operator.userId)).limit(1)
        : [];
      await notify('analytics.error.assigned', {
        recipients: [{ type: 'user', id: input.assigneeId }],
        vars: {
          groupId: id,
          message: row.message.length > 80 ? `${row.message.slice(0, 80)}…` : row.message,
          assignerName: op?.nickname || operator?.username || '系统',
        },
        link: `/analytics/errors?issue=${id}`,
        tenantId: row.tenantId ?? null,
      });
    } catch (err) {
      logger.warn('[frontend-errors] 指派通知发送失败', { id, err });
    }
  }
  return mapGroup(row);
}

/** postgres-js 驱动的写结果不暴露 rowCount（其字段为 count）；批量条数以 RETURNING 长度为准，避免误报 0 条 */
export async function batchUpdateGroupStatus(ids: number[], status: 'unresolved' | 'resolved' | 'ignored' | 'muted') {
  if (ids.length === 0) return 0;
  const where = buildWhere(inArray(errorGroups.id, ids), browserGroups(), tenantScope(errorGroups));
  const rows = await db
    .update(errorGroups)
    .set({ status, resolvedAt: status === 'resolved' ? new Date() : null })
    .where(where)
    .returning({ id: errorGroups.id });
  return rows.length;
}

export async function deleteGroups(ids: number[]) {
  if (ids.length === 0) return 0;
  const where = buildWhere(inArray(errorGroups.id, ids), browserGroups(), tenantScope(errorGroups));
  const rows = await db.delete(errorGroups).where(where).returning({ id: errorGroups.id });
  return rows.length;
}

// ─── 概览 ─────────────────────────────────────────────────────────────────────
export async function getErrorOverview(daysRaw: unknown) {
  const days = clampDays(daysRaw, 30);
  const start = startOfDaysAgo(days);
  const todayStart = startOfToday();
  const gScope = buildWhere(browserGroups(), tenantScope(errorGroups));
  const eventsInWindow = buildWhere(gte(errorEvents.createdAt, start), browserEvents(), tenantScope(errorEvents));
  const recent = db
    .select({ groupId: errorEvents.groupId, occurrences: sql<number>`count(*)::int`.as('occurrences') })
    .from(errorEvents)
    .where(eventsInWindow)
    .groupBy(errorEvents.groupId)
    .as('recent_errors');

  const [totals, byType, byLevel, trendRows, affected, topIssues, newToday] = await Promise.all([
    db
      .select({
        totalGroups: sql<number>`COUNT(*)::int`,
        unresolved: sql<number>`COUNT(*) FILTER (WHERE ${errorGroups.status} = 'unresolved')::int`,
        totalOccurrences: sql<number>`COALESCE(SUM(${recent.occurrences}), 0)::bigint`,
      })
      .from(errorGroups)
      .innerJoin(recent, eq(errorGroups.id, recent.groupId))
      .where(gScope),
    db
      .select({
        errorType: errorEvents.errorType,
        groups: countDistinct(errorEvents.groupId),
        occurrences: sql<number>`COUNT(*)::int`,
      })
      .from(errorEvents)
      .where(eventsInWindow)
      .groupBy(errorEvents.errorType),
    db
      .select({
        level: errorEvents.level,
        groups: countDistinct(errorEvents.groupId),
        occurrences: sql<number>`COUNT(*)::int`,
      })
      .from(errorEvents)
      .where(eventsInWindow)
      .groupBy(errorEvents.level),
    db
      .select({
        date: localDate(errorEvents.createdAt),
        occurrences: sql<number>`COUNT(*)::int`,
        groups: countDistinct(errorEvents.groupId),
      })
      .from(errorEvents)
      .where(eventsInWindow)
      .groupBy(sql`1`),
    db
      .select({
        n: sql<number>`COUNT(DISTINCT (${errorEvents.tenantId}, ${affectedIdentity})) FILTER (WHERE (${affectedIdentity}) IS NOT NULL)::int`,
      })
      .from(errorEvents)
      .where(eventsInWindow),
    db
      .select({ group: errorGroups, count: recent.occurrences })
      .from(errorGroups)
      .innerJoin(recent, eq(errorGroups.id, recent.groupId))
      .where(buildWhere(eq(errorGroups.status, 'unresolved'), gScope))
      .orderBy(desc(recent.occurrences), desc(errorGroups.id))
      .limit(10),
    db.$count(errorGroups, buildWhere(gte(errorGroups.firstSeenAt, todayStart), gScope)),
  ]);

  const axis = buildDateAxis(start, days);
  const trendMap = new Map(trendRows.map((r) => [r.date, r]));

  return {
    totalGroups: Number(totals[0]?.totalGroups ?? 0),
    unresolved: Number(totals[0]?.unresolved ?? 0),
    totalOccurrences: Number(totals[0]?.totalOccurrences ?? 0),
    affectedUsers: Number(affected[0]?.n ?? 0),
    newToday,
    byType: byType.map((r) => ({
      errorType: r.errorType,
      groups: Number(r.groups),
      occurrences: Number(r.occurrences),
    })),
    byLevel: byLevel.map((r) => ({ level: r.level, groups: Number(r.groups), occurrences: Number(r.occurrences) })),
    trend: axis.map((date) => ({
      date,
      occurrences: Number(trendMap.get(date)?.occurrences ?? 0),
      groups: Number(trendMap.get(date)?.groups ?? 0),
    })),
    topIssues: topIssues.map(({ group, count }) => mapGroup({ ...group, count })),
  };
}

// ─── 事件列表 ─────────────────────────────────────────────────────────────────
export async function listErrorEvents(q: QueryOutputOf<typeof frontendErrorContract.events>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    q.groupId ? eq(errorEvents.groupId, q.groupId) : undefined,
    q.correlationId ? eq(errorEvents.correlationId, q.correlationId.trim()) : undefined,
    browserEvents(),
    tenantScope(errorEvents),
  );
  return listRows({
    page,
    pageSize,
    table: errorEvents,
    where,
    orderBy: [desc(errorEvents.createdAt)],
    map: mapEvent,
  });
}

/** 清理结果分开统计事件数与分组数：两条路径口径一致，避免「清除 N 条」不知是事件还是分组 */
export async function cleanErrors(days: number): Promise<{ events: number; groups: number }> {
  const affected = (res: unknown) => (res as { count?: number }).count ?? (Array.isArray(res) ? res.length : 0);
  if (days > 0) {
    const eventRes = await db
      .delete(errorEvents)
      .where(
        buildWhere(sql`${errorEvents.createdAt} < NOW() - (${days} * INTERVAL '1 day')`, tenantScope(errorEvents)),
      );
    const groupRes = await db
      .delete(errorGroups)
      .where(
        buildWhere(
          sql`${errorGroups.lastSeenAt} < NOW() - (${days} * INTERVAL '1 day') AND NOT EXISTS (SELECT 1 FROM error_events ee WHERE ee.group_id = ${errorGroups.id})`,
          tenantScope(errorGroups),
        ),
      );
    return { events: affected(eventRes), groups: affected(groupRes) };
  }
  const events = await db.$count(errorEvents, buildWhere(browserEvents(), tenantScope(errorEvents)));
  const groupRows = await db
    .delete(errorGroups)
    .where(buildWhere(browserGroups(), tenantScope(errorGroups)))
    .returning({ id: errorGroups.id });
  return { events, groups: groupRows.length };
}

// ─── Source Map ──────────────────────────────────────────────────────────────
export async function uploadSourceMap(input: SourceMapUploadInput) {
  // 入口校验与运行时还原器同源：用 SourceMapConsumer 实际构造并触发一次定位解析，
  // 保证存入的 map 可被还原（含 indexed sections 形式）；version 缺失/不支持、mappings 非法在此拒绝，
  // 避免「上传成功但详情永远无法还原」的静默失效（还原失败时详情页会回落原始堆栈、误导排查）
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.content);
  } catch {
    throw new HTTPException(400, { message: 'Source Map 内容不是合法 JSON' });
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new HTTPException(400, { message: 'Source Map 内容必须是 JSON 对象' });
  }
  let consumer: SourceMapConsumer | undefined;
  try {
    const { SourceMapConsumer: Consumer } = loadSourceMapModule();
    consumer = await new Consumer(parsed as RawSourceMap);
    consumer.originalPositionFor({ line: 1, column: 0 });
  } catch (err) {
    throw new HTTPException(400, {
      message: `Source Map 无法被还原器解析：${err instanceof Error ? err.message : '未知错误'}`,
    });
  } finally {
    (consumer as unknown as { destroy?: () => void } | undefined)?.destroy?.();
  }
  const tenantId = (() => {
    const u = currentUserOrNull();
    return u ? getCreateTenantId(u) : null;
  })();
  // replace 语义：先删后插
  await db
    .delete(sourceMaps)
    .where(
      buildWhere(
        and(eq(sourceMaps.release, input.release), eq(sourceMaps.fileName, input.fileName)),
        tenantScope(sourceMaps),
      ),
    );
  const [row] = await db
    .insert(sourceMaps)
    .values({
      tenantId,
      release: input.release,
      fileName: input.fileName,
      content: input.content,
      size: input.content.length,
    })
    .returning();
  clearSymbolicateCache();
  return { id: row.id, release: row.release, fileName: row.fileName, size: row.size, ...formatTimestamps(row) };
}

export async function listSourceMaps(q: QueryOutputOf<typeof frontendErrorContract.sourceMaps>) {
  const { page, pageSize } = q;
  const where = buildWhere(keywordCondition(q.release, [sourceMaps.release]), tenantScope(sourceMaps));
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(sourceMaps, where),
    rows: () =>
      withPagination(
        db
          .select({
            id: sourceMaps.id,
            release: sourceMaps.release,
            fileName: sourceMaps.fileName,
            size: sourceMaps.size,
            createdAt: sourceMaps.createdAt,
            updatedAt: sourceMaps.updatedAt,
          })
          .from(sourceMaps)
          .where(where)
          .orderBy(desc(sourceMaps.id))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => ({ id: r.id, release: r.release, fileName: r.fileName, size: r.size, ...formatTimestamps(r) }),
  });
}

export async function deleteSourceMap(id: number) {
  const where = buildWhere(eq(sourceMaps.id, id), tenantScope(sourceMaps));
  const [row] = await db.select({ id: sourceMaps.id }).from(sourceMaps).where(where).limit(1);
  requireRow(row, 'Source Map 不存在');
  await db.delete(sourceMaps).where(where);
  clearSymbolicateCache();
}
