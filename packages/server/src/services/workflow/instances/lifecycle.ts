import { requireMonitorWorkflowInstance } from '../workflow-access';
import { bindWorkflowFormAttachments, releaseWorkflowAttachments } from '../workflow-attachments.service';
import { lockUnchangedWorkflowDraft } from './signature-concurrency';
import { clearWorkflowFormSignatures, resolveWorkflowFormSignatures } from './signatures';
// ─── 实例生命周期：创建/撤回/取消/删除/草稿/重新提交（拆分自 workflow-instances.service.ts）───
import { uniquePositiveInts } from '@zenith/shared/core';
import { getWorkflowBusinessAdapter, getWorkflowDefinitionBusinessAdapter } from '../../../lib/workflow-business';
import { eq, and, desc, inArray } from 'drizzle-orm';
import { db } from '../../../db';
import { releaseManagedFiles } from '../../files/file-gc.service';
import { currentWorkflowJobContext, workflowTransaction } from '../../../lib/workflow-jobs/lease';
import { readWorkflowJobStepResult, runWorkflowJobStep } from '../../../lib/workflow-jobs/steps';
import { enqueueSubprocessJoin } from './async-jobs';
import { workflowInstances, workflowTasks, workflowDefinitions, workflowForms, workflowJobs, users } from '../../../db/schema';
import type { BodyOf, QueryOutputOf } from '@zenith/shared/core';
import { workflowInstanceContract } from '@zenith/shared/workflow';
import { tenantCondition, getCreateTenantId, exactTenantCondition } from '../../../lib/tenant';
import { buildWhere } from '../../../lib/where-helpers';
import { validateFlowData } from '../../../lib/workflow-engine';
import { cancelJobs, WORKFLOW_ADVANCING_JOB_TYPES } from '../../../lib/workflow-jobs/engine';
import type { WorkflowFlowData, WorkflowInstanceFormSnapshot, WorkflowEventActor } from '@zenith/shared/workflow';
import { collectWorkflowFormValidationErrors, WORKFLOW_ACTIVE_INSTANCE_STATUSES } from '@zenith/shared/workflow';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../../lib/context';
import { buildStarterContext } from '../workflow-assignee-resolver.service';
import { resolveFormSnapshot } from '../workflow-forms.service';
import type { DbTransaction } from '../../../db/types';
import { allocateWorkflowInstanceNumber, requirePinnedWorkflowNumbering } from '../workflow-numbering.service';
import { isPgUniqueViolation } from '../../../lib/db-errors';
import logger from '../../../lib/logger';
import { applyInitiatorSelectedApprovers, hasExecutableEntry, sanitizeFormByStartPerms } from './initiator-select';
import type { SelectedApproverMap } from './initiator-select';
import { assertLaunchMatchesFormType, buildInstanceFormSnapshot, mapInstance, mapTask } from './mapping';
import { advanceAndMaterialize, killInstanceTokens } from './materialize';
import { normalizeInstanceFormData } from './form-derived';
import { applyWorkflowBusinessOutcome, emitInstanceEvent, emitTaskEvent, emitTasksEnteredEvents, toDefinitionSnapshot, lockInstanceExpecting, requireVisibleInstance } from './shared';
import { requireRow } from '../../../lib/db-assert';
import { assertWorkflowInitiatorScope } from '../workflow-launch-access';

/**
 * 发起表单校验（服务端强制）：设计器表单按快照 schema 做全量规则校验——
 * 必填（含条件必填）、长度、正则、数值范围、日期限制、跨字段比较、校验公式、
 * 明细行级（行必填/列唯一/行内校验公式）。绕过前端直接调 API 同样无法提交非法数据。
 * 显隐联动与规则求值和前端渲染同源（shared workflow-form-runtime / workflow-formula），
 * start 节点 hidden/read 字段不参与。
 */
function assertRequiredFormFields(
  formSnapshot: WorkflowInstanceFormSnapshot | null,
  formData: Record<string, unknown>,
  flowData: WorkflowFlowData,
): void {
  if (formSnapshot?.formType !== 'designer' || !formSnapshot.fields?.length) return;
  const startPerms = flowData.nodes?.find((n) => n.data.type === 'start')?.data.fieldPermissions;
  const errors = collectWorkflowFormValidationErrors(formSnapshot.fields, formData, startPerms);
  if (errors.length === 0) return;
  // 必填错误保持原有「请填写必填字段：…」聚合文案；其余规则直接透出首条详细信息
  const missing = errors.filter((e) => e.kind === 'required');
  if (missing.length > 0) {
    const head = missing.slice(0, 5).map((e) => e.label).join('、');
    const suffix = missing.length > 5 ? ` 等 ${missing.length} 项` : '';
    throw new HTTPException(400, { message: `请填写必填字段：${head}${suffix}` });
  }
  const rest = errors.length > 1 ? `（等 ${errors.length} 项校验未通过）` : '';
  throw new HTTPException(400, { message: `${errors[0].message}${rest}` });
}

interface WorkflowLaunchInput {
  definitionId: number;
  title: string;
  formData?: Record<string, unknown> | null;
  asDraft?: boolean;
  priority?: import('@zenith/shared/workflow').WorkflowInstancePriority;
  ccUserIds?: number[];
  selectedInitiatorApprovers?: SelectedApproverMap;
  bizType?: string | null;
  bizId?: string | null;
}
type WorkflowLaunchCaller = { userId: number; username: string; tenantId: number | null; roles?: string[] };
type InsertWorkflow = (tx: DbTransaction) => Promise<{ instanceId: number }>;
type BusinessLaunchCommit = (insert: InsertWorkflow) => ReturnType<InsertWorkflow>;

export function createInstance(
  data: WorkflowLaunchInput,
  callerOverride?: WorkflowLaunchCaller,
  copyAttachmentSourceIds: readonly number[] = [],
  creationStepKey?: string,
) {
  return launchInstance(data, callerOverride, copyAttachmentSourceIds, creationStepKey);
}

/** Prepare the workflow before the business service opens its write transaction. */
export function createBusinessInstance(
  data: Pick<WorkflowLaunchInput, 'definitionId' | 'title' | 'formData'> & { bizType: string; bizId: string },
  commit: BusinessLaunchCommit,
) {
  return launchInstance(data, undefined, [], undefined, commit);
}

async function launchInstance(
  data: WorkflowLaunchInput,
  callerOverride: WorkflowLaunchCaller | undefined,
  copyAttachmentSourceIds: readonly number[],
  creationStepKey?: string,
  businessCommit?: BusinessLaunchCommit,
) {
  const user = callerOverride
    ? { userId: callerOverride.userId, username: callerOverride.username, roles: callerOverride.roles ?? [], tenantId: callerOverride.tenantId }
    : currentUser();
  if (creationStepKey) {
    const receipt = await readWorkflowJobStepResult<{ instanceId: number }>(creationStepKey);
    if (receipt) {
      const [existing] = await db.select().from(workflowInstances).where(buildWhere(eq(workflowInstances.id, receipt.instanceId), tenantCondition(workflowInstances, user))).limit(1);
      return mapInstance(requireRow(existing, '已发起的流程实例不存在'));
    }
  }
  const skipScopeCheck = !!callerOverride;
  // 租户隔离：定义查询强制限定当前身份可见租户（多租户关闭时无过滤，行为不变）。
  // callerOverride（定时发起/自动化/子流程）同样生效——其 tenantId 来自所属租户配置行。
  const [def] = await db.select().from(workflowDefinitions).where(buildWhere(
    eq(workflowDefinitions.id, data.definitionId),
    eq(workflowDefinitions.status, 'published'),
    tenantCondition(workflowDefinitions, user),
  )).limit(1);
  requireRow(def, '流程定义不存在或未发布');
  const normalizedBizType = data.bizType?.trim() || null;
  const normalizedBizId = data.bizId?.trim() || null;
  const tenantId = getCreateTenantId(user);
  const launchData = { ...data, bizType: normalizedBizType, bizId: normalizedBizId };
  assertLaunchMatchesFormType(def, launchData);
  if (!skipScopeCheck) await assertWorkflowInitiatorScope(def, user);
  let baseFlowData = def.flowData as WorkflowFlowData;
  if (!baseFlowData?.nodes?.length) throw new HTTPException(400, { message: '流程定义无效' });
  const validation = validateFlowData(baseFlowData);
  if (!validation.valid) throw new HTTPException(400, { message: validation.errors[0] });
  let formData: Record<string, unknown> = sanitizeFormByStartPerms(baseFlowData, data.formData ?? {});
  const definitionAdapter = getWorkflowDefinitionBusinessAdapter(toDefinitionSnapshot(def));
  const externalAdapter = getWorkflowBusinessAdapter(normalizedBizType);
  if (Boolean(externalAdapter?.businessLaunchOnly) !== Boolean(businessCommit)
    || (businessCommit && (definitionAdapter || !normalizedBizId))) {
    throw new HTTPException(400, { message: '该工作流必须由所属业务发起' });
  }
  const businessAdapter = businessCommit ? externalAdapter : definitionAdapter;
  if (businessAdapter?.prepare && !data.asDraft) {
    const prepared = await businessAdapter.prepare({ mode: 'submit', definition: toDefinitionSnapshot(def), formData, flowData: baseFlowData, actor: user });
    formData = prepared.formData;
    baseFlowData = prepared.flowData;
  }
  const resolvedFormSnapshot = await resolveFormSnapshot(def.formId, def.tenantId);
  const formSnapshot = buildInstanceFormSnapshot(def, resolvedFormSnapshot);

  const existingBizInstance = businessCommit ? null : await findInstanceByBusinessKey(normalizedBizType, normalizedBizId, tenantId);
  if (existingBizInstance) return mapInstance(existingBizInstance);
  formData = await resolveWorkflowFormSignatures(formSnapshot, formData, {}, callerOverride ? { userId: user.userId, tenantId: user.tenantId ?? null } : undefined);
  // 服务端权威派生值：公式/天数/明细聚合在入库前重算（客户端提交值不可信，条件分级依赖它）
  formData = normalizeInstanceFormData(formSnapshot, formData);
  const starter = data.asDraft ? undefined : await buildStarterContext(user.userId, tenantId);
  const flowData = data.asDraft ? baseFlowData : await applyInitiatorSelectedApprovers(
    baseFlowData, data.selectedInitiatorApprovers, { formData, formFields: formSnapshot?.fields, starter },
  );
  const definitionSnapshot = toDefinitionSnapshot(def, data.asDraft ? undefined : flowData);

  // 草稿：仅保存表单，不进入流转、不生成业务编号、不触发事件
  if (data.asDraft) {
    const [draftForm] = def.formId ? await db.select({ revision: workflowForms.revision }).from(workflowForms).where(eq(workflowForms.id, def.formId)).limit(1) : [];
    const draft = await db.transaction(async (tx) => {
      await requirePinnedWorkflowNumbering(tx, { id: def.id, tenantId: getCreateTenantId(user), flowData: baseFlowData });
      const [created] = await tx.insert(workflowInstances).values({
        definitionId: def.id,
        definitionSnapshot,
        title: data.title,
        formData,
        formSnapshot,
        draftIntent: { ccUserIds: data.ccUserIds ?? [], selectedInitiatorApprovers: data.selectedInitiatorApprovers },
        draftFormRevision: draftForm?.revision ?? null,
        status: 'draft',
        priority: data.priority ?? 'normal',
        currentNodeKey: null,
        initiatorId: user.userId,
        tenantId: getCreateTenantId(user),
        bizType: normalizedBizType,
        bizId: normalizedBizId,
      }).returning();
      const bound = await bindWorkflowFormAttachments(tx, created, formSnapshot, formData, user.userId, copyAttachmentSourceIds);
      const [draft] = await tx.update(workflowInstances).set({ formData: bound }).where(eq(workflowInstances.id, created.id)).returning();
      return draft;
    });
    return mapInstance(draft);
  }

  if (!hasExecutableEntry(flowData, formData, starter)) {
    throw new HTTPException(400, { message: '流程定义中无可执行节点' });
  }
  // 定时发起/自动化（callerOverride）沿用既有宽松语义：预置 formData 可能刻意留空
  if (!skipScopeCheck) assertRequiredFormFields(formSnapshot, formData, flowData);
  let instanceId: number;
  try {
    const create: InsertWorkflow = async (tx) => {
      if (businessCommit) {
        const [published] = await tx.select({ id: workflowDefinitions.id }).from(workflowDefinitions).where(and(
          eq(workflowDefinitions.id, def.id), eq(workflowDefinitions.status, 'published'), eq(workflowDefinitions.version, def.version),
          tenantCondition(workflowDefinitions, user),
        )).for('share').limit(1);
        requireRow(published, '流程定义已变更，请重新提交', 409);
      }
      const jobContext = currentWorkflowJobContext();
      if (jobContext?.job.jobType === 'schedule_launch') {
        const [initiator] = await tx.select({ status: users.status }).from(users)
          .where(buildWhere(eq(users.id, user.userId), exactTenantCondition(users.tenantId, jobContext.job.tenantId)))
          .limit(1).for('share');
        if (initiator?.status !== 'enabled') throw new HTTPException(400, { message: '发起人不存在或已停用，不能创建新的流程申请' });
      }
      const [createdInstance] = await tx.insert(workflowInstances).values({
        definitionId: def.id,
        definitionSnapshot,
        title: data.title,
        formData,
        formSnapshot,
        status: 'running',
        priority: data.priority ?? 'normal',
        currentNodeKey: null,
        initiatorId: user.userId,
        tenantId: getCreateTenantId(user),
        bizType: normalizedBizType,
        bizId: normalizedBizId,
      }).returning();
      const serialNo = await allocateWorkflowInstanceNumber(tx, { instanceId: createdInstance.id, definitionId: def.id, tenantId: createdInstance.tenantId, initiatorId: user.userId, flowData, formData, formSnapshot });
      formData = await bindWorkflowFormAttachments(tx, createdInstance, formSnapshot, formData, user.userId, copyAttachmentSourceIds);
      await tx.update(workflowInstances).set({ formData, serialNo }).where(eq(workflowInstances.id, createdInstance.id));
      const businessRef = await businessAdapter?.attachInTransaction?.(tx, { ...createdInstance, formData });
      if (businessRef) await tx.update(workflowInstances).set(businessRef).where(eq(workflowInstances.id, createdInstance.id));
      const materialized = await advanceAndMaterialize({ kind: 'seed' }, {
        instanceId: createdInstance.id,
        initiatorId: user.userId,
        executor: tx,
        flowData,
        formData,
        settings: flowData.settings,
        starter,
        tenantId: createdInstance.tenantId,
      });
      const [updatedInstance] = await tx.update(workflowInstances).set({
        status: materialized.rejected ? 'rejected' : (materialized.finished ? 'approved' : 'running'),
        currentNodeKey: materialized.rejected || materialized.finished ? null : materialized.currentNodeKeys[0] ?? null,
      }).where(eq(workflowInstances.id, createdInstance.id)).returning();
      // 事务性 outbox：发起事件在同一事务内入队，与实例/任务插入原子提交（崩溃不丢）
      await enqueueSubprocessJoin(updatedInstance, tx);
      await emitInstanceStartEvents(mapInstance(updatedInstance), updatedInstance, materialized.createdTasks, { userId: user.userId, name: user.username }, tx);
      if (creationStepKey && jobContext?.job.jobType === 'schedule_launch') {
        await tx.update(workflowJobs).set({ instanceId: updatedInstance.id }).where(eq(workflowJobs.id, jobContext.job.id));
      }
      return { instanceId: updatedInstance.id };
    };
    const created = businessCommit
      ? await businessCommit(create)
      : creationStepKey ? await runWorkflowJobStep(creationStepKey, create) : await workflowTransaction(create);
    instanceId = created.instanceId;
  } catch (err) {
    if (!businessCommit && normalizedBizType && normalizedBizId && isPgUniqueViolation(err)) {
      const existing = await findInstanceByBusinessKey(normalizedBizType, normalizedBizId, tenantId);
      if (existing) return mapInstance(existing);
    }
    throw err;
  }
  const [instance] = await db.select().from(workflowInstances).where(buildWhere(eq(workflowInstances.id, instanceId), tenantCondition(workflowInstances, user))).limit(1);
  requireRow(instance, '流程实例不存在');
  const instanceDto = mapInstance(instance);
  // 事件与异步作业均已在事务内入队（outbox + 在库作业）
  // 发起时自选抄送：插入 ccNode 任务（best-effort，失败不影响发起结果；接收人通过「抄送我的」查看）
  const ccIds = uniquePositiveInts(data.ccUserIds);
  if (ccIds.length > 0) {
    try {
      const [validUsers, existing] = await Promise.all([
        db.select({ id: users.id }).from(users).where(inArray(users.id, ccIds)),
        db.select({ assigneeId: workflowTasks.assigneeId }).from(workflowTasks)
          .where(and(eq(workflowTasks.instanceId, instance.id), eq(workflowTasks.nodeType, 'ccNode'))),
      ]);
      const validSet = new Set(validUsers.map((u) => u.id));
      const existingSet = new Set(existing.map((r) => r.assigneeId).filter((v): v is number => typeof v === 'number'));
      const toAdd = ccIds.filter((uid) => validSet.has(uid) && !existingSet.has(uid));
      if (toAdd.length > 0) {
        await db.insert(workflowTasks).values(toAdd.map((uid) => ({
          instanceId: instance.id,
          nodeKey: '__initiator_cc__',
          nodeName: '发起抄送',
          nodeType: 'ccNode' as const, taskKind: 'cc' as const,
          assigneeId: uid,
          status: 'skipped' as const,
          comment: `[发起抄送] 由 ${user.username ?? '系统'} 指定`,
          actionAt: null,
          activationId: null,
        })));
      }
    } catch (err) {
      logger.error('[workflow] 发起时自选抄送写入失败', { instanceId: instance.id, err });
    }
  }
  return instanceDto;
}

/** 实例进入流转后，在业务事务中统一持久化发起及推进事件。 */
export async function emitInstanceStartEvents(
  instanceDto: ReturnType<typeof mapInstance>,
  instance: typeof workflowInstances.$inferSelect,
  createdTasks: typeof workflowTasks.$inferSelect[],
  actor: { userId: number; name: string },
  executor: DbTransaction,
): Promise<void> {
  await emitInstanceEvent('instance.created', instanceDto, actor, executor);
  await emitMaterializedAdvanceEvents(instanceDto, instance, createdTasks, actor, executor);
}

/**
 * 入队"推进产生的新任务 + 可能的终态"事件（不含 instance.created）。
 * 供强制跳转等非发起类推进复用：跳转不是新实例，重复发 instance.created
 * 会误触发订阅 created 的流程自动化与业务桥接。
 */
export async function emitMaterializedAdvanceEvents(
  instanceDto: ReturnType<typeof mapInstance>,
  instance: typeof workflowInstances.$inferSelect,
  createdTasks: typeof workflowTasks.$inferSelect[],
  actor: { userId: number; name: string },
  executor: DbTransaction,
): Promise<void> {
  await emitTasksEnteredEvents(instance.id, createdTasks, { definitionId: instance.definitionId, tenantId: instance.tenantId, actor }, executor);
  if (instance.status === 'approved') await emitInstanceEvent('instance.approved', instanceDto, actor, executor);
  if (instance.status === 'rejected') await emitInstanceEvent('instance.rejected', instanceDto, actor, executor);
}

/**
 * 查找同业务键的**活跃**实例（draft/running/suspended/returned，即 WORKFLOW_ACTIVE_INSTANCE_STATUSES）
 * 作为幂等去重口径：已终态（通过/驳回/撤回/取消）的实例不再拦截，业务记录可修改后重新发起新流程；
 * 退回待修改重提的实例仍占用业务键。
 */
async function findInstanceByBusinessKey(
  bizType: string | null,
  bizId: string | null,
  tenantId: number | null,
): Promise<typeof workflowInstances.$inferSelect | null> {
  if (!bizType || !bizId) return null;
  const [existing] = await db.select().from(workflowInstances)
    .where(and(
      eq(workflowInstances.bizType, bizType),
      eq(workflowInstances.bizId, bizId),
      exactTenantCondition(workflowInstances.tenantId, tenantId),
      inArray(workflowInstances.status, [...WORKFLOW_ACTIVE_INSTANCE_STATUSES]),
    ))
    .orderBy(desc(workflowInstances.id))
    .limit(1);
  return existing ?? null;
}

export async function withdrawInstance(id: number) {
  const user = currentUser();
  const inst = await requireVisibleInstance(id);
  const where = buildWhere(eq(workflowInstances.id, id), tenantCondition(workflowInstances, user));
  if (inst.initiatorId !== user.userId) throw new HTTPException(403, { message: '只有发起人可以撤回' });
  if (inst.status !== 'running') throw new HTTPException(400, { message: '只能撤回进行中的申请' });
  const snapshot = inst.definitionSnapshot;
  if (snapshot?.flowData?.settings?.allowWithdraw === false) {
    throw new HTTPException(400, { message: '该流程不允许发起人撤回' });
  }
  const { row: updated } = await workflowTransaction(async (tx) => {
    // 实例行级锁 + 锁内重校验：避免与并发审批推进竞态（撤回时流程正被推进，导致状态互相覆盖或残留任务）
    await lockInstanceExpecting(tx, id, 'running', '流程实例状态已变化，请刷新后重试');
    const cancelled = await tx.update(workflowTasks).set({ status: 'skipped', actionAt: new Date(), comment: '[发起人撤回] 流程已撤回，本待办作废' })
      .where(and(eq(workflowTasks.instanceId, id), inArray(workflowTasks.status, ['pending', 'waiting'])))
      .returning();
    await killInstanceTokens(tx, id);
    await cancelJobs({ instanceId: id, jobTypes: WORKFLOW_ADVANCING_JOB_TYPES }, tx);
    const [row] = await tx.update(workflowInstances).set({ status: 'withdrawn' }).where(where).returning();
    await enqueueSubprocessJoin(row, tx);
    // 事务性 outbox：撤回事件与状态变更原子提交（提交后崩溃不丢事件）
    const actor = { userId: user.userId, name: user.username };
    for (const t of cancelled) {
      await emitTaskEvent('task.skipped', mapTask(t), { definitionId: row.definitionId, tenantId: row.tenantId, actor }, tx);
    }
    await emitInstanceEvent('instance.withdrawn', mapInstance(row), actor, tx);
    return { row, cancelledTasks: cancelled };
  });
  return mapInstance(updated);
}

/** Business invalidation uses the same token, task, job and outcome cleanup as administrator cancellation. */
export async function cancelWorkflowInstanceInTransaction(tx: DbTransaction, id: number, tenantId: number | null, actor: WorkflowEventActor | undefined, reason: string) {
  const where = and(eq(workflowInstances.id, id), exactTenantCondition(workflowInstances.tenantId, tenantId));
  const [locked] = await tx.select({ status: workflowInstances.status }).from(workflowInstances).where(where).for('update').limit(1);
  if (!locked || !['running', 'suspended'].includes(locked.status)) return null;
  const cancelled = await tx.update(workflowTasks).set({ status: 'skipped', actionAt: new Date(), comment: reason })
    .where(and(eq(workflowTasks.instanceId, id), inArray(workflowTasks.status, ['pending', 'waiting']))).returning();
  await killInstanceTokens(tx, id);
  await cancelJobs({ instanceId: id, jobTypes: WORKFLOW_ADVANCING_JOB_TYPES }, tx);
  const [row] = await tx.update(workflowInstances).set({ status: 'cancelled', currentNodeKey: null, suspendedAt: null, suspendReason: null }).where(where).returning();
  await enqueueSubprocessJoin(row, tx);
  await applyWorkflowBusinessOutcome(tx, mapInstance(row), actor?.userId ?? null, reason);
  for (const task of cancelled) await emitTaskEvent('task.skipped', mapTask(task), { definitionId: row.definitionId, tenantId: row.tenantId, actor }, tx);
  return row;
}

export async function cancelInstance(id: number) {
  const user = currentUser();
  const instance = await requireMonitorWorkflowInstance(id);
  const updated = await workflowTransaction(async tx => {
    const result = await cancelWorkflowInstanceInTransaction(tx, id, instance.tenantId, { userId: user.userId, name: user.username }, '[管理员取消] 流程已取消，本待办作废');
    if (!result) throw new HTTPException(400, { message: '只能取消进行中或已挂起的流程' });
    return result;
  });
  return mapInstance(updated);
}

export async function deleteInstance(id: number) {
  const user = currentUser();
  const inst = await requireMonitorWorkflowInstance(id);
  await getWorkflowBusinessAdapter(inst.bizType)?.assertDeletable?.(inst);
  if (inst.status === 'running') {
    throw new HTTPException(400, { message: '请先取消进行中的流程再删除' });
  }
  await db.transaction(async (tx) => {
    await releaseWorkflowAttachments(tx, inst);
    await tx.delete(workflowInstances).where(buildWhere(eq(workflowInstances.id, id), tenantCondition(workflowInstances, user)));
    // 归档件随实例生命周期：解除引用后由托管文件 GC 延迟回收
    if (inst.archiveFileId) await releaseManagedFiles(tx, [inst.archiveFileId]);
  });
}

const recordFormData = (value: unknown) => (value ?? {}) as Record<string, unknown>;

async function loadOwnDraft(id: number) {
  const user = currentUser();
  const inst = await requireVisibleInstance(id);
  if (inst.initiatorId !== user.userId) throw new HTTPException(403, { message: '只能操作自己的草稿' });
  return inst;
}

export async function getDraftEditor(id: number) {
  const inst = await loadOwnDraft(id);
  if (inst.status !== 'draft' && inst.status !== 'returned') throw new HTTPException(409, { message: '申请已提交，不能继续编辑' });
  const [def] = await db.select().from(workflowDefinitions).where(buildWhere(eq(workflowDefinitions.id, inst.definitionId), tenantCondition(workflowDefinitions, currentUser()), eq(workflowDefinitions.status, 'published'))).limit(1);
  requireRow(def, '流程已停用，暂时不能提交', 409);
  const snapshot = await resolveFormSnapshot(def.formId, def.tenantId);
  const [form] = def.formId ? await db.select({ revision: workflowForms.revision }).from(workflowForms)
    .where(and(eq(workflowForms.id, def.formId), exactTenantCondition(workflowForms.tenantId, def.tenantId))).limit(1) : [];
  const definition = { ...toDefinitionSnapshot(def), formFields: snapshot?.fields ?? [], formSettings: snapshot?.settings ?? null };
  const instance = mapInstance(inst, { includeDefinitionSnapshot: true });
  return { instance, definition, formRevision: form?.revision ?? null, versionChanged: inst.definitionSnapshot.version !== def.version || inst.draftFormRevision !== (form?.revision ?? null) };
}

export async function listOwnDrafts(query: QueryOutputOf<typeof workflowInstanceContract.ownDrafts>) {
  const user = currentUser();
  const where = buildWhere(eq(workflowInstances.initiatorId, user.userId), tenantCondition(workflowInstances, user), eq(workflowInstances.status, 'draft'));
  const [rows, total] = await Promise.all([db.select().from(workflowInstances).where(where).orderBy(desc(workflowInstances.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize), db.$count(workflowInstances, where)]);
  return { list: rows.map(row => mapInstance(row)), total, page: query.page, pageSize: query.pageSize };
}

export async function deleteOwnDraft(id: number) {
  const inst = await loadOwnDraft(id);
  if (inst.status !== 'draft') throw new HTTPException(409, { message: '只能删除尚未提交的本人草稿' });
  await getWorkflowBusinessAdapter(inst.bizType)?.assertDeletable?.(inst);
  await db.transaction(async tx => {
    await lockUnchangedWorkflowDraft(tx, inst);
    await releaseWorkflowAttachments(tx, inst);
    await tx.delete(workflowInstances).where(buildWhere(eq(workflowInstances.id, id), tenantCondition(workflowInstances, currentUser()), eq(workflowInstances.status, 'draft')));
  });
}

export async function updateInstanceDraft(id: number, input: BodyOf<typeof workflowInstanceContract.updateDraft>) {
  const inst = await loadOwnDraft(id);
  if (inst.status !== 'draft' && inst.status !== 'returned') throw new HTTPException(400, { message: '仅草稿或已退回的申请可编辑' });
  if (input.expectedRevision !== undefined && input.expectedRevision !== inst.draftRevision) throw new HTTPException(409, { message: '草稿已在其它窗口更新，请刷新后合并' });
  const editor = await getDraftEditor(id);
  if (input.expectedDefinitionVersion !== undefined && input.expectedDefinitionVersion !== editor.definition.version) throw new HTTPException(409, { message: '流程定义已更新，请重新确认' });
  if (input.expectedFormRevision !== undefined && input.expectedFormRevision !== editor.formRevision) throw new HTTPException(409, { message: '表单已更新，请重新确认' });
  const patch: Partial<typeof workflowInstances.$inferInsert> = {};
  patch.draftRevision = inst.draftRevision + 1;
  if (input.draftIntent !== undefined) patch.draftIntent = { ccUserIds: input.draftIntent.ccUserIds ?? [], selectedInitiatorApprovers: input.draftIntent.selectedInitiatorApprovers };
  if (input.expectedDefinitionVersion !== undefined) {
    patch.definitionSnapshot = editor.definition;
    patch.formSnapshot = { formType: editor.definition.formType, formId: editor.definition.formId, fields: editor.definition.formFields ?? [], settings: editor.definition.formSettings };
    patch.draftFormRevision = editor.formRevision;
  }
  if (input.title !== undefined) patch.title = input.title;
  if (input.formData !== undefined) {
    const values = { ...(input.formData ?? {}) };
    const editingSnapshot = patch.formSnapshot ?? inst.formSnapshot;
    const permissions = (patch.definitionSnapshot ?? inst.definitionSnapshot)?.flowData?.nodes.find((node) => node.data.type === 'start')?.data.fieldPermissions;
    const previous = recordFormData(inst.formData);
    for (const [key, permission] of Object.entries(permissions ?? {})) {
      if (permission === 'hidden' || permission === 'read') {
        if (Object.hasOwn(previous, key)) values[key] = previous[key];
        else delete values[key];
      }
    }
    patch.formData = await resolveWorkflowFormSignatures(editingSnapshot, normalizeInstanceFormData(editingSnapshot, values), previous);
  }
  if (input.priority !== undefined) patch.priority = input.priority;
  const row = await db.transaction(async (tx) => {
    await lockUnchangedWorkflowDraft(tx, inst);
    if (input.expectedDefinitionVersion !== undefined) {
      const [latest] = await tx.select({ version: workflowDefinitions.version, status: workflowDefinitions.status }).from(workflowDefinitions).where(eq(workflowDefinitions.id, inst.definitionId)).for('share').limit(1);
      if (latest?.version !== input.expectedDefinitionVersion || latest.status !== 'published') throw new HTTPException(409, { message: '流程版本已变化，请重新确认' });
      if (editor.definition.formId) {
        const [form] = await tx.select({ revision: workflowForms.revision }).from(workflowForms).where(eq(workflowForms.id, editor.definition.formId)).for('share').limit(1);
        if (form?.revision !== editor.formRevision) throw new HTTPException(409, { message: '表单已变化，请重新确认' });
      }
    }
    if (patch.formData !== undefined) patch.formData = await bindWorkflowFormAttachments(tx, inst, patch.formSnapshot ?? inst.formSnapshot, patch.formData as Record<string, unknown>);
    const [updated] = await tx.update(workflowInstances).set(patch).where(eq(workflowInstances.id, id)).returning();
    return requireRow(updated, '草稿状态已变化，请刷新后重试', 409);
  });
  return mapInstance(row);
}

export async function submitDraftInstance(id: number, input: BodyOf<typeof workflowInstanceContract.submitDraft> = {}) {
  const user = currentUser();
  const inst = await loadOwnDraft(id);
  if (input.expectedRevision !== undefined && input.expectedRevision !== inst.draftRevision) throw new HTTPException(409, { message: '草稿已更新，请重新确认提交' });
  // returned（退回发起人）与 draft 共用提交链路：修改后重新从头走流程，保留同一实例与审计历史
  const isResubmitAfterReturn = inst.status === 'returned';
  if (inst.status !== 'draft' && !isResubmitAfterReturn) throw new HTTPException(400, { message: '仅草稿或已退回的申请可提交' });
  const [def] = await db.select().from(workflowDefinitions)
    .where(and(eq(workflowDefinitions.id, inst.definitionId), eq(workflowDefinitions.status, 'published'))).limit(1);
  requireRow(def, '流程定义不存在或已停用，无法提交', 400);
  if (input.expectedDefinitionVersion !== undefined && input.expectedDefinitionVersion !== def.version) throw new HTTPException(409, { message: '流程版本已变化，请重新确认' });
  const [currentForm] = def.formId ? await db.select({ revision: workflowForms.revision }).from(workflowForms).where(eq(workflowForms.id, def.formId)).limit(1) : [];
  if (input.expectedFormRevision !== undefined && input.expectedFormRevision !== (currentForm?.revision ?? null)) throw new HTTPException(409, { message: '表单版本已变化，请重新确认' });
  let baseFlowData = def.flowData as WorkflowFlowData;
  if (!baseFlowData?.nodes?.length) throw new HTTPException(400, { message: '流程定义无效' });
  const validation = validateFlowData(baseFlowData);
  if (!validation.valid) throw new HTTPException(400, { message: validation.errors[0] });
  let formData = sanitizeFormByStartPerms(baseFlowData, (inst.formData ?? {}) as Record<string, unknown>);
  const businessAdapter = getWorkflowDefinitionBusinessAdapter(toDefinitionSnapshot(def));
  if (businessAdapter?.prepare) {
    const prepared = await businessAdapter.prepare({ mode: 'submit', definition: toDefinitionSnapshot(def), formData, flowData: baseFlowData, actor: user });
    formData = prepared.formData;
    baseFlowData = prepared.flowData;
  }
  assertLaunchMatchesFormType(def, { bizType: inst.bizType, bizId: inst.bizId, formData: (inst.formData ?? {}) as Record<string, unknown> });
  const resolvedFormSnapshot = await resolveFormSnapshot(def.formId, def.tenantId);
  const formSnapshot = buildInstanceFormSnapshot(def, resolvedFormSnapshot);
  formData = await resolveWorkflowFormSignatures(formSnapshot, formData, recordFormData(inst.formData));
  // 提交与重提同样在入库前重算派生值：草稿期内客户端可能未计算或未提交公式字段
  formData = normalizeInstanceFormData(formSnapshot, formData);
  const starter = await buildStarterContext(user.userId, inst.tenantId);
  const flowData = await applyInitiatorSelectedApprovers(
    baseFlowData, input.selectedInitiatorApprovers ?? inst.draftIntent?.selectedInitiatorApprovers, { formData, formFields: formSnapshot?.fields, starter },
  );
  // A returned instance retains the rule version and mapping used for its original number.
  const originalNumbering = inst.definitionSnapshot?.flowData?.settings?.numbering;
  if (inst.serialNo && originalNumbering && flowData.settings) flowData.settings.numbering = originalNumbering;
  const definitionSnapshot = toDefinitionSnapshot(def, flowData);
  if (!hasExecutableEntry(flowData, formData, starter)) {
    throw new HTTPException(400, { message: '流程定义中无可执行节点' });
  }
  assertRequiredFormFields(formSnapshot, formData, flowData);
  const instance = await workflowTransaction(async (tx) => {
    await lockUnchangedWorkflowDraft(tx, inst);
    const [lockedDefinition] = await tx.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, def.id)).for('share').limit(1);
    if (lockedDefinition?.version !== def.version || lockedDefinition.status !== 'published') throw new HTTPException(409, { message: '流程版本已变化，请重新确认' });
    if (def.formId) {
      const [lockedForm] = await tx.select({ revision: workflowForms.revision }).from(workflowForms).where(eq(workflowForms.id, def.formId)).for('share').limit(1);
      if (lockedForm?.revision !== currentForm?.revision) throw new HTTPException(409, { message: '表单已变化，请重新确认' });
    }
    formData = await bindWorkflowFormAttachments(tx, inst, formSnapshot, formData, user.userId);
    // returned 重提保留首次提交生成的业务编号，避免同一申请出现两个流水号
    const serialNo = inst.serialNo ?? await allocateWorkflowInstanceNumber(tx, { instanceId: inst.id, definitionId: def.id, tenantId: inst.tenantId, initiatorId: inst.initiatorId, flowData, formData, formSnapshot });
    await tx.update(workflowInstances).set({
      definitionSnapshot,
      formSnapshot,
      formData,
      serialNo,
      status: 'running',
      draftRevision: inst.draftRevision + 1,
      currentNodeKey: null,
    }).where(eq(workflowInstances.id, id));
    const businessRef = await businessAdapter?.attachInTransaction?.(tx, { ...inst, formData });
    if (businessRef) await tx.update(workflowInstances).set(businessRef).where(eq(workflowInstances.id, inst.id));
    // 防御性清场：退回重提复用同一实例；若上一轮仍残留活动任务 / token / 推进作业（历史缺陷或并发产物），
    // 先作废再重新物化，保证新一轮任务是唯一活动轮次，杜绝新旧任务并存与 token 缺口
    if (isResubmitAfterReturn) {
      await tx.update(workflowTasks)
        .set({ status: 'skipped', actionAt: new Date(), comment: '[重提清场] 上一轮残留待办作废' })
        .where(and(eq(workflowTasks.instanceId, id), inArray(workflowTasks.status, ['pending', 'waiting'])));
      await killInstanceTokens(tx, id);
      await cancelJobs({ instanceId: id, jobTypes: WORKFLOW_ADVANCING_JOB_TYPES }, tx);
    }
    const draftCc = uniquePositiveInts(inst.draftIntent?.ccUserIds);
    for (const uid of draftCc) {
      const [valid] = await tx.select({ id: users.id }).from(users).where(buildWhere(eq(users.id, uid), tenantCondition(users, user), eq(users.status, 'enabled'))).limit(1);
      if (!valid) throw new HTTPException(400, { message: '抄送人已停用或不属于当前租户' });
      const [existingCc] = await tx.select({ id: workflowTasks.id }).from(workflowTasks).where(buildWhere(eq(workflowTasks.instanceId, id), eq(workflowTasks.assigneeId, uid), eq(workflowTasks.nodeKey, '__initiator_cc__'))).limit(1);
      if (existingCc) continue;
      await tx.insert(workflowTasks).values({ instanceId: id, nodeKey: '__initiator_cc__', nodeName: '发起抄送', nodeType: 'ccNode', taskKind: 'cc', assigneeId: uid, status: 'skipped', activationId: null, comment: '发起人指定抄送' });
    }
    const materialized = await advanceAndMaterialize({ kind: 'seed' }, {
      instanceId: id,
      initiatorId: user.userId,
      executor: tx,
      flowData,
      formData,
      settings: flowData.settings,
      starter,
      tenantId: inst.tenantId,
    });
    const [updatedInstance] = await tx.update(workflowInstances).set({
      status: materialized.rejected ? 'rejected' : (materialized.finished ? 'approved' : 'running'),
      currentNodeKey: materialized.rejected || materialized.finished ? null : materialized.currentNodeKeys[0] ?? null,
    }).where(eq(workflowInstances.id, id)).returning();
    const actor = { userId: user.userId, name: user.username };
    if (isResubmitAfterReturn) {
      await enqueueSubprocessJoin(updatedInstance, tx);
      // 重提不是新实例：不重复发 instance.created（避免误触发订阅 created 的自动化与业务桥接）
      await emitMaterializedAdvanceEvents(mapInstance(updatedInstance), updatedInstance, materialized.createdTasks, actor, tx);
    } else {
      await emitInstanceStartEvents(mapInstance(updatedInstance), updatedInstance, materialized.createdTasks, actor, tx);
    }
    return updatedInstance;
  });
  return mapInstance(instance);
}

/** 重新提交：将已驳回/已撤回的实例克隆为一份新草稿，供发起人编辑后再次提交 */
export async function resubmitInstance(id: number) {
  const user = currentUser();
  const inst = await requireVisibleInstance(id);
  if (inst.initiatorId !== user.userId) throw new HTTPException(403, { message: '只有发起人可以重新提交' });
  if (inst.status !== 'rejected' && inst.status !== 'withdrawn') {
    throw new HTTPException(400, { message: '只有已驳回或已撤回的申请可重新提交' });
  }
  const resubmitSettings = inst.definitionSnapshot?.flowData?.settings;
  if (resubmitSettings?.allowResubmit === false) {
    throw new HTTPException(400, { message: '该流程不允许重新提交' });
  }
  if (inst.bizType && inst.bizId) {
    throw new HTTPException(400, { message: '业务系统主导流程请在对应业务模块中重新提交' });
  }
  return createInstance({
    definitionId: inst.definitionId,
    title: inst.title,
    formData: clearWorkflowFormSignatures(inst.formSnapshot, recordFormData(inst.formData)),
    priority: inst.priority as import('@zenith/shared').WorkflowInstancePriority,
    asDraft: true,
  }, undefined, [inst.id]);
}
