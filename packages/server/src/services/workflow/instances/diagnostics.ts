import { workflowMonitorScope } from '../workflow-access';
import { issueWorkflowPreview } from '../operation-preview';
import { WORKFLOW_JOB_TYPE_LABELS as JOB_TYPE_LABELS } from '@zenith/shared/workflow';
// ─── 运行时诊断、执行轨迹与引擎解释（拆分自 workflow-instances.service.ts）───
import { formatDateTime, formatNullableDateTime } from '../../../lib/datetime';
import { eq, and, desc, inArray } from 'drizzle-orm';
import { db } from '../../../db';
import {
  workflowJobs,
  workflowJobExecutions,
  workflowInstances,
  workflowTasks,
  workflowTokens,
  eventOutbox,
  eventConsumerDeliveries,
} from '../../../db/schema';
import type {
  WorkflowDefinitionSnapshot,
  WorkflowInstance,
  WorkflowRuntimeDiagnostics,
  WorkflowRuntimeIssue,
  WorkflowRuntimeOutboxEvent,
  WorkflowTriggerExecution,
  WorkflowInstanceTrace,
  WorkflowEngineExplanation,
  WorkflowEngineExplanationBlocker,
  WorkflowEngineTraceEntry,
  WorkflowJobType,
  WorkflowExecutionToken,
  WorkflowExecutionTokenView,
} from '@zenith/shared/workflow';
import { mapInstance, mapTask } from './mapping';
import { mapTriggerExecution } from '../workflow-trigger-executions.service';
import { requireRow } from '../../../lib/db-assert';
import { jobExecutionsWithJob } from '../workflow-job-execution-helpers';

async function instanceDiagnosticWhere(id: number) {
  return and(eq(workflowInstances.id, id), await workflowMonitorScope());
}

function mapRuntimeOutboxEvent(row: {
  event: typeof eventOutbox.$inferSelect;
  delivery: typeof eventConsumerDeliveries.$inferSelect;
}): WorkflowRuntimeOutboxEvent {
  const { event, delivery } = row;
  return {
    id: delivery.id,
    eventId: event.eventId,
    eventType: event.eventType + ' / ' + delivery.consumerKey,
    taskId: (event.payload.task as { id?: number } | undefined)?.id ?? null,
    status: delivery.status === 'dead' ? 'failed' : delivery.status === 'running' ? 'processing' : delivery.status,
    attempts: delivery.attempts,
    errorMessage: delivery.lastError,
    nextRetryAt: ['pending', 'retrying'].includes(delivery.status) ? formatDateTime(delivery.runAt) : null,
    processedAt: formatNullableDateTime(delivery.finishedAt),
    createdAt: formatDateTime(event.occurredAt),
  };
}

function buildRuntimeIssues(input: {
  inst: typeof workflowInstances.$inferSelect;
  tasks: ReturnType<typeof mapTask>[];
  triggerExecutions: WorkflowTriggerExecution[];
  outboxEvents: WorkflowRuntimeOutboxEvent[];
  jobs: (typeof workflowJobs.$inferSelect)[];
  tokens: WorkflowExecutionToken[];
}): WorkflowRuntimeIssue[] {
  const issues: WorkflowRuntimeIssue[] = [];
  const activeTasks = input.tasks.filter((task) => task.status === 'pending' || task.status === 'waiting');
  if (input.inst.status === 'running' && activeTasks.length === 0) {
    issues.push({
      severity: 'critical',
      source: 'instance',
      title: '运行中实例没有活动任务',
      description: '实例状态仍为 running，但没有 pending/waiting 任务，可能存在推进中断或状态未回写。',
    });
  }
  // 死锁检测：running 实例只剩 waiting 任务且全部不具备任何唤醒来源（外部回调 / 触发器 / 子流程汇聚 /
  // 同节点仍有可推进的 pending 任务），说明没有任何路径能再推进该实例
  if (input.inst.status === 'running' && activeTasks.length > 0 && !activeTasks.some((t) => t.status === 'pending')) {
    const pendingNodeKeys = new Set(input.tasks.filter((t) => t.status === 'pending').map((t) => t.nodeKey));
    const stuckWaiting = activeTasks.filter(
      (t) =>
        !t.externalCallbackId &&
        t.nodeType !== 'trigger' &&
        t.nodeType !== 'subProcess' &&
        t.nodeType !== 'delay' &&
        !pendingNodeKeys.has(t.nodeKey),
    );
    if (stuckWaiting.length === activeTasks.length) {
      issues.push({
        severity: 'critical',
        source: 'instance',
        title: '等待任务无法被唤醒（疑似死锁）',
        description: `实例仅剩 ${stuckWaiting.length} 个 waiting 任务（${stuckWaiting.map((t) => `「${t.nodeName}」`).join('、')}），且不存在外部回调、触发器、子流程或同节点 pending 任务等任何唤醒来源。可使用「强制跳转」解卡，并排查加签/委派组合路径。`,
      });
    }
  }
  // 外部审批 / 触发器作业失败（workflow_jobs）
  for (const job of input.jobs) {
    if (job.status !== 'failed' && job.status !== 'dead') continue;
    if (job.taskId && !activeTasks.some((task) => task.id === job.taskId)) continue;
    if (job.jobType === 'external_dispatch') {
      issues.push({
        severity: 'critical',
        source: 'task',
        taskId: job.taskId ?? undefined,
        nodeKey: job.nodeKey ?? undefined,
        title: '外部审批分派失败',
        description: job.lastError ?? '外部审批作业失败，需要检查外部审批配置或人工介入。',
      });
    } else if (job.jobType === 'trigger_dispatch') {
      issues.push({
        severity: 'critical',
        source: 'trigger',
        taskId: job.taskId ?? undefined,
        nodeKey: job.nodeKey ?? undefined,
        title: '触发器执行失败',
        description: job.lastError ?? '触发器作业已失败，流程仍在等待该节点。',
      });
    }
  }
  for (const task of input.tasks) {
    if (task.status !== 'pending' && task.status !== 'waiting') continue;
    if (
      task.nodeType === 'trigger' &&
      task.status === 'waiting' &&
      !input.triggerExecutions.some((item) => item.taskId === task.id)
    ) {
      issues.push({
        severity: 'warning',
        source: 'trigger',
        taskId: task.id,
        nodeKey: task.nodeKey,
        title: '触发器暂无执行记录',
        description:
          '等待中的 trigger 任务未发现执行记录，可关注事件派发是否重放失败或 dispatch 状态是否仍为 pending。',
      });
    }
  }
  for (const event of input.outboxEvents) {
    if (event.status === 'failed') {
      issues.push({
        severity: 'critical',
        source: 'outbox',
        taskId: event.taskId,
        title: '事件派发失败',
        description: event.errorMessage ?? `事件 ${event.eventType} 已失败，请检查订阅者或事件处理日志。`,
      });
    } else if (event.status === 'pending' || event.status === 'retrying') {
      issues.push({
        severity: 'warning',
        source: 'outbox',
        taskId: event.taskId,
        title: '事件派发待处理',
        description: `事件 ${event.eventType} 当前为 ${event.status}，attempts=${event.attempts}。`,
      });
    }
  }
  // Token 一致性诊断（显式执行 Token 模型）
  const activeTokens = input.tokens.filter((t) => t.status === 'active');
  if (input.inst.status === 'running' && activeTokens.length === 0) {
    issues.push({
      severity: 'critical',
      source: 'token',
      title: '运行中实例无活动执行 Token',
      description: 'running 实例没有任何 active token，执行路径可能中断（旧实例未接入 token 模型或推进异常）。',
    });
  }
  const tokenFrontierTaskKeys = new Set(activeTasks.map((t) => t.nodeKey));
  for (const tk of activeTokens) {
    if (tk.parkedAtJoin) continue; // parked join token 无对应任务，属正常等待
    if (!tokenFrontierTaskKeys.has(tk.nodeKey)) {
      issues.push({
        severity: 'warning',
        source: 'token',
        nodeKey: tk.nodeKey,
        title: 'Token 与任务不一致',
        description: `节点「${tk.nodeName ?? tk.nodeKey}」存在 active token 但无 pending/waiting 任务，可能状态漂移。`,
      });
    }
  }
  // 反向校验：活动任务所在节点必须有 active token，否则该任务提交时会因「节点缺少执行 Token」失败
  const activeTokenNodeKeys = new Set(activeTokens.map((t) => t.nodeKey));
  const orphanNodeKeys = new Set<string>();
  for (const task of activeTasks) {
    if (activeTokenNodeKeys.has(task.nodeKey) || orphanNodeKeys.has(task.nodeKey)) continue;
    orphanNodeKeys.add(task.nodeKey);
    issues.push({
      severity: 'critical',
      source: 'token',
      taskId: task.id,
      nodeKey: task.nodeKey,
      title: '活动任务缺少执行 Token',
      description: `节点「${task.nodeName ?? task.nodeKey}」存在待处理任务但没有 active token，任务提交将失败。多因历史清场不完整产生孤儿任务，可使用「强制跳转」重置执行位置。`,
    });
  }
  if (issues.length === 0) {
    issues.push({
      severity: 'info',
      source: 'instance',
      title: '未发现明显运行时异常',
      description: '任务状态、触发器执行、事件派发与执行 Token 未命中内置诊断规则。',
    });
  }
  return issues;
}

/** 流程定义快照 → 节点元信息（名称/类型）映射 */
function buildNodeMetaFromSnapshot(
  snapshot: WorkflowDefinitionSnapshot | null | undefined,
): Map<string, { name: string | null; type: string | undefined }> {
  const map = new Map<string, { name: string | null; type: string | undefined }>();
  const flowData = snapshot?.flowData;
  if (flowData?.nodes) {
    for (const n of flowData.nodes) map.set(n.data.key, { name: n.data.label ?? null, type: n.data.type });
  }
  return map;
}

function mapExecutionToken(
  row: typeof workflowTokens.$inferSelect,
  nodeMeta: Map<string, { name: string | null; type: string | undefined }>,
): WorkflowExecutionToken {
  const meta = nodeMeta.get(row.nodeKey);
  const branchPath = (row.branchPath ?? []) as Array<{ id: string; index: number; total: number }>;
  const isJoinNode = meta?.type === 'parallelGateway' || meta?.type === 'inclusiveGateway';
  return {
    id: row.id,
    nodeKey: row.nodeKey,
    nodeName: meta?.name ?? null,
    status: row.status,
    parkedAtJoin: row.status === 'active' && isJoinNode,
    branchPath,
    depth: branchPath.length,
    parentTokenId: row.parentTokenId,
    scopeKey: row.scopeKey ?? null,
    createdAt: formatDateTime(row.createdAt),
    consumedAt: formatNullableDateTime(row.consumedAt),
  };
}

function buildTokenView(instanceId: number, tokens: WorkflowExecutionToken[]): WorkflowExecutionTokenView {
  return {
    instanceId,
    activeCount: tokens.filter((t) => t.status === 'active' && !t.parkedAtJoin).length,
    parkedCount: tokens.filter((t) => t.parkedAtJoin).length,
    consumedCount: tokens.filter((t) => t.status === 'consumed').length,
    deadCount: tokens.filter((t) => t.status === 'dead').length,
    tokens,
    generatedAt: formatDateTime(new Date()),
  };
}

/** 实例的显式执行 Token 列表（活动路径 + 血缘，用于运行态可观测/重放） */
export async function getInstanceExecutionTokens(id: number): Promise<WorkflowExecutionTokenView> {
  const [inst] = await db
    .select({ id: workflowInstances.id, definitionSnapshot: workflowInstances.definitionSnapshot })
    .from(workflowInstances)
    .where(await instanceDiagnosticWhere(id))
    .limit(1);
  requireRow(inst, '流程实例不存在或无权查看');
  const nodeMeta = buildNodeMetaFromSnapshot(inst.definitionSnapshot);
  const rows = await db
    .select()
    .from(workflowTokens)
    .where(eq(workflowTokens.instanceId, id))
    .orderBy(workflowTokens.id);
  return {
    ...buildTokenView(
      id,
      rows.map((r) => mapExecutionToken(r, nodeMeta)),
    ),
    previewToken: issueWorkflowPreview(
      'tokens',
      { instanceId: id },
      rows.map((r) => ({ id: r.id, status: r.status, nodeKey: r.nodeKey })),
    ),
  };
}

export async function getInstanceRuntimeDiagnostics(id: number): Promise<WorkflowRuntimeDiagnostics> {
  const row = requireRow(
    await db.query.workflowInstances.findFirst({
      where: await instanceDiagnosticWhere(id),
      with: {
        definition: { columns: { name: true, categoryId: true }, with: { category: { columns: { name: true } } } },
        initiator: { columns: { nickname: true, avatar: true } },
        tasks: {
          with: { assignee: { columns: { nickname: true, avatar: true } } },
          orderBy: workflowTasks.id,
        },
      },
    }),
    '流程实例不存在或无权查看',
  );

  const snapshot = row.definitionSnapshot;
  const tasks = row.tasks.map((task) => {
    const cfg = snapshot?.flowData?.nodes.find((n) => n.data.key === task.nodeKey)?.data;
    return mapTask(
      task,
      task.assignee?.nickname,
      task.assignee?.avatar,
      cfg?.actionButtons ?? null,
      cfg?.signaturePolicy ?? 'none',
    );
  });
  const [triggerExecRows, eventJobRows, instanceJobs, tokenRows] = await Promise.all([
    jobExecutionsWithJob({ execution: workflowJobExecutions, job: workflowJobs, nodeName: workflowTasks.nodeName })
      .leftJoin(workflowTasks, eq(workflowJobs.taskId, workflowTasks.id))
      .where(and(eq(workflowJobs.instanceId, id), eq(workflowJobExecutions.jobType, 'trigger_dispatch')))
      .orderBy(desc(workflowJobExecutions.id))
      .limit(50),
    db
      .select({ event: eventOutbox, delivery: eventConsumerDeliveries })
      .from(eventConsumerDeliveries)
      .innerJoin(eventOutbox, eq(eventOutbox.id, eventConsumerDeliveries.eventId))
      .where(eq(eventOutbox.orderingKey, 'workflow:' + id))
      .orderBy(desc(eventConsumerDeliveries.id)),
    db.select().from(workflowJobs).where(eq(workflowJobs.instanceId, id)).limit(200),
    db.select().from(workflowTokens).where(eq(workflowTokens.instanceId, id)).orderBy(workflowTokens.id),
  ]);
  const triggerExecutions = triggerExecRows.map(mapTriggerExecution);
  const outboxEvents = eventJobRows.map(mapRuntimeOutboxEvent);
  const nodeMeta = buildNodeMetaFromSnapshot(row.definitionSnapshot);
  const tokens = tokenRows.map((r) => mapExecutionToken(r, nodeMeta));
  const instance = mapInstance(row, {
    definitionName: row.definition?.name ?? null,
    categoryId: row.definition?.categoryId ?? null,
    categoryName: row.definition?.category?.name ?? null,
    initiatorName: row.initiator?.nickname ?? null,
    initiatorAvatar: row.initiator?.avatar ?? null,
    tasks,
    includeDefinitionSnapshot: true,
  }) as WorkflowInstance;
  const activeTasks = tasks.filter((task) => task.status === 'pending' || task.status === 'waiting');
  return {
    instance,
    tasks,
    activeTasks,
    triggerExecutions,
    outboxEvents,
    issues: buildRuntimeIssues({ inst: row, tasks, triggerExecutions, outboxEvents, jobs: instanceJobs, tokens }),
    tokens,
    snapshot: {
      formData: (row.formData ?? null) as Record<string, unknown> | null,
      formSnapshot: row.formSnapshot ?? null,
      definitionSnapshot: row.definitionSnapshot ?? null,
    },
    generatedAt: formatDateTime(new Date()),
  };
}

function humanizeMinutes(min: number): string {
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟`;
  if (min < 1440) return `${Math.floor(min / 60)} 小时`;
  return `${Math.floor(min / 1440)} 天`;
}

function nodeActionWord(nodeType: string | null): string {
  if (nodeType === 'approve') return '审批';
  if (nodeType === 'handler') return '办理';
  return '处理';
}

function jobPayloadSuffix(jobType: WorkflowJobType, payload: unknown): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  const event = p.event as Record<string, unknown> | undefined;
  if (jobType === 'webhook_delivery' && typeof event?.type === 'string') return ` · ${event.type}`;
  return '';
}

function buildEngineExplanation(
  inst: { status: string },
  tasks: Array<{
    id: number;
    nodeName: string | null;
    nodeType: string | null;
    status: string;
    assigneeName: string | null;
    createdAt: Date;
  }>,
  jobs: Array<{
    id: number;
    jobType: WorkflowJobType;
    status: string;
    runAt: Date;
    lastError: string | null;
    nodeName: string | null;
  }>,
): WorkflowEngineExplanation {
  const now = Date.now();
  const activeTasks = tasks.filter((t) => t.status === 'pending' || t.status === 'waiting');
  const failedJobs = jobs.filter((j) => inst.status === 'running' && (j.status === 'failed' || j.status === 'dead'));
  const pendingJobs = jobs.filter((j) => j.status === 'pending' || j.status === 'running');
  const blockers: WorkflowEngineExplanationBlocker[] = [];

  for (const j of failedJobs) {
    blockers.push({
      kind: 'job',
      severity: 'critical',
      jobId: j.id,
      taskId: null,
      jobType: j.jobType,
      nodeName: j.nodeName,
      title: `${JOB_TYPE_LABELS[j.jobType]}${j.status === 'dead' ? '已进入死信' : '执行失败'}`,
      detail: j.lastError ?? '无错误详情',
      waitingMinutes: null,
      nextRetryAt: j.status === 'failed' ? formatNullableDateTime(j.runAt) : null,
    });
  }
  for (const t of activeTasks) {
    const min = Math.max(0, Math.floor((now - t.createdAt.getTime()) / 60000));
    blockers.push({
      kind: 'task',
      severity: min > 1440 ? 'warning' : 'info',
      taskId: t.id,
      jobId: null,
      jobType: null,
      nodeName: t.nodeName,
      title: `等待${t.assigneeName ?? '处理人'}${nodeActionWord(t.nodeType)}`,
      detail: `节点「${t.nodeName ?? t.id}」· 已等待 ${humanizeMinutes(min)}`,
      waitingMinutes: min,
      nextRetryAt: null,
    });
  }
  for (const j of pendingJobs) {
    blockers.push({
      kind: 'job',
      severity: 'info',
      jobId: j.id,
      taskId: null,
      jobType: j.jobType,
      nodeName: j.nodeName,
      title: `${JOB_TYPE_LABELS[j.jobType]}待执行`,
      detail: `计划于 ${formatDateTime(j.runAt)} 执行`,
      waitingMinutes: null,
      nextRetryAt: formatNullableDateTime(j.runAt),
    });
  }

  const nextWakeAt =
    pendingJobs.length > 0 ? formatDateTime(new Date(Math.min(...pendingJobs.map((j) => j.runAt.getTime())))) : null;
  const lastError = failedJobs.length > 0 ? (failedJobs[0].lastError ?? null) : null;

  let state: WorkflowEngineExplanation['state'];
  if (inst.status === 'approved') state = 'completed';
  else if (inst.status === 'rejected') state = 'rejected';
  else if (inst.status === 'cancelled') state = 'canceled';
  else if (inst.status === 'withdrawn') state = 'withdrawn';
  else if (inst.status === 'draft') state = 'draft';
  else state = failedJobs.length > 0 ? 'blocked' : 'running';

  let headline: string;
  switch (state) {
    case 'completed':
      headline = '流程已通过，全部审批完成';
      break;
    case 'rejected':
      headline = '流程已被驳回';
      break;
    case 'canceled':
      headline = '流程已取消';
      break;
    case 'withdrawn':
      headline = '流程已撤回';
      break;
    case 'draft':
      headline = '草稿尚未提交';
      break;
    case 'blocked':
      headline = `流程推进受阻：${failedJobs.length} 个自动作业失败，需人工介入`;
      break;
    default:
      headline =
        activeTasks.length > 0
          ? (blockers.find((b) => b.kind === 'task')?.title ?? '流程进行中')
          : pendingJobs.length > 0
            ? `等待自动作业执行（${pendingJobs.length} 项）`
            : '流程进行中';
  }

  const severityOrder = { critical: 0, warning: 1, info: 2 } as const;
  blockers.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  return {
    state,
    headline,
    blockers,
    lastError,
    nextWakeAt,
    pendingJobCount: pendingJobs.length,
    failedJobCount: failedJobs.length,
  };
}

/**
 * 运行轨迹 + 引擎解释：把任务流转（workflow_tasks）与异步作业（workflow_jobs +
 * workflow_job_executions）按时间合并，回答"为什么停这儿、在等谁、等什么、下次何时重试"。
 */
export async function getInstanceTrace(id: number): Promise<WorkflowInstanceTrace> {
  const row = requireRow(
    await db.query.workflowInstances.findFirst({
      where: await instanceDiagnosticWhere(id),
      columns: { id: true, title: true, status: true, definitionSnapshot: true },
      with: {
        tasks: { with: { assignee: { columns: { nickname: true } } }, orderBy: workflowTasks.id },
      },
    }),
    '流程实例不存在或无权查看',
  );

  const jobs = await db.select().from(workflowJobs).where(eq(workflowJobs.instanceId, id)).orderBy(workflowJobs.id);
  const jobIds = jobs.map((j) => j.id);
  const execRows =
    jobIds.length > 0
      ? await db
          .select()
          .from(workflowJobExecutions)
          .where(inArray(workflowJobExecutions.jobId, jobIds))
          .orderBy(workflowJobExecutions.id)
      : [];
  const execByJob = new Map<number, typeof execRows>();
  for (const e of execRows) {
    const list = execByJob.get(e.jobId);
    if (list) list.push(e);
    else execByJob.set(e.jobId, [e]);
  }

  // 节点名解析映射（job 仅有 nodeKey/taskId）
  const nodeNameByTaskId = new Map<number, string | null>();
  const nodeNameByKey = new Map<string, string | null>();
  for (const t of row.tasks) {
    nodeNameByTaskId.set(t.id, t.nodeName);
    if (t.nodeKey) nodeNameByKey.set(t.nodeKey, t.nodeName);
  }
  const jobNodeName = (j: { taskId: number | null; nodeKey: string | null }): string | null => {
    if (j.taskId != null) {
      const byTask = nodeNameByTaskId.get(j.taskId);
      if (byTask != null) return byTask;
    }
    if (j.nodeKey != null) {
      const byKey = nodeNameByKey.get(j.nodeKey);
      if (byKey != null) return byKey;
    }
    return null;
  };

  const explanation = buildEngineExplanation(
    row,
    row.tasks.map((t) => ({
      id: t.id,
      nodeName: t.nodeName,
      nodeType: t.nodeType as string | null,
      status: t.status as string,
      assigneeName: t.assignee?.nickname ?? null,
      createdAt: t.createdAt,
    })),
    jobs.map((j) => ({
      id: j.id,
      jobType: j.jobType,
      status: j.status as string,
      runAt: j.runAt,
      lastError: j.lastError,
      nodeName: jobNodeName(j),
    })),
  );

  // 合并时间线条目（任务流转 + 异步作业），按真实时间戳升序
  const ACTION_LABEL: Record<string, string> = {
    approved: '通过',
    rejected: '驳回',
    skipped: '跳过',
    pending: '待处理',
    waiting: '等待中',
  };
  const buf: Array<{ ts: number; entry: WorkflowEngineTraceEntry }> = [];

  for (const t of row.tasks) {
    const assigneeName = t.assignee?.nickname ?? null;
    buf.push({
      ts: t.createdAt.getTime(),
      entry: {
        key: `task-new-${t.id}`,
        kind: 'task',
        at: formatDateTime(t.createdAt),
        correlationId: null,
        title: `创建${nodeActionWord(t.nodeType)}任务${assigneeName ? `：${assigneeName}` : ''}`,
        status: t.status,
        nodeName: t.nodeName,
        assigneeName,
        comment: null,
        jobId: null,
        jobType: null,
        attempts: null,
        maxAttempts: null,
        runAt: null,
        nextRetryAt: null,
        lastError: null,
        executions: [],
      },
    });
    if (t.actionAt) {
      buf.push({
        ts: t.actionAt.getTime(),
        entry: {
          key: `task-act-${t.id}`,
          kind: 'task',
          at: formatDateTime(t.actionAt),
          correlationId: null,
          title: `${assigneeName ?? '处理人'} ${ACTION_LABEL[t.status] ?? t.status}`,
          status: t.status,
          nodeName: t.nodeName,
          assigneeName,
          comment: t.comment ?? null,
          jobId: null,
          jobType: null,
          attempts: null,
          maxAttempts: null,
          runAt: null,
          nextRetryAt: null,
          lastError: null,
          executions: [],
        },
      });
    }
  }

  for (const j of jobs) {
    const execs = (execByJob.get(j.id) ?? []).map((e) => ({
      attempt: e.attempt,
      status: e.status,
      requestUrl: e.requestUrl,
      requestMethod: e.requestMethod,
      responseStatus: e.responseStatus,
      durationMs: e.durationMs,
      errorMessage: e.errorMessage,
      finishedAt: formatNullableDateTime(e.finishedAt),
    }));
    buf.push({
      ts: j.createdAt.getTime(),
      entry: {
        key: `job-${j.id}`,
        kind: 'job',
        at: formatDateTime(j.createdAt),
        correlationId: j.correlationId,
        title: `${JOB_TYPE_LABELS[j.jobType]}${jobPayloadSuffix(j.jobType, j.payload)}`,
        status: j.status,
        nodeName: jobNodeName(j),
        assigneeName: null,
        comment: null,
        jobId: j.id,
        jobType: j.jobType,
        attempts: j.attempts,
        maxAttempts: j.maxAttempts,
        runAt: formatDateTime(j.runAt),
        nextRetryAt: j.status === 'pending' || j.status === 'failed' ? formatNullableDateTime(j.runAt) : null,
        lastError: j.lastError,
        executions: execs,
      },
    });
  }

  // 显式执行 Token 生命周期（进入 / 消费·汇聚 / 终止）并入时间线
  const traceNodeMeta = buildNodeMetaFromSnapshot(row.definitionSnapshot);
  const tokenRows = await db
    .select()
    .from(workflowTokens)
    .where(eq(workflowTokens.instanceId, id))
    .orderBy(workflowTokens.id);
  for (const tk of tokenRows) {
    const nodeName = traceNodeMeta.get(tk.nodeKey)?.name ?? nodeNameByKey.get(tk.nodeKey) ?? tk.nodeKey;
    const bp = (tk.branchPath ?? []) as Array<{ id: string; index: number; total: number }>;
    const branchLabel = bp.length > 0 ? `分支 ${bp.map((f) => `${f.index + 1}/${f.total}`).join('·')}` : '主路径';
    buf.push({
      ts: tk.createdAt.getTime(),
      entry: {
        key: `token-new-${tk.id}`,
        kind: 'token',
        at: formatDateTime(tk.createdAt),
        correlationId: null,
        title: `执行 Token #${tk.id} 进入「${nodeName}」`,
        status: tk.status,
        nodeName,
        assigneeName: null,
        comment: branchLabel,
        jobId: null,
        jobType: null,
        attempts: null,
        maxAttempts: null,
        runAt: null,
        nextRetryAt: null,
        lastError: null,
        executions: [],
      },
    });
    if (tk.consumedAt && (tk.status === 'consumed' || tk.status === 'dead')) {
      buf.push({
        ts: tk.consumedAt.getTime(),
        entry: {
          key: `token-end-${tk.id}`,
          kind: 'token',
          at: formatDateTime(tk.consumedAt),
          correlationId: null,
          title: `执行 Token #${tk.id} ${tk.status === 'consumed' ? '消费（推进/汇聚）' : '终止'}：「${nodeName}」`,
          status: tk.status,
          nodeName,
          assigneeName: null,
          comment: branchLabel,
          jobId: null,
          jobType: null,
          attempts: null,
          maxAttempts: null,
          runAt: null,
          nextRetryAt: null,
          lastError: null,
          executions: [],
        },
      });
    }
  }

  buf.sort((a, b) => a.ts - b.ts || a.entry.key.localeCompare(b.entry.key));

  return {
    instanceId: row.id,
    title: row.title,
    explanation,
    trace: buf.map((b) => b.entry),
    generatedAt: formatDateTime(new Date()),
  };
}

/** 导出实例诊断包（诊断 + 轨迹 + 执行 Token），供离线分析 / 工单留档 */
export async function exportInstanceDiagnosticBundle(instanceId: number) {
  const [diagnostics, trace, tokens] = await Promise.all([
    getInstanceRuntimeDiagnostics(instanceId),
    getInstanceTrace(instanceId),
    getInstanceExecutionTokens(instanceId),
  ]);
  return { instanceId, generatedAt: formatDateTime(new Date()), diagnostics, trace, tokens };
}
