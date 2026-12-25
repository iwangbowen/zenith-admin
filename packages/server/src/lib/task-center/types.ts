import type { SubjectRef } from '@zenith/shared/core';
import type { DbTransaction } from '../../db/types';
import type { AsyncTaskRow } from '../../db/schema';

/** 任务中心队列名（pg-boss，节点亲和队列的基础名） */
export const ASYNC_TASK_QUEUE = 'async-tasks';

/**
 * 任务车道（② Phase 1B）：按交互性分队列，避免长任务队头阻塞用户可感知任务。
 * interactive：用户触发、需尽快有反馈（默认）；batch：长耗时批量（静态化、报表生成等）；
 * maintenance：清理 / 对账等低优先后台工作。节点亲和任务不分车道（走进程专属节点队列）。
 */
export type AsyncTaskLane = 'interactive' | 'batch' | 'maintenance';

export const ASYNC_TASK_LANES = ['interactive', 'batch', 'maintenance'] as const;

/**
 * 车道对应的 pg-boss 队列名。
 * pg-boss 只接受 `[\w.\-/]` 的队列名（见 assertObjectName），冒号会直接拒绝建队/投递，
 * 因此用点号分隔；不要改成 `:`。节点亲和队列仍以 `ASYNC_TASK_QUEUE` 为基础名拼 `/node/`。
 */
export function asyncTaskQueueName(lane: AsyncTaskLane): string {
  return `${ASYNC_TASK_QUEUE}.${lane}`;
}

export function isAsyncTaskLane(value: unknown): value is AsyncTaskLane {
  return value === 'interactive' || value === 'batch' || value === 'maintenance';
}

/** 从任务行快照解析车道（存量/异常值回落 interactive） */
export function resolveTaskLane(value: unknown): AsyncTaskLane {
  return isAsyncTaskLane(value) ? value : 'interactive';
}

/** 执行超时以 TaskTimeoutError 终态化（可重试，按既有退避策略）；handler 可通过 ctx.signal 协作退出 */
export class TaskTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskTimeoutError';
  }
}

/** running 任务心跳超过该时长视为卡死（进程崩溃/重启），由兜底扫描回收 */
export const HEARTBEAT_STALE_MS = 90_000;

/** pending 任务超过该时长仍未被领取时兜底重投（如队列消息丢失） */
export const PENDING_REDISPATCH_MS = 3 * 60_000;

/** 已结束任务默认保留天数（自动清理） */
export const ASYNC_TASK_RETENTION_DAYS = 30;

/** Handler 主动判定任务已过期/无需继续时抛出；runner 直接终止为 cancelled，不自动重试。 */
export class TaskCancelledError extends Error {
  constructor(
    message: string,
    readonly result?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TaskCancelledError';
  }
}

/** A permanent business failure is visible as failed, but must not consume pointless retries. */
export class TaskNonRetryableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TaskNonRetryableError';
  }
}

export interface SubmitAsyncTaskInput {
  taskType: string;
  /** 任务标题；缺省用注册表中的默认标题 */
  title?: string;
  payload?: Record<string, unknown>;
  /** 业务去重键：内部事件 / 定时任务相同 key 重复提交时复用已存在任务（不用于 HTTP 请求幂等） */
  dedupeKey?: string | null;
  /** 显式关联命令 ID；缺省自动取当前命令上下文。 */
  commandId?: string | null;
  /** Structured business objects that caused this task. */
  subjectRefs?: readonly SubjectRef[];
  /** Internal ownership taken from an already authorized business row. */
  tenantId?: number | null;
  /** Earliest dispatch time for delayed starts; pending scanners honor it and claim clears it. */
  nextRunAt?: Date | null;
}

export interface TaskProgressUpdate {
  processed?: number;
  failed?: number;
  /** 总量；null 表示不可枚举（前端显示不定进度条） */
  total?: number | null;
  note?: string | null;
  /** 断点状态（handler 自定义结构），中断恢复时通过 ctx.checkpoint 取回 */
  checkpoint?: Record<string, unknown> | null;
}

export interface TaskProgressResult {
  /** true：用户已请求取消（或任务已被回收），handler 应尽快保存状态并 return */
  cancelRequested: boolean;
}

/** 任务项明细上报（按 taskId + itemKey 幂等 upsert，重试覆盖旧状态） */
export interface TaskItemReport {
  /** 业务标识（行号、用户ID、单号等），同一任务内唯一 */
  key: string;
  label?: string | null;
  status: 'pending' | 'success' | 'failed' | 'skipped';
  message?: string | null;
  data?: Record<string, unknown> | null;
}

export interface TaskRunContext {
  taskId: number;
  /** Trusted tenant from the persisted task, never inferred from its payload. */
  tenantId: number | null;
  /** 本次派发的持久化标识；业务提交点可用它拒绝旧 worker 的副作用。 */
  dispatchToken: string;
  payload: Record<string, unknown>;
  /** 上次中断时保存的断点状态；首次执行为 null */
  checkpoint: Record<string, unknown> | null;
  /** 第几次领取执行（首次为 1；断点恢复/自动重试/兜底重跑会递增，重新开始清零） */
  attempt: number;
  /** 上报进度 + 持久化断点 + 刷新心跳 + WS 推送，返回是否已请求取消 */
  progress(update: TaskProgressUpdate): Promise<TaskProgressResult>;
  /** 批量上报任务项明细（行级状态；建议攒批后每个处理批次调用一次） */
  reportItems(items: TaskItemReport[]): Promise<void>;
  /** 单独查询是否已请求取消（progress 的返回值已包含该信息） */
  isCancelRequested(): Promise<boolean>;
  /** Short business commits check the execution token and live lease before and after writing. */
  transaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T>;
  /**
   * 执行超时信号：到达 handler.executionTimeoutMs（默认 10 分钟）时 abort。
   * handler 应监听它协作退出；runner 同时以竞速方式终态化超时任务（忽略 signal 的 handler 也会被判超时失败）。
   */
  signal: AbortSignal;
}

export interface TaskHandlerRegistration {
  /** 任务类型唯一标识（小写中划线，如 member-batch-import） */
  taskType: string;
  /** 默认任务标题（提交时可覆盖） */
  title: string;
  /** 所属模块（展示用） */
  module: string;
  description?: string;
  /** false：同一用户存在未结束的同类型任务时禁止重复提交（默认 true 允许）；可被运行时策略覆盖 */
  allowConcurrent?: boolean;
  /** 最大执行次数（默认 1 = 失败不自动重试）；可被运行时策略覆盖 */
  maxAttempts?: number;
  /** 重试退避基数毫秒（默认 5000），实际延迟 = retryDelayMs * 2^(attempts-1)，上限 15 分钟；可被运行时策略覆盖 */
  retryDelayMs?: number;
  /** 已结束任务保留天数（默认 null 跟随全局 30 天）；可被运行时策略覆盖 */
  retentionDays?: number | null;
  /**
   * 执行亲和：`any`（默认）任何 worker 进程可领取；`node` 只能由提交任务的进程执行——
   * 用于操作本进程所在主机本地资源（文件管理的压缩 / 解压等）。节点亲和任务投递到该进程独有的队列，
   * 提交进程在任何角色下都会消费自己的节点队列；进程下线后未完成的节点亲和任务由兜底扫描标记失败。
   */
  affinity?: 'any' | 'node';
  /** 所属车道（默认 interactive）；长耗时批量任务应标 batch，清理/对账标 maintenance，避免队头阻塞 */
  lane?: AsyncTaskLane;
  /** Hard execution budget; heartbeats never extend this deadline. Default 10 minutes. */
  executionTimeoutMs?: number;
  /** Must only perform bounded local work; task state and domain state commit together. */
  settleInTransaction?: (tx: DbTransaction, task: AsyncTaskRow) => Promise<void>;
  /** Release business references when a terminal task record is manually/automatically removed. */
  cleanupInTransaction?: (tx: DbTransaction, task: AsyncTaskRow) => Promise<void>;
  /** Release attempt-scoped references before a terminal task is restarted from zero. */
  resetInTransaction?: (tx: DbTransaction, task: AsyncTaskRow) => Promise<void>;
  /** 任务执行体；返回值写入 result 字段。抛错 → 自动重试或 failed；期间应周期调用 ctx.progress() */
  run(ctx: TaskRunContext): Promise<Record<string, unknown> | void>;
}

/** 类型级运行时策略（DB 覆盖注册默认值后的生效值） */
export interface TaskTypeRuntimePolicy {
  enabled: boolean;
  allowConcurrent: boolean;
  maxAttempts: number;
  retryDelayMs: number;
  retentionDays: number | null;
}

/** 重试退避上限（15 分钟） */
export const RETRY_BACKOFF_MAX_MS = 15 * 60_000;
