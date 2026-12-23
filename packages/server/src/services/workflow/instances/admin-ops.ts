import { requireMonitorWorkflowInstance, workflowMonitorScope } from '../workflow-access';
import { assertWorkflowPreview, issueWorkflowPreview } from '../operation-preview';
import { workflowNodeActivations, workflowApprovalSlots } from '../../../db/schema';
import { loadApprovalActivation } from './approval-state';
// ─── 管理员强制操作与令牌运维恢复（拆分自 workflow-instances.service.ts）───
import { eq, and, asc, lte, inArray, sql, isNotNull } from 'drizzle-orm';
import { db } from '../../../db';
import {
  workflowInstances,
  workflowTasks,
  workflowTokens,
  workflowDefinitions,
  workflowDelegations,
  users,
} from '../../../db/schema';
import { tenantCondition } from '../../../lib/tenant';
import type {
  WorkflowFlowData,
  WorkflowHandoverPreview,
  WorkflowHandoverResult,
  WorkflowRecoveryBatchResult,
} from '@zenith/shared/workflow';
import { WORKFLOW_SUSPENDABLE_JOB_TYPES } from '@zenith/shared/workflow';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../../lib/context';
import { buildStarterContext } from '../workflow-assignee-resolver.service';
import logger from '../../../lib/logger';
import { pauseInstanceJobs, resumeInstanceJobs } from '../../../lib/workflow-jobs/engine';
import { workflowTransaction } from '../../../lib/workflow-jobs/lease';
import { enqueueSubprocessJoin } from './async-jobs';
import { scheduleJobPickup } from '../../../lib/workflow-jobs/publication';
import { emitMaterializedAdvanceEvents } from './lifecycle';
import { mapInstance, mapTask } from './mapping';
import { recordTaskTransfer, assertAssigneesNotActiveOnNode } from './transfers';
import { advanceAndMaterialize, killInstanceTokens } from './materialize';
import { laterActivationsWhere } from './activation-order';
import { getInstanceDetail } from './queries';
import { emitNodeEvent, emitTaskEvent, lockInstanceExpecting, requireVisibleInstance } from './shared';
import { requireRow } from '../../../lib/db-assert';
import { requireTenantUser } from '../../../lib/user-nicknames';
import { buildWhere } from '../../../lib/where-helpers';

/** 强制跳转：终止当前活动任务，直接推进到指定审批/办理节点 */
export async function jumpInstance(id: number, targetNodeKey: string, comment?: string, previewToken?: string) {
  const user = currentUser();
  const inst = await requireMonitorWorkflowInstance(id);
  if (inst.status !== 'running') throw new HTTPException(400, { message: '仅审批中的流程可强制跳转' });
  const snapshot = inst.definitionSnapshot;
  const flowData = snapshot?.flowData;
  if (!flowData?.nodes?.length) throw new HTTPException(400, { message: '流程数据异常' });
  const maybeTargetNode = flowData.nodes.find((n) => n.data.key === targetNodeKey);
  const targetNode = requireRow(maybeTargetNode, '目标节点不存在', 400);
  if (targetNode.data.type !== 'approve' && targetNode.data.type !== 'handler') {
    throw new HTTPException(400, { message: '只能强制跳转到审批/办理节点' });
  }
  const formData = (inst.formData ?? {}) as Record<string, unknown>;
  const starter = await buildStarterContext(inst.initiatorId, inst.tenantId);
  const note = `[管理员强制跳转至「${targetNode.data.label}」]${comment ? ' ' + comment : ''}`;
  const instance = await workflowTransaction(async (tx) => {
    await lockInstanceExpecting(tx, id, 'running', '流程状态已变化，无法跳转');
    const currentTasks = await tx
      .select({ id: workflowTasks.id, status: workflowTasks.status, activationId: workflowTasks.activationId })
      .from(workflowTasks)
      .where(eq(workflowTasks.instanceId, id))
      .orderBy(workflowTasks.id);
    assertWorkflowPreview(
      previewToken,
      'jump',
      { instanceId: id },
      { status: inst.status, snapshot: inst.definitionSnapshot, tasks: currentTasks },
    );
    await tx
      .update(workflowTasks)
      .set({ status: 'skipped', actionAt: new Date(), comment: note })
      .where(and(eq(workflowTasks.instanceId, id), inArray(workflowTasks.status, ['pending', 'waiting'])));
    await killInstanceTokens(tx, id);
    const materialized = await advanceAndMaterialize(
      { kind: 'enterNode', nodeKey: targetNode.data.key },
      {
        instanceId: id,
        initiatorId: inst.initiatorId,
        executor: tx,
        flowData,
        formData,
        settings: flowData.settings,
        starter,
        tenantId: inst.tenantId,
      },
    );
    const [updatedInstance] = await tx
      .update(workflowInstances)
      .set({
        status: materialized.rejected ? 'rejected' : materialized.finished ? 'approved' : 'running',
        currentNodeKey:
          materialized.rejected || materialized.finished
            ? null
            : (materialized.currentNodeKeys[0] ?? targetNode.data.key),
      })
      .where(eq(workflowInstances.id, id))
      .returning();
    // 强跳不是新实例：仅发新任务/节点/终态事件，不再重复 instance.created（避免误触发 created 自动化）
    await enqueueSubprocessJoin(updatedInstance, tx);
    await emitMaterializedAdvanceEvents(
      mapInstance(updatedInstance),
      updatedInstance,
      materialized.createdTasks,
      { userId: user.userId, name: user.username },
      tx,
    );
    return updatedInstance;
  });
  return mapInstance(instance);
}

/** 挂起实例：冻结待办操作与自动推进作业，用于争议冻结/外部故障排查（仅 running 可挂起） */
export async function suspendInstance(id: number, reason: string) {
  const user = currentUser();
  const inst = await requireMonitorWorkflowInstance(id);
  if (inst.status !== 'running') throw new HTTPException(400, { message: '仅审批中的流程可挂起' });

  const instance = await db.transaction(async (tx) => {
    await lockInstanceExpecting(tx, id, 'running', '流程状态已变化，无法挂起');
    const now = new Date();
    await pauseInstanceJobs(tx, id, WORKFLOW_SUSPENDABLE_JOB_TYPES);
    await tx
      .update(workflowTasks)
      .set({
        slaPausedRemainingMs: sql`extract(epoch from (${workflowTasks.slaDeadline} - clock_timestamp())) * 1000`,
        slaDeadline: null,
      })
      .where(
        and(
          eq(workflowTasks.instanceId, id),
          eq(workflowTasks.status, 'pending'),
          isNotNull(workflowTasks.slaDeadline),
        ),
      );
    const [updated] = await tx
      .update(workflowInstances)
      .set({ status: 'suspended', suspendedAt: now, suspendReason: reason })
      .where(eq(workflowInstances.id, id))
      .returning();
    return updated;
  });
  logger.info('workflow instance suspended', { instanceId: id, operator: user.userId, reason });
  return mapInstance(instance);
}

/** 恢复挂起实例：自动推进作业按挂起前剩余时长重排后继续流转 */
export async function resumeInstance(id: number) {
  const user = currentUser();
  const inst = await requireMonitorWorkflowInstance(id);
  if (inst.status !== 'suspended') throw new HTTPException(400, { message: '仅已挂起的流程可恢复' });

  const { instance, restoredJobs } = await db.transaction(async (tx) => {
    await lockInstanceExpecting(tx, id, 'suspended', '流程状态已变化，无法恢复');
    const restored = await resumeInstanceJobs(tx, id, WORKFLOW_SUSPENDABLE_JOB_TYPES);
    await tx
      .update(workflowTasks)
      .set({
        slaDeadline: sql`clock_timestamp() + ${workflowTasks.slaPausedRemainingMs} * interval '1 millisecond'`,
        slaPausedRemainingMs: null,
        pausedDurationMs: sql`${workflowTasks.pausedDurationMs} + extract(epoch from (clock_timestamp() - ${sql.param(inst.suspendedAt, workflowInstances.suspendedAt)})) * 1000`,
      })
      .where(
        and(
          eq(workflowTasks.instanceId, id),
          eq(workflowTasks.status, 'pending'),
          isNotNull(workflowTasks.slaPausedRemainingMs),
        ),
      );
    const [updated] = await tx
      .update(workflowInstances)
      .set({ status: 'running', suspendedAt: null, suspendReason: null })
      .where(eq(workflowInstances.id, id))
      .returning();
    return { instance: updated, restoredJobs: restored };
  });
  // Resume commits the new generation before publishing its wakeups.
  for (const job of restoredJobs) {
    scheduleJobPickup(job.id, job.runAt);
  }
  logger.info('workflow instance resumed', { instanceId: id, operator: user.userId });
  return mapInstance(instance);
}

/** 管理员改派：将未处理任务的处理人替换为指定用户（action 区分常规改派与离职交接） */
export async function reassignTask(
  taskId: number,
  targetUserId: number,
  comment?: string,
  action: 'reassign' | 'handover' = 'reassign',
) {
  const user = currentUser();
  const [task] = await db.select().from(workflowTasks).where(eq(workflowTasks.id, taskId)).limit(1);
  requireRow(task, '任务不存在');
  if (task.status !== 'pending' && task.status !== 'waiting') {
    throw new HTTPException(400, { message: '仅未处理的任务可改派' });
  }
  await requireTenantUser(targetUserId, '目标处理人不存在');
  const inst = await requireMonitorWorkflowInstance(task.instanceId);
  // 目标人已在本节点同轮持有活动任务时给出友好 409（否则撞 wf_tasks_active_uniq 唯一索引）；
  // 离职交接逐条改派复用本函数，冲突任务会按「单条失败不阻断」记入结果
  await assertAssigneesNotActiveOnNode(db, {
    instanceId: inst.id,
    nodeKey: task.nodeKey,
    activationId: task.activationId,
    userIds: [targetUserId],
    excludeTaskId: task.id,
  });
  const note = action === 'handover' ? (comment ?? '[离职交接]') : `[管理员改派]${comment ? ' ' + comment : ''}`;
  const updated = await workflowTransaction(async (tx) => {
    await lockInstanceExpecting(tx, inst.id, inst.status, '流程状态已变化，无法改派');
    await assertAssigneesNotActiveOnNode(tx, {
      instanceId: inst.id,
      nodeKey: task.nodeKey,
      activationId: task.activationId,
      userIds: [targetUserId],
      excludeTaskId: task.id,
    });
    const [row] = await tx
      .update(workflowTasks)
      .set({
        assigneeId: targetUserId,
        delegatedFromId: null,
        delegationMode: null,
        taskKind: task.slotId == null ? task.taskKind : 'approval',
        comment: note,
      })
      .where(and(eq(workflowTasks.id, taskId), inArray(workflowTasks.status, ['pending', 'waiting'])))
      .returning();
    requireRow(row, '任务状态已变化，无法改派', 409);
    if (task.slotId != null)
      await tx
        .update(workflowApprovalSlots)
        .set({ currentAssigneeId: targetUserId })
        .where(eq(workflowApprovalSlots.id, task.slotId));
    await recordTaskTransfer(tx, {
      taskId,
      instanceId: inst.id,
      fromUserId: task.assigneeId,
      toUserId: targetUserId,
      action,
      reason: comment ?? null,
      operatorId: user.userId,
      tenantId: inst.tenantId,
      businessType: inst.bizType,
      businessId: inst.bizId,
      nodeKey: task.nodeKey,
    });
    await emitTaskEvent(
      'task.transferred',
      mapTask(row),
      { definitionId: inst.definitionId, tenantId: inst.tenantId, actor: { userId: user.userId, name: user.username } },
      tx,
    );
    return row;
  });
  return mapTask(updated);
}

/** 审批人撤回刚做的通过/驳回：要求后续节点均未被处理，流程仍可回退 */
export async function recallTask(taskId: number, comment?: string) {
  const user = currentUser();
  const [task] = await db
    .select()
    .from(workflowTasks)
    .where(and(eq(workflowTasks.id, taskId), eq(workflowTasks.assigneeId, user.userId)))
    .limit(1);
  requireRow(task, '任务不存在或无权撤回');
  if (task.status !== 'approved' && task.status !== 'rejected')
    throw new HTTPException(400, { message: '只有已处理意见可撤回' });
  if (task.taskKind === 'suggestion')
    throw new HTTPException(400, { message: '委派建议不形成正式意见，不能撤回正式审批' });
  const inst = await requireVisibleInstance(task.instanceId);
  const flowData = requireRow(inst.definitionSnapshot?.flowData, '流程快照数据异常', 409);
  const actor = { userId: user.userId, name: user.username };
  await workflowTransaction(async (tx) => {
    await lockInstanceExpecting(tx, inst.id, 'running', '流程已结束或状态变化，无法撤回');
    const activation = await loadApprovalActivation(
      tx,
      inst.id,
      requireRow(task.activationId, '该意见没有正式审批轮次，不可撤回', 409),
    );
    const [freshTask] = await tx.select().from(workflowTasks).where(eq(workflowTasks.id, task.id)).limit(1);
    if (!freshTask || (freshTask.status !== 'approved' && freshTask.status !== 'rejected'))
      throw new HTTPException(409, { message: '任务状态已变化' });
    const later = await tx
      .select({ id: workflowNodeActivations.id })
      .from(workflowNodeActivations)
      .where(laterActivationsWhere(inst.id, activation.id));
    const laterIds = later.map((entry) => entry.id);
    if (laterIds.length > 0) {
      const [actioned] = await tx
        .select({ id: workflowTasks.id })
        .from(workflowTasks)
        .where(
          and(inArray(workflowTasks.activationId, laterIds), inArray(workflowTasks.status, ['approved', 'rejected'])),
        )
        .limit(1);
      if (actioned) throw new HTTPException(400, { message: '后续节点已被处理，无法撤回' });
    }
    if (
      activation.signGroups.some((group) =>
        group.slots.some(
          (slot) => slot.currentTaskId !== task.id && (slot.status === 'approved' || slot.status === 'rejected'),
        ),
      )
    )
      throw new HTTPException(400, { message: '补充审批已有正式意见，不能撤回其前置审批' });
    await tx
      .update(workflowTasks)
      .set({ status: 'skipped', actionAt: new Date(), comment: '[撤回重审] 原审批链作废' })
      .where(and(eq(workflowTasks.instanceId, inst.id), inArray(workflowTasks.status, ['pending', 'waiting'])));
    await tx
      .update(workflowTasks)
      .set({ comment: `[已撤回${comment ? `：${comment}` : ''}] ${freshTask.comment ?? ''}` })
      .where(eq(workflowTasks.id, task.id));
    await killInstanceTokens(tx, inst.id);
    const starter = await buildStarterContext(inst.initiatorId, inst.tenantId, tx);
    const materialized = await advanceAndMaterialize(
      { kind: 'enterNode', nodeKey: task.nodeKey },
      {
        instanceId: inst.id,
        initiatorId: inst.initiatorId,
        executor: tx,
        flowData,
        formData: (inst.formData ?? {}) as Record<string, unknown>,
        starter,
        tenantId: inst.tenantId,
      },
    );
    await tx
      .update(workflowInstances)
      .set({ currentNodeKey: materialized.currentNodeKeys[0] ?? task.nodeKey })
      .where(eq(workflowInstances.id, inst.id));
    await emitMaterializedAdvanceEvents(mapInstance(inst), inst, materialized.createdTasks, actor, tx);
  });
  return getInstanceDetail(inst.id);
}

/** 加载指定 Token 及其所属实例（含租户校验），供运营恢复操作复用 */
async function loadTokenForOps(tokenId: number) {
  const user = currentUser();
  const [tok] = await db.select().from(workflowTokens).where(eq(workflowTokens.id, tokenId)).limit(1);
  requireRow(tok, '执行 Token 不存在');
  const inst = await requireMonitorWorkflowInstance(tok.instanceId);
  return { user, tok, inst };
}

/**
 * 跳过卡死的执行 Token：消费该 Token、跳过其节点未结束任务，并从该节点推进流程。
 * 用于等待节点（trigger / subProcess / external）派发失败卡死等场景的外科式修复。
 */
export async function skipStuckToken(tokenId: number, reason?: string, previewToken?: string) {
  const { user, tok, inst } = await loadTokenForOps(tokenId);
  if (tok.status !== 'active') throw new HTTPException(400, { message: '仅活动 Token 可跳过' });
  if (inst.status !== 'running') throw new HTTPException(400, { message: '仅运行中实例可操作' });
  const flowData = inst.definitionSnapshot?.flowData;
  if (!flowData) throw new HTTPException(500, { message: '流程快照数据异常' });
  const nodeCfg = flowData.nodes.find((n) => n.data.key === tok.nodeKey)?.data;
  if (nodeCfg?.type === 'approve' || nodeCfg?.type === 'handler')
    throw new HTTPException(409, { message: '正常人工审批不能通过恢复跳过，请使用带预检的强制干预' });
  const nodeName = nodeCfg?.label ?? tok.nodeKey;
  const note = `[运营·跳过卡死 Token #${tokenId}]${reason ? ' ' + reason : ''}`;

  await workflowTransaction(async (tx) => {
    await lockInstanceExpecting(tx, inst.id, 'running', '实例状态已变化，请刷新后重试');
    const tokenState = await tx
      .select({ id: workflowTokens.id, status: workflowTokens.status, nodeKey: workflowTokens.nodeKey })
      .from(workflowTokens)
      .where(eq(workflowTokens.instanceId, inst.id))
      .orderBy(workflowTokens.id);
    assertWorkflowPreview(previewToken, 'tokens', { instanceId: inst.id }, tokenState);
    await tx
      .update(workflowTasks)
      .set({ status: 'skipped', actionAt: new Date(), comment: note })
      .where(
        and(
          eq(workflowTasks.instanceId, inst.id),
          eq(workflowTasks.nodeKey, tok.nodeKey),
          inArray(workflowTasks.status, ['pending', 'waiting']),
        ),
      );
    const formData = (inst.formData ?? {}) as Record<string, unknown>;
    const starter = await buildStarterContext(inst.initiatorId, inst.tenantId, tx);
    const materialized = await advanceAndMaterialize(
      { kind: 'advanceNode', nodeKey: tok.nodeKey },
      {
        instanceId: inst.id,
        initiatorId: inst.initiatorId,
        executor: tx,
        flowData,
        formData,
        settings: flowData.settings,
        starter,
        tenantId: inst.tenantId,
      },
    );
    let status: 'running' | 'approved' | 'rejected' = 'running';
    if (materialized.rejected) {
      status = 'rejected';
      await tx
        .update(workflowTasks)
        .set({ status: 'skipped', actionAt: new Date(), comment: '[自动拒绝] 流程被自动拒绝终止，本待办作废' })
        .where(and(eq(workflowTasks.instanceId, inst.id), inArray(workflowTasks.status, ['pending', 'waiting'])));
    } else if (materialized.finished) {
      status = 'approved';
    }
    const [row] = await tx
      .update(workflowInstances)
      .set({
        status,
        currentNodeKey: status === 'running' ? (materialized.currentNodeKeys[0] ?? null) : null,
      })
      .where(eq(workflowInstances.id, inst.id))
      .returning();
    await enqueueSubprocessJoin(row, tx);
    const actor = { userId: user.userId, name: user.username };
    const meta = { definitionId: row.definitionId, tenantId: row.tenantId, actor };
    await emitNodeEvent(
      'node.left',
      { instanceId: row.id, ...meta, nodeKey: tok.nodeKey, nodeName, nodeType: nodeCfg?.type ?? null },
      tx,
    );
    await emitMaterializedAdvanceEvents(mapInstance(row), row, materialized.createdTasks, actor, tx);
  });

  return getInstanceDetail(inst.id);
}

/**
 * 从指定 Token 的节点重放流程：清场全部活动 Token + 在该节点重建执行路径
 * （等价强制跳转到该 Token 所在节点，支持从历史/已消费 Token 处重跑；目标须为审批/办理节点）。
 */
export async function replayFromToken(tokenId: number, reason?: string, previewToken?: string) {
  const { tok, inst } = await loadTokenForOps(tokenId);
  if (inst.status !== 'running') throw new HTTPException(400, { message: '仅运行中实例可重放' });
  const tokens = await db
    .select({ id: workflowTokens.id, status: workflowTokens.status, nodeKey: workflowTokens.nodeKey })
    .from(workflowTokens)
    .where(eq(workflowTokens.instanceId, inst.id))
    .orderBy(workflowTokens.id);
  assertWorkflowPreview(previewToken, 'tokens', { instanceId: inst.id }, tokens);
  const detail = await getInstanceDetail(inst.id);
  return jumpInstance(inst.id, tok.nodeKey, reason, detail.interventionPreviewToken);
}

const BATCH_RECOVERY_CAP = 200;

/**
 * 批量推进卡在指定节点的运行中实例：找出该流程定义下停在 nodeKey 的活动 Token，逐个 skipStuckToken 推进。
 * 用于某节点配置错误 / 外部派发失败导致多实例集体卡死时的批量外科恢复（按候选逐个隔离，单个失败不影响其它）。
 */
async function batchRecoveryCandidates(input: { definitionId: number; nodeKey: string; olderThanMinutes?: number }) {
  return db
    .select({ tokenId: workflowTokens.id })
    .from(workflowTokens)
    .innerJoin(workflowInstances, eq(workflowTokens.instanceId, workflowInstances.id))
    .where(
      buildWhere(
        eq(workflowTokens.status, 'active'),
        eq(workflowTokens.nodeKey, input.nodeKey),
        eq(workflowInstances.status, 'running'),
        eq(workflowInstances.definitionId, input.definitionId),
        await workflowMonitorScope(),
        input.olderThanMinutes && input.olderThanMinutes > 0
          ? lte(workflowTokens.createdAt, new Date(Date.now() - input.olderThanMinutes * 60_000))
          : undefined,
      ),
    )
    .orderBy(asc(workflowTokens.id))
    .limit(BATCH_RECOVERY_CAP);
}

export async function previewBatchSkipStuckTokens(input: {
  definitionId: number;
  nodeKey: string;
  olderThanMinutes?: number;
}) {
  const rows = await batchRecoveryCandidates(input);
  const filter = { definitionId: input.definitionId, nodeKey: input.nodeKey, olderThanMinutes: input.olderThanMinutes };
  return {
    total: rows.length,
    tokenIds: rows.map((r) => r.tokenId),
    previewToken: issueWorkflowPreview('batch-recovery', filter, rows),
  };
}

export async function batchSkipStuckTokens(input: {
  definitionId: number;
  nodeKey: string;
  olderThanMinutes?: number;
  reason?: string;
  previewToken: string;
}): Promise<WorkflowRecoveryBatchResult> {
  const rows = await batchRecoveryCandidates(input);
  assertWorkflowPreview(
    input.previewToken,
    'batch-recovery',
    { definitionId: input.definitionId, nodeKey: input.nodeKey, olderThanMinutes: input.olderThanMinutes },
    rows,
  );
  let success = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      const { getInstanceExecutionTokens } = await import('./diagnostics');
      const [token] = await db.select().from(workflowTokens).where(eq(workflowTokens.id, r.tokenId)).limit(1);
      const preview = await getInstanceExecutionTokens(token.instanceId);
      await skipStuckToken(r.tokenId, input.reason ?? '批量推进卡死实例', preview.previewToken);
      success += 1;
    } catch (err) {
      failed += 1;
      logger.warn('[workflow-recovery] 批量跳过卡死 Token 失败', { tokenId: r.tokenId, err });
    }
  }
  return { total: rows.length, success, failed };
}

// ─── 离职交接：把某人名下未处理审批事务批量移交接手人 ─────────────────────────────

/** 交接范围：某人名下、所属实例仍在运行 / 挂起中的未处理待办（需 join workflowInstances） */
async function handoverTaskScopeWhere(fromUserId: number, user: ReturnType<typeof currentUser>) {
  return buildWhere(
    eq(workflowTasks.assigneeId, fromUserId),
    inArray(workflowTasks.status, ['pending', 'waiting']),
    inArray(workflowInstances.status, ['running', 'suspended']),
    tenantCondition(workflowInstances, user),
    await workflowMonitorScope(),
  );
}

/** 离职交接影响范围预览（不落库） */
export async function previewHandover(fromUserId: number): Promise<WorkflowHandoverPreview> {
  const user = currentUser();
  const from = await requireTenantUser(fromUserId, '交接人不存在', { status: 404 });

  const tasks = await db
    .select({ id: workflowTasks.id, status: workflowTasks.status })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .where(await handoverTaskScopeWhere(fromUserId, user));

  const delegations = await db
    .select({ id: workflowDelegations.id })
    .from(workflowDelegations)
    .where(and(eq(workflowDelegations.principalId, fromUserId), eq(workflowDelegations.enabled, true)));

  // 检测报告：已发布定义中把该用户写死为「指定成员」审批人的节点（仅提示，不自动改定义）
  const defs = await db
    .select({ id: workflowDefinitions.id, name: workflowDefinitions.name, flowData: workflowDefinitions.flowData })
    .from(workflowDefinitions)
    .where(buildWhere(eq(workflowDefinitions.status, 'published'), tenantCondition(workflowDefinitions, user)));
  const affectedDefinitions: WorkflowHandoverPreview['affectedDefinitions'] = [];
  for (const def of defs) {
    const flow = def.flowData as WorkflowFlowData | null;
    if (!flow?.nodes) continue;
    const nodes = flow.nodes.filter((n) => {
      const d = n.data;
      if (d.assigneeType !== 'user') return false;
      const ids = [d.assigneeId, ...(d.assigneeIds ?? []), ...(d.userIds ?? [])].filter(
        (v): v is number => typeof v === 'number',
      );
      return ids.includes(fromUserId);
    });
    if (nodes.length > 0) {
      affectedDefinitions.push({ id: def.id, name: def.name, nodeNames: nodes.map((n) => n.data.label || n.data.key) });
    }
  }

  return {
    previewToken: issueWorkflowPreview(
      'handover',
      { fromUserId },
      { tasks: tasks.map((t) => ({ id: t.id, status: t.status })), delegations },
    ),
    fromUserName: from.nickname || from.username,
    pendingTaskCount: tasks.filter((t) => t.status === 'pending').length,
    waitingTaskCount: tasks.filter((t) => t.status === 'waiting').length,
    delegationCount: delegations.length,
    affectedDefinitions,
  };
}

/** 执行离职交接：逐条改派待办（互不阻断）+ 可选停用其审批代理规则 */
export async function handoverTasks(input: {
  fromUserId: number;
  toUserId: number;
  disableDelegations?: boolean;
  comment?: string;
  previewToken: string;
}): Promise<WorkflowHandoverResult> {
  const user = currentUser();
  const { fromUserId, toUserId, disableDelegations = true, comment } = input;
  if (fromUserId === toUserId) throw new HTTPException(400, { message: '接手人不能与交接人相同' });
  const [tgt] = await db.select({ id: users.id }).from(users).where(eq(users.id, toUserId)).limit(1);
  requireRow(tgt, '接手人不存在', 400);
  const currentTasks = await db
    .select({ id: workflowTasks.id, status: workflowTasks.status })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .where(await handoverTaskScopeWhere(fromUserId, user));
  const currentDelegations = await db
    .select({ id: workflowDelegations.id })
    .from(workflowDelegations)
    .where(and(eq(workflowDelegations.principalId, fromUserId), eq(workflowDelegations.enabled, true)));
  assertWorkflowPreview(
    input.previewToken,
    'handover',
    { fromUserId },
    { tasks: currentTasks, delegations: currentDelegations },
  );

  const tasks = await db
    .select({ id: workflowTasks.id, nodeName: workflowTasks.nodeName, title: workflowInstances.title })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .where(await handoverTaskScopeWhere(fromUserId, user))
    .orderBy(asc(workflowTasks.id));

  const note = `[离职交接]${comment ? ' ' + comment : ''}`;
  const results: WorkflowHandoverResult['results'] = [];
  let succeeded = 0;
  // 逐条小事务改派：单条失败不阻断其余，完整复用改派的转办链/事件/通知链路
  for (const t of tasks) {
    try {
      await reassignTask(t.id, toUserId, note, 'handover');
      succeeded += 1;
      results.push({ taskId: t.id, title: t.title, nodeName: t.nodeName, success: true });
    } catch (err) {
      const message = err instanceof HTTPException ? err.message : '改派失败';
      results.push({ taskId: t.id, title: t.title, nodeName: t.nodeName, success: false, message });
      logger.warn('workflow handover reassign failed', { taskId: t.id, fromUserId, toUserId, err });
    }
  }

  let delegationsDisabled = 0;
  if (disableDelegations) {
    const disabled = await db
      .update(workflowDelegations)
      .set({ enabled: false })
      .where(and(eq(workflowDelegations.principalId, fromUserId), eq(workflowDelegations.enabled, true)))
      .returning({ id: workflowDelegations.id });
    delegationsDisabled = disabled.length;
  }

  logger.info('workflow handover done', {
    fromUserId,
    toUserId,
    total: tasks.length,
    succeeded,
    delegationsDisabled,
    operator: user.userId,
  });
  return { taskTotal: tasks.length, succeeded, failed: tasks.length - succeeded, delegationsDisabled, results };
}
