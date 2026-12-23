import { runtimeFailureDisposition } from '../runtime/effect-policy';
import { settleInstanceInTx } from './settlement';
import { requireMonitorWorkflowInstance } from '../workflow-access';
import { createStandaloneActivation } from './approval-state';
import { workflowTransaction } from '../../../lib/workflow-jobs/lease';
// ─── 节点失败策略、Saga 回滚与补偿恢复（拆分自 workflow-instances.service.ts）───
import { eq, and, desc, inArray } from 'drizzle-orm';
import { db } from '../../../db';
import {
  workflowJobs,
  workflowInstances,
  workflowTasks,
  workflowTokens,
  workflowCompensations,
  workflowNodeActivations,
} from '../../../db/schema';
import { tenantCondition } from '../../../lib/tenant';
import type { WorkflowFlowData, WorkflowEventActor } from '@zenith/shared/workflow';
import { resolveFailurePolicy } from '@zenith/shared/workflow';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../../lib/context';
import { buildStarterContext, resolveAdminUserId } from '../workflow-assignee-resolver.service';
import { recordCompensation, addCompensationLog } from '../workflow-compensations.service';
import type { DbExecutor } from '../../../db/types';
import { enqueueJob } from '../../../lib/workflow-jobs/engine';
import type { WorkflowNodeFailurePolicy } from '@zenith/shared/workflow';
import { findExceptionCatchNode, mapInstance, mapTask } from './mapping';
import { advanceAndMaterialize, loadLiveTokens } from './materialize';
import { emitInstanceEvent, emitNodeEvent, emitTaskEvent, emitTasksEnteredEvents } from './shared';
import { requireRow } from '../../../lib/db-assert';
import { buildWhere } from '../../../lib/where-helpers';

/**
 * Saga 反序回滚：对该实例此前所有已成功副作用节点（trigger/external/webhook），
 * 按执行成功的**倒序**逐个入队其节点配置的 compensation 反向动作，并各生成一条补偿工单。
 * 仅回滚声明了 compensation 的节点；每节点幂等去重。返回入队条数。
 */
async function enqueueSagaRollback(
  tx: DbExecutor,
  args: { instanceId: number; failedNodeKey: string; flowData: WorkflowFlowData; tenantId: number | null },
): Promise<number> {
  const succeeded = await tx
    .select({ nodeKey: workflowJobs.nodeKey, jobType: workflowJobs.jobType })
    .from(workflowJobs)
    .where(
      and(
        eq(workflowJobs.instanceId, args.instanceId),
        eq(workflowJobs.status, 'succeeded'),
        inArray(workflowJobs.jobType, ['trigger_dispatch', 'external_dispatch', 'webhook_delivery']),
      ),
    )
    .orderBy(desc(workflowJobs.id));
  let count = 0;
  const seen = new Set<string>();
  for (const j of succeeded) {
    if (!j.nodeKey || j.nodeKey === args.failedNodeKey || seen.has(j.nodeKey)) continue;
    seen.add(j.nodeKey);
    const node = args.flowData.nodes.find((n) => n.data.key === j.nodeKey)?.data;
    const comp = resolveFailurePolicy(node)?.compensation;
    if (!comp?.type || comp.type === 'none') continue;
    const compId = await recordCompensation(tx, {
      instanceId: args.instanceId,
      nodeKey: j.nodeKey,
      nodeName: node?.label,
      errorMessage: 'Saga 反序回滚',
      action: 'compensate',
      status: 'pending',
      compensationActionStatus: 'pending',
      failedNodeKey: j.nodeKey,
      actionPayload: comp,
      tenantId: args.tenantId,
    });
    await enqueueJob(
      {
        jobType: 'compensation_action',
        payload: {
          compensationId: compId,
          instanceId: args.instanceId,
          nodeKey: j.nodeKey,
          error: 'saga-rollback',
          action: comp,
        },
        instanceId: args.instanceId,
        nodeKey: j.nodeKey,
        idempotencyKey: `saga:${args.instanceId}:${j.nodeKey}`,
        maxAttempts: (comp.maxRetries ?? 3) + 1,
        tenantId: args.tenantId,
      },
      tx,
    );
    count += 1;
  }
  return count;
}

/** 终局收尾：跳过存量待办（可带注释）→（可选）杀死 token → 实例置 rejected，返回更新后的实例行 */
async function markInstanceRejected(tx: DbExecutor, instanceId: number) {
  const result = await settleInstanceInTx(tx, instanceId, { outcome: 'rejected', outcomeReason: 'execution_failed' });
  return result.row;
}

/**
 * 把 materialize 结果落为实例状态：无可达节点（或显式驳回）→ 驳回收尾；流程走完 → 通过；
 * 否则只更新当前节点。返回更新后的实例行与终态标记，供调用方补发事件。
 */
async function settleMaterialized(
  tx: DbExecutor,
  instanceId: number,
  materialized: Awaited<ReturnType<typeof advanceAndMaterialize>>,
): Promise<{ row: typeof workflowInstances.$inferSelect; finished: boolean; rejected: boolean }> {
  if (
    materialized.rejected ||
    (!materialized.finished && materialized.currentNodeKeys.length === 0 && materialized.createdTasks.length === 0)
  ) {
    const row = await markInstanceRejected(tx, instanceId);
    return { row, finished: false, rejected: true };
  }
  if (materialized.finished) {
    const { row } = await settleInstanceInTx(tx, instanceId, { outcome: 'approved' });
    return { row, finished: true, rejected: false };
  }
  const [row] = await tx
    .update(workflowInstances)
    .set({ currentNodeKey: materialized.currentNodeKeys[0] ?? null })
    .where(eq(workflowInstances.id, instanceId))
    .returning();
  return { row, finished: false, rejected: false };
}

/** Token 一致性：消费失败节点 token，并在目标节点新建 frontier token（其余分支 token 保留） */
async function swapFailedTokenTo(
  tx: DbExecutor,
  args: { instanceId: number; failedNodeKey: string; targetNodeKey: string; tenantId: number | null },
) {
  const liveToks = await loadLiveTokens(tx, args.instanceId);
  const failedTok = liveToks.find((t) => t.nodeKey === args.failedNodeKey);
  if (failedTok) {
    await tx
      .update(workflowTokens)
      .set({ status: 'consumed', consumedAt: new Date() })
      .where(eq(workflowTokens.id, failedTok.id));
  }
  if (failedTok)
    await tx
      .update(workflowNodeActivations)
      .set({ status: 'rejected', settledAt: new Date(), settlementReason: '节点执行失败，进入修复' })
      .where(eq(workflowNodeActivations.tokenId, failedTok.id));
  const [repairToken] = await tx
    .insert(workflowTokens)
    .values({
      instanceId: args.instanceId,
      nodeKey: args.targetNodeKey,
      status: 'active',
      branchPath: failedTok?.branchPath ?? [],
      parentTokenId: failedTok?.id ?? null,
      scopeKey: failedTok?.scopeKey ?? null,
      tenantId: args.tenantId,
    })
    .returning();
  return repairToken;
}

/**
 * 统一失败策略执行器（Saga / 补偿，Phase 1 结构 + Phase 2 反向动作）。
 *
 * 相较 legacy 的「异常边 → catchNode」，本函数按失败节点自身的 `failurePolicy` 分流，
 * 不依赖图中存在 catchNode：
 * - continue：忽略失败，越过该节点继续流转
 * - fallback：跳转备用节点（fallbackNodeKey）/ 执行备选动作（fallbackAction，Phase 2）
 * - compensate：执行反向动作（Phase 2）并挂起为待人工确认工单
 * - notify / retry(已耗尽) / 默认：挂起为「待人工修复」工单（指派管理员）
 * - terminate：终止实例
 */
/** 在异常处理节点落一条 catch 任务（处理人 / 状态 / 备注按失败策略而定），返回插入行 */
async function insertCatchTask(
  tx: DbExecutor,
  args: {
    instanceId: number;
    nodeKey: string;
    nodeName: string;
    assigneeId: number | null;
    status: 'pending' | 'approved' | 'rejected';
    comment: string;
    actionAt?: Date;
    tokenId?: number;
  },
) {
  const [parent] = await tx.select().from(workflowInstances).where(eq(workflowInstances.id, args.instanceId)).limit(1);
  const activationId = await createStandaloneActivation(tx, {
    instanceId: args.instanceId,
    nodeKey: args.nodeKey,
    nodeName: args.nodeName,
    tenantId: parent.tenantId,
    tokenId: args.tokenId ?? null,
    kind: 'repair',
    status: args.status === 'pending' ? 'active' : 'approved',
  });
  const [task] = await tx
    .insert(workflowTasks)
    .values({
      instanceId: args.instanceId,
      nodeKey: args.nodeKey,
      nodeName: args.nodeName,
      nodeType: 'catchNode',
      taskKind: 'system',
      activatedAt: args.status === 'pending' ? new Date() : null,
      assigneeId: args.assigneeId,
      status: args.status,
      comment: args.comment,
      ...(args.actionAt ? { actionAt: args.actionAt } : {}),
      activationId,
    })
    .returning();
  return task;
}

async function applyNodeFailurePolicy(input: {
  instance: typeof workflowInstances.$inferSelect;
  task: typeof workflowTasks.$inferSelect | null;
  nodeKey: string;
  nodeName: string;
  errorMessage: string;
  actor: WorkflowEventActor;
  flowData: WorkflowFlowData;
  policy: WorkflowNodeFailurePolicy;
}): Promise<boolean> {
  const { policy, flowData } = input;
  const errorComment = `[节点异常] ${input.nodeName}：${input.errorMessage}`;
  const disposition = runtimeFailureDisposition(
    policy,
    flowData.nodes.some((node) => node.data.key === policy.fallbackNodeKey),
  );

  await workflowTransaction(async (tx) => {
    const updated = await (async () => {
      const [lockedInst] = await tx
        .select()
        .from(workflowInstances)
        .where(eq(workflowInstances.id, input.instance.id))
        .for('update')
        .limit(1);
      if (!lockedInst || lockedInst.status !== 'running') return null;

      const affectedTasks = input.task
        ? await tx
            .update(workflowTasks)
            .set({
              status: policy.action === 'terminate' ? 'rejected' : 'skipped',
              comment: errorComment,
              actionAt: new Date(),
            })
            .where(and(eq(workflowTasks.id, input.task.id), inArray(workflowTasks.status, ['pending', 'waiting'])))
            .returning()
        : [];

      if (input.task && affectedTasks.length === 0) return null;
      const starter = await buildStarterContext(lockedInst.initiatorId, lockedInst.tenantId, tx);
      const formData = (lockedInst.formData ?? {}) as Record<string, unknown>;

      // Saga 反序回滚：本节点失败且开启 sagaRollback 时，先对此前已成功副作用倒序补偿
      if (policy.sagaRollback) {
        await enqueueSagaRollback(tx, {
          instanceId: lockedInst.id,
          failedNodeKey: input.nodeKey,
          flowData,
          tenantId: lockedInst.tenantId,
        });
      }
      const advanceCtx = {
        instanceId: lockedInst.id,
        initiatorId: lockedInst.initiatorId,
        executor: tx,
        flowData,
        formData,
        settings: flowData.settings,
        starter,
        tenantId: lockedInst.tenantId,
      };

      // 将 materialize 结果落库为实例状态
      const settleFromMaterialized = async (materialized: Awaited<ReturnType<typeof advanceAndMaterialize>>) => ({
        ...(await settleMaterialized(tx, lockedInst.id, materialized)),
        newTasks: materialized.createdTasks,
      });

      if (disposition === 'terminate') {
        await recordCompensation(tx, {
          instanceId: lockedInst.id,
          nodeKey: input.nodeKey,
          nodeName: input.nodeName,
          errorMessage: input.errorMessage,
          action: 'terminate',
          status: 'terminated',
          tenantId: lockedInst.tenantId,
        });
        const row = await markInstanceRejected(tx, lockedInst.id);
        return {
          row,
          affectedTasks,
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
          repairTask: null,
          finished: false,
          rejected: true,
        };
      }

      // 继续：越过失败节点推进
      if (disposition === 'continue' && policy.action === 'continue') {
        await recordCompensation(tx, {
          instanceId: lockedInst.id,
          nodeKey: input.nodeKey,
          nodeName: input.nodeName,
          errorMessage: input.errorMessage,
          action: 'continue',
          status: 'resolved',
          tenantId: lockedInst.tenantId,
        });
        const materialized = await advanceAndMaterialize({ kind: 'advanceNode', nodeKey: input.nodeKey }, advanceCtx);
        const settled = await settleFromMaterialized(materialized);
        return { ...settled, affectedTasks, repairTask: null };
      }

      if (disposition === 'jump' && policy.fallbackNodeKey) {
        const target = flowData.nodes.find((n) => n.data.key === policy.fallbackNodeKey);
        if (target) {
          await recordCompensation(tx, {
            instanceId: lockedInst.id,
            nodeKey: input.nodeKey,
            nodeName: input.nodeName,
            errorMessage: input.errorMessage,
            action: 'fallback',
            status: 'resolved',
            tenantId: lockedInst.tenantId,
          });
          const materialized = await advanceAndMaterialize(
            { kind: 'enterNode', nodeKey: policy.fallbackNodeKey, consumeNodeKey: input.nodeKey },
            advanceCtx,
          );
          const settled = await settleFromMaterialized(materialized);
          return { ...settled, affectedTasks, repairTask: null };
        }
        // 备用节点不存在 → 退化为挂起人工修复
      }

      // 兜底动作（fallback + fallbackAction）：执行备选动作（如通知失败改发短信）后继续流转
      if (policy.action === 'fallback' && policy.fallbackAction) {
        const compId = await recordCompensation(tx, {
          instanceId: lockedInst.id,
          nodeKey: input.nodeKey,
          nodeName: input.nodeName,
          errorMessage: input.errorMessage,
          action: 'fallback',
          status: 'resolved',
          compensationActionStatus: 'pending',
          failedNodeKey: input.nodeKey,
          actionPayload: policy.fallbackAction,
          tenantId: lockedInst.tenantId,
        });
        await enqueueJob(
          {
            jobType: 'compensation_action',
            payload: {
              compensationId: compId,
              instanceId: lockedInst.id,
              nodeKey: input.nodeKey,
              error: input.errorMessage,
              action: policy.fallbackAction,
            },
            instanceId: lockedInst.id,
            nodeKey: input.nodeKey,
            idempotencyKey: `compaction:${compId}`,
            maxAttempts: (policy.fallbackAction.maxRetries ?? 3) + 1,
            tenantId: lockedInst.tenantId,
          },
          tx,
        );
        const materialized = await advanceAndMaterialize({ kind: 'advanceNode', nodeKey: input.nodeKey }, advanceCtx);
        const settled = await settleFromMaterialized(materialized);
        return { ...settled, affectedTasks, repairTask: null };
      }

      // notify / compensate / retry(耗尽) / 默认 → 挂起为待人工修复工单；compensate 额外入队反向动作 job
      const ticketAction =
        policy.action === 'compensate' ? 'compensate' : policy.action === 'fallback' ? 'fallback' : 'notify';
      const compensationCfg = policy.action === 'compensate' ? policy.compensation : undefined;
      const adminId = await resolveAdminUserId(lockedInst.tenantId, tx);
      if (!adminId) {
        await recordCompensation(tx, {
          instanceId: lockedInst.id,
          nodeKey: input.nodeKey,
          nodeName: input.nodeName,
          errorMessage: `${input.errorMessage}；未找到管理员`,
          action: ticketAction,
          status: 'terminated',
          tenantId: lockedInst.tenantId,
        });
        const row = await markInstanceRejected(tx, lockedInst.id);
        return {
          row,
          affectedTasks,
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
          repairTask: null,
          finished: false,
          rejected: true,
        };
      }
      const compId = await recordCompensation(tx, {
        instanceId: lockedInst.id,
        nodeKey: input.nodeKey,
        nodeName: input.nodeName,
        errorMessage: input.errorMessage,
        action: ticketAction,
        status: 'pending',
        compensationActionStatus: compensationCfg ? 'pending' : 'none',
        failedNodeKey: input.nodeKey,
        actionPayload: compensationCfg ?? null,
        tenantId: lockedInst.tenantId,
      });
      if (compensationCfg) {
        await enqueueJob(
          {
            jobType: 'compensation_action',
            payload: {
              compensationId: compId,
              instanceId: lockedInst.id,
              nodeKey: input.nodeKey,
              error: input.errorMessage,
              action: compensationCfg,
            },
            instanceId: lockedInst.id,
            nodeKey: input.nodeKey,
            idempotencyKey: `compaction:${compId}`,
            maxAttempts: (compensationCfg.maxRetries ?? 3) + 1,
            tenantId: lockedInst.tenantId,
          },
          tx,
        );
      }
      const repairToken = await swapFailedTokenTo(tx, {
        instanceId: lockedInst.id,
        failedNodeKey: input.nodeKey,
        targetNodeKey: input.nodeKey,
        tenantId: lockedInst.tenantId,
      });
      const repairTask = await insertCatchTask(tx, {
        instanceId: lockedInst.id,
        nodeKey: input.nodeKey,
        nodeName: `${input.nodeName}（待修复）`,
        assigneeId: adminId,
        status: 'pending',
        comment: errorComment,
        tokenId: repairToken.id,
      });
      await tx
        .update(workflowCompensations)
        .set({ repairTaskId: repairTask.id, repairActivationId: repairTask.activationId })
        .where(eq(workflowCompensations.id, compId));
      const [row] = await tx
        .update(workflowInstances)
        .set({ currentNodeKey: input.nodeKey })
        .where(eq(workflowInstances.id, lockedInst.id))
        .returning();
      return { row, affectedTasks, newTasks: [repairTask], repairTask, finished: false, rejected: false };
    })();

    if (!updated) return;
    const meta = { definitionId: updated.row.definitionId, tenantId: updated.row.tenantId, actor: input.actor };
    for (const task of updated.affectedTasks) {
      await emitTaskEvent(
        task.status === 'rejected' ? 'task.rejected' : 'task.skipped',
        mapTask(task),
        { ...meta, comment: errorComment },
        tx,
      );
    }
    await emitNodeEvent(
      'node.left',
      {
        instanceId: updated.row.id,
        ...meta,
        nodeKey: input.nodeKey,
        nodeName: input.nodeName,
        nodeType: input.task?.nodeType ?? null,
      },
      tx,
    );
    await emitTasksEnteredEvents(updated.row.id, updated.newTasks, meta, tx);
    if (updated.finished)
      await emitInstanceEvent('instance.approved', mapInstance(updated.row), input.actor, tx, input.errorMessage);
    if (updated.rejected)
      await emitInstanceEvent('instance.rejected', mapInstance(updated.row), input.actor, tx, input.errorMessage);
  });
  return true;
}

/**
 * 恢复后继续推进：补偿完成后，把挂起的实例从失败节点继续向下推进。
 * 关闭失败节点上的待修复待办 → 消费其 token 并越过该节点 materialize → 工单置 resolved + 记录 resume 日志。
 */
export async function resumeInstanceForCompensation(id: number): Promise<{ resumed: boolean }> {
  const [ticket] = await db
    .select()
    .from(workflowCompensations)
    .where(buildWhere(eq(workflowCompensations.id, id), tenantCondition(workflowCompensations, currentUser())))
    .limit(1);
  requireRow(ticket, '补偿工单不存在');
  await requireMonitorWorkflowInstance(ticket.instanceId);
  if (ticket.status !== 'pending') throw new HTTPException(400, { message: '工单已处理' });
  const failedNodeKey = ticket.failedNodeKey ?? ticket.nodeKey;
  const cu = currentUser();
  const actor: WorkflowEventActor = { userId: cu?.userId ?? 0, name: cu?.username ?? 'system:resume' };

  await workflowTransaction(async (tx) => {
    const [inst] = await tx
      .select()
      .from(workflowInstances)
      .where(eq(workflowInstances.id, ticket.instanceId))
      .for('update')
      .limit(1);
    if (!inst || inst.status !== 'running') throw new HTTPException(400, { message: '实例不在运行中，无法恢复' });
    const flowData = inst.definitionSnapshot?.flowData;
    if (!flowData) throw new HTTPException(400, { message: '实例定义快照缺失，无法恢复' });

    const [currentTicket] = await tx
      .select()
      .from(workflowCompensations)
      .where(eq(workflowCompensations.id, id))
      .for('update')
      .limit(1);
    if (currentTicket?.status !== 'pending' || !currentTicket.repairTaskId || !currentTicket.repairActivationId)
      throw new HTTPException(409, { message: '工单状态或修复身份已变化，请刷新' });
    if (
      currentTicket.compensationActionStatus === 'pending' ||
      currentTicket.compensationActionStatus === 'running' ||
      currentTicket.compensationActionStatus === 'failed'
    )
      throw new HTTPException(409, { message: '自动补偿尚未成功，不能恢复' });
    const [repair] = await tx
      .update(workflowTasks)
      .set({ status: 'approved', actionAt: new Date(), comment: '补偿完成，恢复推进' })
      .where(
        and(
          eq(workflowTasks.id, currentTicket.repairTaskId),
          eq(workflowTasks.activationId, currentTicket.repairActivationId),
          eq(workflowTasks.status, 'pending'),
        ),
      )
      .returning();
    requireRow(repair, '修复任务已变化，不能重复推进', 409);

    const starter = await buildStarterContext(inst.initiatorId, inst.tenantId, tx);
    const formData = (inst.formData ?? {}) as Record<string, unknown>;
    const materialized = await advanceAndMaterialize(
      { kind: 'advanceNode', nodeKey: failedNodeKey },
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

    const settled = await settleMaterialized(tx, inst.id, materialized);
    const row = settled.row;

    await tx
      .update(workflowCompensations)
      .set({ status: 'resolved', resolution: '恢复并继续推进', resolvedBy: cu?.userId ?? null, resolvedAt: new Date() })
      .where(eq(workflowCompensations.id, id));
    await addCompensationLog(tx, {
      compensationId: id,
      action: 'resume',
      note: '恢复并继续推进',
      operatorId: cu?.userId ?? null,
      tenantId: ticket.tenantId,
    });
    const updated = {
      row,
      newTasks: materialized.createdTasks,
      finished: settled.finished,
      rejected: settled.rejected,
    };
    const meta = { definitionId: updated.row.definitionId, tenantId: updated.row.tenantId, actor };
    await emitTasksEnteredEvents(updated.row.id, updated.newTasks, meta, tx);
    if (updated.finished) await emitInstanceEvent('instance.approved', mapInstance(updated.row), actor, tx);
    if (updated.rejected) await emitInstanceEvent('instance.rejected', mapInstance(updated.row), actor, tx);
  });
  return { resumed: true };
}

export async function handleNodeExecutionError(input: {
  instance: typeof workflowInstances.$inferSelect;
  task?: typeof workflowTasks.$inferSelect | null;
  nodeKey: string;
  nodeName?: string | null;
  errorMessage: string;
  actor: WorkflowEventActor;
}): Promise<boolean> {
  const snapshot = input.instance.definitionSnapshot;
  const flowData = snapshot?.flowData;
  if (!flowData) return false;

  // 统一失败策略（Saga/补偿）优先：节点显式配置 failurePolicy（或 legacy trigger.onFailure 可映射）时走新分流；
  // 否则回退到既有「异常边 → catchNode」路径，保证旧流程完全兼容。
  const failingNode = flowData.nodes.find((n) => n.data.key === input.nodeKey)?.data ?? null;
  const policy = resolveFailurePolicy(failingNode);
  if (policy) {
    return applyNodeFailurePolicy({
      instance: input.instance,
      task: input.task ?? null,
      nodeKey: input.nodeKey,
      nodeName: input.nodeName ?? failingNode?.label ?? input.nodeKey,
      errorMessage: input.errorMessage,
      actor: input.actor,
      flowData,
      policy,
    });
  }

  const catchCfg = findExceptionCatchNode(flowData, input.nodeKey);
  if (!catchCfg) return false;

  const action = catchCfg.catchAction ?? 'notify';
  const errorComment = `[节点异常] ${input.nodeName ?? input.nodeKey}：${input.errorMessage}`;
  await workflowTransaction(async (tx) => {
    const updated = await (async () => {
      const [lockedInst] = await tx
        .select()
        .from(workflowInstances)
        .where(eq(workflowInstances.id, input.instance.id))
        .for('update')
        .limit(1);
      if (!lockedInst || lockedInst.status !== 'running') return null;
      await recordCompensation(tx, {
        instanceId: lockedInst.id,
        nodeKey: catchCfg.key,
        nodeName: catchCfg.label,
        errorMessage: input.errorMessage,
        action,
        status: action === 'toAdmin' ? 'pending' : action === 'terminate' ? 'terminated' : 'resolved',
        tenantId: lockedInst.tenantId,
      });

      const affectedTasks = input.task
        ? await tx
            .update(workflowTasks)
            .set({
              status: action === 'terminate' ? 'rejected' : 'skipped',
              comment: errorComment,
              actionAt: new Date(),
            })
            .where(and(eq(workflowTasks.id, input.task.id), inArray(workflowTasks.status, ['pending', 'waiting'])))
            .returning()
        : [];

      if (action === 'terminate') {
        const catchTask = await insertCatchTask(tx, {
          instanceId: lockedInst.id,
          nodeKey: catchCfg.key,
          nodeName: catchCfg.label,
          assigneeId: null,
          status: 'rejected',
          comment: errorComment,
          actionAt: new Date(),
        });
        const row = await markInstanceRejected(tx, lockedInst.id);
        return {
          row,
          affectedTasks,
          catchTask,
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
          finished: false,
          rejected: true,
        };
      }

      if (action === 'toAdmin') {
        const adminId = await resolveAdminUserId(lockedInst.tenantId, tx);
        if (!adminId) {
          const catchTask = await insertCatchTask(tx, {
            instanceId: lockedInst.id,
            nodeKey: catchCfg.key,
            nodeName: catchCfg.label,
            assigneeId: null,
            status: 'rejected',
            comment: `${errorComment}；未找到管理员`,
            actionAt: new Date(),
          });
          const row = await markInstanceRejected(tx, lockedInst.id);
          return {
            row,
            affectedTasks,
            catchTask,
            newTasks: [] as (typeof workflowTasks.$inferSelect)[],
            finished: false,
            rejected: true,
          };
        }
        const repairToken = await swapFailedTokenTo(tx, {
          instanceId: lockedInst.id,
          failedNodeKey: input.nodeKey,
          targetNodeKey: catchCfg.key,
          tenantId: lockedInst.tenantId,
        });
        const catchTask = await insertCatchTask(tx, {
          instanceId: lockedInst.id,
          nodeKey: catchCfg.key,
          nodeName: catchCfg.label,
          assigneeId: adminId,
          status: 'pending',
          comment: errorComment,
          tokenId: repairToken.id,
        });
        const [row] = await tx
          .update(workflowInstances)
          .set({ currentNodeKey: catchCfg.key })
          .where(eq(workflowInstances.id, lockedInst.id))
          .returning();
        return { row, affectedTasks, catchTask, newTasks: [catchTask], finished: false, rejected: false };
      }

      const catchTask = await insertCatchTask(tx, {
        instanceId: lockedInst.id,
        nodeKey: catchCfg.key,
        nodeName: catchCfg.label,
        assigneeId: null,
        status: 'approved',
        comment: errorComment,
        actionAt: new Date(),
      });
      const formData = (lockedInst.formData ?? {}) as Record<string, unknown>;
      const starter = await buildStarterContext(lockedInst.initiatorId, lockedInst.tenantId, tx);
      const materialized = await advanceAndMaterialize(
        { kind: 'enterNode', nodeKey: catchCfg.key, consumeNodeKey: input.nodeKey },
        {
          instanceId: lockedInst.id,
          initiatorId: lockedInst.initiatorId,
          executor: tx,
          flowData,
          formData,
          settings: flowData.settings,
          starter,
          tenantId: lockedInst.tenantId,
        },
      );

      const settled = await settleMaterialized(tx, lockedInst.id, materialized);
      return { ...settled, affectedTasks, catchTask, newTasks: materialized.createdTasks };
    })();

    if (!updated) return;
    const meta = { definitionId: updated.row.definitionId, tenantId: updated.row.tenantId, actor: input.actor };
    for (const task of updated.affectedTasks) {
      await emitTaskEvent(
        task.status === 'rejected' ? 'task.rejected' : 'task.skipped',
        mapTask(task),
        { ...meta, comment: errorComment },
        tx,
      );
    }
    await emitNodeEvent(
      'node.left',
      {
        instanceId: updated.row.id,
        ...meta,
        nodeKey: input.nodeKey,
        nodeName: input.nodeName ?? input.nodeKey,
        nodeType: input.task?.nodeType ?? null,
      },
      tx,
    );
    // 先发 catch 任务，再发其余新任务，保持事件顺序
    await emitTasksEnteredEvents(updated.row.id, [updated.catchTask], meta, tx);
    await emitTasksEnteredEvents(
      updated.row.id,
      updated.newTasks.filter((task) => task.id !== updated.catchTask.id),
      meta,
      tx,
    );
    if (updated.finished)
      await emitInstanceEvent('instance.approved', mapInstance(updated.row), input.actor, tx, input.errorMessage);
    if (updated.rejected)
      await emitInstanceEvent('instance.rejected', mapInstance(updated.row), input.actor, tx, input.errorMessage);
  });
  return true;
}
