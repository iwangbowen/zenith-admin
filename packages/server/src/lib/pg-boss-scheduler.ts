/**
 * pg-boss 调度器
 * 基于 PostgreSQL SKIP LOCKED 实现精确一次执行和多进程安全。
 *
 * 用户可配置 Cron 与系统启动任务共用 pg-boss 执行，但日志与注册元数据分离。
 *
 * ─── 进程角色（config.roles）────────────────────────────────────────────────
 * 「声明」与「执行」在此分离，调用方（bootstrap / 各业务模块的 register*）不感知角色：
 * - 声明：注册表元数据、任务策略落库、createQueue / updateQueue、schedule / unschedule 写入。
 *   每个角色都做——api 要能校验任务类型、投递作业、在后台改启停、展示执行概览。
 * - 执行：work()（轮询领取作业）、pg-boss 的 supervise / cron monitor、孤儿清理与队列对账。
 *   只有 worker 角色做。api 角色的 boss 是「只发不执行」实例（supervise / schedule 关闭、小连接池）。
 * 例外：`forceLocal` 的系统队列 worker（节点亲和的任务中心队列）在任何角色都激活。
 *
 * 实现按职责拆分在 ./pg-boss-scheduler/ 子模块（state / system-tasks / cron / queues / system-recurring）；
 * 本文件是唯一对外门户：执行门禁实现位于 state.ts（schedulerExecutesJobs / assertExecutesJobs），
 * 仅 schedulerExecutesJobs 经此处再导出，assertExecutesJobs 不对外导出。
 */

// ─── 状态与健康（state）──────────────────────────────────────────────────────
export {
  getRecentSchedulerWarnings,
  getRunningJobCount,
  getSchedulerBamSummary,
  getSchedulerHealth,
  isSchedulerMaintaining,
  schedulerExecutesJobs,
} from './pg-boss-scheduler/state';
export type {
  SchedulerHealthSnapshot,
  SchedulerWarningRecord,
  SystemQueueWorkerRegistration,
  SystemRecurringJobRegistration,
  SystemSchedulerQueueMetrics,
  SystemSchedulerTaskInfo,
  SystemSchedulerTaskPolicy,
} from './pg-boss-scheduler/state';

// ─── 业务定时任务（cron）─────────────────────────────────────────────────────
export { CRON_SCHEDULE_TZ, previewCronSchedule, validateCronExpression } from './pg-boss-scheduler/cron-schedule';
export {
  connectScheduler,
  getRegisteredHandlers,
  getSchedulerIntrospection,
  inspectCronSchedules,
  purgeOrphanCronJobs,
  reconcileCronJobs,
  runJobOnce,
  scheduleJob,
  stopAllJobs,
  stopJob,
} from './pg-boss-scheduler/cron';
export type { CronScheduleReconcileResult } from './pg-boss-scheduler/cron';

// ─── 调度队列（queues）───────────────────────────────────────────────────────
export {
  CRON_JOBS_QUEUE,
  SYSTEM_RECURRING_QUEUE,
  countActiveWorkerNodes,
  ensureLocalNodeQueue,
  gcDeadNodeQueues,
  getQueueBacklog,
  getQueueDepthSnapshot,
  getQueueDepths,
  getSchedulerInstances,
  getSchedulerQueueRuntime,
  getSchedulerQueueStats,
  getSchedulerWarnings,
  getSystemQueueMetrics,
  isQueueNotFoundError,
  isSchedulerNodeAlive,
  nodeQueueName,
  pauseSchedulerQueue,
  previewRedriveSchedulerQueue,
  reconcileSchedulerQueues,
  redriveSchedulerQueue,
  registerLocalNodeQueueWorker,
  resumeSchedulerQueue,
  findSchedulerJobs,
} from './pg-boss-scheduler/queues';
export type { QueueDepth, QueueDepthSnapshot, SchedulerQueueRuntime } from './pg-boss-scheduler/queues';

// ─── 系统周期任务与系统队列（system-recurring）────────────────────────────────
export {
  bindSchedulerWorkers,
  declareSchedulerSupportQueue,
  deleteSystemJob,
  getSystemJobState,
  prepareSchedulerCatalog,
  provisionSchedulerCatalog,
  purgeOrphanSystemTasks,
  reconcileSystemSchedules,
  registerSystemLedgerWorker,
  registerSystemQueueWorker,
  registerSystemRecurringJob,
  registerSystemRecurringJobs,
  runSystemRecurringJobNow,
  sendSystemJob,
  sendSystemJobAfter,
  updateSystemTaskRuntimePolicy,
} from './pg-boss-scheduler/system-recurring';

// ─── 共享类型再导出 ──────────────────────────────────────────────────────────
export type {
  SystemSchedulerRunStatus,
  SystemSchedulerTaskType,
  SystemSchedulerTriggerType,
} from '@zenith/shared/platform';
export type { SystemSchedulerAlertChannel } from '@zenith/shared/chat';
