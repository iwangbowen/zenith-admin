import { canMonitorWorkflowInstance } from '../workflow-access';
import { issueWorkflowPreview } from '../operation-preview';
import { loadApprovalActivations } from './approval-state';
import { sanitizeDetailFormDataForViewer } from '../workflow-form-access';
import { workflowInstanceContract, workflowTaskContract, WORKFLOW_INSTANCE_STATUSES, workflowTaskActivationKey, workflowTaskActivationRounds, type WorkflowWorkbenchSummary, type WorkflowHandledInstanceItem } from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
// ─── 实例/待办/已办/抄送列表查询与详情（拆分自 workflow-instances.service.ts）───
import { formatDateTime, formatNullableDateTime } from '../../../lib/datetime';
import { count, eq, and, asc, desc, getTableColumns, min, or, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { keywordCondition, withPagination, dateRangeConditions, buildWhere } from '../../../lib/where-helpers';
import { db } from '../../../db';
import { pageOffset } from '../../../lib/pagination';
import { workflowInstances, workflowTasks, workflowTaskConsults, workflowDefinitions, workflowCategories, workflowNodeActivations, workflowSignGroups, workflowTokens, users } from '../../../db/schema';
import { tenantCondition } from '../../../lib/tenant';
import { getDataScopeCondition } from '../../../lib/data-scope';
import type { WorkflowFlowData, WorkflowFormField } from '@zenith/shared/workflow';
import { buildWorkflowSummaryItems, findNextApproverSelectNodes, normalizeWorkflowFormSnapshot, workflowApprovalRequirements } from '@zenith/shared/workflow';
import { HTTPException } from 'hono/http-exception';
import { currentUser, hasPermission } from '../../../lib/context';
import { isSuperAdmin, getUserPermissions } from '../../../lib/permissions';
import { predictRemainingPath } from '../../../lib/workflow-engine';
import { buildStarterContext, resolveAssigneeIds, createDeptTree } from '../workflow-assignee-resolver.service';
import { enrichPredictedApprovers } from '../workflow-path-prediction';
import { loadInstanceCommentsForDetail } from '../workflow-comments.service';
import { loadInstanceConsultsForDetail } from '../workflow-consults.service';
import { loadInstanceTransfersByTask } from './transfers';
import { mapInstance, mapInstanceListItem, mapTask } from './mapping';
import { buildListResult } from '../../../lib/list-query';
import { requireRow } from '../../../lib/db-assert';
import { resolveUserNames } from '../../../lib/user-nicknames';

/** 优先级排序：urgent > high > normal > low（用于审批/申请列表置顶加急） */
const priorityRankOrder = sql`CASE ${workflowInstances.priority} WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`;
/** 优先级数值（low=1 … urgent=4）：表头排序时升序为低→高、降序为高→低，与数值字段语义一致 */
const priorityValueOrder = sql`CASE ${workflowInstances.priority} WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END`;
const { definitionSnapshot, formData, formSnapshot, draftIntent: _draftIntent, ...pendingInstanceColumns } = getTableColumns(workflowInstances);
const pendingFlow = sql<WorkflowFlowData | null>`(${definitionSnapshot}->'flowData')`;
const pendingNeedsForm = sql`jsonb_path_exists(${pendingFlow}, '$.nodes[*].data ? (@.assigneeType == "approverSelect")')`;
const pendingHasSummary = sql`jsonb_typeof(${pendingFlow}#>'{settings,summaryFields}') = 'array' AND ${pendingFlow}#>'{settings,summaryFields}' <> '[]'::jsonb`;

/** 实例标题或流程名称模糊匹配条件（需联表 workflowDefinitions） */
function titleOrDefinitionNameLike(keyword: string) {
  return keywordCondition(keyword, [workflowInstances.title, workflowInstances.serialNo, workflowDefinitions.name], 'ilike')!;
}

/** 任务联实例/定义/发起人的行选择（待办/抄送/已办列表共用） */
function selectTaskJoinedInstanceRows() {
  return db
    .select({ inst: workflowInstances, definitionName: workflowDefinitions.name, initiatorName: users.nickname, initiatorAvatar: users.avatar, task: workflowTasks })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .leftJoin(users, eq(workflowInstances.initiatorId, users.id));
}

/** 抄送/已办列表共用的 count + 分页双查询（并行执行） */
async function queryTaskJoinedInstancePage(opts: { where: SQL | undefined; orderBy: SQL; page: number; pageSize: number }) {
  const [[{ total }], rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(workflowTasks)
      .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
      .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
      .where(opts.where),
    withPagination(
      selectTaskJoinedInstanceRows()
        .where(opts.where)
        .orderBy(opts.orderBy)
        .$dynamic(),
      opts.page, opts.pageSize,
    ),
  ]);
  return { total: Number(total), rows };
}

async function loadActiveNodeKeysByInstance(instanceIds: number[]): Promise<Map<number, string[]>> {  if (instanceIds.length === 0) return new Map();
  const rows = await db.select({
    instanceId: workflowTasks.instanceId,
    nodeKey: workflowTasks.nodeKey,
  }).from(workflowTasks)
    .where(and(
      inArray(workflowTasks.instanceId, [...new Set(instanceIds)]),
      inArray(workflowTasks.status, ['pending', 'waiting']),
    ))
    .orderBy(workflowTasks.id);
  const map = new Map<number, string[]>();
  for (const row of rows) {
    const keys = map.get(row.instanceId) ?? [];
    if (!keys.includes(row.nodeKey)) keys.push(row.nodeKey);
    map.set(row.instanceId, keys);
  }
  return map;
}

export async function listMyInstances(query: QueryOutputOf<typeof workflowInstanceContract.list>) {
  const user = currentUser();
  const { page, pageSize, status, priority, definitionId, keyword } = query;
  const where = buildWhere(
    eq(workflowInstances.initiatorId, user.userId),
    tenantCondition(workflowInstances, user),
    status ? eq(workflowInstances.status, status) : undefined,
    priority ? eq(workflowInstances.priority, priority) : undefined,
    definitionId !== undefined ? eq(workflowInstances.definitionId, definitionId) : undefined,
    keyword ? or(
      keywordCondition(keyword, [workflowInstances.title, workflowInstances.serialNo], 'ilike'),
      // Keep the subquery independent of the outer table alias used by relational queries.
      inArray(workflowInstances.definitionId, db.select({ id: workflowDefinitions.id })
        .from(workflowDefinitions)
        .where(keywordCondition(keyword, [workflowDefinitions.name], 'ilike'))),
    ) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(workflowInstances, where),
    rows: async () => {
      const rows = await db.query.workflowInstances.findMany({
      where,
      with: {
        definition: { columns: { name: true } },
        initiator: { columns: { nickname: true, avatar: true } },
      },
      orderBy: [
        ...(query.sortBy
          ? [query.sortOrder === 'asc' ? asc(workflowInstances.createdAt) : desc(workflowInstances.createdAt)]
          : [priorityRankOrder]),
        desc(workflowInstances.id),
      ],
      limit: pageSize,
      offset: pageOffset(page, pageSize),
      });
      const activeNodeKeys = await loadActiveNodeKeysByInstance(rows.map((row) => row.id));
      return rows.map((r) => mapInstance(r, {
        definitionName: r.definition?.name ?? null,
        initiatorName: r.initiator?.nickname ?? null,
        initiatorAvatar: r.initiator?.avatar ?? null,
        currentNodeKeys: activeNodeKeys.get(r.id),
      }));
    },
  });
}

/** Frozen SLA deadline, shared by reminders, analytics and the mobile inbox. */
function computeTaskSla(deadline: Date | null): { slaLevel: 'none' | 'safe' | 'warning' | 'overdue'; slaDeadline: string | null; slaOverdueSec: number | null } {
  if (!deadline) {
    return { slaLevel: 'none', slaDeadline: null, slaOverdueSec: null };
  }
  const deadlineMs = deadline.getTime();
  const overdueSec = Math.round((Date.now() - deadlineMs) / 1000);
  let slaLevel: 'safe' | 'warning' | 'overdue';
  if (overdueSec >= 0) slaLevel = 'overdue';
  else if (-overdueSec <= 3600) slaLevel = 'warning';
  else slaLevel = 'safe';
  return { slaLevel, slaDeadline: formatDateTime(new Date(deadlineMs)), slaOverdueSec: overdueSec };
}

/** 从实例的表单快照 + 流程设置 summaryFields 构建列表摘要（未配置返回空数组） */
function resolveInstanceSummary(
  inst: { formSnapshot: unknown; formData: unknown },
  flow: WorkflowFlowData | undefined,
) {
  const summaryKeys = flow?.settings?.summaryFields;
  if (!summaryKeys?.length) return [];
  const snap = inst.formSnapshot as { fields?: WorkflowFormField[] } | WorkflowFormField[] | null;
  const fields = Array.isArray(snap) ? snap : snap?.fields ?? [];
  return buildWorkflowSummaryItems(fields, (inst.formData ?? {}) as Record<string, unknown>, summaryKeys);
}

/** 待我审批口径：当前用户的 pending 任务且所属实例仍在运行（列表与角标计数同源，需 join workflowInstances） */
function pendingMineWhere(user: ReturnType<typeof currentUser>) {
  return buildWhere(
    eq(workflowTasks.assigneeId, user.userId),
    eq(workflowTasks.status, 'pending'),
    eq(workflowInstances.status, 'running'),
    tenantCondition(workflowInstances, user),
  );
}

/** 与待办列表共用归属 / 状态条件，跨全部分页取选项，包含 external 和已停用定义。 */
export async function listPendingDefinitionOptions() {
  return db.selectDistinct({
    id: workflowDefinitions.id,
    name: workflowDefinitions.name,
    status: workflowDefinitions.status,
    formType: workflowDefinitions.formType,
  }).from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .innerJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .where(pendingMineWhere(currentUser()))
    .orderBy(desc(workflowDefinitions.id));
}

export async function listPendingMine(query: QueryOutputOf<typeof workflowInstanceContract.pendingMine>) {
  const user = currentUser();
  const { page, pageSize, keyword, definitionId, priority, overdue } = query;
  const where = buildWhere(
    pendingMineWhere(user),
    keyword ? titleOrDefinitionNameLike(keyword) : undefined,
    definitionId !== undefined ? eq(workflowInstances.definitionId, definitionId) : undefined,
    priority ? eq(workflowInstances.priority, priority) : undefined,
    overdue ? sql`${workflowTasks.slaDeadline} <= now()` : undefined,
  );
  const [[{ total }], rows] = await Promise.all([
    db
      // 待办总数按任务行计数，与列表一致；同一实例的并行待办不能去重。
      // keyword 条件引用 workflowDefinitions.name，计数查询须同样联表
      .select({ total: count() })
      .from(workflowTasks)
      .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
      .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
      .where(where),
    withPagination(
      db.select({
        inst: pendingInstanceColumns,
        flowData: pendingFlow,
        formData: sql`CASE WHEN ${pendingNeedsForm} OR (${pendingHasSummary}) THEN ${formData} END`.mapWith(formData),
        formSnapshot: sql`CASE WHEN (${pendingHasSummary}) THEN ${formSnapshot} END`.mapWith(formSnapshot),
        customAction: sql<boolean>`coalesce(${definitionSnapshot}#>>'{customForm,actionComponent}', '') <> ''`,
        definitionName: workflowDefinitions.name,
        initiatorName: users.nickname,
        initiatorAvatar: users.avatar,
        task: { id: workflowTasks.id, nodeType: workflowTasks.nodeType, nodeKey: workflowTasks.nodeKey,
          nodeName: workflowTasks.nodeName, taskKind: workflowTasks.taskKind, activationId: workflowTasks.activationId,
          delegatedFromId: workflowTasks.delegatedFromId, delegationMode: workflowTasks.delegationMode, slaDeadline: workflowTasks.slaDeadline },
      }).from(workflowTasks)
        .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
        .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
        .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
        .where(where)
        .orderBy(...(query.sortBy === 'priority'
          ? [query.sortOrder === 'asc' ? asc(priorityValueOrder) : desc(priorityValueOrder), desc(workflowTasks.createdAt), desc(workflowTasks.id)]
          : query.sortBy
            ? [query.sortOrder === 'asc' ? asc(workflowTasks.createdAt) : desc(workflowTasks.createdAt), desc(workflowTasks.id)]
            : [priorityRankOrder, desc(workflowTasks.createdAt), desc(workflowTasks.id)]))
        .$dynamic(),
      page, pageSize,
    ),
  ]);
  // 规则委托的任务批量补委托人昵称（待办列表「代 xxx」标识）
  const [activeNodeKeys, delegatorNames] = await Promise.all([
    loadActiveNodeKeysByInstance(rows.map(row => row.inst.id)),
    resolveUserNames(rows.map(row => row.task.delegatedFromId)),
  ]);
  return {
    list: rows.map((r) => {
      const flow = r.flowData ?? undefined;
      const node = flow?.nodes.find((n) => n.data.key === r.task.nodeKey)?.data;
      const pendingSignaturePolicy = node?.signaturePolicy ?? 'none';
      // 紧邻下一节点为「审批人自选」的任务无法批量审批（需逐个指定下一节点审批人），列表提前标注
      const requiresIndividual = r.customAction || pendingSignaturePolicy === 'handwritten'
        || node?.actionButtons?.approve?.uploadMode === 'required'
        || (!!flow && flow.nodes.some(candidate => candidate.data.assigneeType === 'approverSelect')
          && findNextApproverSelectNodes(flow, r.task.nodeKey, { formData: (r.formData ?? {}) as Record<string, unknown> }).length > 0);
      const sla = computeTaskSla(r.task.slaDeadline);
      const summary = resolveInstanceSummary(r, flow);
      const pendingDelegatedFromName = r.task.delegatedFromId ? (delegatorNames.get(r.task.delegatedFromId) ?? `#${r.task.delegatedFromId}`) : null;
      const requirements = workflowApprovalRequirements(node, requiresIndividual);
      return { ...mapInstanceListItem({ ...r.inst, flowData: flow ?? null }, { ...r, currentNodeKeys: activeNodeKeys.get(r.inst.id) }), pendingTaskId: r.task.id, pendingTaskNodeType: r.task.nodeType ?? null, pendingTaskNodeKey: r.task.nodeKey, pendingTaskNodeName: r.task.nodeName, pendingTaskKind: r.task.taskKind, pendingActivationId: r.task.activationId, canQuickApprove: requirements.canQuickApprove, canBatchApprove: requirements.canBatchApprove, pendingOpinionRequired: requirements.opinionRequired, pendingSignaturePolicy, requiresIndividual, summary, pendingDelegatedFromName, pendingDelegationMode: r.task.delegationMode ?? null, ...sla };
    }),
    total: Number(total),
    page,
    pageSize,
  };
}

/** G1 抄送我的：nodeType=ccNode 且 assigneeId=当前用户的任务对应的实例 */
export async function listMyCc(query: QueryOutputOf<typeof workflowInstanceContract.ccMine>) {
  const user = currentUser();
  const { page, pageSize, keyword } = query;
  const where = buildWhere(
    eq(workflowTasks.assigneeId, user.userId),
    eq(workflowTasks.nodeType, 'ccNode'),
    tenantCondition(workflowInstances, user),
    keyword ? titleOrDefinitionNameLike(keyword) : undefined,
    query.definitionId !== undefined ? eq(workflowInstances.definitionId, query.definitionId) : undefined,
    query.priority ? eq(workflowInstances.priority, query.priority) : undefined,
  );
  const { total, rows } = await queryTaskJoinedInstancePage({ where, orderBy: query.sortBy
    ? (query.sortOrder === 'asc' ? asc(workflowTasks.createdAt) : desc(workflowTasks.createdAt))
    : desc(workflowTasks.id), page, pageSize });
  const activeNodeKeys = await loadActiveNodeKeysByInstance(rows.map((row) => row.inst.id));
  return {
    list: rows.map((r) => mapInstance(r.inst, {
      definitionName: r.definitionName,
      initiatorName: r.initiatorName,
      initiatorAvatar: r.initiatorAvatar,
      currentNodeKeys: activeNodeKeys.get(r.inst.id),
      ccTaskId: r.task.id,
      ccReadAt: r.task.ccReadAt,
      // 按 CC 任务创建时间表示送达时间，以涵盖运行中补抄送。
      ccDeliveredAt: r.task.createdAt,
    })),
    total,
    page,
    pageSize,
  };
}

/** G1/T1-2 抄送未读数：当前用户 ccNode 任务中 ccReadAt 为空的数量 */
export async function countMyCcUnread(): Promise<number> {
  const user = currentUser();
  const [{ total }] = await db
    .select({ total: count() })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .where(buildWhere(
      eq(workflowTasks.assigneeId, user.userId),
      eq(workflowTasks.nodeType, 'ccNode'),
      sql`${workflowTasks.ccReadAt} is null`,
      tenantCondition(workflowInstances, user),
    ));
  return Number(total);
}

/** 待我审批总数：菜单角标与实时提醒使用（与 listPendingMine 同源过滤条件） */
export async function countPendingMine(): Promise<number> {
  const user = currentUser();
  const [{ total }] = await db
    .select({ total: count() })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .where(pendingMineWhere(user));
  return Number(total);
}

/** 我发起的实例按状态计数（草稿 / 退回 / 审批中等，与 listMyInstances 的 status 筛选同源） */
async function countMyInstancesByStatus(user: ReturnType<typeof currentUser>, status: (typeof WORKFLOW_INSTANCE_STATUSES)[number]): Promise<number> {
  return db.$count(workflowInstances, buildWhere(
    eq(workflowInstances.initiatorId, user.userId),
    eq(workflowInstances.status, status),
    tenantCondition(workflowInstances, user),
  ));
}

/** 待我协办：consultee = 我且尚未回复（与 listMyConsults?status=pending 同源） */
async function countMyPendingConsults(user: ReturnType<typeof currentUser>): Promise<number> {
  return db.$count(workflowTaskConsults, buildWhere(
    eq(workflowTaskConsults.consulteeId, user.userId),
    eq(workflowTaskConsults.status, 'pending'),
    tenantCondition(workflowTaskConsults, user),
  ));
}

/**
 * 待我审批中已超时的任务数：超时阈值在节点配置（定义快照）里，无法下推到 SQL，
 * 取我的待办任务 + 所属实例快照后按 computeTaskSla 逐条求值（个人待办规模小）。
 */
async function countMyOverduePending(user: ReturnType<typeof currentUser>): Promise<number> {
  const [row] = await db.select({ count: count() }).from(workflowTasks).innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id)).where(buildWhere(pendingMineWhere(user), sql`${workflowTasks.slaDeadline} <= now()`));
  return row.count;
}

/**
 * 发起工作台概览：七项计数一次返回。每项与其对应列表 / 角标接口同源，
 * 并按该列表的权限门控——缺权限的项返回 null，前端据此不渲染卡片。
 */
export async function getWorkbenchSummary(): Promise<WorkflowWorkbenchSummary> {
  const user = currentUser();
  const [canHandle, canList, canCreate] = await Promise.all([
    hasPermission('workflow:task:list', 'workflow:task:handle'),
    hasPermission('workflow:instance:list'),
    hasPermission('workflow:instance:create'),
  ]);
  const gated = <T>(allowed: boolean, load: () => Promise<T>): Promise<T | null> => (allowed ? load() : Promise.resolve(null));
  const [pending, pendingOverdue, consultsPending, ccUnread, myReturned, myDrafts, myRunning] = await Promise.all([
    gated(canHandle, countPendingMine),
    gated(canHandle, () => countMyOverduePending(user)),
    gated(canHandle, () => countMyPendingConsults(user)),
    gated(canList, countMyCcUnread),
    gated(canCreate, () => countMyInstancesByStatus(user, 'returned')),
    gated(canCreate, () => countMyInstancesByStatus(user, 'draft')),
    gated(canList, () => countMyInstancesByStatus(user, 'running')),
  ]);
  return { pending, pendingOverdue, consultsPending, ccUnread, myReturned, myDrafts, myRunning };
}

/** T2-2 关联审批单候选：当前用户可见（本人发起或参与）的非草稿实例，供 relation 字段检索 */
export async function listRelationOptions(query: QueryOutputOf<typeof workflowInstanceContract.relationOptions>) {
  const user = currentUser();
  const { definitionId, keyword, limit } = query;
  const participantSub = db.select({ id: workflowTasks.instanceId }).from(workflowTasks)
    .where(eq(workflowTasks.assigneeId, user.userId));
  const rows = await db.select({ inst: workflowInstances, definitionName: workflowDefinitions.name })
    .from(workflowInstances)
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .where(buildWhere(
      sql`${workflowInstances.status} <> 'draft'`,
      or(eq(workflowInstances.initiatorId, user.userId), inArray(workflowInstances.id, participantSub))!,
      tenantCondition(workflowInstances, user),
      definitionId ? eq(workflowInstances.definitionId, definitionId) : undefined,
      keywordCondition(keyword, [workflowInstances.title, workflowInstances.serialNo], 'ilike'),
    ))
    .orderBy(desc(workflowInstances.id))
    .limit(limit ?? 20);
  return rows.map((r) => ({
    instanceId: r.inst.id,
    title: r.inst.title,
    serialNo: r.inst.serialNo ?? null,
    definitionName: r.definitionName ?? null,
    status: r.inst.status,
    createdAt: formatDateTime(r.inst.createdAt),
  }));
}

/** G2 已办：当前用户处理过（approved/rejected）的任务对应的实例 */
export async function listMyHandled(query: QueryOutputOf<typeof workflowInstanceContract.handledMine>) {
  const user = currentUser();
  const { page, pageSize, keyword } = query;
  const where = buildWhere(
    eq(workflowTasks.assigneeId, user.userId),
    inArray(workflowTasks.status, ['approved', 'rejected']),
    tenantCondition(workflowInstances, user),
    keyword ? titleOrDefinitionNameLike(keyword) : undefined,
    query.definitionId !== undefined ? eq(workflowInstances.definitionId, query.definitionId) : undefined,
    query.priority ? eq(workflowInstances.priority, query.priority) : undefined,
  );
  const { total, rows } = await queryTaskJoinedInstancePage({ where, orderBy: query.sortBy
    ? (query.sortOrder === 'asc' ? asc(workflowTasks.actionAt) : desc(workflowTasks.actionAt))
    : desc(workflowTasks.actionAt), page, pageSize });
  const activeNodeKeys = await loadActiveNodeKeysByInstance(rows.map((row) => row.inst.id));
  const instanceIds = [...new Set(rows.map((row) => row.inst.id))];
  const activations = instanceIds.length === 0 ? [] : await db.select({
    instanceId: workflowTasks.instanceId,
    nodeKey: workflowTasks.nodeKey,
    activationId: workflowTasks.activationId,
    firstTaskId: min(workflowTasks.id),
  }).from(workflowTasks)
    .where(inArray(workflowTasks.instanceId, instanceIds))
    .groupBy(workflowTasks.instanceId, workflowTasks.nodeKey, workflowTasks.activationId)
    .orderBy(asc(min(workflowTasks.id)));
  const rounds = workflowTaskActivationRounds(activations);
  return {
    list: rows.map((r): WorkflowHandledInstanceItem => ({ ...mapInstance(r.inst, {
      definitionName: r.definitionName,
      initiatorName: r.initiatorName,
      initiatorAvatar: r.initiatorAvatar,
      currentNodeKeys: activeNodeKeys.get(r.inst.id),
      myTaskStatus: r.task.status,
      myActionAt: r.task.actionAt,
    }), handledTask: {
      id: r.task.id,
      nodeKey: r.task.nodeKey,
      nodeName: r.task.nodeName,
      nodeType: r.task.nodeType,
      activationId: r.task.activationId,
      round: rounds.get(workflowTaskActivationKey(r.task))!,
      status: r.task.status as 'approved' | 'rejected',
      actionAt: formatNullableDateTime(r.task.actionAt),
      decision: r.task.decision ?? null,
    } })),
    total,
    page,
    pageSize,
  };
}

export async function listAllInstances(query: QueryOutputOf<typeof workflowInstanceContract.monitor>) {
  const user = currentUser();
  const { page, pageSize, status, keyword, categoryId, definitionId, initiatorKeyword, priority } = query;
  const tc = tenantCondition(workflowInstances, user);
  // T2-3 数据权限：按发起人部门限制非超管可见的实例范围
  const scopeCond = await getDataScopeCondition({
    currentUserId: user.userId,
    deptColumn: users.departmentId,
    ownerColumn: workflowInstances.initiatorId,
  });
  const where = buildWhere(
    tc,
    scopeCond,
    status ? eq(workflowInstances.status, status) : undefined,
    keywordCondition(keyword, [workflowInstances.title, workflowDefinitions.name], 'ilike'),
    categoryId !== undefined ? eq(workflowDefinitions.categoryId, categoryId) : undefined,
    definitionId !== undefined ? eq(workflowInstances.definitionId, definitionId) : undefined,
    keywordCondition(initiatorKeyword, [users.nickname], 'ilike'),
    priority ? eq(workflowInstances.priority, priority) : undefined,
  );
  const statWhere = buildWhere(tc, scopeCond, keywordCondition(keyword, [workflowInstances.title, workflowDefinitions.name], 'ilike'), categoryId !== undefined ? eq(workflowDefinitions.categoryId, categoryId) : undefined, definitionId !== undefined ? eq(workflowInstances.definitionId, definitionId) : undefined, keywordCondition(initiatorKeyword, [users.nickname], 'ilike'), priority ? eq(workflowInstances.priority, priority) : undefined);
  const [statRows, [{ total }], rows] = await Promise.all([
    db.select({ status: workflowInstances.status, cnt: count() })
      .from(workflowInstances)
      .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(statWhere)
      .groupBy(workflowInstances.status),
    db.select({ total: count() })
      .from(workflowInstances)
      .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
      .leftJoin(workflowCategories, eq(workflowDefinitions.categoryId, workflowCategories.id))
      .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
      .where(where),
    withPagination(
      db.select({
        inst: workflowInstances,
        definitionName: workflowDefinitions.name,
        categoryId: workflowDefinitions.categoryId,
        categoryName: workflowCategories.name,
        initiatorName: users.nickname,
        initiatorAvatar: users.avatar,
      })
        .from(workflowInstances)
        .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
        .leftJoin(workflowCategories, eq(workflowDefinitions.categoryId, workflowCategories.id))
        .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
        .where(where)
        .orderBy(priorityRankOrder, ...(query.sortBy
          ? [query.sortOrder === 'asc' ? asc(workflowInstances.createdAt) : desc(workflowInstances.createdAt)]
          : []), desc(workflowInstances.id))
        .$dynamic(),
      page, pageSize,
    ),
  ]);
  const stats: Record<string, number> = { total: 0, draft: 0, running: 0, suspended: 0, returned: 0, approved: 0, rejected: 0, withdrawn: 0, cancelled: 0 };
  for (const r of statRows) {
    stats[r.status] = r.cnt;
    stats.total += r.cnt;
  }
  const activeNodeKeys = await loadActiveNodeKeysByInstance(rows.map((row) => row.inst.id));
  return {
    stats,
    list: rows.map((r) => mapInstance(r.inst, { ...r, currentNodeKeys: activeNodeKeys.get(r.inst.id) })),
    total,
    page,
    pageSize,
  };
}

/**
 * 读侧 formData 字段脱敏：按查看者相对本实例的身份收集其可依据的字段权限映射
 * （发起人 → start 节点 fieldPermissions；参与人 → 其任务节点 fieldPermissions 并集），
 * 仅当字段在**所有**相关映射中均为 hidden 时才剔除。
 *
 * 兼容边界（保守语义，不破坏既有流程）：
 * - 任一相关节点未配置 fieldPermissions → 返回全量（未启用字段权限的流程完全不受影响）；
 * - 查看者与任何节点无关（如子流程祖先发起人）→ 返回全量；
 * - 监控管理员/超管在调用方短路，不进入本函数。
 */
export { sanitizeDetailFormDataForViewer } from '../workflow-form-access';

export async function getInstanceDetail(id: number) {
  return loadInstanceDetail(id);
}

/** 仅业务 Service 在完成本域对象授权后调用；实例必须匹配当前业务键。 */
export async function getBusinessInstanceDetail(id: number, bizType: string, bizId: string) {
  return loadInstanceDetail(id, { bizType, bizId });
}

async function loadInstanceDetail(id: number, business?: { bizType: string; bizId: string }) {
  const user = currentUser();
  const row = requireRow(await db.query.workflowInstances.findFirst({
    where: buildWhere(eq(workflowInstances.id, id), tenantCondition(workflowInstances, user)),
    with: {
      definition: { columns: { name: true } },
      initiator: { columns: { nickname: true, avatar: true } },
      tasks: {
        with: { assignee: { columns: { nickname: true, avatar: true } } },
        orderBy: workflowTasks.id,
      },
    },
  }), '流程实例不存在');
  if (business && (row.bizType !== business.bizType || row.bizId !== business.bizId)) {
    throw new HTTPException(404, { message: '该审批实例不属于当前业务记录' });
  }
  const isInitiator = row.initiatorId === user.userId;
  const isAssignee = row.tasks.some((t) => t.assigneeId === user.userId || t.originalAssigneeId === user.userId || t.delegatedFromId === user.userId);
  const createdGroupNodes = await db.select({ nodeKey: workflowNodeActivations.nodeKey }).from(workflowSignGroups)
    .innerJoin(workflowNodeActivations, eq(workflowSignGroups.activationId, workflowNodeActivations.id))
    .where(and(eq(workflowNodeActivations.instanceId, row.id), eq(workflowSignGroups.createdBy, user.userId)));
  // 流程监控详情同时应用租户与发起人数据范围；参与者访问保持独立，
  // 与「全局流程实例列表」权限口径一致（列表能看到却打不开详情属契约断裂）
  const isMonitor = (isSuperAdmin(user) || (await getUserPermissions(user.userId)).includes('workflow:instance:monitor'))
    && await canMonitorWorkflowInstance(id);
  let allowed = !!business || isInitiator || isAssignee || isMonitor || createdGroupNodes.length > 0;
  if (!allowed && row.parentInstanceId) {
    // 子流程实例：若用户是任一祖先实例的发起人，允许查看（支持嵌套子流程）
    let pid: number | null = row.parentInstanceId;
    for (let i = 0; i < 10 && pid; i++) {
      const [anc]: Array<{ initiatorId: number; parentInstanceId: number | null }> = await db
        .select({ initiatorId: workflowInstances.initiatorId, parentInstanceId: workflowInstances.parentInstanceId })
        .from(workflowInstances).where(eq(workflowInstances.id, pid)).limit(1);
      if (!anc) break;
      if (anc.initiatorId === user.userId) { allowed = true; break; }
      pid = anc.parentInstanceId;
    }
  }
  if (!allowed) throw new HTTPException(403, { message: '无权查看' });
  const snapshot = row.definitionSnapshot;
  // 转办明细 / 子实例 / 评论 / 征询相互独立，权限判定通过后并行加载
  const [transfersByTask, childRows, comments, consults, approvalActivations] = await Promise.all([
    loadInstanceTransfersByTask(id),
    db.select({
      id: workflowInstances.id,
      title: workflowInstances.title,
      status: workflowInstances.status,
      parentTaskId: workflowInstances.parentTaskId,
      createdAt: workflowInstances.createdAt,
    }).from(workflowInstances)
      .where(eq(workflowInstances.parentInstanceId, id))
      .orderBy(workflowInstances.id),
    loadInstanceCommentsForDetail(id, row.tenantId),
    loadInstanceConsultsForDetail(id),
    loadApprovalActivations(db, id, user.userId, isMonitor || (await getUserPermissions(user.userId)).includes('workflow:instance:cancel')),
  ]);
  const tasks = row.tasks.map((t) => {
    const cfg = snapshot?.flowData?.nodes.find((n) => n.data.key === t.nodeKey)?.data;
    const actionButtons = cfg?.actionButtons;
    const signaturePolicy = cfg?.signaturePolicy ?? 'none';
    const slot = approvalActivations.flatMap((entry) => entry.slots).find((entry) => entry.id === t.slotId);
    const position = approvalActivations.flatMap((entry) => entry.signGroups).find((entry) => entry.id === slot?.groupId)?.position ?? null;
    return mapTask(t, t.assignee?.nickname, t.assignee?.avatar, actionButtons ?? null, signaturePolicy, transfersByTask.get(t.id) ?? null, position);
  });
  const taskNodeKeyById = new Map(row.tasks.map((t) => [t.id, t.nodeKey]));
  const childInstances = childRows.map((c) => ({
    id: c.id,
    title: c.title,
    status: c.status,
    parentTaskId: c.parentTaskId,
    parentTaskNodeKey: c.parentTaskId != null ? (taskNodeKeyById.get(c.parentTaskId) ?? null) : null,
    createdAt: formatDateTime(c.createdAt),
  }));
  // 读侧字段脱敏：非监控身份按查看者的节点字段权限剔除 hidden 字段（配置缺失时全量，兼容旧流程）
  const sanitizedRow = isMonitor ? row : { ...row, formData: sanitizeDetailFormDataForViewer({ ...row,
    additionalViewerNodeKeys: createdGroupNodes.map((node) => node.nodeKey),
  }, user.userId) };
  const draftIntent = row.initiatorId === user.userId ? row.draftIntent : null;
  // Tokens are the execution frontier; task rows may describe earlier rounds or non-blocking CC.
  let predictedPath: ReturnType<typeof predictRemainingPath> | null = null;
  if ((row.status === 'running' || row.status === 'suspended') && snapshot?.flowData) {
    const activeTokens = await db.select({ nodeKey: workflowTokens.nodeKey }).from(workflowTokens)
      .where(and(eq(workflowTokens.instanceId, id), eq(workflowTokens.status, 'active')));
    const fromKeys = [...new Set(activeTokens.map(token => token.nodeKey))];
    if (fromKeys.length > 0) {
      try {
        const starter = await buildStarterContext(row.initiatorId, row.tenantId);
        const formData = (row.formData ?? {}) as Record<string, unknown>;
        const path = predictRemainingPath(snapshot.flowData, fromKeys, formData, starter, {
          formFields: normalizeWorkflowFormSnapshot(row.formSnapshot)?.fields ?? [],
        });
        const deptTree = createDeptTree(db, row.tenantId);
        predictedPath = await enrichPredictedApprovers(path, snapshot.flowData, {
          resolve: config => resolveAssigneeIds(config, { initiatorId: row.initiatorId, tenantId: row.tenantId, instanceId: id, formData, deptTree }),
          names: resolveUserNames,
          initiatorId: row.initiatorId,
        });
      } catch { predictedPath = null; /* Read-only prediction cannot block detail retrieval. */ }
    }
  }
  return {
    ...mapInstance({ ...sanitizedRow, draftIntent }, {
      definitionName: row.definition?.name ?? null,
      initiatorName: row.initiator?.nickname ?? null,
      initiatorAvatar: row.initiator?.avatar ?? null,
      tasks,
      approvalActivations,
      childInstances,
      comments,
      consults,
      includeDefinitionSnapshot: true,
    }),
    predictedPath,
    ...(isMonitor ? { interventionPreviewToken: issueWorkflowPreview('jump', { instanceId: id }, { status: row.status, snapshot: row.definitionSnapshot, tasks: row.tasks.map(t => ({ id: t.id, status: t.status, activationId: t.activationId })) }) } : {}),
  };
}

// ─── 任务级全局监控（运维视角，Tab「任务监控」）──────────────────────────────

/** 未终态任务优先展示（pending > waiting > 其余），组内按任务创建时间倒序 */
const taskMonitorOrder = sql`CASE ${workflowTasks.status} WHEN 'pending' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END`;

/**
 * 全局任务监控列表：跨实例的任务粒度读模型（节点/处理人/审批状态/意见/停留时长）。
 * 与实例监控（listAllInstances）同权限口径：租户隔离 + 按发起人部门的数据权限。
 * stats 为口径内任务状态分布（不受筛选影响，供状态卡切换筛选，与实例监控一致）。
 */
export async function listAllTasks(query: QueryOutputOf<typeof workflowTaskContract.taskMonitor>) {
  const user = currentUser();
  const { page, pageSize, status, nodeType, keyword, assigneeKeyword, definitionId, instanceId, startTime, endTime, stuckMinutes } = query;
  const assignee = alias(users, 'wf_task_assignee');

  const tc = tenantCondition(workflowInstances, user);
  const scopeCond = await getDataScopeCondition({
    currentUserId: user.userId,
    deptColumn: users.departmentId,
    ownerColumn: workflowInstances.initiatorId,
  });

  const where = buildWhere(
    tc,
    scopeCond,
    status ? eq(workflowTasks.status, status) : undefined,
    query.view === 'actionable' ? and(eq(workflowInstances.status, 'running'), eq(workflowTasks.status, 'pending'), eq(workflowTasks.taskKind, 'approval')) : query.view === 'waiting' ? eq(workflowTasks.status, 'waiting') : query.view === 'suspended' ? and(eq(workflowInstances.status, 'suspended'), inArray(workflowTasks.status, ['pending', 'waiting'])) : undefined,
    nodeType ? eq(workflowTasks.nodeType, nodeType) : undefined,
    keyword ? titleOrDefinitionNameLike(keyword) : undefined,
    keywordCondition(assigneeKeyword, [assignee.nickname, assignee.username], 'ilike'),
    definitionId !== undefined ? eq(workflowInstances.definitionId, definitionId) : undefined,
    instanceId !== undefined ? eq(workflowTasks.instanceId, instanceId) : undefined,
    ...dateRangeConditions(workflowTasks.createdAt, startTime, endTime),
    // 卡住任务筛选 = 未终态 + 创建时间早于阈值，两条件成对出现
    ...(stuckMinutes !== undefined && stuckMinutes > 0
      ? [inArray(workflowTasks.status, ['pending', 'waiting']), lte(workflowTasks.createdAt, new Date(Date.now() - stuckMinutes * 60_000))]
      : []),
  );

  const buildBase = () => db
    .select({
      task: workflowTasks,
      instanceTitle: workflowInstances.title,
      instanceStatus: workflowInstances.status,
      instanceCreatedAt: workflowInstances.createdAt,
      priority: workflowInstances.priority,
      serialNo: workflowInstances.serialNo,
      definitionId: workflowInstances.definitionId,
      definitionName: workflowDefinitions.name,
      assigneeName: assignee.nickname,
      assigneeAvatar: assignee.avatar,
      initiatorName: users.nickname,
      initiatorAvatar: users.avatar,
    })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
    .leftJoin(assignee, eq(workflowTasks.assigneeId, assignee.id));

  const countQuery = db
    .select({ total: count() })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .leftJoin(workflowDefinitions, eq(workflowInstances.definitionId, workflowDefinitions.id))
    .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
    .leftJoin(assignee, eq(workflowTasks.assigneeId, assignee.id))
    .where(where);

  const statsQuery = db
    .select({ status: workflowTasks.status, cnt: count() })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .leftJoin(users, eq(workflowInstances.initiatorId, users.id))
    .where(buildWhere(tc, scopeCond))
    .groupBy(workflowTasks.status);

  const [statRows, [{ total }], rows] = await Promise.all([
    statsQuery,
    countQuery,
    withPagination(
      buildBase().where(where).orderBy(taskMonitorOrder, desc(workflowTasks.id)).$dynamic(),
      page, pageSize,
    ),
  ]);

  const stats: Record<string, number> = { total: 0, pending: 0, waiting: 0, approved: 0, rejected: 0, skipped: 0 };
  for (const r of statRows) {
    stats[r.status] = Number(r.cnt);
    stats.total += Number(r.cnt);
  }

  const now = Date.now();
  return {
    stats,
    list: rows.map((r) => {
      const t = r.task;
      const stayedSec = t.status === 'pending' || t.status === 'waiting'
        ? Math.max(0, Math.floor((now - t.createdAt.getTime()) / 1000))
        : t.actionAt
          ? Math.max(0, Math.floor((t.actionAt.getTime() - t.createdAt.getTime()) / 1000))
          : null;
      // 处理意见来源：非审批/办理节点（延迟/触发器/子流程/抄送）与 skipped 清场留痕、
      // 以及无处理人的自动任务（同人跳过/空审批人自动通过）均为引擎写入；其余为人工意见
      const commentSource: 'user' | 'system' | null = !t.comment
        ? null
        : (t.nodeType !== 'approve' && t.nodeType !== 'handler') || t.status === 'skipped' || t.assigneeId == null
          ? 'system'
          : 'user';
      return {
        id: t.id,
        instanceId: t.instanceId,
        instanceTitle: r.instanceTitle,
        instanceStatus: r.instanceStatus,
        instanceCreatedAt: formatDateTime(r.instanceCreatedAt),
        priority: r.priority ?? null,
        serialNo: r.serialNo ?? null,
        definitionId: r.definitionId ?? null,
        definitionName: r.definitionName ?? null,
        nodeKey: t.nodeKey,
        nodeName: t.nodeName,
        nodeType: t.nodeType ?? null,
        status: t.status,
        assigneeId: t.assigneeId ?? null,
        assigneeName: r.assigneeName ?? null,
        assigneeAvatar: r.assigneeAvatar ?? null,
        initiatorName: r.initiatorName ?? null,
        initiatorAvatar: r.initiatorAvatar ?? null,
        createdAt: formatDateTime(t.createdAt),
        actionAt: formatNullableDateTime(t.actionAt),
        stayedSec,
        comment: t.comment ?? null,
        commentSource,
      };
    }),
    total: Number(total),
    page,
    pageSize,
  };
}
