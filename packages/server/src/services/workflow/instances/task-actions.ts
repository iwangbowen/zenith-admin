import { settleInstanceInTx } from './settlement';
import { settleSystemActivationOutcome } from './system-outcome';
import {
  bindWorkflowAttachments,
  bindWorkflowFormAttachments,
  type WorkflowAttachmentInput,
} from '../workflow-attachments.service';
import { assertIndependentReconApproval } from '../../payment/payment-recon-adjustment-policy';
import { assertWorkflowFormUpdatesCurrent } from './signature-concurrency';
import { buildWhere, nullableEq } from '../../../lib/where-helpers';
import { tenantCondition } from '../../../lib/tenant';
import type { SignatureInput, SignatureSnapshot } from '@zenith/shared/core';
import { resolveWorkflowFormSignatures, resolveWorkflowTaskSignature, signatureTaskValues } from './signatures';
import { workflowTaskContract } from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
import { workflowTransaction } from '../../../lib/workflow-jobs/lease';
// ─── 审批动作核心：同意/拒绝（含回调与动作按钮校验）（拆分自 workflow-instances.service.ts）───
import { eq, and, desc, or, inArray } from 'drizzle-orm';
import { db } from '../../../db';
import { workflowInstances, workflowTasks, users } from '../../../db/schema';
import { runtimeRejectRoute } from '../runtime/reject-route';
import type {
  WorkflowEventActor,
  WorkflowActionButtonKey,
  WorkflowActionButtonConfig,
  WorkflowNodeConfig,
  WorkflowTaskDecision,
} from '@zenith/shared/workflow';
import {
  findNextApproverSelectNodes,
  resolveNodeFieldPermissions,
  sanitizeFormUpdatesByNodePerms,
  WORKFLOW_ACTION_BUTTON_DEFAULTS,
} from '@zenith/shared/workflow';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../../lib/context';
import { buildStarterContext, searchSelectableApprovers } from '../workflow-assignee-resolver.service';
import type { WorkflowSelectableNextApproverGroup } from '@zenith/shared/workflow';
import { cancelJobs, WORKFLOW_ADVANCING_JOB_TYPES } from '../../../lib/workflow-jobs/engine';
import { armTaskAsyncJobs } from './async-jobs';
import { assertSelectedNextApprovers, applySelectedNextApproversToFlow } from './initiator-select';
import { mapInstance, mapTask } from './mapping';
import { advanceAndMaterialize, checkNodeCompletion, killInstanceTokens } from './materialize';
import { prepareApprovalFormData, normalizeInstanceFormData } from './form-derived';
import type { MaterializeTrigger } from './materialize';
import { recordSlotOutcome, reconcileApprovalActivation, cancelApprovalActivations } from './approval-state';
import { workflowApprovalSlots, workflowNodeActivations } from '../../../db/schema';
import {
  emitInstanceEvent,
  emitNodeEvent,
  emitTaskEvent,
  emitTasksEnteredEvents,
  lockInstanceExpecting,
  persistApprovalEvents,
  requireCallbackTaskContext,
  requireVisibleInstance,
} from './shared';
import { hasUserHandledTask } from './transfers';
import { requireRow } from '../../../lib/db-assert';
import { getWorkflowInstanceBusinessAdapter } from '../../../lib/workflow-business';
import type { PreparedWorkflowBusinessApproval } from '../../../lib/workflow-business-types';
import { mapWorkflowApprovalAudit } from './audit';
import { workflowOperationPhase } from './launch-timing';
import { launchNeedsStarter } from './launch-definition';

export type WorkflowTaskAttachment = WorkflowAttachmentInput;

/** 委托人显示名（full 代批留痕用）：昵称优先，查不到退化为 user#id */
async function findUserDisplayName(userId: number): Promise<string> {
  const [row] = await db
    .select({ nickname: users.nickname, username: users.username })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.nickname ?? row?.username ?? `user#${userId}`;
}

/** 读取节点「操作按钮设置」中指定按钮的配置 */
function resolveNodeActionButton(
  inst: typeof workflowInstances.$inferSelect,
  nodeKey: string,
  key: WorkflowActionButtonKey,
): WorkflowActionButtonConfig | undefined {
  const flowData = inst.definitionSnapshot?.flowData;
  const nodeCfg = flowData?.nodes.find((n) => n.data.key === nodeKey)?.data;
  const buttons = nodeCfg?.actionButtons as
    | Partial<Record<WorkflowActionButtonKey, WorkflowActionButtonConfig>>
    | undefined;
  return buttons?.[key];
}

/**
 * 服务端强制「操作按钮设置」的启用态：未启用的动作即使绕过前端直接调 API 也一律拒绝。
 * 仅约束用户入口（approveTask/rejectTask/transferTask 等）；系统路径（超时自动通过、
 * 外部回调、管理员改派）走 Core/admin 函数不受限。
 */
export function assertActionButtonEnabled(
  inst: typeof workflowInstances.$inferSelect,
  nodeKey: string,
  key: WorkflowActionButtonKey,
): void {
  const btn = resolveNodeActionButton(inst, nodeKey, key);
  // 默认启用态来自 shared 的唯一事实源（与设计器、运行时审批面板同一份），不再各自维护
  const enabled = btn?.enabled ?? WORKFLOW_ACTION_BUTTON_DEFAULTS[key].enabled;
  if (!enabled) throw new HTTPException(403, { message: '当前节点未启用该操作' });
}

/** 校验「操作按钮设置」中某动作的附件必填要求（uploadMode === 'required'） */
export function assertActionUploadRequirement(
  inst: typeof workflowInstances.$inferSelect,
  nodeKey: string,
  key: WorkflowActionButtonKey,
  attachments?: WorkflowTaskAttachment[],
) {
  const btn = resolveNodeActionButton(inst, nodeKey, key);
  if (btn?.uploadMode === 'required' && (!attachments || attachments.length === 0)) {
    throw new HTTPException(400, { message: '请上传附件后再提交' });
  }
}

export interface ApproveResult {
  instance: ReturnType<typeof mapInstance>;
  message: string;
  auditAfter?: ReturnType<typeof mapWorkflowApprovalAudit>;
}

/** 解析前端传来的「审批表单待提交值」查询参数；非法 JSON 视为未传 */
function parsePendingFormData(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 列出「我作为当前审批人」时，紧邻的下一审批节点中需要我为其选人的 approverSelect 节点及候选人。
 * 候选人已按各节点 selectScope（成员/角色/部门/用户组）在服务端解析收窄；每组最多 `limit` 人，
 * 超出即标记 `truncated`，前端按组带 `nodeKey` + `keyword` 再来搜索；无下游 approverSelect 时返回空数组。
 */
export async function listTaskSelectableNextApprovers(
  taskId: number,
  query: QueryOutputOf<typeof workflowTaskContract.selectableNextApprovers>,
): Promise<WorkflowSelectableNextApproverGroup[]> {
  const user = currentUser();
  const [task] = await db.select().from(workflowTasks).where(eq(workflowTasks.id, taskId)).limit(1);
  requireRow(task, '任务不存在或无权操作');
  const inst = await requireVisibleInstance(task.instanceId, '任务不存在或无权操作');
  if (task.assigneeId !== user.userId) {
    // 任务已转办/委派给他人：曾经手的用户返回空组而非 404（审批面板关闭前的缓存刷新会重取本查询）
    const wasMine =
      task.originalAssigneeId === user.userId ||
      task.delegatedFromId === user.userId ||
      (await hasUserHandledTask(task.id, user.userId));
    if (!wasMine) throw new HTTPException(404, { message: '任务不存在或无权操作' });
    return [];
  }
  // 已处理（同意/拒绝/退回等）的任务无需再选下一审批人：返回空组而非 404，
  // 避免审批成功后前端 invalidateQueries 立即重取本查询时误报「任务不存在或无权操作」
  if (task.status !== 'pending') return [];
  const flowData = inst.definitionSnapshot?.flowData;
  if (!flowData) return [];
  // 表单里尚未提交的可编辑值参与选边：否则审批人把分支从「无 approverSelect」改成「有」时，
  // 前端拿不到该节点的选人控件，提交又会被服务端要求选人。
  const pendingUpdates = sanitizeFormUpdatesByNodePerms(
    resolveNodeFieldPermissions(flowData, task.nodeKey),
    parsePendingFormData(query.formData),
  );
  const effectiveFormData =
    Object.keys(pendingUpdates).length > 0
      ? normalizeInstanceFormData(inst.formSnapshot, {
          ...((inst.formData ?? {}) as Record<string, unknown>),
          ...pendingUpdates,
        })
      : ((inst.formData ?? {}) as Record<string, unknown>);
  const nodes = findNextApproverSelectNodes(flowData, task.nodeKey, {
    formData: effectiveFormData,
  }).filter((node) => !query.nodeKey || node.data.key === query.nodeKey);
  return Promise.all(
    nodes.map(async (node) => {
      const { items, truncated } = await searchSelectableApprovers(node.data, {
        keyword: query.keyword,
        limit: query.limit,
      });
      return {
        nodeKey: node.data.key,
        label: node.data.label || node.data.key,
        selectableApprovers: items,
        truncated,
      };
    }),
  );
}

export async function approveTask(
  taskId: number,
  comment?: string,
  attachments?: WorkflowTaskAttachment[],
  selectedNextApprovers?: Record<string, number[]>,
  signature?: SignatureInput,
  formUpdates?: Record<string, unknown>,
  businessInput?: Record<string, unknown>,
  captureBefore?: (snapshot: ReturnType<typeof mapWorkflowApprovalAudit>) => void,
): Promise<ApproveResult> {
  return approveUserTask(
    taskId,
    comment,
    attachments,
    selectedNextApprovers,
    signature,
    formUpdates,
    false,
    businessInput,
    captureBefore,
  );
}

export async function approveTaskInBatch(
  taskId: number,
  comment?: string,
  signature?: Extract<SignatureInput, { source: 'saved' }>,
): Promise<ApproveResult> {
  return approveUserTask(taskId, comment, undefined, undefined, signature, undefined, true);
}

async function approveUserTask(
  taskId: number,
  comment: string | undefined,
  attachments: WorkflowTaskAttachment[] | undefined,
  selectedNextApprovers: Record<string, number[]> | undefined,
  signature: SignatureInput | undefined,
  formUpdates: Record<string, unknown> | undefined,
  batch: boolean,
  businessInput?: Record<string, unknown>,
  captureBefore?: (snapshot: ReturnType<typeof mapWorkflowApprovalAudit>) => void,
): Promise<ApproveResult> {
  const { task, inst, actor } = await getOwnPendingTask(taskId);
  captureBefore?.(mapWorkflowApprovalAudit(inst, task, actor.userId));
  assertIndependentReconApproval(inst.bizType, inst.initiatorId, actor.userId);
  // 校验"操作按钮设置"：通过按钮须启用 + 附件必填（uploadMode === 'required'）
  const flowData = inst.definitionSnapshot?.flowData;
  const nodeCfg = flowData?.nodes.find((n) => n.data.key === task.nodeKey)?.data;
  const { allowedUpdates: permittedFormUpdates, mergedFormData: effectiveFormData } = prepareApprovalFormData({
    flowData,
    nodeKey: task.nodeKey,
    formSnapshot: inst.formSnapshot,
    instanceFormData: (inst.formData ?? {}) as Record<string, unknown>,
    formUpdates,
  });
  assertActionButtonEnabled(inst, task.nodeKey, 'approve');
  assertActionUploadRequirement(inst, task.nodeKey, 'approve', attachments);
  if (flowData) {
    // 选人校验与执行共用同一份「权限过滤 + 合并 + 派生」后的表单值
    await assertSelectedNextApprovers(flowData, task.nodeKey, selectedNextApprovers, db, {
      formData: effectiveFormData,
      initiatorId: inst.initiatorId,
      tenantId: inst.tenantId,
    });
  }
  if (nodeCfg?.operations?.includes('opinionRequired') && !comment?.trim()) {
    throw new HTTPException(400, { message: '请填写审批意见后再提交' });
  }
  const businessApproval = await getWorkflowInstanceBusinessAdapter(inst)?.prepareApproval?.({
    instance: inst,
    task,
    actor,
    input: businessInput,
    formUpdates,
  });
  const signatureSnapshot = await resolveWorkflowTaskSignature(nodeCfg, signature, batch);
  const signedFormUpdates = await resolveWorkflowFormSignatures(
    inst.formSnapshot,
    permittedFormUpdates,
    (inst.formData ?? {}) as Record<string, unknown>,
  );
  const options = {
    selectedNextApprovers,
    signature: signatureSnapshot,
    attachments,
    formUpdates: signedFormUpdates,
    businessApproval,
    audit: !!captureBefore,
  };
  // 委派任务：suggest（建议制）由代理人操作时生成回执给委托人确认；full（默认）代理人直接代批，comment 留痕
  if (task.delegatedFromId && task.delegatedFromId !== actor.userId) {
    if (task.delegationMode === 'suggest') {
      return processDelegatedReceipt(
        task,
        inst,
        'approved',
        comment,
        actor,
        attachments,
        signedFormUpdates,
        signatureSnapshot,
        options.audit,
      );
    }
    const principalName = await findUserDisplayName(task.delegatedFromId);
    const decorated = `[代 ${principalName} 审批] ${comment ?? ''}`.trim();
    return approveTaskCore(task, inst, decorated, actor, options);
  }
  return approveTaskCore(task, inst, comment, actor, options);
}

/** 外部审批回调：根据 callbackId 找到 waiting 任务并审批通过 */
export async function approveTaskByCallback(
  callbackId: string,
  comment: string | undefined,
  approverName: string,
): Promise<ApproveResult> {
  const { task, inst } = await requireCallbackTaskContext(callbackId);
  if (task.status === 'approved') {
    return { instance: mapInstance(inst), message: '回调已处理' };
  }
  if (task.status !== 'waiting') throw new HTTPException(409, { message: '回调任务已处理' });
  if (inst.status !== 'running')
    throw new HTTPException(400, {
      message: inst.status === 'suspended' ? '流程已挂起，暂不可处理' : '流程实例不在进行中',
    });
  try {
    return await approveTaskCore(task, inst, comment, { userId: 0, name: `external:${approverName}` });
  } catch (err) {
    if (err instanceof HTTPException && err.status === 409) {
      const [freshTask] = await db.select().from(workflowTasks).where(eq(workflowTasks.id, task.id)).limit(1);
      const [freshInst] = await db
        .select()
        .from(workflowInstances)
        .where(eq(workflowInstances.id, task.instanceId))
        .limit(1);
      if (freshTask?.status === 'approved' && freshInst) {
        return { instance: mapInstance(freshInst), message: '回调已处理' };
      }
    }
    throw err;
  }
}

// ─── 审批 / 驳回共享阶段函数（拆分自 approveTaskCore / rejectTaskCore，行为不变）───

type InstanceRow = typeof workflowInstances.$inferSelect;
type TaskRow = typeof workflowTasks.$inferSelect;
export async function approveTaskCore(
  task: typeof workflowTasks.$inferSelect,
  inst: typeof workflowInstances.$inferSelect,
  comment: string | undefined,
  actor: WorkflowEventActor,
  options?: {
    selectedNextApprovers?: Record<string, number[]>;
    signature?: SignatureSnapshot;
    attachments?: WorkflowTaskAttachment[];
    formUpdates?: Record<string, unknown>;
    businessApproval?: PreparedWorkflowBusinessApproval;
    audit?: boolean;
  },
): Promise<ApproveResult> {
  assertIndependentReconApproval(inst.bizType, inst.initiatorId, actor.userId);
  const activationId = requireRow(task.activationId, '任务缺少显式节点轮次', 409);
  const taskId = task.id;
  const snapshot = inst.definitionSnapshot;
  const flowData = snapshot?.flowData;
  if (!flowData) throw new HTTPException(500, { message: '流程快照数据异常' });
  const businessApproval =
    options?.businessApproval ??
    (await getWorkflowInstanceBusinessAdapter(inst)?.prepareApproval?.({
      instance: inst,
      task,
      actor,
      formUpdates: options?.formUpdates,
    }));

  workflowOperationPhase('begin');
  const updated = await workflowTransaction(async (tx) => {
    const res = await (async () => {
      // 实例行级锁：序列化同一实例上的并发审批，避免会签末位并发各自读不到对方已审批而都不推进（节点卡死）
      workflowOperationPhase('lock');
      const lockedInst = await lockInstanceExpecting(tx, inst.id, 'running', '流程实例状态已变化，请刷新后重试', {
        includeFormData: true,
      });
      workflowOperationPhase('settle');
      assertWorkflowFormUpdatesCurrent(
        (inst.formData ?? {}) as Record<string, unknown>,
        (lockedInst.formData ?? {}) as Record<string, unknown>,
        options?.formUpdates ?? {},
      );
      await businessApproval?.assertInTransaction(tx);
      // 乐观并发保护：仅当任务仍处于读取时的状态才能推进，防止并发重复审批导致流程重复前进
      const [approvedTask] = await tx
        .update(workflowTasks)
        .set({
          status: 'approved',
          decision: {
            action: task.nodeType === 'handler' ? 'complete' : 'approve',
            targetNodeKey: null,
            targetNodeName: null,
          },
          comment: comment ?? null,
          ...signatureTaskValues(options?.signature),
          attachments: await bindWorkflowAttachments(
            tx,
            inst,
            { source: 'task', taskId },
            options?.attachments,
            actor.userId ?? undefined,
          ),
          actionAt: new Date(),
        })
        .where(
          and(
            eq(workflowTasks.id, taskId),
            eq(workflowTasks.status, task.status),
            nullableEq(workflowTasks.assigneeId, task.assigneeId),
          ),
        )
        .returning();
      requireRow(approvedTask, '任务已被处理，请刷新后重试', 409);

      // 审批人「可编辑」字段写回：按节点 fieldPermissions 白名单过滤后合并进实例 formData，
      // 在会签早退（节点未推进）时同样持久化，后续推进与分支条件均使用合并后的数据
      const baseFormData = (lockedInst.formData ?? inst.formData ?? {}) as Record<string, unknown>;
      const { allowedUpdates: sanitizedUpdates, mergedFormData: normalizedFormData } = prepareApprovalFormData({
        flowData,
        nodeKey: task.nodeKey,
        formSnapshot: inst.formSnapshot,
        instanceFormData: baseFormData,
        formUpdates: options?.formUpdates,
      });
      const hasFormUpdates = Object.keys(sanitizedUpdates).length > 0;
      // 审批人改过字段后必须重算派生值（公式/合计），否则后续分支条件用的是脏值；
      // 未改字段时也校正一次（历史物化/旧客户端可能存下了未归一的派生值），仅在确实变化时回写。
      const formDataChanged = hasFormUpdates || normalizedFormData !== baseFormData;
      const mergedFormData = formDataChanged
        ? await bindWorkflowFormAttachments(tx, inst, inst.formSnapshot, normalizedFormData, actor.userId ?? undefined)
        : baseFormData;
      if (formDataChanged) {
        await tx.update(workflowInstances).set({ formData: mergedFormData }).where(eq(workflowInstances.id, inst.id));
      }

      // 检查当前节点是否已足够推进（会签/或签/顺序会签）
      if (task.taskKind !== 'system') await recordSlotOutcome(tx, approvedTask, 'approved');
      const { completed } =
        task.taskKind === 'system'
          ? await settleSystemActivationOutcome(tx, task, 'approved', comment)
          : await checkNodeCompletion(tx, inst, task.nodeKey, flowData, activationId);
      if (!completed) {
        const [row] = await tx
          .update(workflowInstances)
          .set({ currentNodeKey: task.nodeKey })
          .where(eq(workflowInstances.id, inst.id))
          .returning();
        return {
          row,
          finished: false,
          rejected: false,
          advanced: false,
          approvedTask,
          skippedTasks: [] as TaskRow[],
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
        };
      }

      const formData = mergedFormData;
      // 选定的下一节点审批人固化进实例快照：后续由触发器作业 / 子流程推进时仍能解析出同一批人
      const effectiveFlowData =
        options?.selectedNextApprovers && Object.keys(options.selectedNextApprovers).length > 0
          ? await applySelectedNextApproversToFlow(flowData, options.selectedNextApprovers, tx)
          : flowData;
      const starter = launchNeedsStarter(effectiveFlowData)
        ? await buildStarterContext(inst.initiatorId, inst.tenantId, tx)
        : undefined;
      if (effectiveFlowData !== flowData && snapshot) {
        await tx
          .update(workflowInstances)
          .set({ definitionSnapshot: { ...snapshot, flowData: effectiveFlowData } })
          .where(eq(workflowInstances.id, inst.id));
      }
      // 退回模式 backToOrigin：被退回任务通过后，直接跳回发起退回的来源节点（而非继续后续路径）
      const originCfg = task.returnOriginNodeKey
        ? flowData.nodes.find((n) => n.data.key === task.returnOriginNodeKey)?.data
        : undefined;
      const advTrigger: MaterializeTrigger =
        originCfg && (originCfg.type === 'approve' || originCfg.type === 'handler')
          ? { kind: 'enterNode', nodeKey: originCfg.key, consumeNodeKey: task.nodeKey }
          : { kind: 'advanceNode', nodeKey: task.nodeKey };
      const materialized = await advanceAndMaterialize(advTrigger, {
        instanceId: inst.id,
        initiatorId: inst.initiatorId,
        executor: tx,
        flowData: effectiveFlowData,
        formData,
        settings: effectiveFlowData.settings,
        selectedNextApprovers: options?.selectedNextApprovers,
        starter,
        tenantId: inst.tenantId,
      });

      if (materialized.rejected) {
        // 下游自动拒绝终止流程
        const settled = await settleInstanceInTx(tx, inst.id, {
          outcome: 'rejected',
        });
        return {
          row: settled.row,
          finished: false,
          rejected: true,
          advanced: true,
          approvedTask,
          skippedTasks: settled.skippedTasks,
          newTasks: materialized.createdTasks,
        };
      }

      if (materialized.finished) {
        const settled = await settleInstanceInTx(tx, inst.id, {
          outcome: 'approved',
        });
        return {
          row: settled.row,
          finished: true,
          rejected: false,
          advanced: true,
          approvedTask,
          skippedTasks: settled.skippedTasks,
          newTasks: materialized.createdTasks,
        };
      }

      const [row] = await tx
        .update(workflowInstances)
        .set({ currentNodeKey: materialized.currentNodeKeys[0] ?? null })
        .where(eq(workflowInstances.id, inst.id))
        .returning();
      return {
        row,
        finished: false,
        rejected: false,
        advanced: true,
        approvedTask,
        skippedTasks: [] as TaskRow[],
        newTasks: materialized.createdTasks,
      };
    })();

    // 事务性 outbox：审批事件与状态变更在同一事务内入队原子提交（提交后崩溃不丢事件）
    workflowOperationPhase('events');
    if (!res.row.bizType) {
      const instance = await persistApprovalEvents(
        tx,
        res.row,
        res.approvedTask,
        res.skippedTasks,
        res.newTasks,
        res,
        actor,
        comment,
      );
      workflowOperationPhase('commit');
      return { ...res, instance };
    }
    const meta = { definitionId: res.row.definitionId, tenantId: res.row.tenantId, actor };
    await emitTaskEvent('task.approved', mapTask(res.approvedTask), { ...meta, comment }, tx);
    for (const t of res.skippedTasks) await emitTaskEvent('task.skipped', mapTask(t), meta, tx);
    if (res.advanced) {
      await emitNodeEvent(
        'node.left',
        { instanceId: res.row.id, ...meta, nodeKey: task.nodeKey, nodeName: task.nodeName, nodeType: task.nodeType },
        tx,
      );
    }
    await emitTasksEnteredEvents(res.row.id, res.newTasks, meta, tx);
    const instance = mapInstance(res.row);
    if (res.finished) await emitInstanceEvent('instance.approved', instance, actor, tx, comment);
    if (res.rejected) await emitInstanceEvent('instance.rejected', instance, actor, tx, '工作流自动拒绝');
    workflowOperationPhase('commit');
    return { ...res, instance };
  });

  workflowOperationPhase('response');
  let message: string;
  if (updated.rejected) {
    message = '审批通过，后续自动拒绝节点已终止流程';
  } else if (updated.finished) {
    message = '审批通过，流程已完成';
  } else if (updated.advanced) {
    message = '审批通过，流程已推进';
  } else {
    message = '审批通过，等待其他审批人处理';
  }
  return {
    instance: updated.instance,
    message,
    ...(options?.audit
      ? { auditAfter: mapWorkflowApprovalAudit(updated.row, updated.approvedTask, actor.userId) }
      : {}),
  };
}

export async function rejectTask(
  taskId: number,
  comment: string,
  attachments?: WorkflowTaskAttachment[],
): Promise<ApproveResult> {
  const { task, inst, actor } = await getOwnPendingTask(taskId);
  if (!comment.trim()) throw new HTTPException(400, { message: '请填写拒绝原因' });
  assertActionButtonEnabled(inst, task.nodeKey, 'reject');
  assertActionUploadRequirement(inst, task.nodeKey, 'reject', attachments);
  if (task.delegatedFromId && task.delegatedFromId !== actor.userId) {
    if (task.delegationMode === 'suggest') {
      return processDelegatedReceipt(task, inst, 'rejected', comment, actor, attachments);
    }
    const principalName = await findUserDisplayName(task.delegatedFromId);
    return rejectTaskCore(task, inst, `[代 ${principalName} 审批] ${comment}`, actor, attachments);
  }
  return rejectTaskCore(task, inst, comment, actor, attachments);
}

/** 外部审批回调：根据 callbackId 找到 waiting 任务并驳回 */
export async function rejectTaskByCallback(callbackId: string, comment: string, approverName: string) {
  const { task, inst } = await requireCallbackTaskContext(callbackId);
  if (task.status === 'rejected') {
    return { instance: mapInstance(inst), message: '回调已处理' };
  }
  if (task.status !== 'waiting') throw new HTTPException(409, { message: '回调任务已处理' });
  if (inst.status !== 'running')
    throw new HTTPException(400, {
      message: inst.status === 'suspended' ? '流程已挂起，暂不可处理' : '流程实例不在进行中',
    });
  try {
    return await rejectTaskCore(task, inst, comment, { userId: 0, name: `external:${approverName}` });
  } catch (err) {
    if (err instanceof HTTPException && err.status === 409) {
      const [freshTask] = await db.select().from(workflowTasks).where(eq(workflowTasks.id, task.id)).limit(1);
      const [freshInst] = await db
        .select()
        .from(workflowInstances)
        .where(eq(workflowInstances.id, task.instanceId))
        .limit(1);
      if (freshTask?.status === 'rejected' && freshInst) {
        return { instance: mapInstance(freshInst), message: '回调已处理' };
      }
    }
    throw err;
  }
}

type RejectRouteStrategy = 'terminate' | 'returnPrev' | 'returnStart' | 'returnToNode';

/**
 * 解析驳回路由：优先「操作按钮设置」中拒绝按钮的跳转配置，其次节点驳回策略；
 * returnPrev 按审批时间倒序在已通过的 approve/handler 节点中找最近上游祖先。
 */
async function resolveRejectRoute(
  task: TaskRow,
  inst: InstanceRow,
): Promise<{
  strategy: RejectRouteStrategy;
  targetNodeKey: string | null;
  currentNodeCfg: WorkflowNodeConfig | undefined;
}> {
  const flowData = inst.definitionSnapshot?.flowData;
  const currentNodeCfg = flowData?.nodes.find((node) => node.data.key === task.nodeKey)?.data;
  const needsHistory =
    !currentNodeCfg?.actionButtons?.reject?.jumpToNodeKey && currentNodeCfg?.rejectStrategy === 'returnPrev';
  const previous = needsHistory
    ? await db
        .select()
        .from(workflowTasks)
        .where(and(eq(workflowTasks.instanceId, inst.id), eq(workflowTasks.status, 'approved')))
        .orderBy(desc(workflowTasks.actionAt), desc(workflowTasks.id))
    : [];
  const approvedKeys = previous
    .filter((row) => {
      const config = flowData?.nodes.find((node) => node.data.key === row.nodeKey)?.data;
      return config?.type === 'approve' || config?.type === 'handler';
    })
    .map((row) => row.nodeKey);
  return runtimeRejectRoute(flowData, task.nodeKey, approvedKeys);
}

export async function rejectTaskCore(
  task: typeof workflowTasks.$inferSelect,
  inst: typeof workflowInstances.$inferSelect,
  comment: string,
  actor: WorkflowEventActor,
  attachments?: WorkflowTaskAttachment[],
): Promise<ApproveResult> {
  const activationId = requireRow(task.activationId, '任务缺少显式节点轮次', 409);
  const taskId = task.id;
  const flowData = inst.definitionSnapshot?.flowData;
  const { strategy, targetNodeKey, currentNodeCfg } = await resolveRejectRoute(task, inst);

  const updated = await workflowTransaction(async (tx) => {
    const res = await (async () => {
      // 实例行级锁：序列化同一实例上的并发审批/驳回，避免与并发审批互相覆盖推进
      await lockInstanceExpecting(tx, inst.id, 'running', '流程实例状态已变化，请刷新后重试');
      // 当前任务 → rejected（乐观并发保护：状态变更则中止，防止并发重复驳回）
      let [rejectedTask] = await tx
        .update(workflowTasks)
        .set({
          status: 'rejected',
          decision: { action: 'reject', targetNodeKey: null, targetNodeName: null },
          comment,
          attachments: await bindWorkflowAttachments(
            tx,
            inst,
            { source: 'task', taskId: task.id },
            attachments,
            actor.userId ?? undefined,
          ),
          actionAt: new Date(),
        })
        .where(and(eq(workflowTasks.id, taskId), eq(workflowTasks.status, task.status)))
        .returning();
      requireRow(rejectedTask, '任务已被处理，请刷新后重试', 409);

      // 比例会签：本任务驳回后若阈值仍可达成，仅记录该任务驳回、节点保持活动。
      if (task.taskKind !== 'system') await recordSlotOutcome(tx, rejectedTask, 'rejected');
      const completion =
        task.taskKind === 'system'
          ? await settleSystemActivationOutcome(tx, task, 'rejected', comment)
          : await reconcileApprovalActivation(tx, inst, activationId, actor, flowData ?? undefined);
      if (!completion.failed) {
        return {
          row: inst,
          terminated: false as const,
          finished: false as const,
          partial: true as const,
          rejectedTask,
          skippedTasks: [] as (typeof workflowTasks.$inferSelect)[],
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
        };
      }

      await cancelApprovalActivations(tx, inst.id, activationId);
      await tx
        .update(workflowNodeActivations)
        .set({ status: 'rejected', settledAt: new Date() })
        .where(eq(workflowNodeActivations.id, activationId));
      // 同节点其他 pending / waiting 任务跳过
      const skipped = await tx
        .update(workflowTasks)
        .set({ status: 'skipped', actionAt: new Date(), comment: '[同节点联动] 本节点已有审批人拒绝，其余待办作废' })
        .where(
          and(
            eq(workflowTasks.instanceId, inst.id),
            eq(workflowTasks.nodeKey, task.nodeKey),
            or(eq(workflowTasks.status, 'pending'), eq(workflowTasks.status, 'waiting')),
          ),
        )
        .returning();

      // 终止：实例置为 rejected
      if (strategy === 'terminate' || !targetNodeKey || !flowData) {
        const settled = await settleInstanceInTx(tx, inst.id, {
          outcome: 'rejected',
        });
        return {
          row: settled.row,
          terminated: true,
          rejectedTask,
          skippedTasks: [...skipped, ...settled.skippedTasks],
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
        };
      }

      // 回退：在目标节点重新生成任务；returnStart 例外——实例交还发起人（returned），由发起人修改后重新提交
      if (strategy === 'returnStart') {
        const decision: WorkflowTaskDecision = { action: 'returnInitiator', targetNodeKey: null, targetNodeName: null };
        [rejectedTask] = await tx
          .update(workflowTasks)
          .set({ decision })
          .where(eq(workflowTasks.id, taskId))
          .returning();
        // 退回发起人：清场**全实例**活动任务、token 与在途推进作业，实例进入 returned 状态等待发起人修改重提，
        // 不再从头重新物化任务（那会立即生成新一轮审批任务，发起人没有任何修改入口）。
        // 上方的同节点跳过覆盖不到并行分支等其它节点的待办——若不在此补齐，重提后新旧两轮任务并存，
        // 旧任务的 token 已被清理，再处理会抛「缺少执行 Token」且实例永久卡死
        const crossNodeSkipped = await tx
          .update(workflowTasks)
          .set({ status: 'skipped', actionAt: new Date(), comment: '[退回发起人] 流程退回修改，本待办作废' })
          .where(and(eq(workflowTasks.instanceId, inst.id), inArray(workflowTasks.status, ['pending', 'waiting'])))
          .returning();
        await killInstanceTokens(tx, inst.id);
        await cancelJobs({ instanceId: inst.id, jobTypes: WORKFLOW_ADVANCING_JOB_TYPES }, tx);
        const [row] = await tx
          .update(workflowInstances)
          .set({ status: 'returned', currentNodeKey: null })
          .where(eq(workflowInstances.id, inst.id))
          .returning();
        return {
          row,
          terminated: false,
          finished: false,
          returned: true,
          rejectedTask,
          skippedTasks: [...skipped, ...crossNodeSkipped],
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
        };
      }

      const formData = (inst.formData ?? {}) as Record<string, unknown>;
      const starter = await buildStarterContext(inst.initiatorId, inst.tenantId, tx);
      let returnTrigger: MaterializeTrigger | null = null;
      const targetCfg = flowData.nodes.find((n) => n.data.key === targetNodeKey)?.data;
      if (targetCfg && (targetCfg.type === 'approve' || targetCfg.type === 'handler')) {
        returnTrigger = { kind: 'enterNode', nodeKey: targetCfg.key };
      }

      if (!returnTrigger || !targetCfg) {
        const settled = await settleInstanceInTx(tx, inst.id, {
          outcome: 'rejected',
        });
        return {
          row: settled.row,
          terminated: true,
          rejectedTask,
          skippedTasks: [...skipped, ...settled.skippedTasks],
          newTasks: [] as (typeof workflowTasks.$inferSelect)[],
        };
      }

      const decision: WorkflowTaskDecision = {
        action: 'returnNode',
        targetNodeKey: targetCfg.key,
        targetNodeName: targetCfg.label,
      };
      [rejectedTask] = await tx.update(workflowTasks).set({ decision }).where(eq(workflowTasks.id, taskId)).returning();

      // 回退重建路径前关闭旧并行待办、轮次和作业，避免已失去 token 的旧任务继续可办理。
      const crossNodeSkipped = await tx
        .update(workflowTasks)
        .set({ status: 'skipped', actionAt: new Date(), comment: '[退回节点] 路径已重建，本待办作废' })
        .where(and(eq(workflowTasks.instanceId, inst.id), inArray(workflowTasks.status, ['pending', 'waiting'])))
        .returning();
      skipped.push(...crossNodeSkipped);
      await cancelJobs({ instanceId: inst.id, jobTypes: WORKFLOW_ADVANCING_JOB_TYPES }, tx);
      await killInstanceTokens(tx, inst.id);
      const materialized = await advanceAndMaterialize(returnTrigger, {
        instanceId: inst.id,
        initiatorId: inst.initiatorId,
        executor: tx,
        flowData,
        formData,
        settings: flowData.settings,
        starter,
        tenantId: inst.tenantId,
      });

      // 退回模式 backToOrigin：给目标节点新任务打上来源节点标记，通过后直接跳回本节点
      if (
        (strategy === 'returnPrev' || strategy === 'returnToNode') &&
        currentNodeCfg?.returnMode === 'backToOrigin' &&
        targetNodeKey
      ) {
        const ids = materialized.createdTasks.filter((t) => t.nodeKey === targetNodeKey).map((t) => t.id);
        if (ids.length > 0) {
          await tx
            .update(workflowTasks)
            .set({ returnOriginNodeKey: task.nodeKey })
            .where(inArray(workflowTasks.id, ids));
        }
      }

      if (materialized.rejected) {
        // 下游自动拒绝终止流程
        const settled = await settleInstanceInTx(tx, inst.id, {
          outcome: 'rejected',
        });
        return {
          row: settled.row,
          terminated: true,
          rejectedTask,
          skippedTasks: [...skipped, ...settled.skippedTasks],
          newTasks: materialized.createdTasks,
        };
      }

      if (materialized.finished) {
        const settled = await settleInstanceInTx(tx, inst.id, {
          outcome: 'approved',
        });
        return {
          row: settled.row,
          terminated: false,
          finished: true,
          rejectedTask,
          skippedTasks: skipped,
          newTasks: materialized.createdTasks,
        };
      }

      const [row] = await tx
        .update(workflowInstances)
        .set({ currentNodeKey: materialized.currentNodeKeys[0] ?? null })
        .where(eq(workflowInstances.id, inst.id))
        .returning();
      return {
        row,
        terminated: false,
        finished: false,
        rejectedTask,
        skippedTasks: skipped,
        newTasks: materialized.createdTasks,
      };
    })();

    // 事务性 outbox：驳回事件与状态变更在同一事务内入队原子提交（提交后崩溃不丢事件）
    const meta = { definitionId: res.row.definitionId, tenantId: res.row.tenantId, actor };
    await emitTaskEvent('task.rejected', mapTask(res.rejectedTask), { ...meta, comment }, tx);
    // 比例会签部分驳回：节点仍活动，仅记录该任务驳回，不发节点离开 / 实例状态事件
    if (!(res as { partial?: boolean }).partial) {
      for (const t of res.skippedTasks) {
        await emitTaskEvent('task.skipped', mapTask(t), meta, tx);
      }
      await emitNodeEvent(
        'node.left',
        { instanceId: res.row.id, ...meta, nodeKey: task.nodeKey, nodeName: task.nodeName, nodeType: task.nodeType },
        tx,
      );
      await emitTasksEnteredEvents(res.row.id, res.newTasks, meta, tx);
      if (res.terminated) {
        await emitInstanceEvent('instance.rejected', mapInstance(res.row), actor, tx, comment);
      } else if ((res as { returned?: boolean }).returned) {
        await emitInstanceEvent('instance.returned', mapInstance(res.row), actor, tx);
      } else {
        if (res.finished) await emitInstanceEvent('instance.approved', mapInstance(res.row), actor, tx, comment);
      }
    }
    return res;
  });

  if ((updated as { partial?: boolean }).partial) {
    return { instance: mapInstance(updated.row), message: '已驳回' };
  }
  if ((updated as { returned?: boolean }).returned) {
    return { instance: mapInstance(updated.row), message: '已驳回，申请已退回发起人修改' };
  }

  return { instance: mapInstance(updated.row), message: '已驳回' };
}

/** 通用：获取当前用户名下的 pending 任务 + 实例（含校验） */
export async function getOwnPendingTask(taskId: number) {
  const user = currentUser();
  const [context] = await db
    .select({ task: workflowTasks, inst: workflowInstances })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowInstances.id, workflowTasks.instanceId))
    .where(
      buildWhere(
        eq(workflowTasks.id, taskId),
        eq(workflowTasks.assigneeId, user.userId),
        tenantCondition(workflowInstances, user),
      ),
    )
    .limit(1);
  const { task, inst } = requireRow(context, '任务不存在或无权操作');
  if (
    (task.taskKind !== 'approval' && task.taskKind !== 'suggestion') ||
    task.slotId == null ||
    task.activationId == null
  )
    throw new HTTPException(400, { message: '该任务没有正式审批席位，不能人工办理' });
  if (task.status !== 'pending') throw new HTTPException(400, { message: '任务尚未激活或已处理' });
  if (inst.status !== 'running')
    throw new HTTPException(400, {
      message: inst.status === 'suspended' ? '流程已挂起，暂不可处理' : '流程实例不在进行中',
    });
  return {
    task: { ...task, activationId: task.activationId, slotId: task.slotId, taskKind: task.taskKind },
    inst,
    actor: { userId: user.userId, name: user.username },
  };
}

/** 委派回执：当委派人对任务做出反馈（同意/拒绝）时，原委派人接手并继续审批 */
async function processDelegatedReceipt(
  task: typeof workflowTasks.$inferSelect,
  inst: typeof workflowInstances.$inferSelect,
  action: 'approved' | 'rejected',
  comment: string | undefined,
  actor: WorkflowEventActor,
  attachments?: WorkflowTaskAttachment[],
  formUpdates?: Record<string, unknown>,
  signature?: SignatureSnapshot,
  audit = false,
): Promise<ApproveResult> {
  const activationId = requireRow(task.activationId, '委派任务缺少显式节点轮次', 409);
  const delegatorId = task.delegatedFromId;
  if (!delegatorId) throw new HTTPException(500, { message: '委派回执缺失原始审批人' });
  const verb = action === 'approved' ? '同意' : '拒绝';
  const tail = comment ? `：${comment}` : '';
  const receiptComment = `[委派回执] ${actor.name ?? '系统'} 建议${verb}${tail}`;

  const closed = await workflowTransaction(async (tx) => {
    await lockInstanceExpecting(tx, inst.id, 'running', '流程状态已变化，无法反馈委派意见');
    const [closedTask] = await tx
      .update(workflowTasks)
      .set({
        status: action,
        decision: {
          action: action === 'approved' ? (task.nodeType === 'handler' ? 'complete' : 'approve') : 'reject',
          targetNodeKey: null,
          targetNodeName: null,
        },
        comment: receiptComment,
        ...signatureTaskValues(signature),
        attachments: await bindWorkflowAttachments(
          tx,
          inst,
          { source: 'task', taskId: task.id },
          attachments,
          actor.userId ?? undefined,
        ),
        actionAt: new Date(),
      })
      .where(
        and(
          eq(workflowTasks.id, task.id),
          eq(workflowTasks.status, task.status),
          nullableEq(workflowTasks.assigneeId, task.assigneeId),
        ),
      )
      .returning();
    requireRow(closedTask, '任务已被处理，请刷新后重试', 409);
    // 委派人同样是节点合法处理人：其「可编辑」字段修改按同一白名单合并进实例表单
    const receiptFlow = inst.definitionSnapshot?.flowData;
    const sanitizedUpdates = sanitizeFormUpdatesByNodePerms(
      resolveNodeFieldPermissions(receiptFlow, task.nodeKey),
      formUpdates,
    );
    if (Object.keys(sanitizedUpdates).length > 0) {
      const [locked] = await tx
        .select({ formData: workflowInstances.formData })
        .from(workflowInstances)
        .where(eq(workflowInstances.id, inst.id))
        .for('update')
        .limit(1);
      const base = (locked?.formData ?? inst.formData ?? {}) as Record<string, unknown>;
      assertWorkflowFormUpdatesCurrent((inst.formData ?? {}) as Record<string, unknown>, base, sanitizedUpdates);
      const merged = normalizeInstanceFormData(inst.formSnapshot, { ...base, ...sanitizedUpdates });
      await tx
        .update(workflowInstances)
        .set({
          formData: await bindWorkflowFormAttachments(tx, inst, inst.formSnapshot, merged, actor.userId ?? undefined),
        })
        .where(eq(workflowInstances.id, inst.id));
    }
    // 委派人已在本节点同轮持有其它活动任务（如同时被加签/会签同节点）时不再重建回执任务，
    // 其既有任务即可承接后续确认——重复建行会撞 wf_tasks_active_uniq 唯一索引
    const [delegatorActive] = await tx
      .select({ id: workflowTasks.id })
      .from(workflowTasks)
      .where(
        and(
          eq(workflowTasks.instanceId, task.instanceId),
          eq(workflowTasks.nodeKey, task.nodeKey),
          eq(workflowTasks.activationId, activationId),
          eq(workflowTasks.assigneeId, delegatorId),
          inArray(workflowTasks.status, ['pending', 'waiting']),
        ),
      )
      .limit(1);
    if (delegatorActive)
      throw new HTTPException(409, { message: '原审批人已有本轮活动任务，请先处理或调整，不能合并不同审批席位' });
    const [newTask] = await tx
      .insert(workflowTasks)
      .values({
        instanceId: task.instanceId,
        nodeKey: task.nodeKey,
        nodeName: task.nodeName,
        nodeType: task.nodeType,
        assigneeId: delegatorId,
        status: 'pending',
        slotId: task.slotId,
        taskKind: 'approval',
        waitReason: null,
        activatedAt: new Date(),
        activationId: task.activationId,
        // 回执任务继承加签类型：before 加签任务被委派后，其回执确认仍参与「前加签全部完成」判定
        originalAssigneeId: delegatorId,
        delegatedFromId: null,
        comment: receiptComment,
      })
      .returning();
    if (task.slotId == null) throw new HTTPException(409, { message: '委派任务缺少正式审批席位' });
    await tx
      .update(workflowApprovalSlots)
      .set({ currentTaskId: newTask.id, currentAssigneeId: delegatorId })
      .where(eq(workflowApprovalSlots.id, task.slotId));
    await armTaskAsyncJobs(
      newTask,
      {
        id: inst.id,
        flowData: inst.definitionSnapshot?.flowData ?? null,
        formData: inst.formData as Record<string, unknown> | null,
        tenantId: inst.tenantId,
      },
      tx,
    );
    const meta = { definitionId: inst.definitionId, tenantId: inst.tenantId, actor };
    await emitTaskEvent(
      action === 'approved' ? 'task.approved' : 'task.rejected',
      mapTask(closedTask),
      { ...meta, comment },
      tx,
    );
    await emitTasksEnteredEvents(inst.id, [newTask], meta, tx);
    return { closedTask, newTask };
  });

  return {
    instance: mapInstance(inst),
    message: '已提交委派回执，等待原审批人确认',
    ...(audit ? { auditAfter: mapWorkflowApprovalAudit(inst, closed.closedTask, actor.userId) } : {}),
  };
}
