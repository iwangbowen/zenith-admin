import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '../../db';
import { members } from '../../db/schema';
import { exactTenantCondition } from '../../lib/tenant';
import type { MemberJwtPayload } from '../../middleware/member-auth';

export type CmsPageMember = Pick<MemberJwtPayload, 'memberId' | 'tenantId'>;

/** CMS sites are platform-wide. Entitlement belongs to the authenticated account and its exact tenant. */
export async function hasCmsPageVip(member: CmsPageMember): Promise<boolean> {
  const [eligible] = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, member.memberId),
        exactTenantCondition(members.tenantId, member.tenantId),
        eq(members.status, 'active'),
        isNull(members.deletedAt),
        gt(members.vipExpireAt, sql`statement_timestamp()`),
      ),
    )
    .limit(1);
  return eligible !== undefined;
}
