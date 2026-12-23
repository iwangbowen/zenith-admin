/**
 * 自定义指标：按事件 / 去重对象 / 属性 / 分子分母计算指标值与按日趋势。
 *
 * 只使用参数化 SQL 片段；属性 key 经白名单正则校验，属性条件复用事件分析的
 * `buildJsonPropertyCondition`，与漏斗 / 分群保持同一套过滤语义。
 */
import { eq, gte, lt, sql, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { userEvents } from '../../db/schema';
import { analyticsContract } from '@zenith/shared/analytics';
import type { AnalyticsMetricDefinition } from '@zenith/shared/analytics';
import type { z } from 'zod';
import { buildWhere } from '../../lib/where-helpers';
import { clampDays, startOfDaysAgo } from '../../lib/analytics-helpers';
import { formatDate } from '../../lib/datetime';
import { localDate } from '../../lib/datetime-sql';
import { analyticsEventScope } from './analytics-scope';
import { buildJsonPropertyCondition } from './analytics-property-filter';

type MetricQueryInput = z.output<typeof analyticsContract.queryMetric.body>;

function dedupExpr(dedupKey: AnalyticsMetricDefinition['dedupKey']): SQL {
  if (dedupKey === 'session') {
    return sql`COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.sessionId}))
      FILTER (WHERE ${userEvents.sessionId} IS NOT NULL)`;
  }
  if (dedupKey === 'distinct_id') {
    return sql`COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.distinctId}))
      FILTER (WHERE ${userEvents.distinctId} IS NOT NULL)`;
  }
  return sql`COUNT(*)`;
}

function dedupFilteredExpr(dedupKey: AnalyticsMetricDefinition['dedupKey'], eventName: string): SQL {
  if (dedupKey === 'session') {
    return sql`COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.sessionId}))
      FILTER (WHERE ${userEvents.sessionId} IS NOT NULL AND ${userEvents.eventName} = ${eventName})`;
  }
  if (dedupKey === 'distinct_id') {
    return sql`COUNT(DISTINCT (${userEvents.tenantId}, ${userEvents.distinctId}))
      FILTER (WHERE ${userEvents.distinctId} IS NOT NULL AND ${userEvents.eventName} = ${eventName})`;
  }
  return sql`COUNT(*) FILTER (WHERE ${userEvents.eventName} = ${eventName})`;
}

function numericPropertyValue(propertyKey: string): SQL {
  return sql`CASE
    WHEN jsonb_typeof(${userEvents.properties} -> ${propertyKey}) = 'number'
    THEN (${userEvents.properties} ->> ${propertyKey})::numeric
    ELSE NULL
  END`;
}

function buildValueExpr(definition: AnalyticsMetricDefinition): { value: SQL; sample: SQL } {
  if (definition.metricType === 'ratio') {
    const numerator = dedupFilteredExpr(definition.dedupKey, definition.numeratorEventName!);
    const denominator = dedupFilteredExpr(definition.dedupKey, definition.denominatorEventName!);
    return {
      value: sql`ROUND((${numerator})::numeric / NULLIF((${denominator})::numeric, 0), 4)`,
      sample: denominator,
    };
  }
  if (definition.metricType === 'count') {
    const count = dedupExpr(definition.dedupKey);
    return { value: sql`ROUND((${count})::numeric, 4)`, sample: sql`COUNT(*)` };
  }
  if (definition.metricType === 'unique_users') {
    const count = dedupExpr(definition.dedupKey);
    return { value: sql`ROUND((${count})::numeric, 4)`, sample: sql`COUNT(*)` };
  }
  const property = numericPropertyValue(definition.propertyKey!);
  if (definition.metricType === 'sum') {
    return {
      value: sql`ROUND(COALESCE(SUM(${property}), 0)::numeric, 4)`,
      sample: sql`COUNT(*) FILTER (WHERE ${property} IS NOT NULL)`,
    };
  }
  return {
    value: sql`ROUND(AVG(${property})::numeric, 4)`,
    sample: sql`COUNT(*) FILTER (WHERE ${property} IS NOT NULL)`,
  };
}

export async function queryMetric(input: MetricQueryInput) {
  const days = clampDays(input.days, 30, 365);
  const start = startOfDaysAgo(days);
  const end = new Date();
  const definition = input.definition;
  const baseWhere = buildWhere(
    gte(userEvents.createdAt, start),
    lt(userEvents.createdAt, end),
    input.appId ? eq(userEvents.appId, input.appId) : undefined,
    input.environment ? eq(userEvents.environment, input.environment) : undefined,
    input.siteId ? eq(userEvents.siteId, input.siteId) : undefined,
    definition.source ? eq(userEvents.source, definition.source) : undefined,
    definition.metricType === 'ratio' ? undefined : eq(userEvents.eventName, definition.eventName!),
    ...(definition.filters ?? []).map((filter) => buildJsonPropertyCondition(userEvents.properties, filter)),
    analyticsEventScope(),
  )!;
  const { value, sample } = buildValueExpr(definition);

  const [totalRows, seriesRows] = await Promise.all([
    db.select({ value, sample }).from(userEvents).where(baseWhere),
    db
      .select({
        date: localDate(userEvents.createdAt),
        value,
        sample,
      })
      .from(userEvents)
      .where(baseWhere)
      .groupBy(sql`1`)
      .orderBy(sql`1`),
  ]);

  const toNumber = (raw: unknown) => (raw == null ? null : Number(raw));
  return {
    definition,
    value: toNumber(totalRows[0]?.value),
    sampleCount: Number(totalRows[0]?.sample ?? 0),
    series: seriesRows.map((row) => ({
      date: row.date,
      value: toNumber(row.value),
      sampleCount: Number(row.sample ?? 0),
    })),
    days,
    startDate: formatDate(start),
    endDate: formatDate(end),
  };
}
