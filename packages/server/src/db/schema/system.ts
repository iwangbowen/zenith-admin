import {
  pgTable,
  varchar,
  pgEnum,
  integer,
  boolean,
  unique,
  uniqueIndex,
  text,
  index,
  jsonb,
  foreignKey,
  check,
  type AnyPgColumn,
} from './pg-core';
import { sql } from 'drizzle-orm';
import { PROCESS_ROLES } from '@zenith/shared/platform';
import type { SettingsRevisionAction } from '@zenith/shared/settings';
import { timestampColumns, idColumn, statusColumn, sortColumn, timestamptz } from './common';
import { auditColumns, users, tenantIdColumn } from './core';

export const systemSchedulerTaskTypeEnum = pgEnum('system_scheduler_task_type', ['recurring', 'queue']);

export const systemSchedulerRunStatusEnum = pgEnum('system_scheduler_run_status', ['running', 'success', 'failed']);

export const systemSchedulerTriggerTypeEnum = pgEnum('system_scheduler_trigger_type', ['schedule', 'manual', 'queue']);

/** 服务进程角色（与 `@zenith/shared/platform` 的 PROCESS_ROLES / Zod enum 三端同步） */
export const processRoleEnum = pgEnum('process_role', PROCESS_ROLES);

// ─── 运行时设置 ──────────────────────────────────────────────────────────────
/**
 * 运行时设置头：一行 = 一个模块在一个作用域的当前版本指针。
 * 正文唯一来源是 systemSettingsRevisions，缺失字段继承上级。
 * 读写一律经 `lib/settings`，禁止业务代码直查本表；写入触发 `cache_invalidate` 通知（触发器见 0002_integrity-triggers.sql）。
 */
export const systemSettings = pgTable(
  'system_settings',
  {
    id: idColumn(),
    module: varchar({ length: 64 }).notNull(),
    /** null = 平台级 */
    tenantId: tenantIdColumn(),
    currentRevisionId: integer(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    // NULLS NOT DISTINCT（PG15+）：平台行 (module, NULL) 同样受唯一约束，ON CONFLICT 可直接以 (module, tenant_id) 为目标
    unique('system_settings_module_tenant_unique').on(t.module, t.tenantId).nullsNotDistinct(),
    foreignKey({
      name: 'system_settings_current_revision_fk',
      columns: [t.id, t.currentRevisionId],
      foreignColumns: [systemSettingsRevisions.settingsId, systemSettingsRevisions.id],
    }),
  ],
);

export type SystemSettingsRow = typeof systemSettings.$inferSelect;

/** 不可修改的设置版本；只有切换头指针才会改变当前配置。 */
export const systemSettingsRevisions = pgTable(
  'system_settings_revisions',
  {
    id: idColumn(),
    settingsId: integer()
      .notNull()
      .references((): AnyPgColumn => systemSettings.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    action: varchar({ length: 16 }).$type<SettingsRevisionAction>().notNull(),
    restoredFromVersion: integer(),
    overrides: jsonb().$type<Record<string, unknown>>().notNull(),
    inherited: jsonb().$type<Record<string, unknown>>().notNull(),
    effective: jsonb().$type<Record<string, unknown>>().notNull(),
    inheritedVersion: integer().notNull().default(0),
    definitionHash: varchar({ length: 64 }).notNull(),
    definition: jsonb().$type<Record<string, unknown>>().notNull(),
    changedPaths: jsonb().$type<string[]>().notNull().default([]),
    note: varchar({ length: 500 }).notNull().default(''),
    actorId: integer(),
    actorName: varchar({ length: 100 }),
    createdAt: timestamptz().defaultNow().notNull(),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    unique('system_settings_revisions_settings_version_unique').on(t.settingsId, t.version),
    unique('system_settings_revisions_settings_id_unique').on(t.settingsId, t.id),
    check('system_settings_revisions_positive_version', sql`${t.version} > 0`),
  ],
);

/**
 * 进程维护的运行时状态（非人工配置）：CMS 主题指纹等机器写入的键值。
 * 与 `system_settings` 分离，避免机器写入触发设置失效广播、混入审计与设置页面。
 */
export const systemRuntimeState = pgTable('system_runtime_state', {
  key: varchar({ length: 128 }).primaryKey(),
  value: jsonb().$type<unknown>().notNull(),
  updatedAt: timestamptz()
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export type SystemRuntimeStateRow = typeof systemRuntimeState.$inferSelect;

// ─── 定时任务表 ──────────────────────────────────────────────────────────────
export const cronRunStatusEnum = pgEnum('cron_run_status', ['success', 'fail', 'running', 'timeout']);

/** 执行触发方式：计划触发 / 手动执行 / pg-boss 失败重试 */
export const cronRunTriggerEnum = pgEnum('cron_run_trigger', ['schedule', 'manual', 'retry']);
export const cronMissedPolicyEnum = pgEnum('cron_missed_policy', ['skip', 'once']);
export const cronSchedulePrecisionEnum = pgEnum('cron_schedule_precision', ['minute', 'second']);

export const cronJobs = pgTable('cron_jobs', {
  id: idColumn(),
  name: varchar({ length: 64 }).notNull().unique(),
  cronExpression: varchar({ length: 128 }).notNull(),
  handler: varchar({ length: 128 }).notNull(),
  params: text(),
  status: statusColumn('disabled'),
  description: varchar({ length: 256 }).notNull().default(''),
  retryCount: integer().notNull().default(0),
  /** 重试间隔，单位：秒 */
  retryInterval: integer().notNull().default(0),
  /** 是否启用指数退避重试（每次翻倍延迟） */
  retryBackoff: boolean().notNull().default(false),
  /** 错过调度窗口后的补齐策略：skip 跳过；once 恢复后补跑一次 */
  missedPolicy: cronMissedPolicyEnum().notNull().default('skip'),
  /** Cron 调度精度：minute 分钟级；second 秒级（仅 6 段表达式） */
  schedulePrecision: cronSchedulePrecisionEnum().notNull().default('minute'),
  monitorTimeout: integer(),
  lastRunAt: timestamptz(),
  lastRunStatus: cronRunStatusEnum(),
  lastRunMessage: varchar({ length: 1024 }),
  ...auditColumns(),
  ...timestampColumns(),
});

export type CronJobRow = typeof cronJobs.$inferSelect;

export type NewCronJob = typeof cronJobs.$inferInsert;

// ─── 定时任务执行日志表 ────────────────────────────────────────────────────────
export const cronJobLogs = pgTable(
  'cron_job_logs',
  {
    id: idColumn(),
    jobId: integer()
      .notNull()
      .references(() => cronJobs.id, { onDelete: 'cascade' }),
    jobName: varchar({ length: 64 }).notNull(),
    executionCount: integer().notNull().default(1),
    startedAt: timestamptz().defaultNow().notNull(),
    endedAt: timestamptz(),
    durationMs: integer(),
    status: cronRunStatusEnum().notNull().default('running'),
    /** 正常输出（handler 返回的结果文案）；失败信息见 errorMessage */
    output: text(),
    trigger: cronRunTriggerEnum().notNull().default('schedule'),
    /** pg-boss 重试序号，0 = 首次执行 */
    attempt: integer().notNull().default(0),
    /** 计划触发时刻（pg-boss 任务的 startAfter）；与 startedAt 之差即调度延迟 */
    scheduledAt: timestamptz(),
    /** 调度延迟（毫秒）= startedAt − scheduledAt，由数据库生成，无计划时刻时为 null */
    latencyMs: integer().generatedAlwaysAs(
      sql`CAST(EXTRACT(EPOCH FROM (started_at - scheduled_at)) * 1000 AS integer)`,
    ),
    errorMessage: text(),
    /** 执行节点（hostname:pid），多实例部署时定位问题机器 */
    nodeId: varchar({ length: 128 }),
    /** 手动执行的操作人 */
    triggeredBy: integer().references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('cron_job_logs_started_at_idx').on(t.startedAt),
    index('cron_job_logs_job_idx').on(t.jobId),
    index('cron_job_logs_job_started_idx').on(t.jobId, t.startedAt.desc()),
    index('cron_job_logs_status_started_idx').on(t.status, t.startedAt.desc()),
    index('cron_job_logs_status_ended_idx').on(t.status, t.endedAt),
  ],
);

export type CronJobLogRow = typeof cronJobLogs.$inferSelect;

export type NewCronJobLog = typeof cronJobLogs.$inferInsert;

// ─── 系统调度运行日志表（启动时注册的系统级任务 / 队列 Worker）─────────────────────
export const systemSchedulerRuns = pgTable(
  'system_scheduler_runs',
  {
    id: idColumn(),
    taskName: varchar({ length: 128 }).notNull(),
    taskTitle: varchar({ length: 128 }).notNull(),
    taskType: systemSchedulerTaskTypeEnum().notNull(),
    module: varchar({ length: 64 }).notNull().default('系统'),
    triggerType: systemSchedulerTriggerTypeEnum().notNull(),
    status: systemSchedulerRunStatusEnum().notNull().default('running'),
    jobId: varchar({ length: 128 }),
    nodeId: varchar({ length: 128 }),
    nodeHostname: varchar({ length: 128 }),
    nodePid: integer(),
    triggeredBy: integer().references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    startedAt: timestamptz().defaultNow().notNull(),
    endedAt: timestamptz(),
    durationMs: integer(),
    resultMessage: text(),
    errorMessage: text(),
    alertedAt: timestamptz(),
    alertMessage: text(),
    alertSentAt: timestamptz(),
    alertChannels: jsonb().$type<Array<'inapp' | 'email' | 'webhook'>>().notNull().default([]),
    alertAckAt: timestamptz(),
    alertAckBy: integer().references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    alertAckNote: text(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    // 「某任务最近 N 次运行」是本表的主访问路径（任务面板 latest / latestAlert、连续失败判定、按数量保留清理的窗口排名），
    // 前缀 task_name 同时覆盖等值过滤，无需再保留单列索引
    index('system_scheduler_runs_task_started_idx').on(t.taskName, t.startedAt, t.id),
    index('system_scheduler_runs_status_idx').on(t.status),
    index('system_scheduler_runs_status_started_idx').on(t.status, t.startedAt),
    index('system_scheduler_runs_status_ended_idx').on(t.status, t.endedAt),
    index('system_scheduler_runs_started_at_idx').on(t.startedAt),
    index('system_scheduler_runs_triggered_by_idx').on(t.triggeredBy),
    index('system_scheduler_runs_alert_ack_by_idx').on(t.alertAckBy),
  ],
);

export type SystemSchedulerRunRow = typeof systemSchedulerRuns.$inferSelect;

export type NewSystemSchedulerRun = typeof systemSchedulerRuns.$inferInsert;

// ─── 系统调度任务配置表（启动时注册任务的运行策略）───────────────────────────────
export const systemSchedulerTaskConfigs = pgTable('system_scheduler_task_configs', {
  taskName: varchar({ length: 128 }).primaryKey(),
  enabled: boolean().notNull().default(true),
  logRetentionDays: integer().notNull().default(30),
  logRetentionRuns: integer().notNull().default(1000),
  timeoutMs: integer(),
  failureAlertThreshold: integer().notNull().default(1),
  alertEnabled: boolean().notNull().default(true),
  alertChannels: jsonb().$type<Array<'inapp' | 'email' | 'webhook'>>().notNull().default(['inapp']),
  alertUserIds: jsonb().$type<number[]>().notNull().default([]),
  alertEmails: jsonb().$type<string[]>().notNull().default([]),
  alertWebhookUrl: varchar({ length: 512 }),
  manualSingleton: boolean().notNull().default(true),
  ...timestampColumns(),
});

export type SystemSchedulerTaskConfigRow = typeof systemSchedulerTaskConfigs.$inferSelect;

export type NewSystemSchedulerTaskConfig = typeof systemSchedulerTaskConfigs.$inferInsert;

// ─── 系统调度节点心跳表 ───────────────────────────────────────────────────────
export const systemSchedulerNodes = pgTable(
  'system_scheduler_nodes',
  {
    nodeId: varchar({ length: 128 }).primaryKey(),
    hostname: varchar({ length: 128 }).notNull(),
    pid: integer().notNull(),
    /** 该进程承担的角色（ZENITH_ROLES）；只含 api 的节点仅声明任务，不执行 */
    roles: processRoleEnum().array().notNull(),
    version: varchar({ length: 64 }),
    startedAt: timestamptz().notNull(),
    lastHeartbeatAt: timestamptz().notNull(),
    registeredTaskCount: integer().notNull().default(0),
    runningJobCount: integer().notNull().default(0),
    active: boolean().notNull().default(true),
    /** 本进程注册表摘要（② Phase 1B-2）：封印后写入；对账围栏据此识别混版本/异注册表副本 */
    registryHash: varchar({ length: 64 }),
    /** 注册表摘要覆盖的后台声明模块名清单，与 registryHash 配对（hash 另含各模块成败与任务类型） */
    registryModules: jsonb().$type<string[]>(),
    /** 进入排空（停机收尾开始）的时间；正常运行为空 */
    drainingAt: timestamptz(),
    metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ...timestampColumns(),
  },
  (t) => [
    index('system_scheduler_nodes_active_idx').on(t.active),
    index('system_scheduler_nodes_last_heartbeat_idx').on(t.lastHeartbeatAt),
  ],
);

export type SystemSchedulerNodeRow = typeof systemSchedulerNodes.$inferSelect;

export type NewSystemSchedulerNode = typeof systemSchedulerNodes.$inferInsert;

// ─── 数据保留策略表 ───────────────────────────────────────────────────────────
// 策略清单由 `lib/retention/policies.ts` 以代码声明为准（SSOT）；本表只存放
// 管理员可调的运行期覆盖值与上次执行结果。启动注册时对已存在行不回写默认值，
// 因此管理员在后台改过的配置不会被重启覆盖。
export const retentionPolicies = pgTable('retention_policies', {
  policyKey: varchar({ length: 128 }).primaryKey(),
  enabled: boolean().notNull().default(true),
  /** 保留天数；0 表示不清理 */
  retentionDays: integer().notNull(),
  batchSize: integer().notNull().default(5000),
  lastRunAt: timestamptz(),
  lastDeleted: integer().notNull().default(0),
  ...timestampColumns(),
});

export type RetentionPolicyRow = typeof retentionPolicies.$inferSelect;

export type NewRetentionPolicy = typeof retentionPolicies.$inferInsert;

// ─── 地区表 ──────────────────────────────────────────────────────────────────
export const regionLevelEnum = pgEnum('region_level', ['province', 'city', 'county']);

export const regions = pgTable('regions', {
  id: idColumn(),
  code: varchar({ length: 12 }).notNull().unique(),
  name: varchar({ length: 64 }).notNull(),
  level: regionLevelEnum().notNull(),
  parentCode: varchar({ length: 12 }),
  sort: sortColumn(),
  status: statusColumn(),
  ...auditColumns(),
  createdAt: timestamptz().defaultNow().notNull(),
  updatedAt: timestamptz().defaultNow().notNull(),
});

export type RegionRow = typeof regions.$inferSelect;

export type NewRegion = typeof regions.$inferInsert;

// ─── 维护模式（单例，id 固定为 1）───────────────────────────────────────────
export const maintenanceMode = pgTable('maintenance_mode', {
  id: idColumn(),
  key: varchar({ length: 32 }).notNull().default('global').unique(),
  version: integer().notNull().default(0),
  message: varchar({ length: 512 }).notNull().default('系统维护中，请稍后重试'),
  estimatedEndAt: timestamptz(),
  updatedAt: timestamptz()
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export type MaintenanceModeRow = typeof maintenanceMode.$inferSelect;

export type NewMaintenanceMode = typeof maintenanceMode.$inferInsert;

// ─── 维护记录（每次「开启→关闭」为一条维护时段）─────────────────────────────
export const maintenanceLogs = pgTable(
  'maintenance_logs',
  {
    id: idColumn(),
    message: varchar({ length: 512 }).notNull(),
    estimatedEndAt: timestamptz(),
    status: varchar({ length: 16 }).$type<'scheduled' | 'ongoing' | 'completed' | 'cancelled'>().notNull(),
    scheduledStartAt: timestamptz(),
    autoEndAt: timestamptz(),
    startedAt: timestamptz(),
    reason: varchar({ length: 500 }).notNull(),
    endReason: varchar({ length: 500 }),
    notifyUserIds: jsonb().$type<number[]>().notNull().default([]),
    remindMinutes: integer().notNull().default(15),
    reminderSent: boolean().notNull().default(false),
    changes: jsonb()
      .$type<
        Array<{
          action: string;
          at: string;
          actor: string;
          reason: string;
          message: string;
          estimatedEndAt: string | null;
          autoEndAt: string | null;
        }>
      >()
      .notNull()
      .default([]),
    startedById: integer(),
    startedByName: varchar({ length: 64 }),
    endedAt: timestamptz(),
    endedById: integer(),
    endedByName: varchar({ length: 64 }),
    durationSeconds: integer(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('maintenance_logs_started_at_idx').on(t.startedAt),
    index('maintenance_logs_ended_at_idx').on(t.endedAt),
    uniqueIndex('maintenance_one_open_period')
      .on(sql`(1)`)
      .where(sql`${t.status} in ('scheduled', 'ongoing')`),
    check('maintenance_period_status_check', sql`${t.status} in ('scheduled', 'ongoing', 'completed', 'cancelled')`),
  ],
);

export type MaintenanceLogRow = typeof maintenanceLogs.$inferSelect;

export type NewMaintenanceLog = typeof maintenanceLogs.$inferInsert;

// ─── 意见反馈表 ──────────────────────────────────────────────────────────────
export const userFeedbackCategoryEnum = pgEnum('user_feedback_category', ['suggestion', 'bug', 'ux', 'other']);

export const userFeedbackStatusEnum = pgEnum('user_feedback_status', ['pending', 'processing', 'resolved', 'ignored']);

export const userFeedbacks = pgTable(
  'user_feedbacks',
  {
    id: idColumn(),
    userId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 满意度评分 1-5，可空（评分与内容至少其一） */
    score: integer(),
    category: userFeedbackCategoryEnum().notNull().default('suggestion'),
    content: varchar({ length: 1000 }),
    /** 提交时所在页面路由，便于定位问题来源 */
    pagePath: varchar({ length: 200 }),
    /** 提交时活跃的会话回放 ID（反馈联动：管理员可直接回看用户操作现场） */
    replayId: varchar({ length: 36 }),
    status: userFeedbackStatusEnum().notNull().default('pending'),
    handleRemark: varchar({ length: 500 }),
    handledBy: integer().references(() => users.id, { onDelete: 'set null' }),
    handledAt: timestamptz(),
    ...timestampColumns(),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index('user_feedbacks_status_idx').on(t.status),
    index('user_feedbacks_user_idx').on(t.userId),
    index('user_feedbacks_created_at_idx').on(t.createdAt),
  ],
);

export type UserFeedbackRow = typeof userFeedbacks.$inferSelect;

export type NewUserFeedback = typeof userFeedbacks.$inferInsert;
