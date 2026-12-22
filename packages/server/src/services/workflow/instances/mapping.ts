import { workflowTaskSchema, type WorkflowSignaturePolicy, type WorkflowSignGroup } from '@zenith/shared/workflow';
import { pickEntity } from '../../../lib/entity-map';
// ─── 实例/任务数据映射与定义快照辅助（拆分自 workflow-instances.service.ts）───
import { formatDateTime, formatNullableDateTime, formatTimestamps } from '../../../lib/datetime';
import { workflowInstances, workflowTasks, workflowDefinitions } from '../../../db/schema';
import { normalizeWorkflowFormSnapshot, type WorkflowFlowData, type WorkflowActionButtonKey, type WorkflowActionButtonConfig, type WorkflowFormField, type WorkflowFormSettings, type WorkflowCustomFormConfig, type WorkflowFormType, type WorkflowInstanceFormSnapshot } from '@zenith/shared/workflow';
import { type TaskAction } from '../../../lib/workflow-engine';
import { HTTPException } from 'hono/http-exception';

export function findExceptionCatchNode(flowData: WorkflowFlowData, nodeKey: string): TaskAction['nodeConfig'] | null {
  const source = flowData.nodes.find((n) => n.data.key === nodeKey);
  if (!source) return null;
  for (const edge of flowData.edges) {
    if (edge.source !== source.id) continue;
    const target = flowData.nodes.find((n) => n.id === edge.target);
    if (!target) continue;
    if (edge.isException || target.data.type === 'catchNode') return target.data;
  }
  return null;
}


export function mapTask(
  row: typeof workflowTasks.$inferSelect,
  assigneeName?: string | null,
  assigneeAvatar?: string | null,
  actionButtons?: Partial<Record<WorkflowActionButtonKey, WorkflowActionButtonConfig>> | null,
  signaturePolicy?: WorkflowSignaturePolicy,
  transfers?: import('@zenith/shared').WorkflowTaskTransfer[] | null,
  signPosition: WorkflowSignGroup['position'] | null = null,
) {
  return pickEntity(workflowTaskSchema, row, {
    assigneeName: assigneeName ?? null, assigneeAvatar: assigneeAvatar ?? null,
    attachments: Array.isArray(row.attachments) ? row.attachments : [], signaturePolicy: signaturePolicy ?? 'none',
    transfers: transfers ?? null, signPosition, actionButtons: actionButtons ?? null,
  });
}

type WorkflowInstanceRow = typeof workflowInstances.$inferSelect;
export type WorkflowListFlow = Pick<WorkflowFlowData, 'settings'> & {
  nodes: Array<{ data: Pick<WorkflowFlowData['nodes'][number]['data'], 'key' | 'label'> }>;
};
type WorkflowInstanceListRow = Omit<WorkflowInstanceRow, 'definitionSnapshot' | 'formData' | 'formSnapshot' | 'draftIntent'> & {
  flowData: WorkflowListFlow | null;
};

export function mapInstanceListItem(
  row: WorkflowInstanceListRow,
  extras: {
    definitionName?: string | null;
    categoryId?: number | null;
    categoryName?: string | null;
    initiatorName?: string | null;
    initiatorAvatar?: string | null;
    currentNodeName?: string | null;
    currentNodeKeys?: string[];
    currentNodeNames?: string[];
    tasks?: ReturnType<typeof mapTask>[];
    approvalActivations?: import('@zenith/shared/workflow').WorkflowNodeActivation[];
    childInstances?: Array<{ id: number; title: string; status: typeof workflowInstances.$inferSelect['status']; parentTaskId: number | null; parentTaskNodeKey?: string | null; createdAt: string }>;
    comments?: import('@zenith/shared').WorkflowComment[];
    consults?: import('@zenith/shared').WorkflowTaskConsult[];
    myTaskStatus?: typeof workflowTasks.$inferSelect['status'] | null;
    myActionAt?: Date | string | null;
    ccTaskId?: number | null;
    ccReadAt?: Date | string | null;
    ccDeliveredAt?: Date | string | null;
  } = {},
) {
  const snapshotSettings = row.flowData?.settings;
  const activeNodeKeys = extras.currentNodeKeys
    ?? [...new Set((extras.tasks ?? [])
      .filter((task) => task.status === 'pending' || task.status === 'waiting')
      .map((task) => task.nodeKey))];
  const currentNodeKeys = activeNodeKeys.length > 0 ? activeNodeKeys : (row.currentNodeKey ? [row.currentNodeKey] : []);
  const currentNodeNames = extras.currentNodeNames
    ?? currentNodeKeys
      .map((nodeKey) => resolveNodeNameFromFlow(row.flowData, nodeKey))
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
  return {
    id: row.id,
    definitionId: row.definitionId,
    definitionName: extras.definitionName ?? null,
    categoryId: extras.categoryId ?? null,
    categoryName: extras.categoryName ?? null,
    title: row.title,
    submittedAt: formatNullableDateTime(row.submittedAt), completedAt: formatNullableDateTime(row.completedAt), outcomeReason: row.outcomeReason, cycle: row.cycle,
    serialNo: row.serialNo ?? null,
    priority: (row.priority ?? 'normal') as import('@zenith/shared').WorkflowInstancePriority,
    allowWithdraw: snapshotSettings?.allowWithdraw !== false,
    allowResubmit: snapshotSettings?.allowResubmit !== false,
    allowComment: snapshotSettings?.allowComment !== false,
    draftRevision: row.draftRevision ?? 0,
    draftFormRevision: row.draftFormRevision ?? null,
    status: row.status,
    currentNodeKey: row.currentNodeKey,
    currentNodeKeys,
    currentNodeName: extras.currentNodeName ?? resolveNodeNameFromFlow(row.flowData, row.currentNodeKey),
    currentNodeNames,
    initiatorId: row.initiatorId,
    initiatorName: extras.initiatorName ?? null,
    initiatorAvatar: extras.initiatorAvatar ?? null,
    tenantId: row.tenantId,
    parentInstanceId: row.parentInstanceId ?? null,
    parentTaskId: row.parentTaskId ?? null,
    parentTaskItemKey: row.parentTaskItemKey ?? null,
    parentTaskItemIndex: row.parentTaskItemIndex ?? null,
    bizType: row.bizType ?? null,
    bizId: row.bizId ?? null,
    suspendedAt: row.suspendedAt != null ? formatNullableDateTime(row.suspendedAt) : null,
    suspendReason: row.suspendReason ?? null,
    childInstances: extras.childInstances ?? null,
    approvalActivations: extras.approvalActivations,
    myTaskStatus: extras.myTaskStatus ?? null,
    myActionAt: extras.myActionAt != null ? formatNullableDateTime(extras.myActionAt as Date) : null,
    ccTaskId: extras.ccTaskId ?? null,
    ccReadAt: extras.ccReadAt != null ? formatNullableDateTime(extras.ccReadAt as Date) : null,
    ccDeliveredAt: extras.ccDeliveredAt != null ? formatNullableDateTime(extras.ccDeliveredAt as Date) : null,
    // 归档件：文件被清理（FK set null）后视为未归档，校验值与时间一并不再展示
    archive: row.archiveFileId && row.archiveSha256 && row.archivedAt
      ? { fileId: row.archiveFileId, sha256: row.archiveSha256, templateId: row.archiveTemplateId ?? null, archivedAt: formatDateTime(row.archivedAt) }
      : null,
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    ...formatTimestamps(row),
  };
}

export function mapInstance(
  row: WorkflowInstanceRow,
  extras: NonNullable<Parameters<typeof mapInstanceListItem>[1]> & { includeDefinitionSnapshot?: boolean } = {},
) {
  const mapped = mapInstanceWithForm({ ...row, flowData: row.definitionSnapshot?.flowData ?? null }, extras);
  return extras.includeDefinitionSnapshot
    ? { ...mapped, definitionSnapshot: mapDefinitionSnapshot(row.definitionSnapshot, row.formSnapshot) }
    : mapped;
}

export function mapInstanceWithForm(
  row: WorkflowInstanceListRow & Pick<WorkflowInstanceRow, 'formData' | 'formSnapshot' | 'draftIntent'>,
  extras: NonNullable<Parameters<typeof mapInstanceListItem>[1]>,
) {
  return {
    ...mapInstanceListItem(row, extras),
    formData: (row.formData ?? null) as Record<string, unknown> | null,
    draftIntent: row.draftIntent ?? null,
    formSnapshot: normalizeWorkflowFormSnapshot(row.formSnapshot),
    tasks: extras.tasks ?? null,
    comments: extras.comments,
    consults: extras.consults,
  };
}

/** 从流程定义快照中解析节点 key 对应的节点名称 */
function resolveNodeNameFromFlow(flowData: WorkflowListFlow | null, nodeKey: string | null): string | null {
  if (!nodeKey) return null;
  return flowData?.nodes?.find((n) => n.data.key === nodeKey)?.data.label ?? null;
}

export function buildInstanceFormSnapshot(
  def: typeof workflowDefinitions.$inferSelect,
  resolvedForm: { fields: WorkflowFormField[]; settings?: WorkflowFormSettings; name: string } | null,
): WorkflowInstanceFormSnapshot | null {
  const formType = (def.formType ?? 'designer') as WorkflowFormType;
  if (formType === 'designer') {
    if (!resolvedForm) return null;
    return {
      formType,
      formId: def.formId ?? null,
      formName: resolvedForm.name,
      fields: resolvedForm.fields,
      settings: resolvedForm.settings ?? null,
      customForm: null,
    };
  }
  return {
    formType,
    formId: null,
    formName: null,
    fields: [],
    settings: null,
    customForm: (def.customForm ?? null) as WorkflowCustomFormConfig | null,
  };
}

/**
 * 面向实例参与人的定义快照脱敏：剥离外部审批/触发器回调密钥与出站凭证请求头。
 * 公开回调路由以这些 secret 做 HMAC 验签，若随详情 DTO 下发，任一参与人即可伪造回调
 * 批准/拒绝/恢复流程。仅作用于 DTO 输出，DB 中的快照原文不受影响（作业/回调验签仍可用）。
 */
export function sanitizeSnapshotFlowData(flowData: WorkflowFlowData | null): WorkflowFlowData | null {
  if (!flowData?.nodes?.length) return flowData;
  return {
    ...flowData,
    nodes: flowData.nodes.map((node) => {
      const data = node.data;
      if (!data?.externalApproval && !data?.triggerConfig && !data?.nodeListeners?.length) return node;
      const sanitized = { ...data };
      if (sanitized.externalApproval) {
        sanitized.externalApproval = { ...sanitized.externalApproval, secret: '' };
      }
      if (sanitized.triggerConfig) {
        const { callbackSecret: _secret, headers: _headers, ...trigger } = sanitized.triggerConfig;
        sanitized.triggerConfig = trigger;
      }
      if (sanitized.nodeListeners?.length) {
        sanitized.nodeListeners = sanitized.nodeListeners.map(({ headers: _headers, ...listener }) => listener);
      }
      return { ...node, data: sanitized };
    }),
  };
}

function mapDefinitionSnapshot(snapshot: unknown, formSnapshot: unknown) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const row = snapshot as Partial<typeof workflowDefinitions.$inferSelect>;
  const normalizedForm = normalizeWorkflowFormSnapshot(formSnapshot);
  const formType = (row.formType ?? normalizedForm?.formType ?? 'designer') as WorkflowFormType;
  return {
    id: Number(row.id ?? 0),
    name: typeof row.name === 'string' ? row.name : '',
    description: typeof row.description === 'string' ? row.description : null,
    categoryId: typeof row.categoryId === 'number' ? row.categoryId : null,
    flowData: sanitizeSnapshotFlowData((row.flowData ?? null) as WorkflowFlowData | null),
    formId: typeof row.formId === 'number' ? row.formId : null,
    formName: normalizedForm?.formName ?? null,
    formFields: normalizedForm?.fields ?? null,
    formSettings: normalizedForm?.settings ?? null,
    formType,
    customForm: (row.customForm ?? normalizedForm?.customForm ?? null) as WorkflowCustomFormConfig | null,
    status: row.status,
    version: typeof row.version === 'number' ? row.version : undefined,
    tenantId: typeof row.tenantId === 'number' || row.tenantId === null ? row.tenantId : undefined,
  };
}

/**
 * external 发起软校验：节点按 formUser/formDepartment 解析审批人、且未显式配置
 * 空审批人兜底策略（emptyStrategy 缺省时静默 autoApprove）时，对应路由变量缺失
 * 会导致节点被无声跳过——阻断发起并给集成方明确报错，避免上线后才暴露。
 */
function ensureExternalRoutingVariables(
  def: typeof workflowDefinitions.$inferSelect,
  formData: Record<string, unknown>,
): void {
  const flowData = def.flowData as WorkflowFlowData | null;
  const missing: string[] = [];
  for (const node of flowData?.nodes ?? []) {
    const d = node.data;
    if (!d || d.emptyStrategy) continue;
    let key: string | null = null;
    if (d.assigneeType === 'formUser') key = d.formUserField?.trim() || null;
    else if (d.assigneeType === 'formDepartment') key = d.formDeptField?.trim() || null;
    if (!key) continue;
    const v = formData[key];
    const empty = v == null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) missing.push(`节点「${d.label || d.key}」需要变量 ${key}`);
  }
  if (missing.length > 0) {
    const head = missing.slice(0, 3).join('；');
    const suffix = missing.length > 3 ? ` 等 ${missing.length} 处` : '';
    throw new HTTPException(400, {
      message: `业务系统主导流程缺少审批人路由变量：${head}${suffix}。请在 startWorkflowForBiz 的 variables 中传入，或为节点配置空审批人兜底策略`,
    });
  }
}

export function assertLaunchMatchesFormType(
  def: typeof workflowDefinitions.$inferSelect,
  data: { bizType?: string | null; bizId?: string | null; asDraft?: boolean; formData?: Record<string, unknown> | null },
): void {
  const formType = (def.formType ?? 'designer') as WorkflowFormType;
  const hasBizKey = !!data.bizType?.trim() || !!data.bizId?.trim();
  if (formType === 'external') {
    if (data.asDraft) {
      throw new HTTPException(400, { message: '业务系统主导流程不支持在工作流中保存草稿，请在业务模块中保存草稿' });
    }
    if (!data.bizType?.trim() || !data.bizId?.trim()) {
      throw new HTTPException(400, { message: '业务系统主导流程必须通过业务模块发起，并提供 bizType 与 bizId' });
    }
    const cf = def.customForm as WorkflowCustomFormConfig | null;
    if (!cf?.viewComponent?.trim()) {
      throw new HTTPException(400, { message: '业务系统主导流程缺少审批查看页组件配置' });
    }
    ensureExternalRoutingVariables(def, data.formData ?? {});
    return;
  }
  if (hasBizKey) {
    throw new HTTPException(400, { message: '仅业务系统主导流程允许携带 bizType 与 bizId' });
  }
  if (formType === 'custom') {
    const cf = def.customForm as WorkflowCustomFormConfig | null;
    if (!cf?.createComponent?.trim()) {
      throw new HTTPException(400, { message: '自定义业务表单缺少创建页组件配置' });
    }
  }
}
