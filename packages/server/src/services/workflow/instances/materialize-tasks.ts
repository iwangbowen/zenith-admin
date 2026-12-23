import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { WorkflowFlowData } from '@zenith/shared/workflow';
import type { DbExecutor } from '../../../db/types';
import { workflowApprovalSlots, workflowNodeActivations, workflowTasks } from '../../../db/schema';
import { planRuntimeActivation, runtimeTaskIdentity } from '../runtime/execute';
import type { ExpandedTaskRow } from '../runtime/expand-tasks';
import { armNewTasksAsyncJobs } from './async-jobs';

function executeMaterializationWrite<T>(
  query: PromiseLike<T> & { prepare(name: string): { execute(): Promise<T> } },
  size: number,
  name: string,
) {
  return size === 1 ? query.prepare(name).execute() : query;
}

function insertFirstApproval(
  exec: DbExecutor,
  activation: typeof workflowNodeActivations.$inferInsert,
  slot: typeof workflowApprovalSlots.$inferInsert,
  task: typeof workflowTasks.$inferInsert,
) {
  // Build every INSERT through the audited executor. Each CTE reads the preceding INSERT's result.
  const node = exec
    .$with('new_activation')
    .as(exec.insert(workflowNodeActivations).values(activation).returning({ id: workflowNodeActivations.id }));
  const seat = exec.$with('new_slot').as(
    exec
      .insert(workflowApprovalSlots)
      .values({
        ...slot,
        activationId: sql`(${exec.select({ id: node.id }).from(node)})`,
      })
      .returning({ id: workflowApprovalSlots.id }),
  );
  const item = exec.$with('new_task').as(
    exec
      .insert(workflowTasks)
      .values({
        ...task,
        activationId: sql`(${exec.select({ id: node.id }).from(node)})`,
        slotId: sql`(${exec.select({ id: seat.id }).from(seat)})`,
      })
      .returning(),
  );
  return exec.with(node, seat, item).select().from(item).prepare('workflow_materialize_first_approval').execute();
}

async function linkTaskSlots(exec: DbExecutor, tasks: readonly Pick<typeof workflowTasks.$inferSelect, 'id'>[]) {
  const link = exec
    .update(workflowApprovalSlots)
    .set({ currentTaskId: workflowTasks.id })
    .from(workflowTasks)
    .where(
      and(
        eq(workflowApprovalSlots.id, workflowTasks.slotId),
        inArray(
          workflowTasks.id,
          tasks.map(({ id }) => id),
        ),
      ),
    );
  await executeMaterializationWrite(link, tasks.length, 'workflow_materialize_slot_link');
}

export async function insertMaterializedTasks(
  ctx: {
    instanceId: number;
    tenantId?: number | null;
    executor: DbExecutor;
    flowData: WorkflowFlowData;
    formData: Record<string, unknown>;
    emptyInstance?: boolean;
  },
  taskRows: readonly ExpandedTaskRow[],
  tokens: ReadonlyMap<string, number>,
) {
  if (taskRows.length === 0) return [];
  const { executor: exec, instanceId, flowData, formData } = ctx;
  const tenantId = ctx.tenantId ?? null;
  const byNode = new Map<string, ExpandedTaskRow[]>();
  for (const task of taskRows) {
    const group = byNode.get(task.nodeKey) ?? [];
    group.push(task);
    byNode.set(task.nodeKey, group);
  }
  const activations: Array<typeof workflowNodeActivations.$inferInsert> = [];
  const slots: Array<typeof workflowApprovalSlots.$inferInsert> = [];
  const pending: Array<{ values: typeof workflowTasks.$inferInsert; slotIndex?: number }> = [];
  const nodes = new Map(flowData.nodes.map(({ data }) => [data.key, data]));
  for (const [nodeKey, rows] of byNode) {
    const activationId = randomUUID();
    const { method, ratio, required, baseTotal, kind, includeInEfficiencyStats } = planRuntimeActivation(
      rows,
      nodes.get(nodeKey),
    );
    activations.push({
      id: activationId,
      instanceId,
      tokenId: tokens.get(nodeKey) ?? null,
      nodeKey,
      nodeName: rows[0].nodeName,
      kind,
      status: tokens.has(nodeKey) ? 'active' : 'approved',
      approveMethod: method,
      approveRatio: ratio,
      baseTotal,
      baseRequired: required,
      includeInEfficiencyStats,
      tenantId,
    });
    for (const expanded of rows) {
      const { taskOrder, approveMethod: _method, approveRatio: _ratio, taskKind: specified, ...row } = expanded;
      const identity = runtimeTaskIdentity({ ...row, taskKind: specified }, method);
      const values = {
        ...row,
        activationId,
        taskKind: identity.taskKind,
        waitReason: identity.waitReason,
        activatedAt: row.status === 'pending' ? new Date() : null,
      };
      if (identity.kind !== 'approval') {
        pending.push({ values });
        continue;
      }
      pending.push({ values, slotIndex: slots.length });
      slots.push({
        activationId,
        origin: 'base',
        originalAssigneeId: row.delegatedFromId ?? row.assigneeId ?? null,
        currentAssigneeId: row.assigneeId ?? null,
        status: row.status === 'approved' ? 'approved' : row.status === 'rejected' ? 'rejected' : 'pending',
        order: taskOrder ?? null,
        tenantId,
      });
    }
  }

  if (ctx.emptyInstance && pending.length === 1 && slots.length === 1) {
    const tasks = await insertFirstApproval(exec, activations[0], slots[0], pending[0].values);
    await linkTaskSlots(exec, tasks);
    await armNewTasksAsyncJobs(tasks, { id: instanceId, flowData, formData, tenantId }, exec);
    return tasks;
  }
  // Bound the number of bind parameters even for very wide approver groups.
  const batchSize = 256;
  for (let offset = 0; offset < activations.length; offset += batchSize) {
    const rows = activations.slice(offset, offset + batchSize);
    await executeMaterializationWrite(
      exec.insert(workflowNodeActivations).values(rows),
      rows.length,
      'workflow_materialize_activation',
    );
  }
  const slotRows: Array<{ id: number }> = [];
  for (let offset = 0; offset < slots.length; offset += batchSize) {
    const rows = slots.slice(offset, offset + batchSize);
    const insert = exec.insert(workflowApprovalSlots).values(rows).returning({ id: workflowApprovalSlots.id });
    slotRows.push(...(await executeMaterializationWrite(insert, rows.length, 'workflow_materialize_slot')));
  }
  // Identity values are assigned as the VALUES rows are inserted; RETURNING itself is unordered.
  slotRows.sort((a, b) => a.id - b.id);
  const tasks: Array<typeof workflowTasks.$inferSelect> = [];
  for (let offset = 0; offset < pending.length; offset += batchSize) {
    const rows = pending.slice(offset, offset + batchSize);
    const insert = exec
      .insert(workflowTasks)
      .values(
        rows.map(({ values, slotIndex }) => ({
          ...values,
          slotId: slotIndex === undefined ? null : slotRows[slotIndex].id,
        })),
      )
      .returning();
    const inserted = await executeMaterializationWrite(insert, rows.length, 'workflow_materialize_task');
    if (rows.some(({ slotIndex }) => slotIndex !== undefined)) {
      await linkTaskSlots(exec, inserted);
    }
    tasks.push(...inserted);
  }
  tasks.sort((a, b) => a.id - b.id);
  await armNewTasksAsyncJobs(tasks, { id: instanceId, flowData, formData, tenantId }, exec);
  return tasks;
}
