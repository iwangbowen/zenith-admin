import { MONITOR_SYSTEM_TASKS, systemSchedulerContract } from '@zenith/shared/platform';
import { mock } from '@/mocks/utils/contract';
import { requireItem } from '@/mocks/utils/crud';
import { badRequest, notFound } from '@/mocks/utils/handlers';
import { removeWhere } from '@/mocks/utils/array';
import type {
  SystemSchedulerInstance,
  SystemSchedulerNode,
  SystemSchedulerQueueRuntime,
  SystemSchedulerRun,
  SystemSchedulerTask,
} from '@zenith/shared/platform';
import { mockDateTime, mockDateTimeOffset } from '@/mocks/utils/date';
import { matchesFilter, withinDateRange } from '@/mocks/utils/filter';

function baseTask(extra: Partial<SystemSchedulerTask>): SystemSchedulerTask {
  return {
    name: '',
    title: '',
    module: '系统',
    description: null,
    taskType: 'recurring',
    cronExpression: '* * * * *',
    registeredAt: mockDateTimeOffset(-6 * 3600 * 1000),
    registeredNodeId: 'dev-host:3001',
    registeredHostname: 'dev-host',
    registeredPid: 3001,
    allowManualRun: false,
    enabled: true,
    logRetentionDays: 30,
    logRetentionRuns: 1000,
    timeoutMs: null,
    failureAlertThreshold: 1,
    alertEnabled: true,
    alertChannels: ['inapp'],
    alertUserIds: [],
    alertEmails: [],
    alertWebhookUrl: null,
    manualSingleton: true,
    nextRunAt: null,
    running: false,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunMessage: null,
    lastDurationMs: null,
    totalRuns: 0,
    successCount: 0,
    failedCount: 0,
    alertCount: 0,
    lastAlertAt: null,
    lastAlertMessage: null,
    queueQueuedCount: 0,
    queueActiveCount: 0,
    queueDeferredCount: 0,
    queueTotalCount: 0,
    queueFailedCount: 0,
    queueCompletedCount: 0,
    queueStateCounts: {},
    ...extra,
  };
}

const tasks: SystemSchedulerTask[] = [
  ...Object.values(MONITOR_SYSTEM_TASKS).map((task) => baseTask({ ...task, nextRunAt: mockDateTimeOffset(60_000) })),
  baseTask({
    name: 'export-file-cleanup',
    title: '导出文件自动清理',
    module: '导出中心',
    description: '每天清理已过期的导出文件，并把任务状态标记为 expired。',
    cronExpression: '0 3 * * *',
    allowManualRun: true,
    nextRunAt: '2026-06-28 03:00:00',
    lastRunAt: mockDateTimeOffset(-2 * 3600 * 1000),
    lastRunStatus: 'success',
    lastRunMessage: '清理了 2 个过期导出文件',
    lastDurationMs: 842,
    totalRuns: 12,
    successCount: 12,
  }),
  baseTask({
    name: 'system-scheduler-log-cleanup',
    title: '系统调度日志清理',
    module: '系统调度',
    description: '按任务策略清理系统调度运行日志。',
    cronExpression: '15 3 * * *',
    allowManualRun: true,
    nextRunAt: '2026-06-28 03:15:00',
    lastRunAt: mockDateTimeOffset(-24 * 3600 * 1000),
    lastRunStatus: 'success',
    lastRunMessage: '清理完成：按时间删除 5 条，按数量删除 0 条',
    lastDurationMs: 220,
    totalRuns: 3,
    successCount: 3,
  }),
  baseTask({
    name: 'workflow-schedule-tick',
    title: '工作流定时发起扫描',
    module: '工作流',
    description: '每分钟扫描到期的工作流定时发起规则，并推进下一次执行时间。',
    cronExpression: '* * * * *',
    allowManualRun: true,
    nextRunAt: mockDateTimeOffset(60 * 1000),
    lastRunAt: mockDateTimeOffset(-60 * 1000),
    lastRunStatus: 'success',
    lastRunMessage: '工作流定时发起扫描完成',
    lastDurationMs: 21,
    totalRuns: 240,
    successCount: 240,
  }),
  baseTask({
    name: 'workflow-jobs-drain',
    title: '工作流作业兜底扫描',
    module: '工作流',
    description: '每分钟兜底领取到期的工作流作业并回收卡死的运行中作业。',
    cronExpression: '* * * * *',
    allowManualRun: true,
    nextRunAt: mockDateTimeOffset(60 * 1000),
    lastRunAt: mockDateTimeOffset(-60 * 1000),
    lastRunStatus: 'success',
    lastRunMessage: '工作流作业兜底：恢复卡死 0，处理到期 4',
    lastDurationMs: 38,
    totalRuns: 240,
    successCount: 240,
  }),
  baseTask({
    name: 'workflow-engine-health-capture',
    title: '流程引擎健康采集',
    module: '工作流',
    description: '每 5 分钟采集平台级流程引擎健康快照，驱动健康趋势图与引擎健康告警指标。',
    cronExpression: '*/5 * * * *',
    allowManualRun: true,
    nextRunAt: mockDateTimeOffset(3 * 60 * 1000),
    lastRunAt: mockDateTimeOffset(-5 * 60 * 1000),
    lastRunStatus: 'success',
    lastRunMessage: '流程引擎健康快照已采集',
    lastDurationMs: 107,
    totalRuns: 48,
    successCount: 48,
  }),
  baseTask({
    name: 'workflow-jobs',
    title: '工作流作业 Worker',
    module: '工作流',
    description: '消费工作流统一作业队列，处理延时唤醒、超时、触发器、子流程和事件派发。',
    taskType: 'queue',
    cronExpression: null,
    allowManualRun: false,
    nextRunAt: null,
    lastRunAt: mockDateTimeOffset(-15 * 60 * 1000),
    lastRunStatus: 'success',
    lastRunMessage: '工作流作业执行完成',
    lastDurationMs: 62,
    totalRuns: 86,
    successCount: 84,
    failedCount: 2,
    queueQueuedCount: 3,
    queueActiveCount: 1,
    queueTotalCount: 4,
    queueCompletedCount: 84,
    queueStateCounts: { created: 3, active: 1, completed: 84, failed: 2 },
  }),
  baseTask({
    name: 'export-jobs',
    title: '导出任务执行 Worker',
    module: '导出中心',
    description: '消费异步导出任务队列，生成 Excel/CSV 文件并更新导出中心任务状态。',
    taskType: 'queue',
    cronExpression: null,
    allowManualRun: false,
    nextRunAt: null,
    lastRunAt: mockDateTimeOffset(-30 * 60 * 1000),
    lastRunStatus: 'success',
    lastRunMessage: '导出任务 18 执行完成',
    lastDurationMs: 2350,
    totalRuns: 18,
    successCount: 17,
    failedCount: 1,
    queueQueuedCount: 2,
    queueActiveCount: 1,
    queueTotalCount: 3,
    queueCompletedCount: 18,
    queueStateCounts: { created: 2, active: 1, completed: 18 },
  }),
];

const nodes: SystemSchedulerNode[] = [
  {
    nodeId: 'dev-host:3001',
    hostname: 'dev-host',
    pid: 3001,
    roles: ['api'],
    version: '0.72.0',
    startedAt: mockDateTimeOffset(-6 * 3600 * 1000),
    lastHeartbeatAt: mockDateTimeOffset(-15 * 1000),
    registeredTaskCount: 7,
    runningJobCount: 0,
    active: true,
    stale: false,
    metadata: { wip: [] },
    createdAt: mockDateTimeOffset(-6 * 3600 * 1000),
    updatedAt: mockDateTimeOffset(-15 * 1000),
  },
  {
    nodeId: 'dev-host:3002',
    hostname: 'dev-host',
    pid: 3002,
    roles: ['worker'],
    version: '0.72.0',
    startedAt: mockDateTimeOffset(-6 * 3600 * 1000),
    lastHeartbeatAt: mockDateTimeOffset(-10 * 1000),
    registeredTaskCount: 7,
    runningJobCount: 1,
    active: true,
    stale: false,
    metadata: { wip: [{ name: 'workflow-jobs', count: 1 }] },
    createdAt: mockDateTimeOffset(-6 * 3600 * 1000),
    updatedAt: mockDateTimeOffset(-10 * 1000),
  },
];

let nextRunId = 5;

const runtimeQueues: SystemSchedulerQueueRuntime[] = [
  {
    name: 'async-tasks.interactive',
    paused: false,
    pausedOn: null,
    deadLetter: null,
    partition: true,
    notify: true,
    queued: 2,
    ready: 2,
    deferred: 0,
    active: 1,
    failed: 0,
    total: 14,
    createdDelta: 6,
    completedDelta: 5,
    failedDelta: 0,
    deltaSeconds: 60,
    readyOldestSeconds: 12,
    waitP95Seconds: 2.4,
    runP95Seconds: 8.6,
    createdOn: mockDateTimeOffset(-24 * 3600 * 1000),
    updatedOn: mockDateTimeOffset(-60_000),
  },
  {
    name: 'drive-renditions',
    paused: false,
    pausedOn: null,
    deadLetter: 'drive-renditions-dlq',
    partition: false,
    notify: true,
    queued: 1,
    ready: 1,
    deferred: 0,
    active: 0,
    failed: 2,
    total: 9,
    createdDelta: 3,
    completedDelta: 2,
    failedDelta: 1,
    deltaSeconds: 60,
    readyOldestSeconds: 31,
    waitP95Seconds: 6.2,
    runP95Seconds: 4.1,
    createdOn: mockDateTimeOffset(-24 * 3600 * 1000),
    updatedOn: mockDateTimeOffset(-60_000),
  },
  {
    name: 'drive-renditions-dlq',
    paused: false,
    pausedOn: null,
    deadLetter: null,
    partition: false,
    notify: false,
    queued: 2,
    ready: 2,
    deferred: 0,
    active: 0,
    failed: 0,
    total: 2,
    createdDelta: 1,
    completedDelta: 0,
    failedDelta: 0,
    deltaSeconds: 60,
    readyOldestSeconds: 120,
    waitP95Seconds: null,
    runP95Seconds: null,
    createdOn: mockDateTimeOffset(-24 * 3600 * 1000),
    updatedOn: mockDateTimeOffset(-60_000),
  },
];

const runtimeInstances: SystemSchedulerInstance[] = [
  {
    id: '00000000-0000-4000-8000-000000000101',
    name: 'api',
    host: 'dev-host',
    pid: 3001,
    version: '12.43.0',
    nodeVersion: '26.15.1',
    live: true,
    supervise: false,
    schedule: false,
    migrate: false,
    persistQueueStats: true,
    persistWarnings: true,
    poolMax: 2,
    poolTotal: 1,
    poolIdle: 1,
    poolWaiting: 0,
    crashRestarts: 0,
    startedOn: mockDateTimeOffset(-6 * 3600 * 1000),
    heartbeatOn: mockDateTimeOffset(-5_000),
    stoppedOn: null,
    workers: [{ queue: 'async-tasks/node/dev-host_3001', localConcurrency: 1, active: 0 }],
  },
  {
    id: '00000000-0000-4000-8000-000000000102',
    name: 'worker',
    host: 'dev-host',
    pid: 3002,
    version: '12.43.0',
    nodeVersion: '26.15.1',
    live: true,
    supervise: true,
    schedule: true,
    migrate: false,
    persistQueueStats: true,
    persistWarnings: true,
    poolMax: 6,
    poolTotal: 4,
    poolIdle: 2,
    poolWaiting: 0,
    crashRestarts: 1,
    startedOn: mockDateTimeOffset(-6 * 3600 * 1000),
    heartbeatOn: mockDateTimeOffset(-10_000),
    stoppedOn: null,
    workers: [
      { queue: 'async-tasks.interactive', localConcurrency: 4, active: 1 },
      { queue: 'drive-renditions', localConcurrency: 1, active: 0 },
    ],
  },
];

const runtimeWarnings = [
  {
    id: 'warning-1',
    type: 'queue_paused',
    message: '队列 drive-renditions-dlq 有 2 条待处理死信作业',
    data: { name: 'drive-renditions-dlq' },
    createdAt: mockDateTimeOffset(-3 * 60 * 1000),
  },
];

function runtimeQueue(name: string) {
  return runtimeQueues.find((queue) => queue.name === name);
}

function baseRun(extra: Partial<SystemSchedulerRun>): SystemSchedulerRun {
  return {
    id: 0,
    taskName: '',
    taskTitle: '',
    taskType: 'recurring',
    module: '系统',
    triggerType: 'schedule',
    status: 'success',
    jobId: null,
    nodeId: 'dev-host:3001',
    nodeHostname: 'dev-host',
    nodePid: 3001,
    triggeredBy: null,
    startedAt: mockDateTime(),
    endedAt: mockDateTime(),
    durationMs: 0,
    resultMessage: null,
    errorMessage: null,
    alertedAt: null,
    alertMessage: null,
    alertSentAt: null,
    alertChannels: [],
    alertAckAt: null,
    alertAckBy: null,
    alertAckByName: null,
    alertAckNote: null,
    createdAt: mockDateTime(),
    ...extra,
  };
}

const runs: SystemSchedulerRun[] = [
  baseRun({
    id: 1,
    taskName: 'export-file-cleanup',
    taskTitle: '导出文件自动清理',
    module: '导出中心',
    startedAt: mockDateTimeOffset(-2 * 3600 * 1000),
    endedAt: mockDateTimeOffset(-2 * 3600 * 1000 + 842),
    durationMs: 842,
    resultMessage: '清理了 2 个过期导出文件',
    createdAt: mockDateTimeOffset(-2 * 3600 * 1000),
  }),
  baseRun({
    id: 2,
    taskName: 'workflow-jobs-drain',
    taskTitle: '工作流作业兜底扫描',
    module: '工作流',
    startedAt: mockDateTimeOffset(-60 * 1000),
    endedAt: mockDateTimeOffset(-60 * 1000 + 38),
    durationMs: 38,
    resultMessage: '工作流作业兜底：恢复卡死 0，处理到期 4',
    createdAt: mockDateTimeOffset(-60 * 1000),
  }),
  baseRun({
    id: 3,
    taskName: 'export-jobs',
    taskTitle: '导出任务执行 Worker',
    taskType: 'queue',
    module: '导出中心',
    triggerType: 'queue',
    jobId: 'mock-job-18',
    startedAt: mockDateTimeOffset(-30 * 60 * 1000),
    endedAt: mockDateTimeOffset(-30 * 60 * 1000 + 2350),
    durationMs: 2350,
    resultMessage: '导出任务 18 执行完成',
    createdAt: mockDateTimeOffset(-30 * 60 * 1000),
  }),
  baseRun({
    id: 4,
    taskName: 'export-jobs',
    taskTitle: '导出任务执行 Worker',
    taskType: 'queue',
    module: '导出中心',
    triggerType: 'queue',
    status: 'failed',
    jobId: 'mock-job-19',
    startedAt: mockDateTimeOffset(-20 * 60 * 1000),
    endedAt: mockDateTimeOffset(-20 * 60 * 1000 + 900),
    durationMs: 900,
    errorMessage: '导出文件写入失败',
    alertedAt: mockDateTimeOffset(-20 * 60 * 1000 + 900),
    alertMessage: '连续失败 1 次：导出文件写入失败',
    alertSentAt: mockDateTimeOffset(-20 * 60 * 1000 + 900),
    alertChannels: ['inapp'],
    createdAt: mockDateTimeOffset(-20 * 60 * 1000),
  }),
];

export const systemSchedulerHandlers = [
  mock(systemSchedulerContract.tasks, ({ ok }) => ok(tasks)),

  mock(systemSchedulerContract.runs, ({ query, ok, paginate }) => {
    const filtered = runs
      .filter((item) => matchesFilter(item.taskName, query.taskName))
      .filter((item) => matchesFilter(item.taskType, query.taskType))
      .filter((item) => matchesFilter(item.triggerType, query.triggerType))
      .filter((item) => matchesFilter(item.status, query.status))
      .filter((item) => query.alertStatus !== 'alerted' || !!item.alertMessage)
      .filter((item) => query.alertStatus !== 'unacked' || (!!item.alertMessage && !item.alertAckAt))
      .filter((item) => withinDateRange(item.startedAt, query.startTime, query.endTime));
    const sortBy = query.sortBy;
    if (sortBy === 'startedAt' || sortBy === 'endedAt' || sortBy === 'durationMs') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      filtered.sort((a, b) => {
        const va = a[sortBy];
        const vb = b[sortBy];
        if (va == null && vb == null) return b.id - a.id;
        if (va == null) return 1;
        if (vb == null) return -1;
        return (
          direction *
            (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) ||
          b.id - a.id
        );
      });
    } else {
      filtered.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id - a.id);
    }
    return ok(paginate(filtered));
  }),

  mock(systemSchedulerContract.runDetail, ({ params, ok }) => {
    const run = requireItem(runs, params.id, '运行日志不存在');
    return ok(run);
  }),

  mock(systemSchedulerContract.acknowledgeAlert, ({ params, body, ok }) => {
    const run = requireItem(runs, params.id, '运行日志不存在');
    if (!run.alertMessage) return badRequest('该运行日志没有告警');
    run.alertAckAt = mockDateTime();
    run.alertAckBy = 1;
    run.alertAckByName = '管理员';
    run.alertAckNote = body.note?.trim() || null;
    return ok(run);
  }),

  mock(systemSchedulerContract.nodes, ({ ok, paginate }) => ok(paginate(nodes))),

  mock(systemSchedulerContract.runTask, ({ params, ok }) => {
    const task = tasks.find((item) => item.name === params.name);
    if (!task) return notFound('系统周期任务不存在或尚未注册');
    if (!task.allowManualRun) return badRequest('该系统周期任务不允许手动执行');
    if (task.running && task.manualSingleton) return badRequest('该系统周期任务已有运行中的实例，请稍后再试');

    const startedAt = mockDateTime();
    const runId = nextRunId++;
    runs.unshift(
      baseRun({
        id: runId,
        taskName: task.name,
        taskTitle: task.title,
        taskType: task.taskType,
        module: task.module,
        triggerType: 'manual',
        status: 'running',
        jobId: `mock-manual-${runId}`,
        triggeredBy: 1,
        startedAt,
        endedAt: null,
        durationMs: null,
        resultMessage: '手动执行已投递，等待后台 worker 处理',
        createdAt: startedAt,
      }),
    );
    task.running = true;
    task.lastRunAt = startedAt;
    task.lastRunStatus = 'running';
    task.lastRunMessage = '手动执行已投递，等待后台 worker 处理';
    task.lastDurationMs = null;
    task.totalRuns += 1;
    return ok(
      { message: `任务已投递后台执行，运行日志 #${runId} 可跟踪结果`, runId, jobId: `mock-manual-${runId}` },
      '执行完成',
    );
  }),

  // body 即 UpdateSystemSchedulerTaskConfigInput（已校验、已补默认值）
  mock(systemSchedulerContract.updateTaskConfig, ({ params, body, ok }) => {
    const task = tasks.find((item) => item.name === params.name);
    if (!task) return notFound('系统调度任务不存在或尚未注册');
    task.enabled = task.taskType === 'queue' ? true : body.enabled;
    task.logRetentionDays = body.logRetentionDays;
    task.logRetentionRuns = body.logRetentionRuns;
    task.timeoutMs = body.timeoutMs ?? null;
    task.failureAlertThreshold = body.failureAlertThreshold;
    task.alertEnabled = body.alertEnabled;
    task.alertChannels = body.alertChannels;
    task.alertUserIds = body.alertUserIds;
    task.alertEmails = body.alertEmails;
    task.alertWebhookUrl = body.alertWebhookUrl ?? null;
    task.manualSingleton = task.allowManualRun ? body.manualSingleton : false;
    const now = new Date().toISOString();
    return ok({
      taskName: task.name,
      enabled: task.enabled,
      logRetentionDays: task.logRetentionDays,
      logRetentionRuns: task.logRetentionRuns,
      timeoutMs: task.timeoutMs,
      failureAlertThreshold: task.failureAlertThreshold,
      alertEnabled: task.alertEnabled,
      alertChannels: task.alertChannels,
      alertUserIds: task.alertUserIds,
      alertEmails: task.alertEmails,
      alertWebhookUrl: task.alertWebhookUrl,
      manualSingleton: task.manualSingleton,
      createdAt: now,
      updatedAt: now,
    });
  }),

  mock(systemSchedulerContract.cleanupRuns, ({ query, ok }) => {
    if (query.taskName && !tasks.some((task) => task.name === query.taskName))
      return notFound('系统调度任务不存在或尚未注册');
    const inScope = (run: SystemSchedulerRun) => matchesFilter(run.taskName, query.taskName);
    const before = runs.filter(inScope).length;
    const now = Date.now();
    removeWhere(runs, (run) => {
      if (!inScope(run) || run.status === 'running') return false;
      if (query.days === 0) return true;
      const days = query.days ?? tasks.find((task) => task.name === run.taskName)?.logRetentionDays;
      return days !== undefined && run.startedAt < mockDateTime(now - days * 86_400_000);
    });
    const afterAge = runs.filter(inScope).length;
    if (query.days === undefined) {
      const ranks = new Map<string, number>();
      const expired = new Set(
        runs
          .filter((run) => inScope(run) && run.status !== 'running')
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id - a.id)
          .filter((run) => {
            const rank = (ranks.get(run.taskName) ?? 0) + 1;
            ranks.set(run.taskName, rank);
            return rank > (tasks.find((task) => task.name === run.taskName)?.logRetentionRuns ?? 1000);
          }),
      );
      removeWhere(runs, (run) => expired.has(run));
    }
    const after = runs.filter(inScope).length;
    for (const task of tasks.filter((task) => matchesFilter(task.name, query.taskName))) {
      const taskRuns = runs.filter((run) => run.taskName === task.name);
      task.totalRuns = taskRuns.length;
      task.successCount = taskRuns.filter((run) => run.status === 'success').length;
      task.failedCount = taskRuns.filter((run) => run.status === 'failed').length;
      task.alertCount = taskRuns.filter((run) => run.alertMessage).length;
    }
    return ok(
      {
        message: `清理完成：删除 ${before - after} 条运行日志（保留运行中记录）`,
        deletedByAge: before - afterAge,
        deletedByCount: afterAge - after,
        totalBefore: before,
        totalAfter: after,
      },
      '清理完成',
    );
  }),

  mock(systemSchedulerContract.runtime, ({ ok }) =>
    ok({ queues: runtimeQueues, instances: runtimeInstances, warnings: runtimeWarnings }),
  ),

  mock(systemSchedulerContract.pauseQueue, ({ params, ok }) => {
    const queue = runtimeQueue(params.name);
    if (!queue) return notFound('调度队列不存在');
    queue.paused = true;
    queue.pausedOn = mockDateTime();
    return ok({ name: queue.name, paused: true, message: '队列已暂停' }, '队列已暂停');
  }),

  mock(systemSchedulerContract.resumeQueue, ({ params, ok }) => {
    const queue = runtimeQueue(params.name);
    if (!queue) return notFound('调度队列不存在');
    queue.paused = false;
    queue.pausedOn = null;
    return ok({ name: queue.name, paused: false, message: '队列已恢复' }, '队列已恢复');
  }),

  mock(systemSchedulerContract.redriveQueue, ({ params, body, ok }) => {
    const queue = runtimeQueue(params.name);
    if (!queue) return notFound('调度队列不存在');
    const affected = Math.min(queue.queued, body.limit);
    queue.queued = Math.max(0, queue.queued - affected);
    return ok({ name: queue.name, affected, message: `已重放 ${affected} 条死信作业` }, '重放完成');
  }),

  mock(systemSchedulerContract.failedJobs, ({ params, ok }) => {
    const queue = runtimeQueue(params.name);
    if (!queue) return notFound('调度队列不存在');
    return ok([]);
  }),
];
