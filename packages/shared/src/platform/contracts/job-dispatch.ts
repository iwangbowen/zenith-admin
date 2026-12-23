import * as z from 'zod';

export const JOB_DISPATCH_SOURCES = ['system', 'cron', 'business', 'queue', 'async'] as const;
/** 调度拓扑结果侧「近期运行样本」窗口；服务端取数与界面口径共用此值 */
export const JOB_DISPATCH_RECENT_WINDOW_MINUTES = 10;
export const JOB_DISPATCH_RECENT_WINDOW_MS = JOB_DISPATCH_RECENT_WINDOW_MINUTES * 60_000;
export const JOB_DISPATCH_RECENT_WINDOW_LABEL = `近 ${JOB_DISPATCH_RECENT_WINDOW_MINUTES} 分钟`;
export const JOB_DISPATCH_SOURCE_LABELS = {
  system: '系统定时',
  cron: '自定义 Cron',
  business: '业务定时扫描',
  queue: '系统队列',
  async: '异步任务',
} as const;
export const JOB_DISPATCH_STATUSES = [
  'pending',
  'deferred',
  'running',
  'success',
  'failed',
  'timeout',
  'cancelled',
] as const;
export const JOB_DISPATCH_STATUS_LABELS = {
  pending: '待领取',
  deferred: '延后执行',
  running: '执行中',
  success: '成功',
  failed: '失败',
  timeout: '超时',
  cancelled: '已取消',
} as const;
const sourceSchema = z.enum(JOB_DISPATCH_SOURCES);

export const JOB_DISPATCH_FREQUENCY_UNITS = [
  'minute',
  'hour',
  'day',
  'weekday',
  'week',
  'month',
  'year',
  'custom',
] as const;
const jobDispatchFrequencySchema = z.object({
  unit: z.enum(JOB_DISPATCH_FREQUENCY_UNITS),
  interval: z.int().positive(),
});

export const jobDispatchScheduleSchema = z.object({
  key: z.string(),
  title: z.string(),
  source: z.enum(['system', 'cron', 'business']),
  expression: z.string(),
  frequency: jobDispatchFrequencySchema,
  enabled: z.boolean(),
  nextAt: z.string().nullable(),
  nextAtMs: z.int().nullable(),
});

export const jobDispatchRunSchema = z.object({
  key: z.string(),
  title: z.string(),
  source: sourceSchema,
  scheduleKey: z.string().nullable(),
  queueName: z.string().nullable(),
  status: z.enum(JOB_DISPATCH_STATUSES),
  nodeId: z.string().nullable(),
  observedAt: z.string(),
  observedAtMs: z.int(),
  startedAt: z.string().nullable(),
  startedAtMs: z.int().nullable(),
  elapsedMs: z.int().nullable(),
  errorMessage: z.string().nullable(),
  attempt: z.int(),
});

export const jobDispatchSnapshotSchema = z.object({
  asOfMs: z.int(),
  timeZone: z.string(),
  schedules: z.array(jobDispatchScheduleSchema),
  runs: z.array(jobDispatchRunSchema),
});

export type JobDispatchSource = z.infer<typeof sourceSchema>;
export type JobDispatchFrequency = z.infer<typeof jobDispatchFrequencySchema>;
export type JobDispatchStatus = (typeof JOB_DISPATCH_STATUSES)[number];
export type JobDispatchSchedule = z.infer<typeof jobDispatchScheduleSchema>;
export type JobDispatchRun = z.infer<typeof jobDispatchRunSchema>;
