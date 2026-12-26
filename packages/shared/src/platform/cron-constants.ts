import { createLabelOptionsFromMap } from '../core/enum-options';

/** 定时任务错过窗口后的补齐策略：skip 等下一个周期；once 只补跑缺口内最近一次。 */
export const CRON_MISSED_POLICIES = ['skip', 'once'] as const;

export type CronMissedPolicy = (typeof CRON_MISSED_POLICIES)[number];

export const CRON_MISSED_POLICY_LABELS: Record<CronMissedPolicy, string> = {
  skip: '跳过缺失周期',
  once: '恢复后补跑一次',
};

export const CRON_MISSED_POLICY_OPTIONS = createLabelOptionsFromMap(CRON_MISSED_POLICY_LABELS);

/** 定时任务调度精度：minute 按分钟最多一次；second 对含秒的 6 段 Cron 每秒级触发。 */
export const CRON_SCHEDULE_PRECISIONS = ['minute', 'second'] as const;

export type CronSchedulePrecision = (typeof CRON_SCHEDULE_PRECISIONS)[number];

export const CRON_SCHEDULE_PRECISION_LABELS: Record<CronSchedulePrecision, string> = {
  minute: '分钟级',
  second: '秒级（6 段 Cron）',
};

export const CRON_SCHEDULE_PRECISION_OPTIONS = createLabelOptionsFromMap(CRON_SCHEDULE_PRECISION_LABELS);

/** 与 pg-boss expireInSeconds 上限一致（14 天）。 */
export const CRON_MONITOR_TIMEOUT_MAX_SECONDS = 1_209_600;
