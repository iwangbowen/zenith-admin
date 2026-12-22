import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { evaluateWorkflowApprovalActivation, workflowNodeActivationSchema, workflowApprovalSlotSchema, workflowSignGroupSchema, type WorkflowNodeActivation, type WorkflowEventActor, type WorkflowFlowData } from '@zenith/shared/workflow';
import { workflowNodeActivations, workflowApprovalSlots, workflowSignGroups, workflowTasks, workflowInstances } from '../../../db/schema';
import type { DbExecutor, DbTransaction } from '../../../db/types';
import { requireRow } from '../../../lib/db-assert';
import { pickEntity } from '../../../lib/entity-map';
import { resolveUserNames } from '../../../lib/user-nicknames';
import { tenantCondition, tenantScope } from '../../../lib/tenant';
import { currentUserOrNull } from '../../../lib/context';
import { buildWhere, nullableEq } from '../../../lib/where-helpers';
import { cancelJobs } from '../../../lib/workflow-jobs/engine';
import { armTaskAsyncJobs } from './async-jobs';
import { emitTaskEvent } from './shared';
import { mapTask } from './mapping';

type ActivationRow = typeof workflowNodeActivations.$inferSelect;
type SlotRow = typeof workflowApprovalSlots.$inferSelect;
type GroupRow = typeof workflowSignGroups.$inferSelect;
type TaskRow = typeof workflowTasks.$inferSelect;
type ActivationPolicy = Pick<typeof workflowInstances.$inferSelect, 'status' | 'definitionSnapshot'>;

function groupBy<T, K>(values: readonly T[], keyOf: (value: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  return groups;
}

export async function loadApprovalActivations(executor: DbExecutor, instanceId: number, viewerId?: number, administrator = false, activationId?: string, includeNames = true): Promise<WorkflowNodeActivation[]> {
  const user = currentUserOrNull();
  const activations = await executor.select().from(workflowNodeActivations)
    .where(buildWhere(eq(workflowNodeActivations.instanceId, instanceId),
      activationId === undefined ? undefined : eq(workflowNodeActivations.id, activationId),
      user ? tenantCondition(workflowNodeActivations, user) : undefined,
    ))
    .orderBy(workflowNodeActivations.createdAt);
  if (activations.length === 0) return [];
  const [policyInstance] = viewerId != null || administrator
    ? await executor.select({ status: workflowInstances.status, definitionSnapshot: workflowInstances.definitionSnapshot }).from(workflowInstances).where(and(eq(workflowInstances.id, instanceId), tenantScope(workflowInstances))).limit(1)
    : [];
  const activationIds = activations.map((row) => row.id);
  const slots = await executor.select().from(workflowApprovalSlots).where(inArray(workflowApprovalSlots.activationId, activationIds));
  const groups = await executor.select().from(workflowSignGroups).where(inArray(workflowSignGroups.activationId, activationIds));
  const names = includeNames
    ? await resolveUserNames(slots.flatMap((slot) => slot.currentAssigneeId == null ? [] : [slot.currentAssigneeId]), executor)
    : new Map<number, string>();
  const slotsByActivation = groupBy(slots, slot => slot.activationId);
  const groupsByActivation = groupBy(groups, group => group.activationId);
  return activations.map(row => mapApprovalActivation(row, slotsByActivation.get(row.id) ?? [], groupsByActivation.get(row.id) ?? [],
    slot => slot.currentAssigneeId == null ? null : names.get(slot.currentAssigneeId) ?? null, policyInstance, viewerId, administrator));
}

export function mapApprovalActivation<S extends SlotRow>(
  row: ActivationRow, slots: readonly S[], groups: readonly GroupRow[], assigneeName: (slot: S) => string | null,
  policyInstance?: ActivationPolicy, viewerId?: number, administrator = false,
): WorkflowNodeActivation {
  const members = slots.map(slot => pickEntity(workflowApprovalSlotSchema, slot, { assigneeName: assigneeName(slot) }));
  const base = members.filter(slot => slot.origin === 'base');
  const baseApproved = base.filter(slot => slot.status === 'approved').length;
  const canReduce = policyInstance?.status === 'running' && row.status === 'active'
    && policyInstance.definitionSnapshot.flowData?.nodes.find(node => node.data.key === row.nodeKey)?.data.actionButtons?.reduceSign?.enabled === true;
  const slotsByGroup = groupBy(members, slot => slot.groupId);
  const slotsById = new Map(members.map(slot => [slot.id, slot]));
  return pickEntity(workflowNodeActivationSchema, row, {
    baseApproved,
    baseRejected: base.filter(slot => slot.status === 'rejected').length,
    baseSatisfied: row.kind === 'approval' && row.baseTotal > 0 && baseApproved >= row.baseRequired,
    slots: members,
    signGroups: groups.map(group => {
      const anchor = slotsById.get(group.anchorSlotId);
      return pickEntity(workflowSignGroupSchema, group, {
        canReduce: canReduce && (group.status === 'waiting' || group.status === 'active')
          && (administrator || (viewerId != null && (group.createdBy === viewerId || anchor?.currentAssigneeId === viewerId || anchor?.originalAssigneeId === viewerId))),
        slots: slotsByGroup.get(group.id) ?? [],
      });
    }),
  });
}

export async function loadApprovalActivation(executor: DbExecutor, instanceId: number, activationId: string, includeNames = true): Promise<WorkflowNodeActivation> {
  return requireRow((await loadApprovalActivations(executor, instanceId, undefined, false, activationId, includeNames))[0], '缺少显式节点轮次，请重新发起流程', 409);
}

/** 正式意见只更新本任务承接的席位；委派建议不能调用。 */
export async function recordSlotOutcome(executor: DbExecutor, task: typeof workflowTasks.$inferSelect, outcome: 'approved' | 'rejected'): Promise<void> {
  if (task.taskKind === 'suggestion') throw new HTTPException(409, { message: '受托建议必须由原审批人正式确认' });
  if (task.slotId == null) return;
  if (task.activationId == null) throw new HTTPException(409, { message: '正式审批席位缺少节点轮次' });
  const [slot] = await executor.update(workflowApprovalSlots).set({ status: outcome })
    .where(and(eq(workflowApprovalSlots.id, task.slotId), eq(workflowApprovalSlots.activationId, task.activationId), eq(workflowApprovalSlots.currentTaskId, task.id), eq(workflowApprovalSlots.status, 'pending'))).returning({ id: workflowApprovalSlots.id });
  requireRow(slot, '审批席位状态已变化，请刷新', 409);
}

export async function recordTaskApproval(executor: DbTransaction, task: TaskRow, values: Partial<typeof workflowTasks.$inferInsert>): Promise<TaskRow> {
  const writeTask = executor.update(workflowTasks).set(values).where(and(
    eq(workflowTasks.id, task.id), eq(workflowTasks.status, task.status), nullableEq(workflowTasks.assigneeId, task.assigneeId),
  )).returning();
  if (task.taskKind !== 'approval' || task.slotId == null || task.activationId == null) {
    const [approved] = await writeTask;
    return requireRow(approved, '任务已被处理，请刷新后重试', 409);
  }
  const approvedTask = executor.$with('approved_task').as(writeTask);
  const approvedSlot = executor.$with('approved_slot').as(executor.update(workflowApprovalSlots).set({ status: 'approved' })
    .where(and(eq(workflowApprovalSlots.id, task.slotId), eq(workflowApprovalSlots.activationId, task.activationId),
      eq(workflowApprovalSlots.currentTaskId, sql`(select ${approvedTask.id} from ${approvedTask})`), eq(workflowApprovalSlots.status, 'pending')))
    .returning({ id: workflowApprovalSlots.id }));
  const [result] = await executor.with(approvedTask, approvedSlot).select().from(approvedTask).leftJoin(approvedSlot, sql`true`);
  const approved = requireRow(result, '任务已被处理，请刷新后重试', 409);
  requireRow(approved.approved_slot, '审批席位状态已变化，请刷新', 409);
  return approved.approved_task;
}

/** 在实例锁内应用唯一评估器的结果，激活/清场与事件、超时作业原子提交。 */
export async function reconcileApprovalActivation(
  executor: DbTransaction, inst: typeof workflowInstances.$inferSelect, activationId: string, actor: WorkflowEventActor,
  flowData?: WorkflowFlowData,
): Promise<{ completed: boolean; failed: boolean; method: WorkflowNodeActivation['approveMethod'] }> {
  const user = currentUserOrNull();
  const activation = requireRow(await executor.query.workflowNodeActivations.findFirst({
    where: buildWhere(eq(workflowNodeActivations.instanceId, inst.id), eq(workflowNodeActivations.id, activationId),
      user ? tenantCondition(workflowNodeActivations, user) : undefined),
    with: {
      slots: true,
      signGroups: true,
      tasks: {
        where: inArray(workflowTasks.status, ['pending', 'waiting']),
        columns: { id: true, status: true, waitReason: true, slaDeadline: true, externalCallbackId: true },
      },
    },
  }), '缺少显式节点轮次，请重新发起流程', 409);
  const previous = mapApprovalActivation(activation, activation.slots, activation.signGroups, () => null);
  if (previous.status !== 'active') throw new HTTPException(409, { message: '节点轮次已结束，无法继续处理' });
  const result = evaluateWorkflowApprovalActivation(previous);
  const taskById = new Map(activation.tasks.map(task => [task.id, task]));
  for (const group of result.activation.signGroups) {
    if (group.status !== previous.signGroups.find((entry) => entry.id === group.id)?.status) await executor.update(workflowSignGroups).set({ status: group.status }).where(eq(workflowSignGroups.id, group.id));
  }
  for (const slot of result.activation.slots) {
    const old = previous.slots.find((entry) => entry.id === slot.id)!;
    if (old.status !== slot.status || old.mandatory !== slot.mandatory) await executor.update(workflowApprovalSlots).set({ status: slot.status, mandatory: slot.mandatory }).where(eq(workflowApprovalSlots.id, slot.id));
    if (slot.currentTaskId == null) continue;
    const task = taskById.get(slot.currentTaskId);
    if (!task) continue;
    const reason = result.waitReasons[slot.id];
    const desired = slot.status === 'cancelled' ? 'skipped' : reason ? 'waiting' : 'pending';
    // 外部等待由回调/异步执行接管，不得被人工阶段评估改为 pending。
    if (task.externalCallbackId) continue;
    if (desired === task.status && reason === task.waitReason) continue;
    await cancelJobs({ taskId: task.id, jobTypes: ['task_timeout'] }, executor);
    const [changed] = await executor.update(workflowTasks).set({ status: desired, waitReason: desired === 'waiting' ? reason : null,
      ...(desired === 'waiting' && task.slaDeadline ? { slaPausedRemainingMs: sql`extract(epoch from (${workflowTasks.slaDeadline} - clock_timestamp())) * 1000`, slaDeadline: null } : {}),
      ...(desired === 'pending' && task.status !== 'pending' ? { activatedAt: new Date() } : {}),
      ...(desired === 'skipped' ? { actionAt: new Date(), comment: '[审批汇总] 本席位已取消' } : {}),
    }).where(eq(workflowTasks.id, task.id)).returning();
    const meta = { definitionId: inst.definitionId, tenantId: inst.tenantId, actor };
    if (desired === 'pending' && task.status !== 'pending') {
      await armTaskAsyncJobs(changed, { id: inst.id, flowData: flowData ?? inst.definitionSnapshot?.flowData ?? null, formData: inst.formData as Record<string, unknown> | null, tenantId: inst.tenantId }, executor);
      if (changed.assigneeId) await emitTaskEvent('task.assigned', mapTask(changed), meta, executor);
    } else if (desired === 'skipped') await emitTaskEvent('task.skipped', mapTask(changed), meta, executor);
  }
  // 成功轮次由推进函数与 token 消费同时落定；失败由拒绝路由统一收口。
  return { completed: result.completed, failed: result.failed, method: previous.approveMethod };
}

/** 终止/跳转/撤回时关闭明确的轮次与未形成意见的席位，不触碰历史已办。 */
export async function cancelApprovalActivations(executor: DbExecutor, instanceId: number, activationId?: string): Promise<void> {
  const rows = await executor.select({ id: workflowNodeActivations.id }).from(workflowNodeActivations)
    .where(and(eq(workflowNodeActivations.instanceId, instanceId), eq(workflowNodeActivations.status, 'active')));
  const ids = rows.filter((row) => activationId == null || row.id === activationId).map((row) => row.id);
  if (ids.length === 0) return;
  await executor.update(workflowNodeActivations).set({ status: 'cancelled', settledAt: new Date() }).where(inArray(workflowNodeActivations.id, ids));
  await executor.update(workflowApprovalSlots).set({ status: 'cancelled' }).where(and(inArray(workflowApprovalSlots.activationId, ids), eq(workflowApprovalSlots.status, 'pending')));
  await executor.update(workflowSignGroups).set({ status: 'cancelled' }).where(and(inArray(workflowSignGroups.activationId, ids), inArray(workflowSignGroups.status, ['active', 'waiting'])));
}

/** 无基础票的独立抄送/异常办理也有显式进入身份，不伪装成某次审批轮。 */
export async function createStandaloneActivation(executor: DbExecutor, args: { instanceId: number; nodeKey: string; nodeName: string; tenantId: number | null; tokenId?: number | null; status: 'active' | 'approved'; kind?: 'system' | 'repair' | 'cc' }): Promise<string> {
 const id = randomUUID();
 await executor.insert(workflowNodeActivations).values({ ...args, kind: args.kind ?? 'system', id, tokenId: args.tokenId ?? null, baseTotal: 0, baseRequired: 0, settledAt: args.status === 'approved' ? new Date() : null });
 return id;
}
