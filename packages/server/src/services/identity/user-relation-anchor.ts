import { users } from '../../db/schema';
import { anchorIdsWhere, numericAnchorResolver } from '../platform/relations/anchor-batch';
import { getDataScopeCondition } from '../../lib/data-scope';
import { hasPermission, runWithCurrentUser } from '../../lib/context';
import { tenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import type { RelationAccessContext, VisibleEntityAnchor } from '../platform/relations/types';

async function resolveUsers(ids: number[], access: RelationAccessContext): Promise<VisibleEntityAnchor[]> {
  return runWithCurrentUser(access.user, async () => {
    if (!(await hasPermission('system:user:list'))) return [];
    const scope = await getDataScopeCondition({
      currentUserId: access.user.userId,
      executor: access.db,
      deptColumn: users.departmentId,
      ownerColumn: users.id,
    });
    const rows = await access.db
      .select({ id: users.id, nickname: users.nickname, username: users.username, tenantId: users.tenantId })
      .from(users)
      .where(buildWhere(anchorIdsWhere(users.id, ids), tenantCondition(users, access.user), scope))
      .limit(ids.length);
    return rows.map((row): VisibleEntityAnchor => ({
      ref: { type: 'identity.user', key: String(row.id) },
      title: row.nickname || row.username,
      tenantId: row.tenantId,
    }));
  });
}

export const identityUserAnchor = numericAnchorResolver('identity.user', resolveUsers);
