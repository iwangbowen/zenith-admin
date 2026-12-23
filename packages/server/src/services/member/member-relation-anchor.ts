import { isNull } from 'drizzle-orm';
import { members } from '../../db/schema';
import { anchorIdsWhere, numericAnchorResolver } from '../platform/relations/anchor-batch';
import { getDataScopeCondition } from '../../lib/data-scope';
import { hasPermission, runWithCurrentUser } from '../../lib/context';
import { tenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import type { RelationAccessContext, VisibleEntityAnchor } from '../platform/relations/types';

async function resolveMembers(ids: number[], access: RelationAccessContext): Promise<VisibleEntityAnchor[]> {
  return runWithCurrentUser(access.user, async () => {
    if (!(await hasPermission('member:member:list'))) return [];
    const scope = await getDataScopeCondition({
      currentUserId: access.user.userId,
      executor: access.db,
      ownerColumn: members.createdBy,
    });
    const rows = await access.db
      .select({ id: members.id, nickname: members.nickname, tenantId: members.tenantId })
      .from(members)
      .where(
        buildWhere(
          anchorIdsWhere(members.id, ids),
          isNull(members.deletedAt),
          tenantCondition(members, access.user),
          scope,
        ),
      )
      .limit(ids.length);
    return rows.map((row): VisibleEntityAnchor => ({
      ref: { type: 'member.member', key: String(row.id) },
      title: row.nickname || `会员 #${row.id}`,
      tenantId: row.tenantId,
    }));
  });
}

export const memberAnchor = numericAnchorResolver('member.member', resolveMembers);
