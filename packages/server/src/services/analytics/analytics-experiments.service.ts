import { createHash } from 'node:crypto';
import { buildListResult } from '../../lib/list-query';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { and, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { QueryOutputOf } from '@zenith/shared/core';
import type {
  AnalyticsExperimentAssignment,
  AnalyticsExperimentReport,
  AnalyticsExperimentReportVariant,
  AnalyticsExperimentVariant,
  CreateAnalyticsExperimentInput,
  TrackEventInput,
  UpdateAnalyticsExperimentInput,
} from '@zenith/shared/analytics';
import { ANALYTICS_EXPERIMENT_EXPOSURE_EVENT, analyticsExperimentContract } from '@zenith/shared/analytics';
import { db } from '../../db';
import { analyticsExperiments, userEvents } from '../../db/schema';
import type { AnalyticsExperimentRow } from '../../db/schema';
import {
  formatNullableDateTime,
  formatTimestamps,
  parseDateRangeEnd,
  parseDateRangeStart,
  parseDateTimeInput,
} from '../../lib/datetime';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { pageOffset } from '../../lib/pagination';
import { currentCreateTenantId, tenantScope, exactTenantCondition } from '../../lib/tenant';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { EXPERIMENT_ALPHA, requiredSamplePerVariant, srmTest, twoProportionZTest } from './analytics-experiment-stats';

/** 比例 → 百分比 */
const pct = (ratio: number): number => ratio * 100;
const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;
/** p 值保留 4 位：0.05 附近的判定需要足够精度，同时避免透出无意义的浮点尾数 */
const roundP = (value: number): number => Math.round(value * 10_000) / 10_000;

const ASSIGNMENT_CACHE_TTL_MS = 60_000;
type ExperimentStatus = AnalyticsExperimentRow['status'];
type ExperimentForAssignment = Pick<AnalyticsExperimentRow, 'id' | 'expKey' | 'trafficAllocation' | 'variants'>;
interface ExperimentCacheEntry {
  fetchedAt: number;
  rows: ExperimentForAssignment[];
}
const assignmentCache = new Map<string, ExperimentCacheEntry>();

export interface ExperimentReportQuery {
  startDate?: string;
  endDate?: string;
}

type ExperimentWithTenant = AnalyticsExperimentRow & { tenant?: { name: string | null } | null };

export function bucketFor(expKey: string, distinctId: string, lane: 'traffic' | 'variant' = 'traffic'): number {
  const hash = createHash('sha256')
    .update(JSON.stringify([expKey, distinctId, lane]))
    .digest();
  return (hash.readUInt32BE() / 0x1_0000_0000) * 100;
}

export function pickVariant(variants: AnalyticsExperimentVariant[], bucket: number): string | null {
  let cursor = 0;
  for (const variant of variants) {
    const next = cursor + variant.weight;
    if (bucket >= cursor && bucket < next) return variant.key;
    cursor = next;
  }
  return variants.at(-1)?.key ?? null;
}

function validateVariants(variants: AnalyticsExperimentVariant[]): void {
  if (variants.length < 2 || variants.length > 6)
    throw new HTTPException(400, { message: '实验变体数量必须为 2-6 个' });
  const keys = new Set<string>();
  const total = variants.reduce((sum, variant) => {
    if (!/^[a-z][a-z0-9_-]*$/.test(variant.key)) throw new HTTPException(400, { message: '变体 key 格式不正确' });
    if (keys.has(variant.key)) throw new HTTPException(400, { message: '变体 key 不能重复' });
    keys.add(variant.key);
    return sum + variant.weight;
  }, 0);
  if (total !== 100) throw new HTTPException(400, { message: '变体权重总和必须等于 100' });
}

function parseNullableDateTime(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  return parseDateTimeInput(value);
}

function mapExperiment(row: ExperimentWithTenant) {
  return {
    id: row.id,
    tenantId: row.tenantId,
    tenantName: row.tenant?.name ?? null,
    expKey: row.expKey,
    name: row.name,
    description: row.description ?? null,
    status: row.status,
    trafficAllocation: row.trafficAllocation,
    variants: row.variants,
    metricEventName: row.metricEventName,
    startAt: formatNullableDateTime(row.startAt),
    endAt: formatNullableDateTime(row.endAt),
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    ...formatTimestamps(row),
  };
}

function invalidateAssignmentCache(tenantId?: number | null): void {
  if (tenantId === undefined) assignmentCache.clear();
  else assignmentCache.delete(String(tenantId ?? 0));
}

function buildExperimentWhere(q: QueryOutputOf<typeof analyticsExperimentContract.experiments>): SQL | undefined {
  return buildWhere(
    keywordCondition(q.name, [analyticsExperiments.name], 'ilike'),
    q.status ? eq(analyticsExperiments.status, q.status) : undefined,
    tenantScope(analyticsExperiments),
  );
}

export async function listExperiments(q: QueryOutputOf<typeof analyticsExperimentContract.experiments>) {
  const { page, pageSize } = q;
  const where = buildExperimentWhere(q);
  return buildListResult({
    page: page,
    pageSize: pageSize,
    count: () => db.$count(analyticsExperiments, where),
    rows: () =>
      db.query.analyticsExperiments.findMany({
        where,
        with: { tenant: true },
        orderBy: [desc(analyticsExperiments.id)],
        limit: pageSize,
        offset: pageOffset(page, pageSize),
      }),
    map: mapExperiment,
  });
}

export async function ensureExperimentExists(id: number): Promise<AnalyticsExperimentRow> {
  return requireFirstRow(
    db
      .select()
      .from(analyticsExperiments)
      .where(buildWhere(eq(analyticsExperiments.id, id), tenantScope(analyticsExperiments)))
      .limit(1),
    '实验不存在',
  );
}

export async function getExperiment(id: number) {
  const row = await db.query.analyticsExperiments.findFirst({
    where: buildWhere(eq(analyticsExperiments.id, id), tenantScope(analyticsExperiments)),
    with: { tenant: true },
  });
  return mapExperiment(requireRow(row, '实验不存在'));
}

export async function createExperiment(input: CreateAnalyticsExperimentInput) {
  validateVariants(input.variants);
  if (input.status && input.status !== 'draft') throw new HTTPException(400, { message: '新实验必须先保存为草稿' });
  const startAt = parseNullableDateTime(input.startAt) ?? null;
  const endAt = parseNullableDateTime(input.endAt) ?? null;
  if (startAt && endAt && endAt <= startAt) throw new HTTPException(400, { message: '结束时间必须晚于开始时间' });
  try {
    const [row] = await db
      .insert(analyticsExperiments)
      .values({
        tenantId: currentCreateTenantId(),
        expKey: input.expKey,
        name: input.name,
        description: input.description ?? null,
        status: 'draft',
        trafficAllocation: input.trafficAllocation ?? 100,
        variants: input.variants,
        metricEventName: input.metricEventName,
        startAt,
        endAt,
      })
      .returning();
    invalidateAssignmentCache(row.tenantId);
    return mapExperiment(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '实验标识已存在');
    throw err;
  }
}

function validateStatusTransition(current: ExperimentStatus, next: ExperimentStatus): void {
  if (current === next) return;
  const allowed =
    (next === 'running' && (current === 'draft' || current === 'paused')) ||
    (next === 'paused' && current === 'running') ||
    (next === 'completed' && (current === 'running' || current === 'paused'));
  if (!allowed) throw new HTTPException(400, { message: '实验状态流转不合法' });
}

export async function updateExperiment(id: number, input: UpdateAnalyticsExperimentInput) {
  const current = await ensureExperimentExists(id);
  if (current.status !== 'draft') {
    const forbidden = ['expKey', 'trafficAllocation', 'variants', 'metricEventName', 'startAt'] as const;
    if (forbidden.some((key) => input[key] !== undefined))
      throw new HTTPException(400, { message: '已启动实验的分流、变体、指标和开始时间已冻结' });
  }
  if (input.variants) validateVariants(input.variants);
  if (input.status && input.status !== current.status) throw new HTTPException(400, { message: '请使用实验状态操作' });
  const startAt = parseNullableDateTime(input.startAt);
  const endAt = parseNullableDateTime(input.endAt);
  const start = startAt === undefined ? current.startAt : startAt;
  const end = endAt === undefined ? current.endAt : endAt;
  if (start && end && end <= start) throw new HTTPException(400, { message: '结束时间必须晚于开始时间' });
  try {
    const [row] = await db
      .update(analyticsExperiments)
      .set({
        ...(input.expKey !== undefined ? { expKey: input.expKey } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description ?? null } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.trafficAllocation !== undefined ? { trafficAllocation: input.trafficAllocation } : {}),
        ...(input.variants !== undefined ? { variants: input.variants } : {}),
        ...(input.metricEventName !== undefined ? { metricEventName: input.metricEventName } : {}),
        ...(startAt !== undefined ? { startAt } : {}),
        ...(endAt !== undefined ? { endAt } : {}),
      })
      .where(and(eq(analyticsExperiments.id, id), eq(analyticsExperiments.status, current.status)))
      .returning();
    if (!row) throw new HTTPException(409, { message: '实验已更新，请刷新后重试' });
    invalidateAssignmentCache(row.tenantId);
    return mapExperiment(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '实验标识已存在');
    throw err;
  }
}

export async function deleteExperiment(id: number): Promise<void> {
  const row = await ensureExperimentExists(id);
  if (row.status === 'running') throw new HTTPException(400, { message: '运行中的实验不可删除' });
  const deleted = await db
    .delete(analyticsExperiments)
    .where(and(eq(analyticsExperiments.id, id), eq(analyticsExperiments.status, row.status)))
    .returning({ id: analyticsExperiments.id });
  if (!deleted.length) throw new HTTPException(409, { message: '实验已更新，请刷新后重试' });
  invalidateAssignmentCache(row.tenantId);
}

async function setExperimentStatus(id: number, next: ExperimentStatus) {
  const row = await ensureExperimentExists(id);
  validateStatusTransition(row.status, next);
  if (next === 'running') validateVariants(row.variants);
  if (next === 'running' && row.endAt && row.endAt <= new Date())
    throw new HTTPException(400, { message: '实验结束时间已过' });
  const [updated] = await db
    .update(analyticsExperiments)
    .set({
      status: next,
      ...(next === 'running' && !row.activatedAt ? { activatedAt: new Date() } : {}),
      ...(next === 'completed' && !row.completedAt ? { completedAt: new Date() } : {}),
    })
    .where(and(eq(analyticsExperiments.id, id), eq(analyticsExperiments.status, row.status)))
    .returning();
  if (!updated) throw new HTTPException(409, { message: '实验已更新，请刷新后重试' });
  invalidateAssignmentCache(updated.tenantId);
  return mapExperiment(updated);
}

export function startExperiment(id: number) {
  return setExperimentStatus(id, 'running');
}
export function pauseExperiment(id: number) {
  return setExperimentStatus(id, 'paused');
}
export function completeExperiment(id: number) {
  return setExperimentStatus(id, 'completed');
}

function selectRunningExperiments(tenantId: number | null, keys?: string[]) {
  return db
    .select({
      id: analyticsExperiments.id,
      expKey: analyticsExperiments.expKey,
      trafficAllocation: analyticsExperiments.trafficAllocation,
      variants: analyticsExperiments.variants,
    })
    .from(analyticsExperiments)
    .where(
      buildWhere(
        eq(analyticsExperiments.status, 'running'),
        or(isNull(analyticsExperiments.startAt), lte(analyticsExperiments.startAt, new Date())),
        or(isNull(analyticsExperiments.endAt), gte(analyticsExperiments.endAt, new Date())),
        exactTenantCondition(analyticsExperiments.tenantId, tenantId),
        keys?.length ? inArray(analyticsExperiments.expKey, keys) : undefined,
      ),
    );
}

async function loadAssignmentExperiments(tenantId: number | null): Promise<ExperimentForAssignment[]> {
  const cacheKey = String(tenantId ?? 0);
  const now = Date.now();
  const cached = assignmentCache.get(cacheKey);
  if (cached && now - cached.fetchedAt < ASSIGNMENT_CACHE_TTL_MS) return cached.rows;
  const rows = await selectRunningExperiments(tenantId);
  assignmentCache.set(cacheKey, { fetchedAt: now, rows });
  return rows;
}

function assignedVariant(experiment: ExperimentForAssignment, distinctId: string): string | null {
  if (bucketFor(experiment.expKey, distinctId, 'traffic') >= experiment.trafficAllocation) return null;
  return pickVariant(experiment.variants, bucketFor(experiment.expKey, distinctId, 'variant'));
}

export async function getAssignments(
  distinctId: string,
  tenantId: number | null,
  expKeys?: string[],
): Promise<AnalyticsExperimentAssignment[]> {
  const keySet = expKeys && expKeys.length > 0 ? new Set(expKeys) : null;
  const experiments = (await loadAssignmentExperiments(tenantId)).filter(
    (experiment) => !keySet || keySet.has(experiment.expKey),
  );
  const result: AnalyticsExperimentAssignment[] = [];
  for (const experiment of experiments) {
    const variantKey = assignedVariant(experiment, distinctId);
    if (variantKey) result.push({ experimentId: experiment.id, expKey: experiment.expKey, variantKey });
  }
  return result;
}

/** Resolve valid running assignments once per batch, bypassing the public assignment cache. */
export async function invalidExperimentExposures(
  events: readonly TrackEventInput[],
  tenantId: number | null,
  distinctIdOf: (event: TrackEventInput) => string,
) {
  const exposures = events.filter((event) => event.eventName === ANALYTICS_EXPERIMENT_EXPOSURE_EVENT);
  if (!exposures.length) return [];
  const keys = [
    ...new Set(
      exposures.flatMap((event) => (typeof event.properties?.expKey === 'string' ? [event.properties.expKey] : [])),
    ),
  ];
  const running = keys.length > 0 ? await selectRunningExperiments(tenantId, keys) : [];
  const byKey = new Map(running.map((experiment) => [experiment.expKey, experiment]));
  return exposures.filter((event) => {
    const { experimentId, expKey, variantKey } = event.properties ?? {};
    const experiment = typeof expKey === 'string' ? byKey.get(expKey) : undefined;
    return (
      !experiment ||
      experiment.id !== experimentId ||
      typeof variantKey !== 'string' ||
      assignedVariant(experiment, distinctIdOf(event)) !== variantKey
    );
  });
}

export async function getExperimentReport(id: number, q: ExperimentReportQuery): Promise<AnalyticsExperimentReport> {
  const experiment = await ensureExperimentExists(id);
  const start = parseDateRangeStart(q.startDate ?? undefined);
  const queryEnd = parseDateRangeEnd(q.endDate ?? undefined);
  if (start && queryEnd && queryEnd < start) throw new HTTPException(400, { message: '实验报告日期区间无效' });
  const end = new Date(
    Math.min(
      Date.now(),
      queryEnd?.getTime() ?? Infinity,
      experiment.endAt?.getTime() ?? Infinity,
      experiment.completedAt?.getTime() ?? Infinity,
    ),
  );
  // 事件按"实验自身租户"过滤而非查看者 tenantScope：expKey 允许跨租户重名（唯一索引含
  // COALESCE(tenant_id,0)），平台超管查看某租户实验时若用查看者作用域（undefined=全部租户）
  // 会把其他租户同名 expKey 的曝光/同名指标事件混入报告
  const experimentTenantFilter = exactTenantCondition(userEvents.tenantId, experiment.tenantId);
  const allowedVariants = experiment.variants.map((variant) => variant.key);
  const exposureVariant = sql<string>`${userEvents.properties}->>'variantKey'`;
  const activation = Math.max(experiment.activatedAt?.getTime() ?? Infinity, experiment.startAt?.getTime() ?? 0);
  const exposureWhere = buildWhere(
    eq(userEvents.eventName, ANALYTICS_EXPERIMENT_EXPOSURE_EVENT),
    experimentTenantFilter,
    Number.isFinite(activation) ? gte(userEvents.createdAt, new Date(activation)) : sql`FALSE`,
    lte(userEvents.createdAt, end),
    inArray(exposureVariant, allowedVariants),
  );
  const conversionWhere = buildWhere(
    eq(userEvents.eventName, experiment.metricEventName),
    experimentTenantFilter,
    lte(userEvents.createdAt, end),
    Number.isFinite(activation) ? gte(userEvents.createdAt, new Date(activation)) : sql`FALSE`,
  );
  const rows = (await db.execute(sql`
    WITH first_exposure AS (
      SELECT DISTINCT ON (${userEvents.distinctId}) ${userEvents.distinctId} AS distinct_id,
             (${exposureVariant}) AS variant_key,
             ${userEvents.createdAt} AS first_exposure_at, ${userEvents.id} AS first_exposure_id
      FROM ${userEvents}
      WHERE ${exposureWhere}
        AND ${userEvents.distinctId} IS NOT NULL
        AND (${userEvents.properties}->>'expKey') = ${experiment.expKey}
        AND (${userEvents.properties}->>'experimentId') = ${String(experiment.id)}
      ORDER BY ${userEvents.distinctId}, ${userEvents.createdAt}, ${userEvents.id}
    ), exposures AS (
      SELECT * FROM first_exposure ${start ? sql`WHERE first_exposure_at >= ${start.toISOString()}::timestamptz` : sql``}
    ), conversion_events AS (
      -- 独立 CTE 使 conversionWhere 的 "user_events".* 列引用合法：
      -- 若直接 JOIN "user_events" c，别名会隐藏原表名导致整条 SQL 运行时报错
      SELECT ${userEvents.distinctId} AS distinct_id, ${userEvents.createdAt} AS created_at, ${userEvents.id} AS id
      FROM ${userEvents}
      WHERE ${conversionWhere}
        AND ${userEvents.distinctId} IS NOT NULL
    ), conversions AS (
      SELECT e.variant_key AS variant_key, COUNT(DISTINCT c.distinct_id)::int AS conversions
      FROM exposures e
      JOIN conversion_events c ON c.distinct_id = e.distinct_id
        AND (c.created_at, c.id) > (e.first_exposure_at, e.first_exposure_id)
      GROUP BY e.variant_key
    ), exposure_counts AS (
      SELECT variant_key, COUNT(DISTINCT distinct_id)::int AS exposures FROM exposures GROUP BY variant_key
    )
    SELECT ec.variant_key, ec.exposures, COALESCE(c.conversions, 0)::int AS conversions
    FROM exposure_counts ec
    LEFT JOIN conversions c ON c.variant_key = ec.variant_key
  `)) as unknown as Array<{ variant_key: string; exposures: number; conversions: number }>;
  const byVariant = new Map(rows.map((row) => [row.variant_key, row]));
  // 对照组固定取变体列表首项：与创建实验时「第一个变体是对照组」的约定一致
  const counts = experiment.variants.map((variant) => {
    const row = byVariant.get(variant.key);
    return {
      key: variant.key,
      weight: variant.weight,
      exposures: Number(row?.exposures ?? 0),
      conversions: Number(row?.conversions ?? 0),
    };
  });
  const control = counts[0];
  const controlRate = control && control.exposures > 0 ? control.conversions / control.exposures : 0;

  const variants: AnalyticsExperimentReportVariant[] = counts.map((item, index) => {
    const conversionRate = item.exposures > 0 ? round1(pct(item.conversions / item.exposures)) : 0;
    const base = {
      variantKey: item.key,
      exposures: item.exposures,
      conversions: item.conversions,
      conversionRate,
      isControl: index === 0,
    };
    if (index === 0 || !control) {
      return {
        ...base,
        absoluteUplift: null,
        relativeUplift: null,
        pValue: null,
        confidenceLow: null,
        confidenceHigh: null,
        significant: false,
        normalApproxValid: false,
      };
    }
    const test = twoProportionZTest(control.conversions, control.exposures, item.conversions, item.exposures);
    if (!test) {
      return {
        ...base,
        absoluteUplift: null,
        relativeUplift: null,
        pValue: null,
        confidenceLow: null,
        confidenceHigh: null,
        significant: false,
        normalApproxValid: false,
      };
    }
    const variantRate = item.exposures > 0 ? item.conversions / item.exposures : 0;
    return {
      ...base,
      absoluteUplift: round2(pct(test.absoluteDiff)),
      relativeUplift: controlRate > 0 ? round1(pct((variantRate - controlRate) / controlRate)) : null,
      pValue: roundP(test.pValue),
      confidenceLow: round2(pct(test.confidenceLow)),
      confidenceHigh: round2(pct(test.confidenceHigh)),
      significant: test.normalApproxValid && test.pValue < EXPERIMENT_ALPHA,
      normalApproxValid: test.normalApproxValid,
    };
  });

  const srm = srmTest(
    counts.map((c) => c.exposures),
    counts.map((c) => c.weight),
  );
  return {
    experimentId: experiment.id,
    expKey: experiment.expKey,
    metricEventName: experiment.metricEventName,
    variants,
    totalExposures: counts.reduce((sum, c) => sum + c.exposures, 0),
    srm: srm ? { chiSquare: round2(srm.chiSquare), pValue: roundP(srm.pValue), mismatch: srm.mismatch } : null,
    requiredSamplePerVariant: requiredSamplePerVariant(controlRate),
  };
}

export function __resetAnalyticsExperimentCacheForTest(): void {
  invalidateAssignmentCache();
}
