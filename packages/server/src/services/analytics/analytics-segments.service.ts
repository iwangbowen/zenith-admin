/**
 * 用户分群 CRUD + 规则 SQL 构建 + 成员物化。
 *
 * 安全设计：
 *  - 支持事件、画像和会员业务条件，规则不嵌套分群
 *  - 条件 → distinctId 集合的 SQL 全部走白名单列 / 参数化比较（见 analytics-property-filter），不做 Node 内存 IN 展开
 *  - AND 用 SQL INTERSECT、OR 用 SQL UNION，全部下推数据库执行
 *  - 所有读写强制 tenantScope / currentCreateTenantId，物化任务通过 ensureSegmentExists 在任务执行上下文重新校验归属
 */
import { and, desc, eq, exists, gt, gte, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { listRows } from '../../lib/list-query';
import { requireFirstRow } from '../../lib/db-assert';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import {
  analyticsUserSegments,
  analyticsSegmentMembers,
  analyticsUserProfiles,
  memberCoupons,
  memberPointAccounts,
  memberPointBatches,
  members,
  memberTagBindings,
  userEvents,
} from '../../db/schema';
import type { AnalyticsUserSegmentRow } from '../../db/schema';
import type { DbExecutor } from '../../db/types';
import { analyticsContract, analyticsSegmentMemberConditionSchema } from '@zenith/shared/analytics';
import type {
  AnalyticsSegmentRule,
  AnalyticsSegmentEventCondition,
  AnalyticsSegmentAttributeCondition,
  AnalyticsSegmentMemberCondition,
  CreateAnalyticsUserSegmentInput,
  UpdateAnalyticsUserSegmentInput,
} from '@zenith/shared/analytics';
import { formatDateTime, formatNullableDateTime, formatTimestamps } from '../../lib/datetime';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { currentCreateTenantId, tenantScope, exactTenantCondition } from '../../lib/tenant';
import { startOfDaysAgo } from '../../lib/analytics-helpers';
import logger from '../../lib/logger';
import { buildJsonPropertyCondition, buildColumnCompareCondition, PROPERTY_KEY_RE } from './analytics-property-filter';
import type { PaginationQuery, QueryOutputOf } from '@zenith/shared/core';

export function mapSegment(row: AnalyticsUserSegmentRow) {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    description: row.description,
    rules: row.rules,
    sourceType: row.sourceType,
    sourceConfig: row.sourceConfig ?? null,
    frozenAt: formatNullableDateTime(row.frozenAt),
    status: row.status,
    estimatedSize: row.estimatedSize,
    snapshotAt: formatNullableDateTime(row.snapshotAt),
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    ...formatTimestamps(row),
  };
}

// ─── 规则合法性校验（字段白名单，禁止 cohort 嵌套已在 zod discriminatedUnion 层保证）───
const ATTRIBUTE_DIRECT_FIELDS = new Set(['identityType', 'userId', 'memberId']);
const ATTRIBUTE_PROPERTY_FIELD_RE = /^property\.([a-zA-Z0-9_.-]{1,64})$/;

function validateRules(rules: AnalyticsSegmentRule): void {
  if (rules.conditions.length < 1 || rules.conditions.length > 10) {
    throw new HTTPException(400, { message: '分群条件数量需在 1~10 之间' });
  }
  for (const condition of rules.conditions) {
    if (condition.type === 'event') {
      for (const f of condition.properties ?? []) {
        if (!PROPERTY_KEY_RE.test(f.key)) throw new HTTPException(400, { message: `非法的属性 key：${f.key}` });
      }
      continue;
    }
    if (condition.type === 'member') {
      if (!analyticsSegmentMemberConditionSchema.safeParse(condition).success) {
        throw new HTTPException(400, { message: '无效的会员分群条件' });
      }
      continue;
    }
    const field = condition.field;
    if (!ATTRIBUTE_DIRECT_FIELDS.has(field) && !ATTRIBUTE_PROPERTY_FIELD_RE.test(field)) {
      throw new HTTPException(400, { message: `不支持的属性字段：${field}` });
    }
  }
}

// ─── 列表 / 详情 ──────────────────────────────────────────────────────────────

export async function listSegments(q: QueryOutputOf<typeof analyticsContract.segments>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    keywordCondition(q.keyword, [analyticsUserSegments.name], 'ilike'),
    q.status ? eq(analyticsUserSegments.status, q.status) : undefined,
    tenantScope(analyticsUserSegments),
  );

  return listRows({
    page: page,
    pageSize: pageSize,
    table: analyticsUserSegments,
    where,
    orderBy: [desc(analyticsUserSegments.id)],
    map: mapSegment,
  });
}

/** 取分群行并校验 tenant 归属；不存在或无权访问时抛 404。供路由与物化任务共用作为唯一鉴权入口。 */
export async function ensureSegmentExists(id: number): Promise<AnalyticsUserSegmentRow> {
  const where = buildWhere(eq(analyticsUserSegments.id, id), tenantScope(analyticsUserSegments));
  return requireFirstRow(db.select().from(analyticsUserSegments).where(where).limit(1), '分群不存在');
}

/**
 * 提交重算前的可物化校验：冻结分群成员为不可变快照，路由层直接拒绝（409），
 * 不再下发注定失败的异步任务（任务中心会出现悬挂的 pending/失败任务且错误信息被稀释）。
 */
export async function ensureSegmentMaterializable(id: number): Promise<AnalyticsUserSegmentRow> {
  const row = await ensureSegmentExists(id);
  if (row.frozenAt) throw new HTTPException(409, { message: '冻结分群使用快照成员，不支持重算' });
  return row;
}

/** 供其他模块（漏斗 segmentId、事件分析 segmentId）复用的只读归属校验。 */
export async function ensureSegmentAccessible(id: number): Promise<AnalyticsUserSegmentRow> {
  const row = await ensureSegmentExists(id);
  if (row.status !== 'enabled' || row.snapshotRuleVersion !== row.ruleVersion) {
    throw new HTTPException(409, { message: '分群快照未就绪，请先重算成员' });
  }
  return row;
}

/** 分群成员 distinctId 子查询（用于 IN 过滤），调用方需先 ensureSegmentAccessible 校验归属。 */
export function segmentMemberDistinctIdSubquery(segmentId: number) {
  return db
    .select({ distinctId: analyticsSegmentMembers.distinctId })
    .from(analyticsSegmentMembers)
    .innerJoin(analyticsUserSegments, eq(analyticsUserSegments.id, analyticsSegmentMembers.segmentId))
    .where(
      and(
        eq(analyticsSegmentMembers.segmentId, segmentId),
        eq(analyticsUserSegments.status, 'enabled'),
        eq(analyticsUserSegments.snapshotRuleVersion, analyticsUserSegments.ruleVersion),
        sql`${analyticsSegmentMembers.tenantId} IS NOT DISTINCT FROM ${userEvents.tenantId}`,
      ),
    );
}

export async function getSegmentDetail(id: number) {
  return mapSegment(await ensureSegmentExists(id));
}

// ─── 创建 / 更新 / 删除 ───────────────────────────────────────────────────────
export async function createSegment(input: CreateAnalyticsUserSegmentInput) {
  validateRules(input.rules);
  try {
    const [row] = await db
      .insert(analyticsUserSegments)
      .values({
        tenantId: currentCreateTenantId(),
        name: input.name,
        description: input.description ?? null,
        rules: input.rules,
        status: input.status ?? 'enabled',
      })
      .returning();
    return mapSegment(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '分群名称已存在');
    throw err;
  }
}

export async function updateSegment(id: number, input: UpdateAnalyticsUserSegmentInput) {
  const segment = await ensureSegmentExists(id);
  if (segment.frozenAt && input.rules)
    throw new HTTPException(409, { message: '冻结分群的规则不可修改，请新建规则分群' });
  if (input.rules) validateRules(input.rules);
  try {
    const [row] = await db
      .update(analyticsUserSegments)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.rules !== undefined ? { rules: input.rules } : {}),
        ...(input.rules !== undefined
          ? {
              ruleVersion: sql`${analyticsUserSegments.ruleVersion} + 1`,
              snapshotAt: null,
              estimatedSize: 0,
            }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      })
      .where(eq(analyticsUserSegments.id, id))
      .returning();
    return mapSegment(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '分群名称已存在');
    throw err;
  }
}

export async function deleteSegment(id: number) {
  await ensureSegmentExists(id);
  await db.delete(analyticsUserSegments).where(eq(analyticsUserSegments.id, id));
}

// ─── 成员分页 ─────────────────────────────────────────────────────────────────
export type SegmentMembersQuery = PaginationQuery;
export async function listSegmentMembers(id: number, q: SegmentMembersQuery) {
  await ensureSegmentExists(id);
  const { page, pageSize } = q;
  const where = eq(analyticsSegmentMembers.segmentId, id);
  return listRows({
    page,
    pageSize,
    table: analyticsSegmentMembers,
    where,
    orderBy: [desc(analyticsSegmentMembers.id)],
    map: (r) => ({
      id: r.id,
      segmentId: r.segmentId,
      tenantId: r.tenantId,
      distinctId: r.distinctId,
      identityType: r.identityType,
      userId: r.userId,
      memberId: r.memberId,
      snapshotAt: formatDateTime(r.snapshotAt),
    }),
  });
}

// ─── 规则 → distinctId 集合 SQL 构建 ─────────────────────────────────────────
function buildEventConditionSelect(condition: AnalyticsSegmentEventCondition, tenantId: number | null): SQL {
  const conditions: SQL[] = [
    eq(userEvents.eventName, condition.eventName),
    gte(userEvents.createdAt, startOfDaysAgo(condition.days)),
    isNotNull(userEvents.distinctId),
    exactTenantCondition(sql`${userEvents.tenantId}`, tenantId),
  ];
  for (const f of condition.properties ?? []) conditions.push(buildJsonPropertyCondition(userEvents.properties, f));
  // oxlint-disable-next-line eslint-js/no-restricted-syntax -- 数据驱动：按规则 properties 逐条追加 JSON 属性条件；基础条件保证非空
  const where = buildWhere(...conditions);
  const minCount = condition.minCount ?? 1;
  if (minCount <= 1) {
    return sql`(SELECT DISTINCT ${userEvents.distinctId} AS distinct_id FROM ${userEvents} WHERE ${where})`;
  }
  return sql`(SELECT ${userEvents.distinctId} AS distinct_id FROM ${userEvents} WHERE ${where} GROUP BY ${userEvents.distinctId} HAVING COUNT(*) >= ${minCount})`;
}

/** 属性条件：内置列直接比较，`properties.xxx` 走 JSON 属性比较 */
function attributeFieldCondition(condition: AnalyticsSegmentAttributeCondition): SQL {
  if (condition.field === 'identityType') {
    return buildColumnCompareCondition(analyticsUserProfiles.identityType, condition.op, condition.value);
  }
  if (condition.field === 'userId') {
    return buildColumnCompareCondition(analyticsUserProfiles.userId, condition.op, condition.value);
  }
  if (condition.field === 'memberId') {
    return buildColumnCompareCondition(analyticsUserProfiles.memberId, condition.op, condition.value);
  }
  const match = ATTRIBUTE_PROPERTY_FIELD_RE.exec(condition.field);
  if (!match) throw new HTTPException(400, { message: `不支持的属性字段：${condition.field}` });
  return buildJsonPropertyCondition(analyticsUserProfiles.properties, {
    key: match[1],
    op: condition.op,
    value: condition.value,
  });
}

function buildAttributeConditionSelect(condition: AnalyticsSegmentAttributeCondition, tenantId: number | null): SQL {
  const where = buildWhere(
    exactTenantCondition(sql`${analyticsUserProfiles.tenantId}`, tenantId),
    attributeFieldCondition(condition),
  );
  return sql`(SELECT DISTINCT ${analyticsUserProfiles.distinctId} AS distinct_id FROM ${analyticsUserProfiles} WHERE ${where})`;
}

const DAY_MS = 86_400_000;

function buildMemberConditionSelect(
  condition: AnalyticsSegmentMemberCondition,
  tenantId: number | null,
  now: Date,
): SQL {
  const activeMember = buildWhere(
    exactTenantCondition(members.tenantId, tenantId),
    eq(members.status, 'active'),
    isNull(members.deletedAt),
  );
  const identity = sql`'m:' || ${members.id}::text`;
  const memberSelect = (predicate: SQL | undefined) =>
    sql`(SELECT ${identity} AS distinct_id FROM ${members} WHERE ${activeMember} AND ${predicate})`;
  switch (condition.field) {
    case 'levelId':
      return memberSelect(eq(members.levelId, condition.value));
    case 'tagId':
      return sql`(SELECT ${identity} AS distinct_id FROM ${members} JOIN ${memberTagBindings}
        ON ${memberTagBindings.memberId} = ${members.id} WHERE ${activeMember} AND ${eq(memberTagBindings.tagId, condition.value)})`;
    case 'pointsBalance': {
      const compare = { eq, neq: ne, gt, gte, lt, lte }[condition.op];
      return sql`(SELECT ${identity} AS distinct_id FROM ${members} JOIN ${memberPointAccounts}
        ON ${memberPointAccounts.memberId} = ${members.id} WHERE ${activeMember}
        AND ${compare(memberPointAccounts.balance, condition.value)})`;
    }
    case 'registeredWithinDays':
      return memberSelect(
        and(gte(members.createdAt, new Date(now.getTime() - condition.value * DAY_MS)), lte(members.createdAt, now)),
      );
    case 'pointsExpiringWithinDays': {
      const deadline = new Date(now.getTime() + condition.value * DAY_MS);
      const matchingBatch = sql`(SELECT 1 FROM ${memberPointBatches} WHERE ${and(
        eq(memberPointBatches.memberId, members.id),
        gt(memberPointBatches.remaining, 0),
        gt(memberPointBatches.expiresAt, now),
        lte(memberPointBatches.expiresAt, deadline),
      )})`;
      return memberSelect(exists(matchingBatch));
    }
    case 'couponExpiringWithinDays': {
      const deadline = new Date(now.getTime() + condition.value * DAY_MS);
      const matchingCoupon = sql`(SELECT 1 FROM ${memberCoupons} WHERE ${and(
        eq(memberCoupons.memberId, members.id),
        eq(memberCoupons.status, 'unused'),
        or(isNull(memberCoupons.validFrom), lte(memberCoupons.validFrom, now)),
        gt(memberCoupons.expireAt, now),
        lte(memberCoupons.expireAt, deadline),
      )})`;
      return memberSelect(exists(matchingCoupon));
    }
    case 'vipExpiringWithinDays': {
      const deadline = new Date(now.getTime() + condition.value * DAY_MS);
      return memberSelect(and(gt(members.vipExpireAt, now), lte(members.vipExpireAt, deadline)));
    }
  }
}

/** 将分群规则编译为 distinctId 集合 SQL（AND→INTERSECT，OR→UNION），全部下推数据库执行。导出供单测验证注入防护与 AND/OR 语义。 */
export function buildSegmentDistinctIdSql(rules: AnalyticsSegmentRule, tenantId: number | null, now = new Date()): SQL {
  const selects = rules.conditions.map((condition) => {
    switch (condition.type) {
      case 'event':
        return buildEventConditionSelect(condition, tenantId);
      case 'attribute':
        return buildAttributeConditionSelect(condition, tenantId);
      case 'member':
        return buildMemberConditionSelect(condition, tenantId, now);
    }
  });
  if (selects.length === 1) return selects[0];
  const joiner = rules.operator === 'AND' ? sql` INTERSECT ` : sql` UNION `;
  return sql.join(selects, joiner);
}

// ─── 物化 ─────────────────────────────────────────────────────────────────────
/**
 * 重算并物化分群成员快照：事务内清空旧快照 + INSERT ... SELECT 写入新成员 + 回写 estimatedSize/snapshotAt。
 * 通过 ensureSegmentExists 在调用者（HTTP 请求或异步任务恢复的 currentUser() 上下文）身份下重新校验 tenant 归属，
 * 避免任务执行期跨租户误算。
 */
export async function materializeSegment(segmentId: number, executor?: DbExecutor): Promise<{ estimatedSize: number }> {
  const segment = await ensureSegmentExists(segmentId);
  return materializeSegmentRow(segment, executor);
}

/**
 * 物化核心：不做归属校验，调用方负责。
 * 定时刷新是平台级作业（无登录用户上下文），无法走 `ensureSegmentExists` 的 tenantScope，
 * 因此拆出本函数供 cron 逐个租户的分群复用。
 */
async function materializeSegmentRow(
  segment: AnalyticsUserSegmentRow,
  executor?: DbExecutor,
): Promise<{ estimatedSize: number }> {
  if (segment.frozenAt) throw new HTTPException(409, { message: '冻结分群使用快照成员，不支持重算' });
  const segmentId = segment.id;

  const run = async (tx: DbExecutor) => {
    const [current] = await tx
      .select({ version: analyticsUserSegments.ruleVersion })
      .from(analyticsUserSegments)
      .where(eq(analyticsUserSegments.id, segmentId))
      .for('update');
    if (!current || current.version !== segment.ruleVersion)
      throw new HTTPException(409, { message: '分群规则已变更，请重新计算' });
    const snapshotAt = new Date();
    const distinctIdSql = buildSegmentDistinctIdSql(segment.rules, segment.tenantId, snapshotAt);
    await tx.delete(analyticsSegmentMembers).where(eq(analyticsSegmentMembers.segmentId, segmentId));
    await tx.execute(sql`
      INSERT INTO analytics_segment_members (segment_id, tenant_id, distinct_id, identity_type, user_id, member_id, snapshot_at)
      SELECT ${segmentId}, ${segment.tenantId}, m.distinct_id,
        COALESCE(p.identity_type, 'member'), p.user_id, COALESCE(p.member_id, a.id), ${snapshotAt.toISOString()}::timestamptz
      FROM (${distinctIdSql}) AS m
      LEFT JOIN analytics_user_profiles p ON p.distinct_id = m.distinct_id AND p.tenant_id IS NOT DISTINCT FROM ${segment.tenantId}
      LEFT JOIN ${members} a ON a.id = CASE WHEN p.distinct_id IS NULL AND m.distinct_id ~ '^m:[1-9][0-9]{0,9}$'
        THEN substring(m.distinct_id FROM 3)::bigint END
        AND a.tenant_id IS NOT DISTINCT FROM ${segment.tenantId} AND a.status = 'active' AND a.deleted_at IS NULL
      WHERE p.distinct_id IS NOT NULL OR a.id IS NOT NULL
      ON CONFLICT (segment_id, distinct_id) DO NOTHING
    `);
    const [{ count }] = await tx
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(analyticsSegmentMembers)
      .where(eq(analyticsSegmentMembers.segmentId, segmentId));
    await tx
      .update(analyticsUserSegments)
      .set({
        estimatedSize: count,
        snapshotAt,
        snapshotRuleVersion: segment.ruleVersion,
        snapshotVersion: sql`${analyticsUserSegments.snapshotVersion} + 1`,
      })
      .where(eq(analyticsUserSegments.id, segmentId));
    return { estimatedSize: count };
  };

  if (executor) return run(executor);
  return db.transaction((tx) => run(tx));
}

/**
 * 定时重算全部启用中的分群（cron）。
 *
 * 分群快照不自动刷新时会静默过期——触达活动会按几天前的成员名单发送，
 * 且分析页的 segmentId 过滤结果与实际人群不符，两者都不报错，极难发现。
 *
 * 单个分群失败不影响其余分群：规则可能引用了已删除的属性 key，
 * 一个坏分群不应阻塞整批刷新。
 */
export async function refreshAllSegments(): Promise<{ total: number; succeeded: number; failed: number }> {
  const segments = await db
    .select()
    .from(analyticsUserSegments)
    .where(and(eq(analyticsUserSegments.status, 'enabled'), isNull(analyticsUserSegments.frozenAt)));

  let succeeded = 0;
  let failed = 0;
  for (const segment of segments) {
    try {
      await materializeSegmentRow(segment);
      succeeded++;
    } catch (err) {
      failed++;
      logger.error('[analytics-segments] 分群定时刷新失败', { segmentId: segment.id, name: segment.name, err });
    }
  }
  return { total: segments.length, succeeded, failed };
}
