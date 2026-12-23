import { and, eq, isNull, sql } from 'drizzle-orm';
import { analyticsCampaignDeliveries, analyticsSegmentMembers, members, users } from '../../db/schema';
import type { AnalyticsSegmentCampaignRow } from '../../db/schema';
import type { DbExecutor } from '../../db/types';
import { exactTenantCondition } from '../../lib/tenant';

type CampaignRecipientScope = Pick<AnalyticsSegmentCampaignRow, 'id' | 'segmentId' | 'tenantId' | 'channel'>;

function recipients(campaign: CampaignRecipientScope) {
  return sql`
    WITH contacts AS (
      SELECT m.distinct_id, m.identity_type, m.user_id, m.member_id,
             CASE ${campaign.channel}::text
               WHEN 'email' THEN lower(trim(coalesce(u.email, a.email)))
               WHEN 'sms' THEN trim(coalesce(u.phone, a.phone))
               WHEN 'in_app' THEN CASE WHEN a.id IS NOT NULL THEN 'm:' || a.id::text ELSE 'u:' || u.id::text END
               WHEN 'webhook' THEN CASE WHEN m.identity_type <> 'member' OR a.id IS NOT NULL THEN m.distinct_id END
             END AS destination
      FROM ${analyticsSegmentMembers} m
      LEFT JOIN ${users} u ON m.identity_type = 'admin' AND u.id = m.user_id
        AND u.tenant_id IS NOT DISTINCT FROM m.tenant_id AND u.status = 'enabled'
      LEFT JOIN ${members} a ON m.identity_type = 'member' AND a.id = m.member_id
         AND a.tenant_id IS NOT DISTINCT FROM m.tenant_id AND a.status = 'active' AND a.deleted_at IS NULL
      WHERE m.segment_id = ${campaign.segmentId} AND m.tenant_id IS NOT DISTINCT FROM ${campaign.tenantId}::integer
    ), qualified AS (
      SELECT *, CASE
        WHEN destination IS NULL OR destination = '' THEN false
        WHEN ${campaign.channel}::text = 'email' THEN destination ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
        WHEN ${campaign.channel}::text = 'sms' THEN destination ~ '^[+]?[0-9]{7,20}$'
        ELSE true END AS eligible
      FROM contacts
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY destination ORDER BY eligible DESC, distinct_id) AS destination_rank
      FROM qualified
    )`;
}

export async function countCampaignRecipients(executor: DbExecutor, campaign: CampaignRecipientScope) {
  const [row] = await executor.execute<{ total: number; eligible: number }>(sql`
    ${recipients(campaign)}
    SELECT count(*)::int AS total, count(*) FILTER (WHERE eligible AND destination_rank = 1)::int AS eligible FROM ranked
  `);
  return { total: row.total, eligible: row.eligible, skipped: row.total - row.eligible };
}

export async function freezeCampaignRecipients(executor: DbExecutor, campaign: CampaignRecipientScope) {
  await executor.execute(sql`
    ${recipients(campaign)}
    INSERT INTO ${analyticsCampaignDeliveries} (campaign_id, distinct_id, identity_type, user_id, member_id, status, reason)
    SELECT ${campaign.id}, distinct_id, identity_type, user_id, member_id,
           (CASE WHEN eligible AND destination_rank = 1 THEN 'pending' ELSE 'skipped' END)::analytics_campaign_delivery_status,
           CASE WHEN NOT eligible THEN '渠道不可用或账号停用' WHEN destination_rank > 1 THEN '重复收件地址' END
    FROM ranked
  `);
}

export async function loadCampaignRecipient(
  executor: DbExecutor,
  campaign: CampaignRecipientScope,
  row: typeof analyticsCampaignDeliveries.$inferSelect,
) {
  if (row.identityType === 'admin' && row.userId) {
    const [user] = await executor
      .select({ name: users.nickname, email: users.email, phone: users.phone })
      .from(users)
      .where(
        and(
          eq(users.id, row.userId),
          exactTenantCondition(users.tenantId, campaign.tenantId),
          eq(users.status, 'enabled'),
        ),
      );
    return user && { recipient: { type: 'user' as const, id: row.userId }, ...user };
  }
  if (row.identityType === 'member' && row.memberId) {
    const [member] = await executor
      .select({ name: members.nickname, email: members.email, phone: members.phone })
      .from(members)
      .where(
        and(
          eq(members.id, row.memberId),
          exactTenantCondition(members.tenantId, campaign.tenantId),
          eq(members.status, 'active'),
          isNull(members.deletedAt),
        ),
      );
    return member && { recipient: { type: 'member' as const, id: row.memberId }, ...member };
  }
  return undefined;
}
