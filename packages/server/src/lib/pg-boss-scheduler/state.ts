/**
 * pg-boss 调度器共享状态（状态托管层）：单例集中于此，其余子模块只导入不另建。
 * 执行门禁 schedulerExecutesJobs / assertExecutesJobs 同样归属本模块，对外唯一门户是门面 lib/pg-boss-scheduler.ts。
 */
import { uniquePositiveInts } from '@zenith/shared/core';
import type { PgBoss, Queue, Warning } from 'pg-boss';
import type { SystemSchedulerAlertChannel } from '@zenith/shared/chat';
import type { SystemSchedulerTaskBase } from '@zenith/shared/platform';
import { SCHEDULER_WARNING_SEVERE_TYPES, schedulerWarningLabel } from '@zenith/shared/platform';
import { config } from '../../config';
import { formatDateTime } from '../datetime';
import { createLedgerWorker } from '../ledger-worker';
import logger from '../logger';
import { PROCESS_HOSTNAME, PROCESS_ID, PROCESS_PID } from '../process-identity';

// ─── pg-boss 实例（单例）─────────────────────────────────────────────────────

let boss: PgBoss | null = null;

/** pg-boss 运维警告（队列积压 / vacuum 受阻 / 索引膨胀等）的本进程环形缓冲，随心跳同步到节点表 */
export interface SchedulerWarningRecord {
  type: string;
  message: string;
  at: string;
}
const SCHEDULER_WARNINGS_LIMIT = 20;
const recentSchedulerWarnings: SchedulerWarningRecord[] = [];

export function recordSchedulerWarning(warning: Warning): void {
  const data = (warning.data ?? {}) as { type?: unknown };
  const type = typeof data.type === 'string' ? data.type : 'unknown';
  const record: SchedulerWarningRecord = { type, message: warning.message, at: formatDateTime(new Date()) };
  // 同类同文案只保留最新一条，避免每个维护周期重复刷屏
  const existing = recentSchedulerWarnings.findIndex((w) => w.type === type && w.message === warning.message);
  if (existing >= 0) recentSchedulerWarnings.splice(existing, 1);
  recentSchedulerWarnings.unshift(record);
  if (recentSchedulerWarnings.length > SCHEDULER_WARNINGS_LIMIT)
    recentSchedulerWarnings.length = SCHEDULER_WARNINGS_LIMIT;
  const severe = (SCHEDULER_WARNING_SEVERE_TYPES as readonly string[]).includes(type);
  const log = severe ? logger.warn.bind(logger) : logger.info.bind(logger);
  log({ pgBossWarning: warning.data }, `pg-boss[${schedulerWarningLabel(type)}]: ${warning.message}`);
}

/** 本进程最近的 pg-boss 运维警告（新 → 旧） */
export function getRecentSchedulerWarnings(): SchedulerWarningRecord[] {
  return [...recentSchedulerWarnings];
}

export const schedulerNodeHostname = PROCESS_HOSTNAME;
export const schedulerNodePid = PROCESS_PID;
export const schedulerNodeId = PROCESS_ID;

/** 本进程是否执行作业（work / cron monitor / 对账）；false = 只发不执行的 api 角色 */
export function schedulerExecutesJobs(): boolean {
  return config.roles.worker;
}

/** 只允许 worker 角色调用的入口（孤儿清理 / 队列对账）：api 误调用会删掉别的进程正在服务的声明 */
export function assertExecutesJobs(operation: string): void {
  if (!schedulerExecutesJobs()) {
    throw new Error(`pg-boss: ${operation} 只能在 worker 角色执行（当前 ZENITH_ROLES=${config.roles.label}）`);
  }
}

export interface SystemSchedulerTaskPolicy {
  enabled: boolean;
  logRetentionDays: number;
  logRetentionRuns: number;
  timeoutMs: number | null;
  failureAlertThreshold: number;
  alertEnabled: boolean;
  alertChannels: SystemSchedulerAlertChannel[];
  alertUserIds: number[];
  alertEmails: string[];
  alertWebhookUrl: string | null;
  manualSingleton: boolean;
}

export interface SystemSchedulerQueueMetrics {
  queuedCount: number;
  activeCount: number;
  deferredCount: number;
  totalCount: number;
  failedCount: number;
  completedCount: number;
  stateCounts: Record<string, number>;
}

export type SystemSchedulerTaskInfo = SystemSchedulerTaskBase;

export interface SystemRecurringJobInfo extends SystemSchedulerTaskInfo {
  taskType: 'recurring';
  cronExpression: string;
  missedPolicy?: 'skip' | 'once';
  schedulePrecision?: 'minute' | 'second';
}

export interface SystemQueueWorkerInfo extends SystemSchedulerTaskInfo {
  taskType: 'queue';
  cronExpression: null;
  allowManualRun: false;
}

export interface SystemRecurringJobRegistration {
  name: string;
  title: string;
  module: string;
  cronExpression: string;
  description?: string;
  /** 错过调度窗口后的补齐策略，默认 skip */
  missedPolicy?: 'skip' | 'once';
  /** 调度精度，默认 minute */
  schedulePrecision?: 'minute' | 'second';
  allowManualRun?: boolean;
  logRetentionDays?: number;
  logRetentionRuns?: number;
  timeoutMs?: number | null;
  failureAlertThreshold?: number;
  alertEnabled?: boolean;
  alertChannels?: SystemSchedulerAlertChannel[];
  alertUserIds?: number[];
  alertEmails?: string[];
  alertWebhookUrl?: string | null;
  manualSingleton?: boolean;
  run: () => Promise<unknown>;
}

export interface SystemQueueWorkerRegistration<T extends object> {
  name: string;
  title: string;
  module: string;
  description?: string;
  logRetentionDays?: number;
  logRetentionRuns?: number;
  timeoutMs?: number | null;
  failureAlertThreshold?: number;
  alertEnabled?: boolean;
  alertChannels?: SystemSchedulerAlertChannel[];
  alertUserIds?: number[];
  alertEmails?: string[];
  alertWebhookUrl?: string | null;
  handler: (data: T) => Promise<unknown>;
  /** 仅唤醒提示的队列：直接执行 handler，不为每条提示写入系统调度运行日志。 */
  lightweight?: boolean;
  queueOptions?: Omit<Queue, 'name'>;
  /** 本进程并发执行数（pg-boss localConcurrency）；未设置 = pg-boss 默认 1。仅执行角色生效 */
  localConcurrency?: number;
  /** 跨节点租户组并发上限（pg-boss groupConcurrency）；作业按 group 分组时生效 */
  groupConcurrency?: number;
  /** 一次取满后立即继续拉取直到取空（burstWhenBatchFull） */
  burstWhenBatchFull?: boolean;
  /**
   * 在任何角色都激活本地 worker（默认只有 worker 角色执行）。
   * 仅限绑定本进程资源的队列（节点亲和的任务中心队列）；普通业务队列不得设置，否则 api 又回到执行作业的老路。
   */
  forceLocal?: boolean;
}

const DEFAULT_SYSTEM_TASK_POLICY: SystemSchedulerTaskPolicy = {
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
};

export const systemRecurringJobs = new Map<string, SystemRecurringJobInfo>();
export const systemRecurringJobHandlers = new Map<string, () => Promise<unknown>>();
export const systemQueueWorkers = new Map<string, SystemQueueWorkerInfo>();
/** 无 Worker 但需要随调度目录预置的队列（如死信队列）；不进入系统任务页面 */
export const supportQueues = new Map<string, Omit<Queue, 'name'> | undefined>();
export const ledgerWorkers = new Map<string, ReturnType<typeof createLedgerWorker>>();
export let schedulerHeartbeatTimer: NodeJS.Timeout | null = null;
export const schedulerStartedAt = new Date();

export function getBoss(): PgBoss {
  if (!boss) throw new Error('pg-boss not initialized. Call connectScheduler() first.');
  return boss;
}

export function getBossOrNull(): PgBoss | null {
  return boss;
}

export function setBoss(next: PgBoss | null): void {
  boss = next;
}

export function setSchedulerHeartbeatTimer(timer: NodeJS.Timeout | null): void {
  schedulerHeartbeatTimer = timer;
}

export function limitText(value: string, maxLength = 8192): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

export function stringifyRunResult(result: unknown): string {
  if (result == null || result === '') return '执行完成';
  if (typeof result === 'string') return result;
  if (typeof result === 'number' || typeof result === 'boolean') return String(result);
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function normalizeAlertChannels(value: unknown): SystemSchedulerAlertChannel[] {
  const raw = Array.isArray(value) ? value : DEFAULT_SYSTEM_TASK_POLICY.alertChannels;
  const channels = raw.filter(
    (item): item is SystemSchedulerAlertChannel => item === 'inapp' || item === 'email' || item === 'webhook',
  );
  return channels.length > 0 ? Array.from(new Set(channels)) : ['inapp'];
}

function normalizeNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return uniquePositiveInts(value);
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean)));
}

export function normalizeSystemTaskPolicy(input: Partial<SystemSchedulerTaskPolicy> = {}): SystemSchedulerTaskPolicy {
  return {
    enabled: input.enabled ?? DEFAULT_SYSTEM_TASK_POLICY.enabled,
    logRetentionDays: Math.max(1, input.logRetentionDays ?? DEFAULT_SYSTEM_TASK_POLICY.logRetentionDays),
    logRetentionRuns: Math.max(1, input.logRetentionRuns ?? DEFAULT_SYSTEM_TASK_POLICY.logRetentionRuns),
    timeoutMs: input.timeoutMs && input.timeoutMs > 0 ? input.timeoutMs : null,
    failureAlertThreshold: Math.max(1, input.failureAlertThreshold ?? DEFAULT_SYSTEM_TASK_POLICY.failureAlertThreshold),
    alertEnabled: input.alertEnabled ?? DEFAULT_SYSTEM_TASK_POLICY.alertEnabled,
    alertChannels: normalizeAlertChannels(input.alertChannels),
    alertUserIds: normalizeNumberArray(input.alertUserIds),
    alertEmails: normalizeStringArray(input.alertEmails),
    alertWebhookUrl: input.alertWebhookUrl?.trim() || null,
    manualSingleton: input.manualSingleton ?? DEFAULT_SYSTEM_TASK_POLICY.manualSingleton,
  };
}

export function registeredSystemTaskCount(): number {
  return systemRecurringJobs.size + systemQueueWorkers.size;
}

/** 按队列聚合 pg-boss WIP：localConcurrency > 1 时同一队列有多个轮询 worker，逐条上报只会重复 */
export function getWipByQueue(): Array<{ name: string; count: number }> {
  const b = getBossOrNull();
  if (!b) return [];
  const byName = new Map<string, number>();
  for (const item of b.getWipData()) byName.set(item.name, (byName.get(item.name) ?? 0) + item.count);
  for (const [name, worker] of ledgerWorkers) byName.set(name, (byName.get(name) ?? 0) + worker.active);
  return [...byName].map(([name, count]) => ({ name, count }));
}

/** 获取当前正在运行中的 job 数（基于 pg-boss worker WIP 数据） */
export function getRunningJobCount(): number {
  if (!getBossOrNull()) return 0;
  return getWipByQueue().reduce((sum, w) => sum + w.count, 0);
}

export const SCHEDULER_HEALTH_REFRESH_MS = 10 * 60_000;
export let schedulerHealthCheckedAtMs = 0;

// ─── pg-boss 自身健康：schema 版本 / 漂移 / 异步迁移 ─────────────────────────────

export interface SchedulerHealthSnapshot {
  schemaVersion: number | null;
  schemaDriftOk: boolean | null;
  schemaDriftIssues: number;
  checkedAt: string | null;
}

export let schedulerHealth: SchedulerHealthSnapshot = {
  schemaVersion: null,
  schemaDriftOk: null,
  schemaDriftIssues: 0,
  checkedAt: null,
};

/** 读取 schema 版本并做一次 catalog 级漂移检查（无锁、无表扫描）；结果缓存供状态接口读取 */
export async function refreshSchedulerHealth(): Promise<void> {
  const b = getBoss();
  schedulerHealthCheckedAtMs = Date.now();
  const schemaVersion = await b.schemaVersion();
  const drift = await b.detectSchemaDrift();
  const issues =
    drift.missingTables.length +
    drift.missing.length +
    drift.invalid.length +
    drift.mismatched.length +
    drift.missingFunctions.length +
    drift.mismatchedFunctions.length +
    drift.columnDrift.length +
    drift.constraintDrift.length +
    (drift.enumDrift ? 1 : 0);
  schedulerHealth = {
    schemaVersion,
    schemaDriftOk: drift.ok,
    schemaDriftIssues: issues,
    checkedAt: formatDateTime(new Date()),
  };
  if (!drift.ok) {
    const summary = [
      drift.missingTables.length ? `缺表 ${drift.missingTables.join('、')}` : '',
      drift.missing.length ? `缺索引 ${drift.missing.map((i) => i.name).join('、')}` : '',
      drift.invalid.length ? `无效索引 ${drift.invalid.map((i) => i.name).join('、')}` : '',
      drift.mismatched.length ? `索引定义不一致 ${drift.mismatched.map((i) => i.name).join('、')}` : '',
      drift.missingFunctions.length || drift.mismatchedFunctions.length
        ? `函数漂移 ${drift.missingFunctions.length + drift.mismatchedFunctions.length} 个`
        : '',
      drift.columnDrift.length ? `列漂移 ${drift.columnDrift.map((c) => c.table).join('、')}` : '',
      drift.constraintDrift.length ? `约束漂移 ${drift.constraintDrift.map((c) => c.table).join('、')}` : '',
      drift.enumDrift ? 'job_state 枚举漂移' : '',
    ]
      .filter(Boolean)
      .join('；');
    recordSchedulerWarning({
      message: `pg-boss schema v${schemaVersion} 存在漂移：${summary}（运行 pnpm exec pg-boss doctor 查看修复语句）`,
      data: { type: 'schema_drift', issues },
    });
  } else {
    logger.info(`pg-boss: schema v${schemaVersion}，漂移检查通过`);
  }
}

export function getSchedulerHealth(): SchedulerHealthSnapshot {
  return schedulerHealth;
}

/** 异步迁移（BAM）状态：pending / in_progress / failed 计数 */
export async function getSchedulerBamSummary(): Promise<{ pending: number; failed: number }> {
  const b = getBossOrNull();
  if (!b) return { pending: 0, failed: 0 };
  const rows = await b.getBamStatus();
  const count = (status: string) => rows.filter((r) => r.status === status).reduce((sum, r) => sum + r.count, 0);
  return { pending: count('pending') + count('in_progress'), failed: count('failed') };
}

export function isSchedulerMaintaining(): boolean {
  return getBossOrNull()?.isMaintaining() ?? false;
}
