/** 业务定时任务（cron_jobs）：handler 注册表、单次执行与超时竞速、schedule 对账、
 * 调度器初始化/停机与公开的 scheduleJob / stopJob / runJobOnce。 */
import { and, desc, eq, gte, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { JobWithMetadata, SendOptions } from 'pg-boss';
import { CRON_HEALTH_RULES, isRecurrenceRule, schedulerExpression } from '@zenith/shared/platform';
import type { CronRunStatus, CronRunTrigger, ProcessRole } from '@zenith/shared/platform';
import { config } from '../../config';
import { db } from '../../db';
import { cronJobLogs, cronJobs, dbBackups, systemSchedulerNodes, users } from '../../db/schema';
import { runWithCorrelationId, runWithParentRef } from '../context';
import { formatFileTimestamp } from '../datetime';
import { captureException } from '../error-tracking/reporter';
import logger from '../logger';
import { withAsyncSpan } from '../telemetry-context';
import {
  CRON_JOBS_QUEUE,
  cancelQueuedJobs,
  ensureScheduledWorker,
  localNodeQueueOptions,
  localNodeQueues,
  pruneSchedules,
  resetQueueDepthCache,
  scheduledQueueWorkerIds,
  scheduledSendOptions,
} from './queues';
import { shouldRunSchedulerReconcile } from './reconcile-gate';
import {
  assertExecutesJobs,
  getBoss,
  getBossOrNull,
  getRecentSchedulerWarnings,
  getWipByQueue,
  ledgerWorkers,
  recordSchedulerWarning,
  refreshSchedulerHealth,
  schedulerExecutesJobs,
  schedulerHeartbeatTimer,
  schedulerNodeHostname,
  schedulerNodeId,
  schedulerNodePid,
  setBoss,
  setSchedulerHeartbeatTimer,
  systemQueueWorkers,
  systemRecurringJobs,
  type SchedulerWarningRecord,
  type SystemQueueWorkerInfo,
  type SystemRecurringJobInfo,
} from './state';
import { heartbeatSystemSchedulerNode } from './system-tasks';
import { parseCronExpression } from '../lazy-cron-parser';

/** 定时任务失败 → 推送告警卡片给任务创建者（无则推给系统管理员） */
async function pushCronFailureAlert(jobId: number, jobName: string, message: string): Promise<void> {
  try {
    const { notify } = await import('../../services/messaging/notification-outbox.service');
    const [job] = await db
      .select({ createdBy: cronJobs.createdBy })
      .from(cronJobs)
      .where(eq(cronJobs.id, jobId))
      .limit(1);
    let targetId = job?.createdBy ?? null;
    if (!targetId) {
      const [admin] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.username, 'admin'), isNull(users.tenantId)))
        .limit(1);
      targetId = admin?.id ?? null;
    }
    if (!targetId) return;
    await notify('ops.scheduler.job_failed', {
      recipients: [{ type: 'user', id: targetId }],
      vars: { jobName, errorMessage: message.slice(0, 200) },
      tenantId: null,
      // 保持聊天卡片渠道，避免告警投递位置漂移
      channelPolicy: { only: ['chat'] },
      link: '/system/cron-jobs',
    });
  } catch (err) {
    logger.error('[cron] 失败告警卡片推送异常', err);
  }
}

/** 业务定时任务的 Cron 求值时区（pg-boss 调度与统计侧的下次执行 / 漏跑判定共用） */
export const CRON_SCHEDULE_TZ = 'Asia/Shanghai';

// ─── Handler 注册表 ──────────────────────────────────────────────────────────

type HandlerFn = (params?: string | null) => Promise<string>;
const handlerRegistry = new Map<string, HandlerFn>();

handlerRegistry.set('echo', async (params) => {
  return `Echo: ${params ?? 'no params'}`;
});

handlerRegistry.set('databaseBackup', async (params) => {
  const type = params === 'drizzle_export' ? 'drizzle_export' : 'pg_dump';
  const timestamp = formatFileTimestamp();
  const [backup] = await db
    .insert(dbBackups)
    .values({ name: `cron-${type}-${timestamp}`, type, status: 'pending' })
    .returning();
  const { createDrizzleExportBackup, createPgDumpBackup } = await import('../db-backup');
  const run = type === 'pg_dump' ? createPgDumpBackup : createDrizzleExportBackup;
  await run(backup.id);
  return `数据库备份完成 (${type}), ID: ${backup.id}`;
});

handlerRegistry.set('publishScheduledAnnouncements', async () => {
  const { publishScheduledAnnouncements } = await import('../../services/messaging/announcements.service');
  const count = await publishScheduledAnnouncements();
  return `自动发布了 ${count} 条定时公告`;
});

handlerRegistry.set('cleanupTerminalRecordings', async () => {
  const { cleanupRecordings } = await import('../../services/ops/terminal-recordings.service');
  const r = await cleanupRecordings();
  return `清理终端录屏：按保留天数删除 ${r.deletedByAge} 条、按容量删除 ${r.deletedBySize} 条，释放约 ${(r.freedBytes / 1024 / 1024).toFixed(2)} MB`;
});

handlerRegistry.set('finalizeStaleReplays', async () => {
  const { finalizeStaleReplays } = await import('../../services/analytics/session-replays.service');
  const count = await finalizeStaleReplays();
  return `收尾闲置回放会话 ${count} 个`;
});

handlerRegistry.set('sslCertificateInspection', async () => {
  const { inspectExpiringSslCertificates } = await import('../../services/ops/ssl-certificates.service');
  const r = await inspectExpiringSslCertificates();
  return `SSL 证书巡检：即将过期 ${r.expiring} 张、已过期 ${r.expired} 张${r.notified ? '，已通知管理员' : ''}`;
});

handlerRegistry.set('probeOpsHosts', async () => {
  const { probeAllOpsHosts } = await import('../../services/ops/hosts.service');
  const r = await probeAllOpsHosts();
  return `运维主机探测：共 ${r.total} 台，在线 ${r.online}、离线 ${r.offline}`;
});

handlerRegistry.set('closeExpiredPaymentOrders', async () => {
  const { closeExpiredOrders } = await import('../../services/payment/payment-reconciliation.service');
  const count = await closeExpiredOrders();
  return `关闭过期支付订单 ${count} 笔`;
});

handlerRegistry.set('executeDueDeductions', async () => {
  const { executeDueDeductions } = await import('../../services/payment/payment-contract.service');
  const count = await executeDueDeductions();
  return `执行到期代扣 ${count} 笔`;
});

handlerRegistry.set('syncPaymentDisputes', async () => {
  const { syncPaymentDisputes } = await import('../../services/payment/payment-dispute.service');
  const count = await syncPaymentDisputes();
  return `同步渠道投诉 ${count} 条`;
});

handlerRegistry.set('paymentReconciliation', async () => {
  const { runReconciliation } = await import('../../services/payment/payment-reconciliation.service');
  const r = await runReconciliation();
  return `支付对账完成：核对 ${r.checked} 笔，纠正 ${r.fixed} 笔`;
});

handlerRegistry.set('dispatchNotifications', async () => {
  const { dispatchPendingNotifications } = await import('../../services/messaging/notification-outbox.service');
  const count = await dispatchPendingNotifications();
  return `补投通知事件 ${count} 条`;
});

handlerRegistry.set('aggregateNotificationDigests', async () => {
  const { aggregateNotificationDigests } = await import('../../services/messaging/notification-outbox.service');
  const r = await aggregateNotificationDigests();
  return `聚合通知摘要 ${r.groups} 组（${r.items} 条）`;
});

handlerRegistry.set('retryFailedSharing', async () => {
  const { retryFailedSharingOrders, syncProcessingSharingOrders } =
    await import('../../services/payment/payment-sharing.service');
  const r = await retryFailedSharingOrders();
  const s = await syncProcessingSharingOrders();
  return `重试失败分账单 ${r.scanned} 条（成功 ${r.succeeded}），同步处理中分账单 ${s.scanned} 条（完结 ${s.finished}）`;
});

handlerRegistry.set('generateDailySettlements', async () => {
  const { generateDailySettlements } = await import('../../services/payment/payment-settlement.service');
  const r = await generateDailySettlements();
  return `T+1 自动结算：生成 ${r.generated} 个批次，跳过 ${r.skipped} 个（已存在）`;
});

handlerRegistry.set('syncPaymentTransfers', async () => {
  const { syncProcessingTransfers } = await import('../../services/payment/payment-transfer.service');
  const r = await syncProcessingTransfers();
  return `同步处理中转账单 ${r.scanned} 条，完结 ${r.finished} 条`;
});

handlerRegistry.set('autoPaymentRecon', async () => {
  const { planPaymentReconciliation } = await import('../../services/payment/payment-recon-tasks');
  const r = await planPaymentReconciliation();
  return `自动对账：新建 ${r.planned} 个账期，提交 ${r.submitted} 项任务`;
});

handlerRegistry.set('analyticsRollupDaily', async (params) => {
  const { rebuildRollup } = await import('../../services/analytics/analytics-rollup.service');
  const days = Number(params) || 2;
  const n = await rebuildRollup(days);
  return `重建每日聚合 ${n} 条`;
});

handlerRegistry.set('analyticsSegmentRefresh', async () => {
  const { refreshAllSegments } = await import('../../services/analytics/analytics-segments.service');
  const r = await refreshAllSegments();
  return `分群定时刷新：共 ${r.total} 个，成功 ${r.succeeded} 个，失败 ${r.failed} 个`;
});

handlerRegistry.set('evaluateErrorAlerts', async () => {
  const { evaluateAlerts } = await import('../../services/analytics/error-alert.service');
  const r = await evaluateAlerts();
  return `错误告警评估：规则 ${r.evaluated} 条，触发 ${r.triggered} 条`;
});

handlerRegistry.set('dispatchReportSubscriptions', async () => {
  const { dispatchDueSubscriptions } = await import('../../services/report/report-subscription.service');
  const r = await dispatchDueSubscriptions();
  return `报表订阅分发：检查 ${r.checked} 个，推送 ${r.pushed} 个`;
});

handlerRegistry.set('refreshReportMaterializations', async () => {
  const { dispatchDueMaterializations } = await import('../../services/report/report-dataset.service');
  const r = await dispatchDueMaterializations();
  return `报表物化刷新：检查 ${r.checked} 个，刷新 ${r.refreshed} 个`;
});

handlerRegistry.set('dispatchReportAlerts', async () => {
  const { dispatchDueAlerts } = await import('../../services/report/report-alert.service');
  const r = await dispatchDueAlerts();
  return `报表预警分发：检查 ${r.checked} 个，触发 ${r.triggered} 个`;
});

/** 已注册 handler 名称列表（供前端下拉选择） */
export function getRegisteredHandlers(): string[] {
  return Array.from(handlerRegistry.keys());
}

// ─── pg-boss 通用 Worker ────────────────────────────────────────────────────

interface JobData {
  handlerName: string;
  params: string | null;
  jobId: number;
  trigger: CronRunTrigger;
  /** 手动执行的操作人 */
  triggeredBy: number | null;
}

type CronJobWithMetadata = JobWithMetadata<JobData>;

/** 执行结果落库：日志行 + 任务最近状态一次写完 */
async function settleCronRun(
  logId: number,
  jobId: number,
  startedAt: Date,
  status: Extract<CronRunStatus, 'success' | 'fail' | 'timeout'>,
  message: string,
): Promise<void> {
  const endedAt = new Date();
  const durationMs = endedAt.getTime() - startedAt.getTime();
  const isSuccess = status === 'success';
  await Promise.all([
    db
      .update(cronJobs)
      .set({ lastRunStatus: status, lastRunMessage: message.slice(0, 1024) })
      .where(eq(cronJobs.id, jobId)),
    db
      .update(cronJobLogs)
      .set({
        endedAt,
        durationMs,
        status,
        output: isSuccess ? message.slice(0, 2048) : null,
        errorMessage: isSuccess ? null : message.slice(0, 2048),
      })
      .where(eq(cronJobLogs.id, logId)),
  ]);
}

/** 按 monitorTimeout（秒）给 handler 计时；超时时先落库再抛错，handler 本身无法被打断 */
function raceWithTimeout<T>(promise: Promise<T>, timeoutSeconds: number | null): Promise<T> {
  if (!timeoutSeconds || timeoutSeconds <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CronRunTimeoutError(timeoutSeconds)), timeoutSeconds * 1000);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

class CronRunTimeoutError extends Error {
  constructor(readonly timeoutSeconds: number) {
    super(`执行超过 ${timeoutSeconds} 秒仍未完成，已按超时处理`);
    this.name = 'CronRunTimeoutError';
  }
}

/** 在调度队列上执行一条业务定时任务作业 */
async function runCronJob(job: CronJobWithMetadata): Promise<void> {
  const { handlerName, params, jobId } = job.data;
  const fn = handlerRegistry.get(handlerName);
  const startedAt = new Date();
  // 重试由 pg-boss 发起，此时 retryCount > 0；首次执行按投递方声明的来源记录
  const attempt = job.retryCount ?? 0;
  const trigger: CronRunTrigger = attempt > 0 ? 'retry' : job.data.trigger;
  const scheduledAt = job.startAfter ?? job.createdOn ?? null;
  const runContext = {
    trigger,
    attempt,
    scheduledAt,
    nodeId: schedulerNodeId,
    triggeredBy: job.data.triggeredBy,
  };

  const [jobRow] = await db
    .select({ name: cronJobs.name, monitorTimeout: cronJobs.monitorTimeout })
    .from(cronJobs)
    .where(eq(cronJobs.id, jobId))
    .limit(1);
  const jobName = jobRow?.name ?? `job_${jobId}`;
  const executionCount = (await db.$count(cronJobLogs, eq(cronJobLogs.jobId, jobId))) + 1;

  if (!fn) {
    const msg = `Handler "${handlerName}" not found`;
    await Promise.all([
      db
        .update(cronJobs)
        .set({ lastRunAt: startedAt, lastRunStatus: 'fail', lastRunMessage: msg })
        .where(eq(cronJobs.id, jobId)),
      db.insert(cronJobLogs).values({
        jobId,
        jobName,
        executionCount,
        startedAt,
        endedAt: new Date(),
        durationMs: 0,
        status: 'fail',
        errorMessage: msg,
        ...runContext,
      }),
    ]);
    void pushCronFailureAlert(jobId, jobName, msg);
    throw new Error(msg);
  }

  const [logRow] = await db
    .insert(cronJobLogs)
    .values({
      jobId,
      jobName,
      executionCount,
      startedAt,
      status: 'running',
      ...runContext,
    })
    .returning();
  await db
    .update(cronJobs)
    .set({ lastRunAt: startedAt, lastRunStatus: 'running', lastRunMessage: null })
    .where(eq(cronJobs.id, jobId));

  // 超时后 handler 仍在后台运行，迟到的结果只记日志、不再回写，避免把 timeout 覆盖成 success。
  // Cron payload 没有请求侧持久化上下文，因此为本次执行建立独立的业务关联节点，
  // 不把不存在的来源 request / OTel trace 伪装成可恢复的父链。
  const correlationId = `cron:${jobId}:${logRow.id}`;
  const execution = runWithCorrelationId(correlationId, () =>
    runWithParentRef(`cron:${jobId}`, () =>
      withAsyncSpan(
        'zenith.cron.job',
        async () => {
          // Cron 不经过 HTTP middleware，显式记录执行边界，保证链路页能定位到应用日志。
          logger.info({ cronJobId: jobId, cronLogId: logRow.id, handlerName }, 'Cron job started');
          const result = await fn(params);
          logger.info({ cronJobId: jobId, cronLogId: logRow.id, handlerName }, 'Cron job completed');
          return result;
        },
        {
          'zenith.async.kind': 'cron_job',
          'zenith.cron.job_id': jobId,
          'zenith.cron.handler': handlerName,
          'zenith.cron.attempt': attempt,
          'zenith.cron.trigger': trigger,
        },
      ),
    ),
  );
  let resultMessage: string;
  try {
    resultMessage = await raceWithTimeout(execution, jobRow?.monitorTimeout ?? null);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const status = err instanceof CronRunTimeoutError ? 'timeout' : 'fail';
    captureException(err, {
      kind: 'cron_failure',
      job: { type: `cron:${handlerName}`, id: logRow.id, final: true },
      extra: { jobId, jobName, handlerName, status, executionCount },
    });
    await settleCronRun(logRow.id, jobId, startedAt, status, errorMessage);
    if (status === 'timeout') {
      execution.then(
        () => logger.warn(`Cron job ${jobId} (${jobName}) finished after timeout was recorded`),
        (lateErr: unknown) => logger.warn(`Cron job ${jobId} (${jobName}) failed after timeout was recorded:`, lateErr),
      );
    }
    logger.error(`Cron job ${jobId} (${jobName}) ${status}:`, err);
    void pushCronFailureAlert(jobId, jobName, errorMessage);
    throw err;
  }
  await settleCronRun(logRow.id, jobId, startedAt, 'success', resultMessage);
}

// ─── 业务定时任务（cron_jobs）在调度队列上的映射 ─────────────────────────────────

function cronScheduleKey(jobId: number): string {
  return String(jobId);
}

function cronJobSendOptions(
  job: Pick<typeof cronJobs.$inferSelect, 'id' | 'retryCount' | 'retryInterval' | 'retryBackoff' | 'monitorTimeout'>,
): SendOptions {
  return scheduledSendOptions(
    cronScheduleKey(job.id),
    { retryLimit: job.retryCount, retryDelay: job.retryInterval, retryBackoff: job.retryBackoff },
    job.monitorTimeout,
  );
}

function cronJobPayload(
  job: Pick<typeof cronJobs.$inferSelect, 'id' | 'handler' | 'params'>,
  trigger: CronRunTrigger,
  triggeredBy: number | null = null,
): JobData {
  return { handlerName: job.handler, params: job.params, jobId: job.id, trigger, triggeredBy };
}

async function ensureCronQueue(): Promise<string | null> {
  return ensureScheduledWorker<JobData>(CRON_JOBS_QUEUE, runCronJob);
}

/**
 * 启动期对账：上一进程在执行中崩溃 / 重启时留下的 `running` 记录永远不会被收尾，
 * 会让「运行中」长期虚高并误报运行超时。把不属于任何在线节点的运行中记录标为失败。
 * 本节点在此之前已上报心跳，因此自己刚写入的记录不会被误伤。
 */
async function closeOrphanRunningLogs(): Promise<void> {
  const staleBefore = new Date(Date.now() - CRON_HEALTH_RULES.schedulerHeartbeatStaleMs);
  const activeNodeIds = (
    await db
      .select({ nodeId: systemSchedulerNodes.nodeId })
      .from(systemSchedulerNodes)
      .where(and(eq(systemSchedulerNodes.active, true), gte(systemSchedulerNodes.lastHeartbeatAt, staleBefore)))
  ).map((r) => r.nodeId);
  // notInArray([]) 求值为 true，会把全部运行中记录关掉；无在线节点时只处理无归属的旧记录
  const orphanCondition =
    activeNodeIds.length > 0
      ? or(isNull(cronJobLogs.nodeId), notInArray(cronJobLogs.nodeId, activeNodeIds))
      : isNull(cronJobLogs.nodeId);
  const closed = await db
    .update(cronJobLogs)
    .set({
      status: 'fail',
      endedAt: sql`now()`,
      // 真实执行时长未知（进程何时消失无从得知），保持 null 以免拉高耗时均值
      durationMs: null,
      errorMessage: '调度节点重启，执行被中断',
    })
    .where(and(eq(cronJobLogs.status, 'running'), orphanCondition))
    .returning({ id: cronJobLogs.id, jobId: cronJobLogs.jobId });
  if (closed.length === 0) return;
  // 任务表的最近状态若仍停在 running，同样收尾（只改被关闭记录对应的任务）
  const jobIds = [...new Set(closed.map((r) => r.jobId))];
  await db
    .update(cronJobs)
    .set({ lastRunStatus: 'fail', lastRunMessage: '调度节点重启，执行被中断' })
    .where(and(inArray(cronJobs.id, jobIds), eq(cronJobs.lastRunStatus, 'running')));
  logger.warn(`pg-boss: 已关闭 ${closed.length} 条无归属节点的运行中执行记录`);
}

export interface CronScheduleReconcileResult {
  /** 启用中却没有 schedule 的任务 ID */
  missing: number[];
  /** 有 schedule 但任务已停用 / 不存在的 key */
  orphans: string[];
}

/** 对账 pg-boss schedule 与 cron_jobs：启用任务必须各有一条 keyed schedule，多余的 schedule 删除 */
async function reconcileCronSchedules(
  enabledJobs: Array<typeof cronJobs.$inferSelect>,
): Promise<CronScheduleReconcileResult> {
  const orphans = await pruneSchedules(CRON_JOBS_QUEUE, new Set(enabledJobs.map((job) => cronScheduleKey(job.id))));
  for (const job of enabledJobs) {
    await _scheduleOne(job);
  }
  return { missing: [], orphans };
}

/** 只读对账（供健康状态查询）：不修改任何 schedule */
export async function inspectCronSchedules(): Promise<CronScheduleReconcileResult> {
  const b = getBossOrNull();
  if (!b) return { missing: [], orphans: [] };
  const [schedules, enabledJobs] = await Promise.all([
    b.getSchedules(CRON_JOBS_QUEUE),
    db.select({ id: cronJobs.id }).from(cronJobs).where(eq(cronJobs.status, 'enabled')),
  ]);
  const scheduled = new Set(schedules.map((s) => s.key ?? ''));
  const enabled = new Set(enabledJobs.map((j) => cronScheduleKey(j.id)));
  return {
    missing: enabledJobs.filter((j) => !scheduled.has(cronScheduleKey(j.id))).map((j) => j.id),
    orphans: [...scheduled].filter((key) => !enabled.has(key)),
  };
}

// ─── 公开 API ────────────────────────────────────────────────────────────────

export async function connectScheduler(provision = false): Promise<void> {
  const executes = !provision && schedulerExecutesJobs();
  // 惰性加载：pg-boss 模块图较大（含 @opentelemetry/api 等），仅在真正初始化调度器时加载
  const { PgBoss } = await import('pg-boss');
  const createdBoss = new PgBoss({
    connectionString: config.databaseUrl,
    schema: 'pgboss',
    migrate: provision,
    instanceName: config.roles.label,
    // api 角色只投递不执行：关闭维护（过期 / 归档 / 心跳判死）与 cron monitor，两者都由 worker 承担；
    // schedule() / unschedule() 是纯 SQL 写入，不受 schedule 开关影响，后台改启停仍可在 api 上生效
    supervise: executes,
    superviseIntervalSeconds: 30,
    schedule: executes,
    // 连接池上限显式声明（禁止依赖 pg-boss 默认）：只发不执行的实例 send/schedule 都是单条 SQL；
    // 执行端取 PGBOSS_WORKER_MAX_CONNECTIONS，纳入 lib/db-budget.ts 的总量校验
    max: executes ? config.database.pgbossWorkerMaxConnections : 2,
    // 低延迟唤醒：监听连接额外占 1 条连接（已计入 db-budget 的 listen=2，另一个供缓存失效广播）
    useListenNotify: true,
    // 运维警告落到 pgboss 自己的表里保留 7 天，多实例可回溯；实时信号仍走 warning 事件
    persistWarnings: true,
    warningRetentionDays: 7,
    // 队列深度 / 等待与执行耗时直方图落 queue_stats（按天分区，仅 worker 维护阶段写入）
    persistQueueStats: true,
    queueStatRetentionDays: 7,
    // 让跨进程异步链路延续生产者 trace（无有效 OTel SDK 时为 no-op）
    openTelemetry: { propagateContext: true },
  });

  createdBoss.on('error', (err: unknown) => logger.error('pg-boss error:', err));
  // warning 事件没有监听者时会被静默丢弃：队列积压、vacuum 受阻、索引膨胀等都在这里上报
  createdBoss.on('warning', recordSchedulerWarning);
  // 异步索引迁移（BAM）进度：失败进警告缓冲，其余记日志
  createdBoss.on('bam', (event) => {
    if (event.status === 'failed') {
      recordSchedulerWarning({
        message: `异步迁移 ${event.name}（${event.table}）失败：${event.error ?? '未知错误'}`,
        data: { type: 'bam_failed', ...event },
      });
    } else {
      logger.info(`pg-boss BAM ${event.name} ${event.status}${event.table ? ` (${event.table})` : ''}`);
    }
  });
  createdBoss.on('listening', (event) => {
    if (event.attempts > 1) logger.info('pg-boss LISTEN/NOTIFY listener reconnected', event);
  });

  logger.info(`pg-boss: starting (${executes ? 'executes jobs' : 'send-only'})...`);
  try {
    // 生产编排下数据库可能晚于进程就绪；pg-boss 自带指数退避重试，开发环境保持快速失败
    await createdBoss.start({ attempts: config.isDevelopment ? 1 : 5 });
  } catch (error) {
    await createdBoss.stop({ graceful: false }).catch(() => undefined);
    throw error;
  }
  setBoss(createdBoss);
  logger.info('pg-boss started');
  if (!provision) void refreshSchedulerHealth().catch((err) => logger.warn('pg-boss: schema 健康检查失败', err));
}

export async function bindCronWorker(): Promise<void> {
  await ensureCronQueue();
}

export async function reconcileCronJobs(): Promise<void> {
  if (!(await shouldRunSchedulerReconcile('业务定时任务调度'))) return;
  await purgeOrphanCronJobs();
  await closeOrphanRunningLogs().catch((err) => logger.warn('pg-boss: 关闭无归属运行中记录失败', err));

  const jobs = await db.select().from(cronJobs).where(eq(cronJobs.status, 'enabled'));
  const reconciled = await reconcileCronSchedules(jobs);
  logger.info('pg-boss: reconciled business cron schedules', {
    enabled: jobs.length,
    removed: reconciled.orphans.length,
  });
}

/**
 * 清理 handler 已从代码中移除的业务定时任务。
 *
 * 这类任务留在库里会按 cron 持续触发，每次都以 `Handler "xxx" not found` 失败并推送告警。
 * 启动时对账删除，保证「代码里的 handler 注册表」是任务存在与否的唯一依据。
 */
export async function purgeOrphanCronJobs(): Promise<void> {
  assertExecutesJobs('清理 handler 失效的定时任务');
  const known = [...handlerRegistry.keys()];
  // 注册表为空说明 handler 模块尚未加载完成，此时对账会误删全部任务
  if (known.length === 0) return;
  // 对账围栏：混版本/异注册表/非 leader 时跳过破坏性删除（见 reconcile-gate.ts）
  if (!(await shouldRunSchedulerReconcile('定时任务对账'))) return;
  const orphans = await db
    .delete(cronJobs)
    .where(notInArray(cronJobs.handler, known))
    .returning({ id: cronJobs.id, name: cronJobs.name, handler: cronJobs.handler });
  if (orphans.length === 0) return;
  for (const job of orphans) {
    await getBoss()
      .unschedule(CRON_JOBS_QUEUE, cronScheduleKey(job.id))
      .catch(() => undefined);
    await cancelQueuedJobs(CRON_JOBS_QUEUE, cronScheduleKey(job.id)).catch(() => undefined);
  }
  logger.warn(
    `pg-boss: 已清理 ${orphans.length} 个 handler 失效的定时任务：` +
      orphans.map((job) => `${job.name}(${job.handler})`).join('、'),
  );
}

async function _scheduleOne(job: typeof cronJobs.$inferSelect): Promise<boolean> {
  const b = getBoss();
  const precision = job.schedulePrecision ?? 'minute';
  // 同名 key 的 schedule 已存在时 pg-boss 直接更新表达式与选项
  await b.schedule(
    CRON_JOBS_QUEUE,
    schedulerExpression(job.cronExpression, precision),
    cronJobPayload(job, 'schedule'),
    {
      tz: CRON_SCHEDULE_TZ,
      key: cronScheduleKey(job.id),
      missed: job.missedPolicy ?? 'skip',
      ...(isRecurrenceRule(job.cronExpression) ? {} : { precision }),
      ...cronJobSendOptions(job),
    },
  );
  return true;
}

/** 注册 / 更新一个任务的 schedule（任务保存或启用时调用） */
export async function scheduleJob(job: typeof cronJobs.$inferSelect): Promise<boolean> {
  return _scheduleOne(job);
}

/** 停用 / 删除任务：删掉 schedule，并取消该任务尚未开始的排队作业 */
export async function stopJob(jobId: number): Promise<void> {
  try {
    await getBoss().unschedule(CRON_JOBS_QUEUE, cronScheduleKey(jobId));
    await cancelQueuedJobs(CRON_JOBS_QUEUE, cronScheduleKey(jobId));
  } catch (err) {
    logger.warn(`pg-boss: failed to unschedule job ${jobId}:`, err);
  }
}

export async function runJobOnce(
  jobId: number,
  triggeredBy: number | null = null,
): Promise<{ success: boolean; message: string }> {
  const [job] = await db.select().from(cronJobs).where(eq(cronJobs.id, jobId)).limit(1);
  if (!job) return { success: false, message: '任务不存在' };

  const b = getBoss();
  const workerId = scheduledQueueWorkerIds.get(CRON_JOBS_QUEUE);

  const logsBefore = await db.$count(cronJobLogs, eq(cronJobLogs.jobId, jobId));
  const sentId = await b.send(CRON_JOBS_QUEUE, cronJobPayload(job, 'manual', triggeredBy), cronJobSendOptions(job));
  // stately 策略下同一任务已有一条排队作业时插入被吞掉（返回 null），本次触发与之合并
  if (!sentId) {
    return { success: true, message: '该任务已有一次待执行的作业，本次手动触发已与其合并' };
  }
  // 跳过本轮轮询间隔，让 worker 立刻去取；api 角色没有本地 worker，由 worker 进程按轮询间隔领取
  if (workerId) b.notifyWorker(workerId);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const logsNow = await db.$count(cronJobLogs, eq(cronJobLogs.jobId, jobId));
    if (logsNow > logsBefore) {
      const [latestLog] = await db
        .select()
        .from(cronJobLogs)
        .where(eq(cronJobLogs.jobId, jobId))
        .orderBy(desc(cronJobLogs.id))
        .limit(1);
      if (latestLog && latestLog.status !== 'running') {
        return { success: latestLog.status === 'success', message: latestLog.output ?? latestLog.errorMessage ?? '' };
      }
    }
    await new Promise<void>((r) => setTimeout(r, 500));
  }

  return { success: true, message: '任务已投递，正在后台执行（同一任务不重叠执行，可能在排队）' };
}

/**
 * 停止 pg-boss。
 * @param drainTimeoutMs 执行角色等待在飞作业收尾的预算（pg-boss graceful stop 的 timeout；缺省 30s）。
 *   只发不执行的 api 实例没有在飞作业，直接非 graceful 关闭，不占用停机预算。
 */
export async function stopAllJobs(drainTimeoutMs?: number): Promise<void> {
  // Stop claiming before pg-boss/database teardown. Expired leases recover after a forced exit.
  const drains = [...ledgerWorkers.values()].map((worker) => worker.stop());
  await Promise.race([
    Promise.allSettled(drains),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(drainTimeoutMs ?? 30_000, 1_000));
      timer.unref?.();
    }),
  ]);
  ledgerWorkers.clear();
  const currentBoss = getBossOrNull();
  if (currentBoss) {
    if (schedulerHeartbeatTimer) {
      clearInterval(schedulerHeartbeatTimer);
      setSchedulerHeartbeatTimer(null);
      await heartbeatSystemSchedulerNode(false).catch((err) => logger.warn('[system-scheduler] 节点离线标记失败', err));
    }
    // 本进程独有的节点队列随进程消失：先等该队列在飞作业收尾，再删队列（stop 之后连接已关，不能再操作）。
    // 尚未领取的作业对应的任务保持 pending，由任务中心兜底扫描按「节点已下线」标记失败。
    for (const name of localNodeQueues) {
      await currentBoss.offWork(name, { wait: true }).catch(() => undefined);
      await currentBoss.deleteQueue(name).catch((err) => logger.warn(`pg-boss: 删除本进程节点队列 ${name} 失败`, err));
    }
    const executes = schedulerExecutesJobs() || localNodeQueues.size > 0;
    await currentBoss.stop(
      executes ? { graceful: true, timeout: Math.max(drainTimeoutMs ?? 30_000, 1_000) } : { graceful: false },
    );
    setBoss(null);
    resetQueueDepthCache();
    localNodeQueues.clear();
    localNodeQueueOptions.clear();
    scheduledQueueWorkerIds.clear();
    logger.info('pg-boss stopped');
  }
}

export function getSchedulerIntrospection(): {
  initialized: boolean;
  runningJobCount: number;
  node: { id: string; hostname: string; pid: number; roles: ProcessRole[] };
  registeredHandlers: string[];
  systemRecurringJobs: SystemRecurringJobInfo[];
  systemQueueWorkers: SystemQueueWorkerInfo[];
  wip: Array<{ name: string; count: number }>;
  warnings: SchedulerWarningRecord[];
} {
  const wip = getWipByQueue();
  return {
    initialized: getBossOrNull() !== null,
    runningJobCount: wip.filter((item) => item.count > 0).reduce((sum, item) => sum + item.count, 0),
    node: { id: schedulerNodeId, hostname: schedulerNodeHostname, pid: schedulerNodePid, roles: config.roles.list },
    registeredHandlers: getRegisteredHandlers(),
    systemRecurringJobs: [...systemRecurringJobs.values()],
    systemQueueWorkers: [...systemQueueWorkers.values()],
    wip,
    warnings: getRecentSchedulerWarnings(),
  };
}

/** 按精度归一化并用 pg-boss 同源校验；RRULE 需调度器已初始化后走 previewSchedule 校验 */
export function validateCronExpression(expression: string, options?: { precision?: 'minute' | 'second' }): boolean {
  const trimmed = expression.trim();
  if (!trimmed) return false;
  const precision = options?.precision ?? 'minute';
  const normalized = schedulerExpression(trimmed, precision);
  const boss = getBossOrNull();
  if (boss) {
    try {
      boss.previewSchedule(normalized, { tz: CRON_SCHEDULE_TZ, count: 1 });
      return true;
    } catch {
      return false;
    }
  }
  if (isRecurrenceRule(trimmed)) return false;
  try {
    parseCronExpression(normalized, { tz: CRON_SCHEDULE_TZ });
    return true;
  } catch {
    return false;
  }
}

/** 与 pg-boss schedule()/previewSchedule() 同源的未来触发时刻；未初始化时回退 cron-parser 处理普通 Cron。 */
export function previewCronSchedule(
  expression: string,
  options?: { count?: number; from?: Date; precision?: 'minute' | 'second' },
): Date[] {
  const trimmed = expression.trim();
  const precision = options?.precision ?? 'minute';
  const normalized = schedulerExpression(trimmed, precision);
  const count = Math.min(Math.max(options?.count ?? 5, 1), 1000);
  const boss = getBossOrNull();
  if (boss) {
    return boss.previewSchedule(normalized, {
      tz: CRON_SCHEDULE_TZ,
      count,
      ...(options?.from ? { from: options.from } : {}),
    });
  }
  if (isRecurrenceRule(trimmed)) throw new Error('RRULE preview requires initialized scheduler');
  const interval = parseCronExpression(normalized, {
    tz: CRON_SCHEDULE_TZ,
    ...(options?.from ? { currentDate: options.from } : {}),
  });
  const result: Date[] = [];
  for (let i = 0; i < count; i++) result.push(interval.next().toDate());
  return result;
}
