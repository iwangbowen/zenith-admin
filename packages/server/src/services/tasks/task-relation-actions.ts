import { and, inArray } from 'drizzle-orm';
import { asyncTasks } from '../../db/schema';
import { hasPermission } from '../../lib/context';
import { exactTenantCondition } from '../../lib/tenant';
import type { RelationAction, ResolveRelationActions } from '../platform/relations/types';

export const findTaskRelationActions: ResolveRelationActions = async (ids, anchor, access) => {
  const actions = new Map<number, RelationAction>();
  if (await hasPermission('system:async-task:manage')) {
    const rows = await access.db
      .select({ id: asyncTasks.id })
      .from(asyncTasks)
      .where(
        and(
          inArray(asyncTasks.id, ids),
          exactTenantCondition(asyncTasks.tenantId, anchor.tenantId),
          inArray(asyncTasks.status, ['failed', 'cancelled']),
        ),
      );
    for (const row of rows)
      actions.set(row.id, { label: '处理任务', target: { type: 'tasks.async', key: String(row.id) } });
  }
  return actions;
};
