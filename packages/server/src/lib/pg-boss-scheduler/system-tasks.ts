/**
 * 系统调度任务：策略落库/运行时读取、节点心跳、告警构建与投递、统一执行 executeSystemTask。
 */
import { and, desc, eq, gte, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { SystemSchedulerAlertChannel } from '@zenith/shared/chat';
import { CRON_HEALTH_RULES } from '@zenith/shared/platform';
import type {
  SystemSchedulerRunStatus,
  SystemSchedulerTaskType,
  SystemSchedulerTriggerType,
} from '@zenith/shared/platform';
import { config } from '../../config';
import { db } from '../../db';
import { withSystemDbScope } from '../../db/scope';
import { systemSchedulerNodes, systemSchedulerRuns, systemSchedulerTaskConfigs, users } from '../../db/schema';
import { dispatchAlertChannels } from '../alert-dispatch';
import { formatDateTime } from '../datetime';
import { captureException } from '../error-tracking/reporter';
import logger from '../logger';
import { getRegistryDigest } from '../registry-digest';
import { withAsyncSpan } from '../telemetry-context';
import {
  getBossOrNull,
  getRecentSchedulerWarnings,
  getRunningJobCount,
  getWipByQueue,
  limitText,
  normalizeSystemTaskPolicy,
  refreshSchedulerHealth,
  registeredSystemTaskCount,
  SCHEDULER_HEALTH_REFRESH_MS,
  schedulerHealth,
  schedulerHealthCheckedAtMs,
  schedulerHeartbeatTimer,
  schedulerNodeHostname,
  schedulerNodeId,
  schedulerNodePid,
  schedulerStartedAt,
  setSchedulerHeartbeatTimer,
  stringifyRunResult,
  ledgerWorkers,
  systemQueueWorkers,
  systemRecurringJobs,
  type SystemSchedulerTaskInfo,
  type SystemSchedulerTaskPolicy,
} from './state';

export async function loadSystemRecurringPolicies(
  registrations: readonly (SystemSchedulerTaskPolicy & { taskName: string })[],
  provision = false,
) {
  if (!registrations.length) return new Map<string, SystemSchedulerTaskPolicy>();
  if (provision) {
    await db
      .insert(systemSchedulerTaskConfigs)
      .values([...registrations])
      .onConflictDoNothing({ target: systemSchedulerTaskConfigs.taskName });
  }
  const rows = await db
    .select()
    .from(systemSchedulerTaskConfigs)
    .where(
      inArray(
        systemSchedulerTaskConfigs.taskName,
        registrations.map((task) => task.taskName),
      ),
    );
  const defaults = new Map(registrations.map((task) => [task.taskName, task]));
  return new Map(rows.map((row) => [row.taskName, normalizeRuntimePolicy(defaults.get(row.taskName) ?? {}, row)]));
}

export async function heartbeatSystemSchedulerNode(active = true): Promise<void> {
  const now = new Date();
  // insert 与 onConflictDoUpdate 必须用同一份快照：分两次读取在理论上可能跨过封印写入点
  const digest = getRegistryDigest();
  const metadata = {
    wip: getWipByQueue(),
    warnings: getRecentSchedulerWarnings(),
    health: schedulerHealth,
    ledgerWorkers: [...ledgerWorkers].map(([name, worker]) => ({
      name,
      concurrency: worker.concurrency,
      active: worker.active,
    })),
  };
  await db
    .insert(systemSchedulerNodes)
    .values({
      nodeId: schedulerNodeId,
      hostname: schedulerNodeHostname,
      pid: schedulerNodePid,
      roles: config.roles.list,
      version: config.otel.serviceVersion,
      startedAt: schedulerStartedAt,
      lastHeartbeatAt: now,
      registeredTaskCount: registeredSystemTaskCount(),
      runningJobCount: getRunningJobCount(),
      active,
      // 注册表摘要随心跳上报（封印前为 null）：对账围栏据此识别异注册表副本
      registryHash: digest.hash,
      registryModules: digest.modules,
      metadata,
    })
    .onConflictDoUpdate({
      target: systemSchedulerNodes.nodeId,
      set: {
        hostname: schedulerNodeHostname,
        pid: schedulerNodePid,
        roles: config.roles.list,
        version: config.otel.serviceVersion,
        startedAt: schedulerStartedAt,
        lastHeartbeatAt: now,
        registeredTaskCount: registeredSystemTaskCount(),
        runningJobCount: getRunningJobCount(),
        active,
        registryHash: digest.hash,
        registryModules: digest.modules,
        metadata,
        updatedAt: now,
      },
    });
}

export function startSchedulerHeartbeat(): void {
  if (schedulerHeartbeatTimer) return;
  const heartbeatTimer = setInterval(() => {
    // schema 漂移 / 版本检查只查 catalog，代价很小，随心跳每 10 分钟复检一次
    if (getBossOrNull() && Date.now() - schedulerHealthCheckedAtMs >= SCHEDULER_HEALTH_REFRESH_MS) {
      void refreshSchedulerHealth().catch((err) => logger.warn('pg-boss: schema 健康检查失败', err));
    }
    void heartbeatSystemSchedulerNode(true).catch((err) => logger.warn('[system-scheduler] 节点心跳上报失败', err));
  }, 30_000);
  setSchedulerHeartbeatTimer(heartbeatTimer);
  heartbeatTimer.unref?.();
}

/**
 * 关闭无归属节点的运行中系统调度记录。
 * 进程被强杀 / 崩溃时 executeSystemTask 来不及写终态，遗留 running 会永久计入作业监控的卡死统计；
 * 启动和周期对账时把不属于任何新鲜心跳节点的记录标为失败，本节点已先上报心跳，不会误伤自己的记录。
 */
export async function closeOrphanSystemSchedulerRuns(): Promise<number> {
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
      ? or(isNull(systemSchedulerRuns.nodeId), notInArray(systemSchedulerRuns.nodeId, activeNodeIds))
      : isNull(systemSchedulerRuns.nodeId);
  const closed = await db
    .update(systemSchedulerRuns)
    .set({
      status: 'failed',
      endedAt: sql`now()`,
      // 真实执行时长未知（进程何时消失无从得知），保持 null 以免拉高耗时均值
      durationMs: null,
      errorMessage: '调度节点重启，执行被中断',
    })
    .where(and(eq(systemSchedulerRuns.status, 'running'), orphanCondition))
    .returning({ id: systemSchedulerRuns.id });
  if (closed.length > 0) {
    logger.warn(`[system-scheduler] 已关闭 ${closed.length} 条无归属节点的运行中执行记录`);
  }
  return closed.length;
}

export function updateRecurringJobInfoPolicy(name: string, policy: SystemSchedulerTaskPolicy): void {
  const current = systemRecurringJobs.get(name);
  if (current) systemRecurringJobs.set(name, { ...current, ...policy });
}

export function updateQueueWorkerInfoPolicy(name: string, policy: SystemSchedulerTaskPolicy): void {
  const current = systemQueueWorkers.get(name);
  if (current) systemQueueWorkers.set(name, { ...current, ...policy, enabled: true, manualSingleton: false });
}

export async function getRuntimeSystemTaskPolicy(
  task: Pick<SystemSchedulerTaskInfo, 'name'> & Partial<SystemSchedulerTaskPolicy>,
): Promise<SystemSchedulerTaskPolicy> {
  const [row] = await db
    .select()
    .from(systemSchedulerTaskConfigs)
    .where(eq(systemSchedulerTaskConfigs.taskName, task.name))
    .limit(1);
  return normalizeRuntimePolicy(task, row);
}

function normalizeRuntimePolicy(
  task: Partial<SystemSchedulerTaskPolicy>,
  row?: typeof systemSchedulerTaskConfigs.$inferSelect,
): SystemSchedulerTaskPolicy {
  return normalizeSystemTaskPolicy({
    enabled: row?.enabled ?? task.enabled,
    logRetentionDays: row?.logRetentionDays ?? task.logRetentionDays,
    logRetentionRuns: row?.logRetentionRuns ?? task.logRetentionRuns,
    timeoutMs: row?.timeoutMs ?? task.timeoutMs,
    failureAlertThreshold: row?.failureAlertThreshold ?? task.failureAlertThreshold,
    alertEnabled: row?.alertEnabled ?? task.alertEnabled,
    alertChannels: row?.alertChannels ?? task.alertChannels,
    alertUserIds: row?.alertUserIds ?? task.alertUserIds,
    alertEmails: row?.alertEmails ?? task.alertEmails,
    alertWebhookUrl: row?.alertWebhookUrl ?? task.alertWebhookUrl,
    manualSingleton: row?.manualSingleton ?? task.manualSingleton,
  });
}

async function defaultSystemAlertUserIds(): Promise<number[]> {
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.username, 'admin'), isNull(users.tenantId)))
    .limit(1);
  return admin ? [admin.id] : [];
}

async function buildSystemTaskAlert(
  taskName: string,
  status: SystemSchedulerRunStatus,
  durationMs: number,
  message: string,
  policy: SystemSchedulerTaskPolicy,
): Promise<string | null> {
  if (!policy.alertEnabled) return null;
  if (policy.timeoutMs && durationMs > policy.timeoutMs) {
    return `执行耗时 ${durationMs} ms 超过阈值 ${policy.timeoutMs} ms`;
  }
  if (status !== 'failed') return null;

  const recentRows = await db
    .select({ status: systemSchedulerRuns.status })
    .from(systemSchedulerRuns)
    .where(eq(systemSchedulerRuns.taskName, taskName))
    .orderBy(desc(systemSchedulerRuns.startedAt), desc(systemSchedulerRuns.id))
    .limit(policy.failureAlertThreshold);

  if (recentRows.length >= policy.failureAlertThreshold && recentRows.every((row) => row.status === 'failed')) {
    return `连续失败 ${policy.failureAlertThreshold} 次：${message.slice(0, 200)}`;
  }
  return null;
}

async function dispatchSystemTaskAlert(
  task: Pick<SystemSchedulerTaskInfo, 'name' | 'title' | 'module'>,
  runId: number,
  alertMessage: string,
  policy: SystemSchedulerTaskPolicy,
): Promise<SystemSchedulerAlertChannel[]> {
  const channels = policy.alertChannels;
  const now = formatDateTime(new Date());
  const html = `<h3>系统调度告警</h3><p><b>任务：</b>${task.title} (${task.name})</p><p><b>模块：</b>${task.module}</p><p><b>运行日志：</b>#${runId}</p><p><b>详情：</b>${alertMessage}</p><p><b>发生时间：</b>${now}</p>`;

  // 策略里的 inapp 投递系统号聊天卡片而非站内信；
  // 返回值仍用策略侧的 inapp 命名，避免调度详情页的渠道标签发生漂移
  const dispatchChannels: string[] = [];
  if (channels.includes('inapp')) dispatchChannels.push('chat');
  if (channels.includes('email') && policy.alertEmails.length > 0) dispatchChannels.push('email');
  if (channels.includes('webhook') && policy.alertWebhookUrl) dispatchChannels.push('webhook');
  if (dispatchChannels.length === 0) return [];

  const alertUserIds = channels.includes('inapp')
    ? policy.alertUserIds.length > 0
      ? policy.alertUserIds
      : await defaultSystemAlertUserIds()
    : [];

  const result = await dispatchAlertChannels(
    {
      channels: dispatchChannels,
      webhookUrl: policy.alertWebhookUrl,
      recipientUserIds: alertUserIds,
      recipientEmails: policy.alertEmails,
      tenantId: null,
    },
    {
      eventKey: 'ops.scheduler.task_alert',
      vars: {
        taskTitle: task.title,
        taskName: task.name,
        module: task.module,
        runId,
        alertMessage,
      },
      html,
      inAppType: 'error',
      webhookBody: {
        type: 'system_scheduler_alert',
        taskName: task.name,
        taskTitle: task.title,
        module: task.module,
        runId,
        message: alertMessage,
        timestamp: now,
      },
      logTag: 'SystemSchedulerAlert',
    },
  );

  const failedChannels = new Set(
    (result.error ?? '')
      .split('；')
      .map((item) => item.split(':')[0].trim())
      .filter(Boolean),
  );
  const sentChannels: SystemSchedulerAlertChannel[] = [];
  if (dispatchChannels.includes('chat') && !failedChannels.has('chat')) sentChannels.push('inapp');
  if (dispatchChannels.includes('email') && !failedChannels.has('email')) sentChannels.push('email');
  if (dispatchChannels.includes('webhook') && !failedChannels.has('webhook')) sentChannels.push('webhook');
  return sentChannels;
}

async function updateSystemRunAlert(
  task: Pick<SystemSchedulerTaskInfo, 'name' | 'title' | 'module'>,
  runId: number,
  alertMessage: string | null,
  policy: SystemSchedulerTaskPolicy,
): Promise<void> {
  if (!alertMessage) return;
  let sentChannels: SystemSchedulerAlertChannel[] = [];
  try {
    sentChannels = await dispatchSystemTaskAlert(task, runId, alertMessage, policy);
  } catch (err) {
    logger.warn('[system-scheduler] 告警派发失败', { taskName: task.name, runId, err });
  }
  await db
    .update(systemSchedulerRuns)
    .set({
      alertedAt: new Date(),
      alertMessage: limitText(alertMessage, 2048),
      alertSentAt: sentChannels.length > 0 ? new Date() : null,
      alertChannels: sentChannels,
    })
    .where(eq(systemSchedulerRuns.id, runId));
  logger.warn(`[system-scheduler] ${alertMessage}`);
}

function updateSystemTaskRunSnapshot(
  name: string,
  taskType: SystemSchedulerTaskType,
  patch: Pick<SystemSchedulerTaskInfo, 'lastRunAt' | 'lastRunStatus' | 'lastRunMessage' | 'lastDurationMs'>,
): void {
  if (taskType === 'recurring') {
    const current = systemRecurringJobs.get(name);
    if (current) systemRecurringJobs.set(name, { ...current, ...patch });
    return;
  }
  const current = systemQueueWorkers.get(name);
  if (current) systemQueueWorkers.set(name, { ...current, ...patch });
}

export interface ExecuteSystemTaskOptions {
  runId?: number;
  jobId?: string | null;
  triggeredBy?: number | null;
  /** Preserve the observed latency when storing a completed ledger run later. */
  measured?: { startedAt: Date; endedAt: Date; durationMs: number };
}

export async function executeSystemTask(
  task: Pick<
    SystemSchedulerTaskInfo,
    | 'name'
    | 'title'
    | 'taskType'
    | 'module'
    | 'enabled'
    | 'logRetentionDays'
    | 'logRetentionRuns'
    | 'timeoutMs'
    | 'failureAlertThreshold'
    | 'alertEnabled'
    | 'alertChannels'
    | 'alertUserIds'
    | 'alertEmails'
    | 'alertWebhookUrl'
    | 'manualSingleton'
  >,
  triggerType: SystemSchedulerTriggerType,
  fn: () => Promise<unknown>,
  options: ExecuteSystemTaskOptions = {},
): Promise<string> {
  return withSystemDbScope(`system-task:${task.name}`, () => executeSystemTaskWithScope(task, triggerType, fn, options));
}

async function executeSystemTaskWithScope(
  task: Pick<
    SystemSchedulerTaskInfo,
    | 'name'
    | 'title'
    | 'taskType'
    | 'module'
    | 'enabled'
    | 'logRetentionDays'
    | 'logRetentionRuns'
    | 'timeoutMs'
    | 'failureAlertThreshold'
    | 'alertEnabled'
    | 'alertChannels'
    | 'alertUserIds'
    | 'alertEmails'
    | 'alertWebhookUrl'
    | 'manualSingleton'
  >,
  triggerType: SystemSchedulerTriggerType,
  fn: () => Promise<unknown>,
  options: ExecuteSystemTaskOptions = {},
): Promise<string> {
  const startedAt = options.measured?.startedAt ?? new Date();
  const startedAtText = formatDateTime(startedAt);
  const policy = await getRuntimeSystemTaskPolicy(task);
  if (!policy.enabled && task.taskType === 'recurring') {
    const skippedMessage = triggerType === 'manual' ? '任务已停用，拒绝手动执行' : '任务已停用，跳过自动调度';
    if (options.runId) {
      await db
        .update(systemSchedulerRuns)
        .set({
          status: 'failed',
          startedAt,
          endedAt: startedAt,
          durationMs: 0,
          errorMessage: skippedMessage,
          jobId: options.jobId ?? null,
          nodeId: schedulerNodeId,
          nodeHostname: schedulerNodeHostname,
          nodePid: schedulerNodePid,
          triggeredBy: options.triggeredBy ?? null,
        })
        .where(eq(systemSchedulerRuns.id, options.runId));
    } else {
      await db.insert(systemSchedulerRuns).values({
        taskName: task.name,
        taskTitle: task.title,
        taskType: task.taskType,
        module: task.module,
        triggerType,
        status: 'failed',
        startedAt,
        endedAt: startedAt,
        durationMs: 0,
        errorMessage: skippedMessage,
        jobId: options.jobId ?? null,
        nodeId: schedulerNodeId,
        nodeHostname: schedulerNodeHostname,
        nodePid: schedulerNodePid,
        triggeredBy: options.triggeredBy ?? null,
      });
    }
    updateSystemTaskRunSnapshot(task.name, task.taskType, {
      lastRunAt: startedAtText,
      lastRunStatus: 'failed',
      lastRunMessage: skippedMessage,
      lastDurationMs: 0,
    });
    return skippedMessage;
  }
  updateSystemTaskRunSnapshot(task.name, task.taskType, {
    lastRunAt: startedAtText,
    lastRunStatus: 'running',
    lastRunMessage: null,
    lastDurationMs: null,
  });

  let runId = options.runId;
  if (runId) {
    await db
      .update(systemSchedulerRuns)
      .set({
        status: 'running',
        startedAt,
        endedAt: null,
        durationMs: null,
        resultMessage: null,
        errorMessage: null,
        alertMessage: null,
        alertedAt: null,
        jobId: options.jobId ?? null,
        nodeId: schedulerNodeId,
        nodeHostname: schedulerNodeHostname,
        nodePid: schedulerNodePid,
        triggeredBy: options.triggeredBy ?? null,
      })
      .where(eq(systemSchedulerRuns.id, runId));
  } else {
    const [run] = await db
      .insert(systemSchedulerRuns)
      .values({
        taskName: task.name,
        taskTitle: task.title,
        taskType: task.taskType,
        module: task.module,
        triggerType,
        status: 'running',
        startedAt,
        jobId: options.jobId ?? null,
        nodeId: schedulerNodeId,
        nodeHostname: schedulerNodeHostname,
        nodePid: schedulerNodePid,
        triggeredBy: options.triggeredBy ?? null,
      })
      .returning({ id: systemSchedulerRuns.id });
    runId = run.id;
  }

  try {
    const result = await withAsyncSpan('zenith.scheduler.task', fn, {
      'zenith.async.kind': 'system_scheduler',
      'zenith.scheduler.task': task.name,
      'zenith.scheduler.task_type': task.taskType,
      'zenith.scheduler.trigger': triggerType,
    });
    const endedAt = options.measured?.endedAt ?? new Date();
    const durationMs = options.measured?.durationMs ?? endedAt.getTime() - startedAt.getTime();
    const resultMessage = limitText(stringifyRunResult(result));
    await db
      .update(systemSchedulerRuns)
      .set({
        status: 'success',
        endedAt,
        durationMs,
        resultMessage,
      })
      .where(eq(systemSchedulerRuns.id, runId));
    const alertMessage = await buildSystemTaskAlert(task.name, 'success', durationMs, resultMessage, policy);
    await updateSystemRunAlert(task, runId, alertMessage, policy);
    updateSystemTaskRunSnapshot(task.name, task.taskType, {
      lastRunAt: startedAtText,
      lastRunStatus: 'success',
      lastRunMessage: resultMessage,
      lastDurationMs: durationMs,
    });
    return resultMessage;
  } catch (err) {
    const endedAt = options.measured?.endedAt ?? new Date();
    const durationMs = options.measured?.durationMs ?? endedAt.getTime() - startedAt.getTime();
    const errorMessage = limitText(err instanceof Error ? err.message : String(err));
    // 系统调度任务失败进异常日志（任务中心作业已在 runner 内以 job_failure 采集并打标，这里不会重复）
    captureException(err, {
      kind: 'cron_failure',
      job: { type: task.name, id: runId, final: true },
      extra: { title: task.title, module: task.module, taskType: task.taskType, triggerType, durationMs },
    });
    await db
      .update(systemSchedulerRuns)
      .set({
        status: 'failed',
        endedAt,
        durationMs,
        errorMessage,
      })
      .where(eq(systemSchedulerRuns.id, runId));
    const alertMessage = await buildSystemTaskAlert(task.name, 'failed', durationMs, errorMessage, policy);
    await updateSystemRunAlert(task, runId, alertMessage, policy);
    updateSystemTaskRunSnapshot(task.name, task.taskType, {
      lastRunAt: startedAtText,
      lastRunStatus: 'failed',
      lastRunMessage: errorMessage,
      lastDurationMs: durationMs,
    });
    logger.error(`System scheduler task "${task.name}" failed:`, err);
    throw err;
  }
}
