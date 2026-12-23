/**
 * 获客渠道与归因报表。
 *
 * 回答「用户从哪来、哪条渠道真正带来转化」。核心是**归因模型**：
 * 一个用户往往有多次触点（先自然搜索进来、几天后点广告回来再下单），
 * 把这次转化算给谁，结论完全不同。首次触点衡量拉新贡献，末次触点衡量促单贡献。
 *
 * 实现口径：
 *  - 触点是窗口内的会话入口。发生转化时，只使用该用户首次转化前的触点。
 *  - 每个用户只归属一个渠道，排行之外的渠道合并为「其他」。
 */
import { percentOf } from '@zenith/shared/core';
import { eq, gte, isNotNull, lt, sql } from 'drizzle-orm';
import { db } from '../../db';
import { analyticsSessions, analyticsUserProfiles, userEvents } from '../../db/schema';
import type {
  AnalyticsAcquisitionDimension,
  AnalyticsAcquisitionResult,
  AnalyticsAcquisitionRow,
  AnalyticsAttributionModel,
  AnalyticsEnvironment,
} from '@zenith/shared/analytics';
import { ANALYTICS_ACQUISITION_CHANNEL_LABELS } from '@zenith/shared/analytics';
import { clampDays, startOfDaysAgo } from '../../lib/analytics-helpers';
import { formatDate } from '../../lib/datetime';
import { analyticsEventScope, analyticsEventScopeFilters } from './analytics-scope';
import { buildWhere } from '../../lib/where-helpers';
import { breakdownLabel, breakdownValueSql } from './analytics-breakdown';

export interface AcquisitionQuery {
  days?: number;
  siteId?: number;
  appId?: string;
  environment?: AnalyticsEnvironment;
  dimension?: AnalyticsAcquisitionDimension;
  model?: AnalyticsAttributionModel;
  conversionEvent?: string;
  limit?: number;
}

function labelOf(dimension: AnalyticsAcquisitionDimension, value: string): string {
  if (dimension === 'channel') {
    return ANALYTICS_ACQUISITION_CHANNEL_LABELS[value as keyof typeof ANALYTICS_ACQUISITION_CHANNEL_LABELS] ?? value;
  }
  return breakdownLabel(dimension, value);
}

export async function getAcquisitionReport(input: AcquisitionQuery): Promise<AnalyticsAcquisitionResult> {
  const days = clampDays(input.days, 30);
  const start = startOfDaysAgo(days);
  const dimension: AnalyticsAcquisitionDimension = input.dimension ?? 'channel';
  const model: AnalyticsAttributionModel = input.model === 'first_touch' ? 'first_touch' : 'last_touch';
  const conversionEvent = input.conversionEvent?.trim() || null;
  const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 50);

  const dimExpr = breakdownValueSql(dimension);
  const now = new Date();
  const where = buildWhere(
    gte(userEvents.createdAt, start),
    lt(userEvents.createdAt, now),
    isNotNull(userEvents.distinctId),
    ...analyticsEventScopeFilters(input),
    analyticsEventScope(),
  )!;
  const startParam = sql`${start.toISOString()}::timestamptz`;
  const touchOrder = model === 'first_touch' ? sql`ASC` : sql`DESC`;
  const conversionCondition = conversionEvent ? eq(userEvents.eventName, conversionEvent) : sql`FALSE`;
  const noTouch = '__unattributed__';

  const rows = (await db.execute(sql`
    WITH entries AS (
      SELECT DISTINCT ON (${userEvents.tenantId}, ${userEvents.distinctId}, ${userEvents.sessionId})
             ${userEvents.tenantId} AS tenant_id, ${userEvents.distinctId} AS distinct_id, ${userEvents.sessionId} AS session_id,
             ${userEvents.createdAt} AS at, ${userEvents.id} AS id, COALESCE(${dimExpr}, '') AS dim_value
      FROM ${userEvents}
      JOIN ${analyticsSessions} ON ${analyticsSessions.tenantId} IS NOT DISTINCT FROM ${userEvents.tenantId}
        AND ${analyticsSessions.sessionId} = ${userEvents.sessionId} AND ${gte(analyticsSessions.startedAt, start)}
      WHERE ${where} AND ${userEvents.eventType} = 'page_view' AND ${userEvents.sessionId} IS NOT NULL
      ORDER BY ${userEvents.tenantId}, ${userEvents.distinctId}, ${userEvents.sessionId}, ${userEvents.createdAt}, ${userEvents.id}
    ), conversions AS (
      SELECT DISTINCT ON (${userEvents.tenantId}, ${userEvents.distinctId})
             ${userEvents.tenantId} AS tenant_id, ${userEvents.distinctId} AS distinct_id,
             ${userEvents.createdAt} AS at, ${userEvents.id} AS id
      FROM ${userEvents}
      WHERE ${where} AND ${conversionCondition}
      ORDER BY ${userEvents.tenantId}, ${userEvents.distinctId}, ${userEvents.createdAt}, ${userEvents.id}
    ), session_counts AS (
      SELECT tenant_id, distinct_id, COUNT(*)::int AS session_count FROM entries GROUP BY 1, 2
    ), population AS (
      SELECT tenant_id, distinct_id FROM session_counts
      UNION SELECT tenant_id, distinct_id FROM conversions
    ), attributed AS (
      SELECT COALESCE(t.dim_value, ${noTouch}) AS dim_value,
             p.first_seen_at >= ${startParam} AS is_new, COALESCE(s.session_count, 0) AS sessions, c.id IS NOT NULL AS converted
      FROM population u
      LEFT JOIN conversions c ON c.tenant_id IS NOT DISTINCT FROM u.tenant_id AND c.distinct_id = u.distinct_id
      LEFT JOIN session_counts s ON s.tenant_id IS NOT DISTINCT FROM u.tenant_id AND s.distinct_id = u.distinct_id
      LEFT JOIN ${analyticsUserProfiles} p ON p.tenant_id IS NOT DISTINCT FROM u.tenant_id AND p.distinct_id = u.distinct_id
      LEFT JOIN LATERAL (
        SELECT e.dim_value FROM entries e
        WHERE e.tenant_id IS NOT DISTINCT FROM u.tenant_id AND e.distinct_id = u.distinct_id
          AND (c.id IS NULL OR (e.at, e.id) < (c.at, c.id))
        ORDER BY e.at ${touchOrder}, e.id ${touchOrder} LIMIT 1
      ) t ON TRUE
    ), ranked AS (
      SELECT dim_value, COUNT(*)::int AS users, COUNT(*) FILTER (WHERE is_new)::int AS new_users,
             SUM(sessions)::int AS sessions, COUNT(*) FILTER (WHERE converted)::int AS conversions,
             ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC, dim_value) AS rank
      FROM attributed GROUP BY dim_value
    ), bounded AS (
      SELECT CASE WHEN rank > ${limit} THEN '__other__' ELSE dim_value END AS dim_value,
             users, new_users, sessions, conversions
      FROM ranked
    )
    SELECT dim_value, SUM(users)::int AS users, SUM(new_users)::int AS new_users,
           SUM(sessions)::int AS sessions, SUM(conversions)::int AS conversions
    FROM bounded GROUP BY dim_value ORDER BY (dim_value = '__other__'), SUM(users) DESC, dim_value
  `)) as unknown as Array<{
    dim_value: string;
    users: number;
    new_users: number;
    sessions: number;
    conversions: number;
  }>;

  const list: AnalyticsAcquisitionRow[] = rows.map((r) => {
    const users = Number(r.users ?? 0);
    const conversions = Number(r.conversions ?? 0);
    return {
      key: r.dim_value ?? '',
      label:
        r.dim_value === noTouch
          ? '无可归因触点'
          : r.dim_value === '__other__'
            ? '其他'
            : labelOf(dimension, r.dim_value ?? ''),
      users,
      newUsers: Number(r.new_users ?? 0),
      sessions: Number(r.sessions ?? 0),
      conversions,
      conversionRate: percentOf(conversions, users) ?? 0,
    };
  });

  return {
    rows: list,
    dimension,
    model,
    conversionEvent,
    totalUsers: list.reduce((sum, r) => sum + r.users, 0),
    totalConversions: list.reduce((sum, r) => sum + r.conversions, 0),
    startDate: formatDate(start),
    endDate: formatDate(new Date()),
  };
}
