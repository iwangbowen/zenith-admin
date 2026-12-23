import { workflowMonitorScope } from './workflow-access';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { workflowHealthContract, workflowHealthQuery } from '@zenith/shared/workflow';
import { WORKFLOW_HEALTH_ISSUE_TYPES } from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
import { summarizeWorkflowHealth, type WorkflowHealthIssue, type WorkflowHealthSummary } from '@zenith/shared/workflow';
import { db } from '../../db';
import {
  workflowJobExecutions,
  workflowJobs,
  workflowInstances,
  workflowTasks,
  workflowTokens,
  workflowCompensations,
  eventOutbox,
  eventConsumerDeliveries,
} from '../../db/schema';
import { currentUser } from '../../lib/context';
import { formatDateTime } from '../../lib/datetime';
import { tenantCondition } from '../../lib/tenant';
import { jobExecutionsWithJob } from './workflow-job-execution-helpers';

type TaskRow = {
  task: typeof workflowTasks.$inferSelect;
  instanceTitle: string;
};

function ageMinutes(createdAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - createdAt.getTime()) / 60_000));
}

function taskIssue(input: {
  type: WorkflowHealthIssue['type'];
  severity: WorkflowHealthIssue['severity'];
  title: string;
  description: string;
  row: TaskRow;
  now: Date;
}): WorkflowHealthIssue {
  const { task } = input.row;
  return {
    id: `task:${task.id}:${input.type}`,
    type: input.type,
    severity: input.severity,
    title: input.title,
    description: input.description,
    instanceId: task.instanceId,
    instanceTitle: input.row.instanceTitle,
    taskId: task.id,
    nodeKey: task.nodeKey,
    nodeName: task.nodeName,
    status: task.status,
    ageMinutes: ageMinutes(task.createdAt, input.now),
    createdAt: formatDateTime(task.createdAt),
    activationId: task.activationId,
  };
}

export async function getWorkflowHealthSummary(
  thresholdMinutes = 30,
  options: {
    systemWide?: boolean;
    allIssues?: boolean;
    query?: QueryOutputOf<typeof workflowHealthContract.summary>;
  } = {},
): Promise<WorkflowHealthSummary> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - Math.max(1, thresholdMinutes) * 60_000);
  const user = options.systemWide ? null : currentUser();
  const scope = options.systemWide ? undefined : await workflowMonitorScope();
  const query = options.query ?? workflowHealthQuery.parse({});
  const contextWhere = buildWhere(
    scope,
    query.definitionId ? eq(workflowInstances.definitionId, query.definitionId) : undefined,
    query.instanceId ? eq(workflowInstances.id, query.instanceId) : undefined,
    keywordCondition(query.keyword, [workflowInstances.title, workflowInstances.serialNo]),
  );
  const taskWhere = buildWhere(
    eq(workflowInstances.status, 'running' as const),
    inArray(workflowTasks.status, ['pending', 'waiting']),
    user ? tenantCondition(workflowInstances, user) : undefined,
    contextWhere,
  );

  const taskRows = await db
    .select({
      task: workflowTasks,
      instanceTitle: workflowInstances.title,
    })
    .from(workflowTasks)
    .innerJoin(workflowInstances, eq(workflowTasks.instanceId, workflowInstances.id))
    .where(taskWhere)
    .orderBy(desc(workflowTasks.id));

  const triggerTaskIds = taskRows.filter((row) => row.task.nodeType === 'trigger').map((row) => row.task.id);
  const triggerExecutions =
    triggerTaskIds.length > 0
      ? await jobExecutionsWithJob({ taskId: workflowJobs.taskId }).where(
          and(eq(workflowJobExecutions.jobType, 'trigger_dispatch'), inArray(workflowJobs.taskId, triggerTaskIds)),
        )
      : [];
  const triggerTaskIdsWithExecution = new Set(
    triggerExecutions.map((row) => row.taskId).filter((id): id is number => typeof id === 'number'),
  );

  const taskIds = taskRows.map((row) => row.task.id);
  const taskJobRows =
    taskIds.length > 0
      ? await db
          .select()
          .from(workflowJobs)
          .where(
            and(
              inArray(workflowJobs.taskId, taskIds),
              inArray(workflowJobs.jobType, [
                'external_dispatch',
                'trigger_dispatch',
                'delay_wake',
                'task_timeout',
                'subprocess_spawn',
                'subprocess_join',
              ]),
            ),
          )
      : [];
  const jobsByTask = new Map<number, Array<typeof workflowJobs.$inferSelect>>();
  for (const job of taskJobRows) {
    if (!job.taskId) continue;
    const items = jobsByTask.get(job.taskId) ?? [];
    items.push(job);
    jobsByTask.set(job.taskId, items);
  }
  const findJob = (taskId: number, jobType: (typeof workflowJobs.$inferSelect)['jobType']) =>
    jobsByTask.get(taskId)?.find((job) => job.jobType === jobType) ?? null;

  // 活动任务节点必须有 active token（Task→Token 反向校验），缺失则任务提交必然失败
  const staleInstanceIds = [...new Set(taskRows.map((row) => row.task.instanceId))];
  const activeTokenRows =
    staleInstanceIds.length > 0
      ? await db
          .select({ instanceId: workflowTokens.instanceId, nodeKey: workflowTokens.nodeKey })
          .from(workflowTokens)
          .where(and(inArray(workflowTokens.instanceId, staleInstanceIds), eq(workflowTokens.status, 'active')))
      : [];
  const activeTokenKeys = new Set(activeTokenRows.map((row) => `${row.instanceId}:${row.nodeKey}`));

  const issues: WorkflowHealthIssue[] = [];
  const subTaskIds = taskRows.filter((row) => row.task.nodeType === 'subProcess').map((row) => row.task.id);
  const subChildren = subTaskIds.length
    ? await db
        .select({ parentTaskId: workflowInstances.parentTaskId, status: workflowInstances.status })
        .from(workflowInstances)
        .where(inArray(workflowInstances.parentTaskId, subTaskIds))
    : [];
  for (const row of taskRows) {
    const { task } = row;
    const externalJob = findJob(task.id, 'external_dispatch');
    const triggerJob = findJob(task.id, 'trigger_dispatch');
    const delayJob = findJob(task.id, 'delay_wake');
    if (!activeTokenKeys.has(`${task.instanceId}:${task.nodeKey}`)) {
      issues.push(
        taskIssue({
          type: 'token_task_mismatch',
          severity: 'critical',
          title: '活动任务缺少执行 Token',
          description:
            '任务所在节点没有 active token，提交时将因「节点缺少执行 Token」失败；请在流程监控使用「强制跳转」重置执行位置。',
          row,
          now,
        }),
      );
      continue;
    }
    if (externalJob && ['failed', 'dead'].includes(externalJob.status)) {
      issues.push(
        taskIssue({
          type: 'external_dispatch_failed',
          severity: 'critical',
          title: '外部审批分派失败',
          description:
            externalJob.lastError ??
            `外部审批分派作业处于 ${externalJob.status} 状态，需要检查外部审批配置或手动处理。`,
          row,
          now,
        }),
      );
      continue;
    }
    if (externalJob?.status === 'pending' && task.createdAt <= cutoff) {
      issues.push(
        taskIssue({
          type: 'external_dispatch_pending',
          severity: 'warning',
          title: '外部审批尚未分派',
          description: '任务已等待超过阈值但仍未派发到外部审批系统。',
          row,
          now,
        }),
      );
      continue;
    }
    if (
      task.nodeType === 'trigger' &&
      task.status === 'waiting' &&
      triggerJob &&
      ['failed', 'dead'].includes(triggerJob.status)
    ) {
      issues.push(
        taskIssue({
          type: 'trigger_execution_failed',
          severity: 'critical',
          title: '触发器执行失败',
          description: triggerJob.lastError
            ? `触发器最终执行失败：${triggerJob.lastError}`
            : '触发器最终执行失败，流程仍在等待该节点处理。',
          row,
          now,
        }),
      );
      continue;
    }
    if (
      task.nodeType === 'trigger' &&
      task.status === 'waiting' &&
      !triggerTaskIdsWithExecution.has(task.id) &&
      task.createdAt <= cutoff
    ) {
      issues.push(
        taskIssue({
          type: 'trigger_waiting_no_execution',
          severity: 'critical',
          title: '触发器未生成执行记录',
          description: '触发器任务已等待超过阈值，但没有对应执行记录，可能是运行时事件丢失。',
          row,
          now,
        }),
      );
      continue;
    }
    if (task.nodeType === 'subProcess' && task.status === 'waiting' && task.createdAt <= cutoff) {
      const children = subChildren.filter((child) => child.parentTaskId === task.id);
      const outstanding =
        jobsByTask
          .get(task.id)
          ?.filter(
            (job) =>
              ['subprocess_spawn', 'subprocess_join'].includes(job.jobType) &&
              ['pending', 'running', 'failed', 'dead'].includes(job.status),
          ) ?? [];
      if (
        children.some((child) => ['running', 'draft', 'suspended', 'returned'].includes(child.status)) &&
        !outstanding.some((job) => ['failed', 'dead'].includes(job.status))
      )
        continue;
      issues.push(
        taskIssue({
          type: 'subprocess_waiting',
          severity: 'warning',
          title: children.length ? '已结束子流程尚未汇聚' : '子流程后台创建等待过久',
          description: children.length
            ? '子实例已结束，父流程后台汇聚尚未完成，请检查 subprocess_join 作业。'
            : '尚无子实例，请检查 subprocess_spawn 作业；人工审批等待不计入此问题。',
          row,
          now,
        }),
      );
      continue;
    }
    if (task.nodeType === 'delay' && task.status === 'waiting' && !delayJob) {
      issues.push(
        taskIssue({
          type: 'delay_missing_wake_job',
          severity: 'critical',
          title: '延迟节点缺少唤醒作业',
          description:
            '延迟任务在等待，但找不到对应的 delay_wake 作业，任务将无法被自动唤醒；可在流程监控执行「恢复延迟」修复。',
          row,
          now,
        }),
      );
      continue;
    }
    if (
      task.nodeType === 'delay' &&
      task.status === 'waiting' &&
      delayJob?.status === 'pending' &&
      delayJob.runAt <= now
    ) {
      issues.push(
        taskIssue({
          type: 'delay_overdue',
          severity: 'critical',
          title: '延迟节点已到期未唤醒',
          description: '延迟唤醒作业 runAt 已到期但任务仍在等待。',
          row,
          now,
        }),
      );
      continue;
    }
    if (task.taskKind === 'approval' && task.status === 'pending' && task.slaDeadline && task.slaDeadline <= now) {
      issues.push(
        taskIssue({
          type: 'task_timeout_overdue',
          severity: 'warning',
          title: '审批任务已超时未处理',
          description: '冻结的 SLA 截止已到期；提醒是否已发送不改变超时事实。',
          row,
          now,
        }),
      );
      continue;
    }
    // 无失败或超时标记的人工待办也须检测滞留。
    if (task.taskKind === 'approval' && task.status === 'pending' && task.createdAt <= cutoff) {
      issues.push(
        taskIssue({
          type: 'waiting_task_stuck',
          severity: 'warning',
          title: '审批任务滞留过久',
          description: '待办任务超过阈值仍未处理，可考虑催办、转办或为节点配置超时策略。',
          row,
          now,
        }),
      );
    }
  }

  // 卡死实例：running 且超阈值未更新，既无待办/等待任务也无在途作业
  // （典型场景：并行汇聚残留孤儿 parked token、推进链路中断），需人工用监控页恢复动作处理。
  const runningRows = await db
    .select({ id: workflowInstances.id, title: workflowInstances.title, updatedAt: workflowInstances.updatedAt })
    .from(workflowInstances)
    .where(
      buildWhere(
        eq(workflowInstances.status, 'running' as const),
        user ? tenantCondition(workflowInstances, user) : undefined,
        contextWhere,
      ),
    )
    .orderBy(desc(workflowInstances.id));
  if (runningRows.length > 0) {
    const runningIds = runningRows.map((r) => r.id);
    const [aliveTaskRows, aliveJobRows] = await Promise.all([
      db
        .select({ instanceId: workflowTasks.instanceId })
        .from(workflowTasks)
        .where(
          and(inArray(workflowTasks.instanceId, runningIds), inArray(workflowTasks.status, ['pending', 'waiting'])),
        ),
      db
        .select({ instanceId: workflowJobs.instanceId })
        .from(workflowJobs)
        .where(and(inArray(workflowJobs.instanceId, runningIds), inArray(workflowJobs.status, ['pending', 'running']))),
    ]);
    const aliveIds = new Set<number>([
      ...aliveTaskRows.map((r) => r.instanceId),
      ...aliveJobRows.map((r) => r.instanceId).filter((id): id is number => id != null),
    ]);
    for (const inst of runningRows) {
      if (aliveIds.has(inst.id)) continue;
      issues.push({
        id: `instance:${inst.id}:stalled`,
        type: 'instance_stalled',
        severity: 'critical',
        title: '实例无可推进项（疑似卡死）',
        description:
          '实例处于进行中，但没有任何待办/等待任务与在途作业；可能是并行汇聚残留孤儿 Token 或推进中断，请在流程监控查看执行 Token 并使用恢复动作。',
        instanceId: inst.id,
        instanceTitle: inst.title,
        taskId: null,
        nodeKey: null,
        nodeName: null,
        status: 'running',
        ageMinutes: ageMinutes(inst.updatedAt, now),
        createdAt: formatDateTime(inst.updatedAt),
      });
    }
  }

  const deliveries = await db
    .select({ delivery: eventConsumerDeliveries, event: eventOutbox })
    .from(eventConsumerDeliveries)
    .innerJoin(eventOutbox, eq(eventConsumerDeliveries.eventId, eventOutbox.id))
    .innerJoin(workflowInstances, sql`${eventOutbox.orderingKey} = 'workflow:' || ${workflowInstances.id}::text`)
    .where(buildWhere(contextWhere, eq(eventOutbox.domain, 'workflow'), eq(eventConsumerDeliveries.status, 'dead')));
  for (const { delivery, event } of deliveries)
    issues.push({
      id: `delivery:${delivery.id}`,
      type: 'workflow_event_outbox_failed',
      severity: 'critical',
      title: '领域事件消费者失败',
      description: `${delivery.consumerKey}：${delivery.lastError ?? '执行失败'}`,
      instanceId: Number(event.orderingKey.split(':')[1]),
      ageMinutes: ageMinutes(event.occurredAt, now),
      createdAt: formatDateTime(event.occurredAt),
      evidence: { deliveryId: delivery.id, eventId: event.eventId, generation: delivery.generation },
    });
  const repairs = await db
    .select({ ticket: workflowCompensations, title: workflowInstances.title })
    .from(workflowCompensations)
    .innerJoin(workflowInstances, eq(workflowCompensations.instanceId, workflowInstances.id))
    .where(
      buildWhere(contextWhere, eq(workflowCompensations.status, 'pending'), eq(workflowInstances.status, 'running')),
    );
  for (const { ticket, title } of repairs)
    issues.push({
      id: `repair:${ticket.id}`,
      type: 'repair_pending',
      severity: 'critical',
      title: '节点故障等待修复',
      description: ticket.errorMessage ?? '自动执行失败，修复工单待处理',
      instanceId: ticket.instanceId,
      instanceTitle: title,
      taskId: ticket.repairTaskId,
      activationId: ticket.repairActivationId,
      nodeKey: ticket.failedNodeKey ?? ticket.nodeKey,
      nodeName: ticket.nodeName,
      ageMinutes: ageMinutes(ticket.createdAt, now),
      createdAt: formatDateTime(ticket.createdAt),
      evidence: { compensationId: ticket.id, actionStatus: ticket.compensationActionStatus },
    });
  const unknownJobs = await db
    .select({ job: workflowJobs, title: workflowInstances.title })
    .from(workflowJobs)
    .innerJoin(workflowInstances, eq(workflowJobs.instanceId, workflowInstances.id))
    .where(buildWhere(contextWhere, eq(workflowJobs.effectStatus, 'sent_unknown')));
  for (const { job, title } of unknownJobs)
    issues.push({
      id: `external-result:${job.id}:${job.generation}`,
      type: 'external_result_unknown',
      severity: 'critical',
      title: '外部操作结果待确认',
      description: job.lastError ?? '先核对外部执行结果，禁止普通重放',
      instanceId: job.instanceId,
      instanceTitle: title,
      taskId: job.taskId,
      nodeKey: job.nodeKey,
      jobId: job.id,
      ageMinutes: ageMinutes(job.createdAt, now),
      createdAt: formatDateTime(job.createdAt),
      evidence: { generation: job.generation, effectStatus: job.effectStatus },
    });
  const unknownTaskIds = new Set(unknownJobs.map((row) => row.job.taskId));
  const enriched = issues
    .filter((issue) => issue.type === 'external_result_unknown' || !issue.taskId || !unknownTaskIds.has(issue.taskId))
    .map((issue) => ({ ...issue, fingerprint: issue.id, ruleVersion: 'workflow-health-v2' }));
  const filtered = enriched.filter(
    (issue) => (!query.type || issue.type === query.type) && (!query.severity || issue.severity === query.severity),
  );
  const result = summarizeWorkflowHealth(filtered, { thresholdMinutes, checkedAt: formatDateTime(now) }, query);
  const { page, pageSize } = query;
  return {
    ...result,
    scope: options.systemWide ? 'platform' : 'business',
    coverage: {
      instances: runningRows.length,
      tasks: taskRows.length,
      rules: WORKFLOW_HEALTH_ISSUE_TYPES.length,
      complete: true,
    },
    total: result.issues.length,
    page,
    pageSize,
    truncated: !options.allIssues && result.issues.length > pageSize,
    issues: options.allIssues ? result.issues : result.issues.slice((page - 1) * pageSize, page * pageSize),
  };
}
