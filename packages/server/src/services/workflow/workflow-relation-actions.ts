import { and, eq, inArray } from 'drizzle-orm';
import { workflowInstances, workflowTasks } from '../../db/schema';
import { hasPermission } from '../../lib/context';
import { exactTenantCondition } from '../../lib/tenant';
import type { RelationAction, ResolveRelationActions } from '../platform/relations/types';

export const findApprovalTaskRelationActions: ResolveRelationActions = async (ids, anchor, access) => {
  const actions = new Map<number, RelationAction>();
  if (await hasPermission('workflow:task:handle')) {
    const rows = await access.db
      .select({ id: workflowTasks.id, instanceId: workflowTasks.instanceId })
      .from(workflowTasks)
      .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
      .where(
        and(
          inArray(workflowTasks.id, ids),
          eq(workflowTasks.status, 'pending'),
          eq(workflowTasks.assigneeId, access.user.userId),
          eq(workflowInstances.status, 'running'),
          exactTenantCondition(workflowInstances.tenantId, anchor.tenantId),
        ),
      );
    for (const row of rows)
      actions.set(row.id, { label: '办理审批', target: { type: 'workflow.instance', key: String(row.instanceId) } });
  }
  return actions;
};

export const findApprovalInstanceRelationActions: ResolveRelationActions = async (ids, anchor, access) => {
  const actions = new Map<number, RelationAction>();
  if (await hasPermission('workflow:task:handle')) {
    const rows = await access.db
      .selectDistinct({ id: workflowInstances.id })
      .from(workflowInstances)
      .innerJoin(workflowTasks, eq(workflowTasks.instanceId, workflowInstances.id))
      .where(
        and(
          inArray(workflowInstances.id, ids),
          eq(workflowInstances.status, 'running'),
          eq(workflowTasks.status, 'pending'),
          eq(workflowTasks.assigneeId, access.user.userId),
          exactTenantCondition(workflowInstances.tenantId, anchor.tenantId),
        ),
      );
    for (const row of rows)
      actions.set(row.id, { label: '办理审批', target: { type: 'workflow.instance', key: String(row.id) } });
  }
  return actions;
};
