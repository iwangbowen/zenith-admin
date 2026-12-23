import { and, desc, eq, inArray } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { uniquePositiveInts } from '@zenith/shared/core';
import type { BodyOf, QueryOutputOf } from '@zenith/shared/core';
import { workflowInstanceContract } from '@zenith/shared/workflow';
import type { WorkflowFlowData, WorkflowInstancePriority } from '@zenith/shared/workflow';
import { db } from '../../../db';
import { workflowDefinitions, workflowForms, workflowInstances, workflowTasks, users } from '../../../db/schema';
import { currentUser } from '../../../lib/context';
import { requireRow } from '../../../lib/db-assert';
import { exactTenantCondition, tenantCondition } from '../../../lib/tenant';
import { buildWhere } from '../../../lib/where-helpers';
import { getWorkflowBusinessAdapter, getWorkflowDefinitionBusinessAdapter } from '../../../lib/workflow-business';
import { validateFlowData } from '../../../lib/workflow-engine';
import { cancelJobs, WORKFLOW_ADVANCING_JOB_TYPES } from '../../../lib/workflow-jobs/engine';
import { workflowTransaction } from '../../../lib/workflow-jobs/lease';
import { bindWorkflowFormAttachments, releaseWorkflowAttachments } from '../workflow-attachments.service';
import { buildStarterContext } from '../workflow-assignee-resolver.service';
import { resolveFormSnapshot } from '../workflow-forms.service';
import { prepareWorkflowInstanceNumber, recordWorkflowInstanceNumber } from '../workflow-numbering.service';
import { enqueueSubprocessJoin } from './async-jobs';
import { normalizeInstanceFormData } from './form-derived';
import { applyInitiatorSelectedApprovers, hasExecutableEntry, sanitizeFormByStartPerms } from './initiator-select';
import {
  assertRequiredFormFields,
  createInstance,
  emitInstanceStartEvents,
  emitMaterializedAdvanceEvents,
} from './lifecycle';
import { assertLaunchMatchesFormType, buildInstanceFormSnapshot, mapInstance } from './mapping';
import { advanceAndMaterialize, killInstanceTokens } from './materialize';
import { requireVisibleInstance, toDefinitionSnapshot } from './shared';
import { lockUnchangedWorkflowDraft } from './signature-concurrency';
import { clearWorkflowFormSignatures, resolveWorkflowFormSignatures } from './signatures';

const recordFormData = (value: unknown) => (value ?? {}) as Record<string, unknown>;

async function loadOwnDraft(id: number) {
  const user = currentUser();
  const inst = await requireVisibleInstance(id);
  if (inst.initiatorId !== user.userId) throw new HTTPException(403, { message: '只能操作自己的草稿' });
  return inst;
}

export async function getDraftEditor(id: number) {
  const inst = await loadOwnDraft(id);
  if (inst.status !== 'draft' && inst.status !== 'returned')
    throw new HTTPException(409, { message: '申请已提交，不能继续编辑' });
  const [def] = await db
    .select()
    .from(workflowDefinitions)
    .where(
      buildWhere(
        eq(workflowDefinitions.id, inst.definitionId),
        tenantCondition(workflowDefinitions, currentUser()),
        eq(workflowDefinitions.status, 'published'),
      ),
    )
    .limit(1);
  requireRow(def, '流程已停用，暂时不能提交', 409);
  const snapshot = await resolveFormSnapshot(def.formId, def.tenantId);
  const [form] = def.formId
    ? await db
        .select({ revision: workflowForms.revision })
        .from(workflowForms)
        .where(and(eq(workflowForms.id, def.formId), exactTenantCondition(workflowForms.tenantId, def.tenantId)))
        .limit(1)
    : [];
  const definition = {
    ...toDefinitionSnapshot(def),
    formFields: snapshot?.fields ?? [],
    formSettings: snapshot?.settings ?? null,
  };
  const instance = mapInstance(inst, { includeDefinitionSnapshot: true });
  return {
    instance,
    definition,
    formRevision: form?.revision ?? null,
    versionChanged:
      inst.definitionSnapshot.version !== def.version || inst.draftFormRevision !== (form?.revision ?? null),
  };
}

export async function listOwnDrafts(query: QueryOutputOf<typeof workflowInstanceContract.ownDrafts>) {
  const user = currentUser();
  const where = buildWhere(
    eq(workflowInstances.initiatorId, user.userId),
    tenantCondition(workflowInstances, user),
    eq(workflowInstances.status, 'draft'),
  );
  const [rows, total] = await Promise.all([
    db
      .select()
      .from(workflowInstances)
      .where(where)
      .orderBy(desc(workflowInstances.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    db.$count(workflowInstances, where),
  ]);
  return { list: rows.map((row) => mapInstance(row)), total, page: query.page, pageSize: query.pageSize };
}

export async function deleteOwnDraft(id: number) {
  const inst = await loadOwnDraft(id);
  if (inst.status !== 'draft') throw new HTTPException(409, { message: '只能删除尚未提交的本人草稿' });
  await getWorkflowBusinessAdapter(inst.bizType)?.assertDeletable?.(inst);
  await db.transaction(async (tx) => {
    await lockUnchangedWorkflowDraft(tx, inst);
    await releaseWorkflowAttachments(tx, inst);
    await tx
      .delete(workflowInstances)
      .where(
        buildWhere(
          eq(workflowInstances.id, id),
          tenantCondition(workflowInstances, currentUser()),
          eq(workflowInstances.status, 'draft'),
        ),
      );
  });
}

export async function updateInstanceDraft(id: number, input: BodyOf<typeof workflowInstanceContract.updateDraft>) {
  const inst = await loadOwnDraft(id);
  if (inst.status !== 'draft' && inst.status !== 'returned')
    throw new HTTPException(400, { message: '仅草稿或已退回的申请可编辑' });
  if (input.expectedRevision !== undefined && input.expectedRevision !== inst.draftRevision)
    throw new HTTPException(409, { message: '草稿已在其它窗口更新，请刷新后合并' });
  const editor = await getDraftEditor(id);
  if (input.expectedDefinitionVersion !== undefined && input.expectedDefinitionVersion !== editor.definition.version)
    throw new HTTPException(409, { message: '流程定义已更新，请重新确认' });
  if (input.expectedFormRevision !== undefined && input.expectedFormRevision !== editor.formRevision)
    throw new HTTPException(409, { message: '表单已更新，请重新确认' });
  const patch: Partial<typeof workflowInstances.$inferInsert> = {};
  patch.draftRevision = inst.draftRevision + 1;
  if (input.draftIntent !== undefined)
    patch.draftIntent = {
      ccUserIds: input.draftIntent.ccUserIds ?? [],
      selectedInitiatorApprovers: input.draftIntent.selectedInitiatorApprovers,
    };
  if (input.expectedDefinitionVersion !== undefined) {
    patch.definitionSnapshot = editor.definition;
    patch.formSnapshot = {
      formType: editor.definition.formType,
      formId: editor.definition.formId,
      fields: editor.definition.formFields ?? [],
      settings: editor.definition.formSettings,
    };
    patch.draftFormRevision = editor.formRevision;
  }
  if (input.title !== undefined) patch.title = input.title;
  if (input.formData !== undefined) {
    const values = { ...(input.formData ?? {}) };
    const editingSnapshot = patch.formSnapshot ?? inst.formSnapshot;
    const permissions = (patch.definitionSnapshot ?? inst.definitionSnapshot)?.flowData?.nodes.find(
      (node) => node.data.type === 'start',
    )?.data.fieldPermissions;
    const previous = recordFormData(inst.formData);
    for (const [key, permission] of Object.entries(permissions ?? {})) {
      if (permission === 'hidden' || permission === 'read') {
        if (Object.hasOwn(previous, key)) values[key] = previous[key];
        else delete values[key];
      }
    }
    patch.formData = await resolveWorkflowFormSignatures(
      editingSnapshot,
      normalizeInstanceFormData(editingSnapshot, values),
      previous,
    );
  }
  if (input.priority !== undefined) patch.priority = input.priority;
  const row = await db.transaction(async (tx) => {
    await lockUnchangedWorkflowDraft(tx, inst);
    if (input.expectedDefinitionVersion !== undefined) {
      const [latest] = await tx
        .select({ version: workflowDefinitions.version, status: workflowDefinitions.status })
        .from(workflowDefinitions)
        .where(eq(workflowDefinitions.id, inst.definitionId))
        .for('share')
        .limit(1);
      if (latest?.version !== input.expectedDefinitionVersion || latest.status !== 'published')
        throw new HTTPException(409, { message: '流程版本已变化，请重新确认' });
      if (editor.definition.formId) {
        const [form] = await tx
          .select({ revision: workflowForms.revision })
          .from(workflowForms)
          .where(eq(workflowForms.id, editor.definition.formId))
          .for('share')
          .limit(1);
        if (form?.revision !== editor.formRevision) throw new HTTPException(409, { message: '表单已变化，请重新确认' });
      }
    }
    if (patch.formData !== undefined)
      patch.formData = await bindWorkflowFormAttachments(
        tx,
        inst,
        patch.formSnapshot ?? inst.formSnapshot,
        patch.formData as Record<string, unknown>,
      );
    const [updated] = await tx.update(workflowInstances).set(patch).where(eq(workflowInstances.id, id)).returning();
    return requireRow(updated, '草稿状态已变化，请刷新后重试', 409);
  });
  return mapInstance(row);
}

export async function submitDraftInstance(id: number, input: BodyOf<typeof workflowInstanceContract.submitDraft> = {}) {
  const user = currentUser();
  const inst = await loadOwnDraft(id);
  if (input.expectedRevision !== undefined && input.expectedRevision !== inst.draftRevision)
    throw new HTTPException(409, { message: '草稿已更新，请重新确认提交' });
  // returned（退回发起人）与 draft 共用提交链路：修改后重新从头走流程，保留同一实例与审计历史
  const isResubmitAfterReturn = inst.status === 'returned';
  if (inst.status !== 'draft' && !isResubmitAfterReturn)
    throw new HTTPException(400, { message: '仅草稿或已退回的申请可提交' });
  const [def] = await db
    .select()
    .from(workflowDefinitions)
    .where(and(eq(workflowDefinitions.id, inst.definitionId), eq(workflowDefinitions.status, 'published')))
    .limit(1);
  requireRow(def, '流程定义不存在或已停用，无法提交', 400);
  if (input.expectedDefinitionVersion !== undefined && input.expectedDefinitionVersion !== def.version)
    throw new HTTPException(409, { message: '流程版本已变化，请重新确认' });
  const [currentForm] = def.formId
    ? await db
        .select({ revision: workflowForms.revision })
        .from(workflowForms)
        .where(eq(workflowForms.id, def.formId))
        .limit(1)
    : [];
  if (input.expectedFormRevision !== undefined && input.expectedFormRevision !== (currentForm?.revision ?? null))
    throw new HTTPException(409, { message: '表单版本已变化，请重新确认' });
  let baseFlowData = def.flowData as WorkflowFlowData;
  if (!baseFlowData?.nodes?.length) throw new HTTPException(400, { message: '流程定义无效' });
  const validation = validateFlowData(baseFlowData);
  if (!validation.valid) throw new HTTPException(400, { message: validation.errors[0] });
  let formData = sanitizeFormByStartPerms(baseFlowData, (inst.formData ?? {}) as Record<string, unknown>);
  const businessAdapter = getWorkflowDefinitionBusinessAdapter(toDefinitionSnapshot(def));
  if (businessAdapter?.prepare) {
    const prepared = await businessAdapter.prepare({
      mode: 'submit',
      definition: toDefinitionSnapshot(def),
      formData,
      flowData: baseFlowData,
      actor: user,
    });
    formData = prepared.formData;
    baseFlowData = prepared.flowData;
  }
  assertLaunchMatchesFormType(def, {
    bizType: inst.bizType,
    bizId: inst.bizId,
    formData: (inst.formData ?? {}) as Record<string, unknown>,
  });
  const resolvedFormSnapshot = await resolveFormSnapshot(def.formId, def.tenantId);
  const formSnapshot = buildInstanceFormSnapshot(def, resolvedFormSnapshot);
  formData = await resolveWorkflowFormSignatures(formSnapshot, formData, recordFormData(inst.formData));
  // 提交与重提同样在入库前重算派生值：草稿期内客户端可能未计算或未提交公式字段
  formData = normalizeInstanceFormData(formSnapshot, formData);
  const starter = await buildStarterContext(user.userId, inst.tenantId);
  const flowData = await applyInitiatorSelectedApprovers(
    baseFlowData,
    input.selectedInitiatorApprovers ?? inst.draftIntent?.selectedInitiatorApprovers,
    { formData, formFields: formSnapshot?.fields, starter },
  );
  // A returned instance retains the rule version and mapping used for its original number.
  const originalNumbering = inst.definitionSnapshot?.flowData?.settings?.numbering;
  if (inst.serialNo && originalNumbering && flowData.settings) flowData.settings.numbering = originalNumbering;
  const definitionSnapshot = toDefinitionSnapshot(def, flowData);
  if (!hasExecutableEntry(flowData, formData, starter)) {
    throw new HTTPException(400, { message: '流程定义中无可执行节点' });
  }
  assertRequiredFormFields(formSnapshot, formData, flowData);
  const preparedNumber = inst.serialNo
    ? null
    : await prepareWorkflowInstanceNumber({
        definitionId: def.id,
        tenantId: inst.tenantId,
        initiatorId: inst.initiatorId,
        flowData,
        formData,
        formSnapshot,
      });
  const instance = await workflowTransaction(async (tx) => {
    await lockUnchangedWorkflowDraft(tx, inst);
    const [lockedDefinition] = await tx
      .select()
      .from(workflowDefinitions)
      .where(eq(workflowDefinitions.id, def.id))
      .for('share')
      .limit(1);
    if (lockedDefinition?.version !== def.version || lockedDefinition.status !== 'published')
      throw new HTTPException(409, { message: '流程版本已变化，请重新确认' });
    if (def.formId) {
      const [lockedForm] = await tx
        .select({ revision: workflowForms.revision })
        .from(workflowForms)
        .where(eq(workflowForms.id, def.formId))
        .for('share')
        .limit(1);
      if (lockedForm?.revision !== currentForm?.revision)
        throw new HTTPException(409, { message: '表单已变化，请重新确认' });
    }
    formData = await bindWorkflowFormAttachments(tx, inst, formSnapshot, formData, user.userId);
    // returned 重提保留首次提交生成的业务编号，避免同一申请出现两个流水号
    const serialNo = inst.serialNo ?? (await recordWorkflowInstanceNumber(tx, inst.id, preparedNumber!));
    await tx
      .update(workflowInstances)
      .set({
        definitionSnapshot,
        formSnapshot,
        formData,
        serialNo,
        status: 'running',
        draftRevision: inst.draftRevision + 1,
        currentNodeKey: null,
      })
      .where(eq(workflowInstances.id, id));
    const businessRef = await businessAdapter?.attachInTransaction?.(tx, { ...inst, formData });
    if (businessRef) await tx.update(workflowInstances).set(businessRef).where(eq(workflowInstances.id, inst.id));
    // 防御性清场：退回重提复用同一实例；若上一轮仍残留活动任务 / token / 推进作业（历史缺陷或并发产物），
    // 先作废再重新物化，保证新一轮任务是唯一活动轮次，杜绝新旧任务并存与 token 缺口
    if (isResubmitAfterReturn) {
      await tx
        .update(workflowTasks)
        .set({ status: 'skipped', actionAt: new Date(), comment: '[重提清场] 上一轮残留待办作废' })
        .where(and(eq(workflowTasks.instanceId, id), inArray(workflowTasks.status, ['pending', 'waiting'])));
      await killInstanceTokens(tx, id);
      await cancelJobs({ instanceId: id, jobTypes: WORKFLOW_ADVANCING_JOB_TYPES }, tx);
    }
    const draftCc = uniquePositiveInts(inst.draftIntent?.ccUserIds);
    for (const uid of draftCc) {
      const [valid] = await tx
        .select({ id: users.id })
        .from(users)
        .where(buildWhere(eq(users.id, uid), tenantCondition(users, user), eq(users.status, 'enabled')))
        .limit(1);
      if (!valid) throw new HTTPException(400, { message: '抄送人已停用或不属于当前租户' });
      const [existingCc] = await tx
        .select({ id: workflowTasks.id })
        .from(workflowTasks)
        .where(
          buildWhere(
            eq(workflowTasks.instanceId, id),
            eq(workflowTasks.assigneeId, uid),
            eq(workflowTasks.nodeKey, '__initiator_cc__'),
          ),
        )
        .limit(1);
      if (existingCc) continue;
      await tx.insert(workflowTasks).values({
        instanceId: id,
        nodeKey: '__initiator_cc__',
        nodeName: '发起抄送',
        nodeType: 'ccNode',
        taskKind: 'cc',
        assigneeId: uid,
        status: 'skipped',
        activationId: null,
        comment: '发起人指定抄送',
      });
    }
    const materialized = await advanceAndMaterialize(
      { kind: 'seed' },
      {
        instanceId: id,
        initiatorId: user.userId,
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
          materialized.rejected || materialized.finished ? null : (materialized.currentNodeKeys[0] ?? null),
      })
      .where(eq(workflowInstances.id, id))
      .returning();
    const actor = { userId: user.userId, name: user.username };
    if (isResubmitAfterReturn) {
      await enqueueSubprocessJoin(updatedInstance, tx);
      // 重提不是新实例：不重复发 instance.created（避免误触发订阅 created 的自动化与业务桥接）
      await emitMaterializedAdvanceEvents(
        mapInstance(updatedInstance),
        updatedInstance,
        materialized.createdTasks,
        actor,
        tx,
      );
    } else {
      await emitInstanceStartEvents(
        mapInstance(updatedInstance),
        updatedInstance,
        materialized.createdTasks,
        actor,
        tx,
      );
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
  return createInstance(
    {
      definitionId: inst.definitionId,
      title: inst.title,
      formData: clearWorkflowFormSignatures(inst.formSnapshot, recordFormData(inst.formData)),
      priority: inst.priority as WorkflowInstancePriority,
      asDraft: true,
    },
    undefined,
    [inst.id],
  );
}
