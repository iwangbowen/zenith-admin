/**
 * 从漏斗流失 / 留存未回访结果冻结分群：复用图表下钻 SQL 取 distinctId，
 * 写入不可变成员快照，后续触达直接读取该快照。
 */
import { eq, sql } from 'drizzle-orm';
import { db } from '../../db';
import { analyticsSegmentMembers, analyticsUserSegments } from '../../db/schema';
import type { CreateFrozenSegmentInput } from '@zenith/shared/analytics';
import { currentCreateTenantId } from '../../lib/tenant';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { buildFunnelDrillSql, buildRetentionDrillSql } from './analytics-drill.service';
import { mapSegment } from './analytics-segments.service';

/** 冻结人群上限：与一次分析可解释的范围一致，超出时让用户收窄筛选条件。 */
const FROZEN_SEGMENT_MAX_MEMBERS = 50_000;

export async function createFrozenSegment(input: CreateFrozenSegmentInput) {
  const drillSql =
    input.context.type === 'funnel' ? buildFunnelDrillSql(input.context) : buildRetentionDrillSql(input.context);
  const now = new Date();

  try {
    return await db.transaction(async (tx) => {
      const [segment] = await tx
        .insert(analyticsUserSegments)
        .values({
          tenantId: currentCreateTenantId(),
          name: input.name,
          description: input.description ?? null,
          // 冻结分群不使用规则圈选；保留一个可展示的占位条件，防止 rules 为空破坏列表渲染
          rules: {
            operator: 'AND',
            conditions: [{ type: 'attribute', field: 'identityType', op: 'neq', value: '__frozen__' }],
          },
          sourceType: input.sourceType,
          sourceConfig: input.context as unknown as Record<string, unknown>,
          frozenAt: now,
          status: 'enabled',
          estimatedSize: 0,
          snapshotAt: now,
          ruleVersion: 1,
          snapshotVersion: 1,
          snapshotRuleVersion: 1,
        })
        .returning();

      await tx.execute(sql`
        INSERT INTO ${analyticsSegmentMembers} (segment_id, tenant_id, distinct_id, identity_type, user_id, member_id, snapshot_at)
        SELECT ${segment.id}, d.tenant_id, d.distinct_id,
               COALESCE(p.identity_type, 'anonymous'::analytics_identity_type),
               p.user_id, p.member_id, now()
        FROM (${drillSql}) AS d
        LEFT JOIN analytics_user_profiles p
          ON p.tenant_id IS NOT DISTINCT FROM d.tenant_id AND p.distinct_id = d.distinct_id
        LIMIT ${FROZEN_SEGMENT_MAX_MEMBERS}
        ON CONFLICT (segment_id, distinct_id) DO NOTHING
      `);

      const [{ count }] = await tx
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(analyticsSegmentMembers)
        .where(eq(analyticsSegmentMembers.segmentId, segment.id));
      const [updated] = await tx
        .update(analyticsUserSegments)
        .set({ estimatedSize: count, snapshotAt: new Date() })
        .where(eq(analyticsUserSegments.id, segment.id))
        .returning();
      return mapSegment(updated);
    });
  } catch (err) {
    rethrowPgUniqueViolation(err, '分群名称已存在');
    throw err;
  }
}
