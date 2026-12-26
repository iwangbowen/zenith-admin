import * as z from 'zod';
import {
  dateRangeQuery,
  idParam,
  logCleanupDaysQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  PROCESS_ROLES,
  SYSTEM_SCHEDULER_ALERT_CHANNELS,
  SYSTEM_SCHEDULER_ALERT_FILTERS,
  SYSTEM_SCHEDULER_RUN_STATUSES,
  SYSTEM_SCHEDULER_TASK_TYPES,
  SYSTEM_SCHEDULER_TRIGGER_TYPES,
} from '../constants';
import { acknowledgeSystemSchedulerAlertSchema, updateSystemSchedulerTaskConfigSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 任务策略字段：注册信息（含策略生效值）与持久化策略记录共用 */
const systemSchedulerTaskPolicyFields = {
  enabled: z.boolean(),
  logRetentionDays: z.int(),
  logRetentionRuns: z.int(),
  timeoutMs: z.int().nullable(),
  failureAlertThreshold: z.int(),
  alertEnabled: z.boolean(),
  alertChannels: z.array(z.enum(SYSTEM_SCHEDULER_ALERT_CHANNELS)),
  alertUserIds: z.array(z.int()),
  alertEmails: z.array(z.string()),
  alertWebhookUrl: z.string().nullable(),
  manualSingleton: z.boolean(),
};

/** 系统调度任务注册信息基础字段（任务中心与工作流引擎诊断共用） */
export const systemSchedulerTaskBaseSchema = z.object({
  name: z.string().meta({ example: 'export-file-cleanup' }),
  title: z.string(),
  module: z.string(),
  description: z.string().nullable(),
  taskType: z.enum(SYSTEM_SCHEDULER_TASK_TYPES),
  cronExpression: z.string().nullable(),
  registeredAt: z.string(),
  registeredNodeId: z.string(),
  registeredHostname: z.string(),
  registeredPid: z.int(),
  allowManualRun: z.boolean(),
  ...systemSchedulerTaskPolicyFields,
  lastRunAt: z.string().nullable(),
  lastRunStatus: z.enum(SYSTEM_SCHEDULER_RUN_STATUSES).nullable(),
  lastRunMessage: z.string().nullable(),
  lastDurationMs: z.int().nullable(),
});

export type SystemSchedulerTaskBase = z.infer<typeof systemSchedulerTaskBaseSchema>;

export const systemSchedulerTaskSchema = systemSchedulerTaskBaseSchema
  .extend({
    nextRunAt: z.string().nullable(),
    running: z.boolean(),
    totalRuns: z.int(),
    successCount: z.int(),
    failedCount: z.int(),
    alertCount: z.int(),
    lastAlertAt: z.string().nullable(),
    lastAlertMessage: z.string().nullable(),
    queueQueuedCount: z.int(),
    queueActiveCount: z.int(),
    queueDeferredCount: z.int(),
    queueTotalCount: z.int(),
    queueFailedCount: z.int(),
    queueCompletedCount: z.int(),
    queueStateCounts: z.record(z.string(), z.int()),
  })
  .meta({ id: 'SystemSchedulerTask' });

export type SystemSchedulerTask = z.infer<typeof systemSchedulerTaskSchema>;

export const systemSchedulerRunSchema = z
  .object({
    id: z.int(),
    taskName: z.string(),
    taskTitle: z.string(),
    taskType: z.enum(SYSTEM_SCHEDULER_TASK_TYPES),
    module: z.string(),
    triggerType: z.enum(SYSTEM_SCHEDULER_TRIGGER_TYPES),
    status: z.enum(SYSTEM_SCHEDULER_RUN_STATUSES),
    jobId: z.string().nullable(),
    nodeId: z.string().nullable(),
    nodeHostname: z.string().nullable(),
    nodePid: z.int().nullable(),
    triggeredBy: z.int().nullable(),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    durationMs: z.int().nullable(),
    resultMessage: z.string().nullable(),
    errorMessage: z.string().nullable(),
    alertedAt: z.string().nullable(),
    alertMessage: z.string().nullable(),
    alertSentAt: z.string().nullable(),
    alertChannels: z.array(z.enum(SYSTEM_SCHEDULER_ALERT_CHANNELS)),
    alertAckAt: z.string().nullable(),
    alertAckBy: z.int().nullable(),
    alertAckByName: z.string().nullable(),
    alertAckNote: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'SystemSchedulerRun' });

export type SystemSchedulerRun = z.infer<typeof systemSchedulerRunSchema>;

export const systemSchedulerNodeSchema = z
  .object({
    nodeId: z.string(),
    hostname: z.string(),
    pid: z.int(),
    /** 该进程承担的角色；只含 `api` 的节点仅声明任务、不执行 */
    roles: z.array(z.enum(PROCESS_ROLES)),
    version: z.string().nullable(),
    startedAt: z.string(),
    lastHeartbeatAt: z.string(),
    registeredTaskCount: z.int(),
    runningJobCount: z.int(),
    active: z.boolean(),
    stale: z.boolean(),
    metadata: z.record(z.string(), z.unknown()),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'SystemSchedulerNode' });

export type SystemSchedulerNode = z.infer<typeof systemSchedulerNodeSchema>;

export const systemSchedulerRunResultSchema = z
  .object({
    message: z.string(),
    runId: z.int().nullable().meta({ description: '本次触发对应的运行记录；已有排队作业、本次触发与之合并时为 null' }),
    jobId: z.string().nullable(),
  })
  .meta({ id: 'SystemSchedulerRunResult' });

export type SystemSchedulerRunResult = z.infer<typeof systemSchedulerRunResultSchema>;

/** 任务策略（持久化记录；时间戳为 ISO 8601） */
export const systemSchedulerTaskConfigSchema = z
  .object({
    taskName: z.string(),
    ...systemSchedulerTaskPolicyFields,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'SystemSchedulerTaskConfig' });

export type SystemSchedulerTaskConfig = z.infer<typeof systemSchedulerTaskConfigSchema>;

export const systemSchedulerCleanupResultSchema = z
  .object({
    message: z.string(),
    deletedByAge: z.int(),
    deletedByCount: z.int(),
    totalBefore: z.int(),
    totalAfter: z.int(),
  })
  .meta({ id: 'SystemSchedulerCleanupResult' });

export type SystemSchedulerCleanupResult = z.infer<typeof systemSchedulerCleanupResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const systemSchedulerRunSortFields = ['startedAt', 'endedAt', 'durationMs'] as const;

export const systemSchedulerRunListQuery = paginationQuery.extend({
  sortBy: z.enum(systemSchedulerRunSortFields).optional().meta({ description: '排序字段，默认按开始时间倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  taskName: z.string().optional(),
  taskType: queryEnum(SYSTEM_SCHEDULER_TASK_TYPES),
  triggerType: queryEnum(SYSTEM_SCHEDULER_TRIGGER_TYPES),
  status: queryEnum(SYSTEM_SCHEDULER_RUN_STATUSES),
  alertStatus: queryEnum(SYSTEM_SCHEDULER_ALERT_FILTERS),
  ...dateRangeQuery(),
});

export const systemSchedulerCleanupQuery = z.object({
  taskName: z.string().optional().meta({ description: '只清理该任务的运行日志；缺省清理全部' }),
  days: logCleanupDaysQuery.removeDefault().optional().meta({
    description: '清理多少天之前的运行日志；0 表示全部已结束日志，省略时按各任务留存策略清理；运行中记录始终保留',
  }),
});

export const systemSchedulerTaskNameParam = z.object({
  name: z.string().min(1).meta({ description: '系统调度任务标识', example: 'export-file-cleanup' }),
});

export const systemSchedulerQueueNameParam = z.object({
  name: z.string().min(1).max(128).meta({ description: 'pg-boss 队列名', example: 'async-tasks.batch' }),
});

export const systemSchedulerQueueRuntimeSchema = z
  .object({
    name: z.string(),
    paused: z.boolean(),
    pausedOn: z.string().nullable(),
    deadLetter: z.string().nullable(),
    partition: z.boolean(),
    notify: z.boolean(),
    queued: z.int().nonnegative(),
    ready: z.int().nonnegative(),
    deferred: z.int().nonnegative(),
    active: z.int().nonnegative(),
    failed: z.int().nonnegative(),
    total: z.int().nonnegative(),
    createdDelta: z.int(),
    completedDelta: z.int(),
    failedDelta: z.int(),
    deltaSeconds: z.int().nullable(),
    readyOldestSeconds: z.int().nullable(),
    waitP95Seconds: z.number().nullable(),
    runP95Seconds: z.number().nullable(),
    createdOn: z.string().nullable(),
    updatedOn: z.string().nullable(),
  })
  .meta({ id: 'SystemSchedulerQueueRuntime' });

export type SystemSchedulerQueueRuntime = z.infer<typeof systemSchedulerQueueRuntimeSchema>;

export const systemSchedulerInstanceSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    host: z.string(),
    pid: z.int(),
    version: z.string(),
    nodeVersion: z.string(),
    live: z.boolean(),
    supervise: z.boolean(),
    schedule: z.boolean(),
    migrate: z.boolean(),
    persistQueueStats: z.boolean(),
    persistWarnings: z.boolean(),
    poolMax: z.int().nullable(),
    poolTotal: z.int().nullable(),
    poolIdle: z.int().nullable(),
    poolWaiting: z.int().nullable(),
    crashRestarts: z.int(),
    startedOn: z.string(),
    heartbeatOn: z.string(),
    stoppedOn: z.string().nullable(),
    workers: z.array(
      z.object({
        queue: z.string(),
        localConcurrency: z.int().nullable(),
        active: z.int().nullable(),
      }),
    ),
  })
  .meta({ id: 'SystemSchedulerInstance' });

export type SystemSchedulerInstance = z.infer<typeof systemSchedulerInstanceSchema>;

export const systemSchedulerPersistedWarningSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    message: z.string(),
    data: z.record(z.string(), z.unknown()),
    createdAt: z.string(),
  })
  .meta({ id: 'SystemSchedulerPersistedWarning' });

export const systemSchedulerRuntimeSchema = z
  .object({
    queues: z.array(systemSchedulerQueueRuntimeSchema),
    instances: z.array(systemSchedulerInstanceSchema),
    warnings: z.array(systemSchedulerPersistedWarningSchema),
  })
  .meta({ id: 'SystemSchedulerRuntime' });

export type SystemSchedulerRuntime = z.infer<typeof systemSchedulerRuntimeSchema>;

export const systemSchedulerQueueActionSchema = z
  .object({
    name: z.string(),
    paused: z.boolean().optional(),
    affected: z.int().nonnegative().optional(),
    message: z.string(),
  })
  .meta({ id: 'SystemSchedulerQueueAction' });

export type SystemSchedulerQueueAction = z.infer<typeof systemSchedulerQueueActionSchema>;

export const systemSchedulerRedriveBodySchema = z.object({
  limit: z.int().min(1).max(10_000).default(1000),
  sourceName: z.string().min(1).max(128).optional(),
});

export const systemSchedulerQueueFailedJobSchema = z
  .object({
    id: z.string(),
    state: z.string(),
    retryCount: z.int(),
    createdOn: z.string(),
    completedOn: z.string().nullable(),
    data: z.record(z.string(), z.unknown()),
    output: z.unknown().nullable(),
    sourceName: z.string().nullable(),
    sourceId: z.string().nullable(),
  })
  .meta({ id: 'SystemSchedulerQueueFailedJob' });

export type SystemSchedulerQueueFailedJob = z.infer<typeof systemSchedulerQueueFailedJobSchema>;

export const systemSchedulerContract = defineContract(
  '/api/system-scheduler',
  {
    tasks: op.get('/tasks', {
      access: { permission: 'system:scheduler:view', platformOnly: 'multi-tenant' },
      response: z.array(systemSchedulerTaskSchema),
      summary: '系统调度任务列表',
    }),
    runs: op.get('/runs', {
      access: { permission: 'system:scheduler:view', platformOnly: 'multi-tenant' },
      query: systemSchedulerRunListQuery,
      response: paginated(systemSchedulerRunSchema),
      summary: '系统调度运行日志',
    }),
    cleanupRuns: op.post('/runs/cleanup', {
      command: {
        type: 'platform.system-scheduler.cleanup-runs',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:scheduler:cleanup', platformOnly: 'multi-tenant' },
      audit: '手动清理系统调度运行日志',
      query: systemSchedulerCleanupQuery,
      response: systemSchedulerCleanupResultSchema,
      summary: '手动清理系统调度运行日志',
    }),
    runDetail: op.get('/runs/{id}', {
      access: { permission: 'system:scheduler:view', platformOnly: 'multi-tenant' },
      params: idParam,
      response: systemSchedulerRunSchema,
      summary: '系统调度运行日志详情',
    }),
    acknowledgeAlert: op.post('/runs/{id}/ack-alert', {
      command: {
        type: 'platform.system-scheduler.acknowledge-alert',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:scheduler:alert', platformOnly: 'multi-tenant' },
      audit: '确认系统调度告警',
      params: idParam,
      body: acknowledgeSystemSchedulerAlertSchema,
      response: systemSchedulerRunSchema,
      summary: '确认系统调度告警',
    }),
    nodes: op.get('/nodes', {
      access: { permission: 'system:scheduler:view', platformOnly: 'multi-tenant' },
      query: paginationQuery,
      response: paginated(systemSchedulerNodeSchema),
      summary: '系统调度节点列表',
    }),
    runTask: op.post('/tasks/{name}/run', {
      access: { permission: 'system:scheduler:run', platformOnly: 'multi-tenant' },
      audit: '手动执行系统周期任务',
      params: systemSchedulerTaskNameParam,
      response: systemSchedulerRunResultSchema,
      summary: '手动执行系统周期任务',
      command: { type: 'system.scheduler.tasks.name.run.post', execution: 'durable', idempotency: 'required' },
    }),
    updateTaskConfig: op.put('/tasks/{name}/config', {
      command: {
        type: 'platform.system-scheduler.update-task-config',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:scheduler:config', platformOnly: 'multi-tenant' },
      audit: '更新系统调度任务策略',
      params: systemSchedulerTaskNameParam,
      body: updateSystemSchedulerTaskConfigSchema,
      response: systemSchedulerTaskConfigSchema,
      summary: '更新系统调度任务策略',
    }),
    runtime: op.get('/runtime', {
      access: { permission: 'system:scheduler:view', platformOnly: 'multi-tenant' },
      response: systemSchedulerRuntimeSchema,
      summary: 'pg-boss 队列、实例与持久化警告',
    }),
    pauseQueue: op.post('/queues/{name}/pause', {
      command: {
        type: 'platform.system-scheduler.pause-queue',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:scheduler:run', platformOnly: 'multi-tenant' },
      audit: '暂停系统队列消费',
      params: systemSchedulerQueueNameParam,
      response: systemSchedulerQueueActionSchema,
      summary: '暂停队列消费',
    }),
    resumeQueue: op.post('/queues/{name}/resume', {
      command: {
        type: 'platform.system-scheduler.resume-queue',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:scheduler:run', platformOnly: 'multi-tenant' },
      audit: '恢复系统队列消费',
      params: systemSchedulerQueueNameParam,
      response: systemSchedulerQueueActionSchema,
      summary: '恢复队列消费',
    }),
    redriveQueue: op.post('/queues/{name}/redrive', {
      command: {
        type: 'platform.system-scheduler.redrive-queue',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:scheduler:run', platformOnly: 'multi-tenant' },
      audit: '重放死信队列作业',
      params: systemSchedulerQueueNameParam,
      body: systemSchedulerRedriveBodySchema,
      response: systemSchedulerQueueActionSchema,
      summary: '重放死信队列作业',
    }),
    failedJobs: op.get('/queues/{name}/failed-jobs', {
      access: { permission: 'system:scheduler:view', platformOnly: 'multi-tenant' },
      params: systemSchedulerQueueNameParam,
      query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
      response: z.array(systemSchedulerQueueFailedJobSchema),
      summary: '查询队列失败作业',
    }),
  },
  { auditModule: '系统调度', tags: ['SystemScheduler'] },
);
