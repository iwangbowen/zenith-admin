import { WORKFLOW_ACTIVATION_KINDS, WORKFLOW_EXTERNAL_EFFECT_STATUSES } from '@zenith/shared/workflow';
import type { SignatureSnapshot } from '@zenith/shared/core';
import {
  pgTable,
  varchar,
  pgEnum,
  integer,
  bigint,
  boolean,
  unique,
  text,
  uniqueIndex,
  index,
  jsonb,
  smallint,
  real,
  foreignKey,
  check,
  uuid as pgUuid,
  type AnyPgColumn,
} from './pg-core';
import { sql } from 'drizzle-orm';
import type {
  WorkflowAutomationAction,
  WorkflowDefinitionSnapshot,
  WorkflowInstanceFormSnapshot,
  WorkflowAttachment,
  WorkflowTaskDecision,
} from '@zenith/shared/workflow';
import {
  WORKFLOW_JOB_TYPES,
  WORKFLOW_TASK_KINDS,
  WORKFLOW_TASK_WAIT_REASONS,
  WORKFLOW_APPROVAL_ACTIVATION_STATUSES,
  WORKFLOW_APPROVAL_SLOT_ORIGINS,
  WORKFLOW_APPROVAL_SLOT_STATUSES,
  WORKFLOW_SIGN_POSITIONS,
  WORKFLOW_SIGN_MODES,
  WORKFLOW_SIGN_GROUP_STATUSES,
} from '@zenith/shared/workflow';
import { timestampColumns, idColumn, statusColumn, sortColumn, remarkColumn, timestamptz } from './common';
import { auditColumns, users, tenantIdColumn } from './core';
import { managedFiles } from './files';
import { reportPrintTemplates } from './report';
// ─── 工作流引擎健康快照表（append-only，由定时任务 platform-wide 采集，驱动健康趋势 + 告警指标源）───
export const workflowEngineHealthSnapshots = pgTable(
  'workflow_engine_health_snapshots',
  {
    id: idColumn(),
    /** 健康分 0-100 */
    healthScore: smallint().notNull(),
    /** 综合严重级别：healthy / warning / critical */
    severity: varchar({ length: 16 }).notNull().default('healthy'),
    /** 各内部队列积压总数（饱和度指标） */
    backlog: integer().notNull().default(0),
    /** 近 24h 事件错误率 0-1 */
    errorRate: real().notNull().default(0),
    criticalCount: integer().notNull().default(0),
    warningCount: integer().notNull().default(0),
    runningInstances: integer().notNull().default(0),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [index('workflow_engine_health_snapshots_created_at_idx').on(t.createdAt)],
);
export type WorkflowEngineHealthSnapshotRow = typeof workflowEngineHealthSnapshots.$inferSelect;
export type NewWorkflowEngineHealthSnapshot = typeof workflowEngineHealthSnapshots.$inferInsert;
export const workflowDefinitionStatusEnum = pgEnum('workflow_definition_status', ['draft', 'published', 'disabled']);

export const workflowFormTypeEnum = pgEnum('workflow_form_type', ['designer', 'custom', 'external']);

export const workflowInstanceStatusEnum = pgEnum('workflow_instance_status', [
  'draft',
  'running',
  'suspended',
  'returned',
  'approved',
  'rejected',
  'withdrawn',
  'cancelled',
]);

export const workflowTaskStatusEnum = pgEnum('workflow_task_status', [
  'pending',
  'approved',
  'rejected',
  'skipped',
  'waiting',
]);

export const workflowEventSignModeEnum = pgEnum('workflow_event_sign_mode', ['hmacSha256', 'none']);

export const workflowApproveMethodEnum = pgEnum('workflow_approve_method', ['and', 'or', 'sequential', 'ratio']);
export const workflowTaskKindEnum = pgEnum('workflow_task_kind', WORKFLOW_TASK_KINDS);
export const workflowTaskWaitReasonEnum = pgEnum('workflow_task_wait_reason', WORKFLOW_TASK_WAIT_REASONS);
export const workflowActivationKindEnum = pgEnum('workflow_activation_kind', WORKFLOW_ACTIVATION_KINDS);
export const workflowExternalEffectStatusEnum = pgEnum(
  'workflow_external_effect_status',
  WORKFLOW_EXTERNAL_EFFECT_STATUSES,
);
export const workflowApprovalActivationStatusEnum = pgEnum(
  'workflow_approval_activation_status',
  WORKFLOW_APPROVAL_ACTIVATION_STATUSES,
);
export const workflowApprovalSlotOriginEnum = pgEnum('workflow_approval_slot_origin', WORKFLOW_APPROVAL_SLOT_ORIGINS);
export const workflowApprovalSlotStatusEnum = pgEnum('workflow_approval_slot_status', WORKFLOW_APPROVAL_SLOT_STATUSES);
export const workflowSignPositionEnum = pgEnum('workflow_sign_position', WORKFLOW_SIGN_POSITIONS);
export const workflowSignModeEnum = pgEnum('workflow_sign_mode', WORKFLOW_SIGN_MODES);
export const workflowSignGroupStatusEnum = pgEnum('workflow_sign_group_status', WORKFLOW_SIGN_GROUP_STATUSES);

// 统一作业账本枚举
export const workflowJobTypeEnum = pgEnum('workflow_job_type', WORKFLOW_JOB_TYPES);

export const workflowJobStatusEnum = pgEnum('workflow_job_status', [
  'pending',
  'running',
  'paused',
  'succeeded',
  'failed',
  'dead',
  'canceled',
]);

export const workflowJobExecutionStatusEnum = pgEnum('workflow_job_execution_status', [
  'running',
  'succeeded',
  'failed',
  'skipped',
  'canceled',
]);

export const workflowNodeTypeEnum = pgEnum('workflow_node_type', [
  'start',
  'approve',
  'handler',
  'end',
  'exclusiveGateway',
  'parallelGateway',
  'inclusiveGateway',
  'routeGateway',
  'ccNode',
  'delay',
  'trigger',
  'subProcess',
  'catchNode',
]);

// 显式执行 Token 状态
export const workflowTokenStatusEnum = pgEnum('workflow_token_status', ['active', 'consumed', 'dead']);

export const workflowCategories = pgTable(
  'workflow_categories',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    code: varchar({ length: 64 }),
    icon: varchar({ length: 64 }),
    color: varchar({ length: 16 }),
    sort: sortColumn(),
    description: text(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [unique('workflow_categories_code_uniq').on(t.tenantId, t.code)],
);

export type WorkflowCategoryRow = typeof workflowCategories.$inferSelect;

export type NewWorkflowCategory = typeof workflowCategories.$inferInsert;

// 表单库（流程表单设计，独立于流程定义、可被多个流程复用）
export const workflowForms = pgTable(
  'workflow_forms',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    code: varchar({ length: 64 }),
    description: text(),
    categoryId: integer().references(() => workflowCategories.id, { onDelete: 'set null' }),
    schema: jsonb(), // { fields: WorkflowFormField[], settings: WorkflowFormSettings }
    status: statusColumn(),
    revision: integer().notNull().default(1), // 乐观锁版本号，每次更新 +1
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [unique('workflow_forms_code_uniq').on(t.tenantId, t.code)],
);

export type WorkflowFormRow = typeof workflowForms.$inferSelect;

export type NewWorkflowForm = typeof workflowForms.$inferInsert;

export const workflowDefinitions = pgTable(
  'workflow_definitions',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    description: text(),
    categoryId: integer().references(() => workflowCategories.id, { onDelete: 'set null' }),
    initiatorScopeType: varchar({ length: 16 }).notNull().default('all'),
    initiatorScopeIds: jsonb(),
    flowData: jsonb(), // React Flow 节点+边 JSON
    formId: integer().references(() => workflowForms.id, { onDelete: 'set null' }), // 绑定的表单（实时引用最新表单）
    formType: workflowFormTypeEnum().default('designer').notNull(), // 表单类型：designer=表单库，custom=自定义业务页面
    customForm: jsonb(), // 自定义业务表单配置 { createComponent, viewComponent?, icon?, variables[] }
    // 审批单打印模板（报表打印设计器 sourceType=entity 的模板）；未绑定时按表单快照自动生成版式。
    // 外键在表级显式命名：drizzle 派生名超过 PG 63 字符标识符上限会被静默截断
    printTemplateId: integer(),
    status: workflowDefinitionStatusEnum().default('draft').notNull(),
    version: integer().default(1).notNull(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    // 发起工作台 / 交接扫描 / 自动化均按 (租户, published) 过滤
    index('workflow_definitions_tenant_status_idx').on(t.tenantId, t.status),
    // 决策表/流/评分卡引用扫描按 flowData @> containment 粗筛（rules.service findWorkflowGatewayUsages）
    index('workflow_definitions_flow_data_gin_idx').using('gin', t.flowData.op('jsonb_path_ops')),
    foreignKey({
      name: 'workflow_definitions_print_template_fk',
      columns: [t.printTemplateId],
      foreignColumns: [reportPrintTemplates.id],
    }).onDelete('set null'),
  ],
);

export type WorkflowDefinitionRow = typeof workflowDefinitions.$inferSelect;

export type NewWorkflowDefinition = typeof workflowDefinitions.$inferInsert;

// 流程定义版本快照（发布时写入一行）
export const workflowDefinitionVersions = pgTable(
  'workflow_definition_versions',
  {
    id: idColumn(),
    definitionId: integer()
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    name: varchar({ length: 64 }).notNull(),
    description: text(),
    flowData: jsonb(),
    formId: integer(), // 发布时绑定的表单 ID 快照
    formType: workflowFormTypeEnum().default('designer').notNull(), // 发布时的表单类型快照
    customForm: jsonb(), // 发布时的自定义业务表单配置快照
    /** 发布时冻结的表单 schema 快照（{ name, schema }）；表单库后续编辑不影响已发布版本的历史查看 */
    formSchema: jsonb().$type<{ name: string | null; schema: unknown } | null>(),
    publishedAt: timestamptz().defaultNow().notNull(),
    publishedBy: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index('workflow_definition_versions_tenant_idx').on(t.tenantId),
    unique('workflow_def_versions_def_ver_uniq').on(t.definitionId, t.version),
  ],
);

export type WorkflowDefinitionVersionRow = typeof workflowDefinitionVersions.$inferSelect;

export type NewWorkflowDefinitionVersion = typeof workflowDefinitionVersions.$inferInsert;

// 流程级自动化规则：当实例终结（通过/拒绝/撤回）或发起时执行的动作
export const workflowAutomationTriggerEnum = pgEnum('workflow_automation_trigger', [
  'approved',
  'rejected',
  'withdrawn',
  'created',
]);

/** 动作配置形态以 shared 契约类型为唯一真相（webhook.bodyTemplate / updateField.fields 支持 {{form.x}} 等占位） */
export type WorkflowAutomationActionConfig = WorkflowAutomationAction;

export const workflowAutomations = pgTable(
  'workflow_automations',
  {
    id: idColumn(),
    definitionId: integer()
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: 'cascade' }),
    name: varchar({ length: 128 }).notNull(),
    trigger: workflowAutomationTriggerEnum().notNull(),
    actions: jsonb().$type<WorkflowAutomationActionConfig[]>().notNull().default([]),
    status: statusColumn(),
    sort: sortColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_automations_definition_idx').on(t.definitionId),
    index('workflow_automations_tenant_idx').on(t.tenantId),
  ],
);

export type WorkflowAutomationRow = typeof workflowAutomations.$inferSelect;

export type NewWorkflowAutomation = typeof workflowAutomations.$inferInsert;

// 流程定时发起：按 cron 周期自动发起流程实例
export const workflowSchedules = pgTable(
  'workflow_schedules',
  {
    id: idColumn(),
    definitionId: integer()
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: 'cascade' }),
    name: varchar({ length: 128 }).notNull(),
    /** 标准 cron 表达式（5 段） */
    cronExpression: varchar({ length: 64 }).notNull(),
    /** IANA 时区（如 Asia/Shanghai、America/New_York）；null = 默认 Asia/Shanghai */
    timezone: varchar({ length: 64 }),
    /** 自动发起时使用的发起人（必须在该流程发起范围内，系统以其身份创建实例） */
    initiatorId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 标题模板，支持 {{date}} {{datetime}} 占位 */
    titleTemplate: varchar({ length: 256 }),
    /** 自动发起时预填的表单数据 */
    formData: jsonb().$type<Record<string, unknown>>(),
    status: statusColumn(),
    lastRunAt: timestamptz(),
    lastRunStatus: varchar({ length: 16 }),
    lastRunMessage: varchar({ length: 512 }),
    /** 下次触发时间（调度器扫描 nextRunAt <= now 的启用规则执行） */
    nextRunAt: timestamptz(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_schedules_definition_idx').on(t.definitionId),
    index('workflow_schedules_tenant_idx').on(t.tenantId),
    index('workflow_schedules_due_idx')
      .on(t.nextRunAt)
      .where(sql`${t.status} = 'enabled' and ${t.nextRunAt} is not null`),
  ],
);

export type WorkflowScheduleRow = typeof workflowSchedules.$inferSelect;

export type NewWorkflowSchedule = typeof workflowSchedules.$inferInsert;

// 列表保存视图：用户为某个列表页保存的命名筛选条件
export const workflowSavedViews = pgTable(
  'workflow_saved_views',
  {
    id: idColumn(),
    userId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 列表页标识（如 my-applications / monitor / pending / cc / handled） */
    pageKey: varchar({ length: 64 }).notNull(),
    name: varchar({ length: 64 }).notNull(),
    /** 保存的筛选条件（任意键值，前端各页自行约定） */
    filters: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    isDefault: boolean().notNull().default(false),
    sort: sortColumn(),
    tenantId: tenantIdColumn(),
    ...timestampColumns(),
  },
  (t) => [index('workflow_saved_views_user_idx').on(t.userId), index('workflow_saved_views_tenant_idx').on(t.tenantId)],
);

export type WorkflowSavedViewRow = typeof workflowSavedViews.$inferSelect;

export type NewWorkflowSavedView = typeof workflowSavedViews.$inferInsert;

// 表单远程数据源：登记式外部接口，供表单 select 字段拉取选项（仅登记 URL 可被代理调用，防 SSRF）
export const workflowDataSources = pgTable(
  'workflow_data_sources',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    /** 请求方法 GET / POST */
    method: varchar({ length: 8 }).notNull().default('GET'),
    url: varchar({ length: 1024 }).notNull(),
    /** 附加请求头（如鉴权 token）：JSON 键值对 AES-256-GCM 加密存储（经 lib/secret-crypto） */
    headersEncrypted: text(),
    /** 响应中数组所在路径，点分隔（如 data.list），留空表示响应根即数组 */
    itemsPath: varchar({ length: 128 }),
    valueField: varchar({ length: 64 }).notNull(),
    labelField: varchar({ length: 64 }).notNull(),
    /** 远程搜索时传入关键词的参数名（留空表示不支持远程搜索） */
    keywordParam: varchar({ length: 64 }),
    status: statusColumn(),
    remark: remarkColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [unique('workflow_data_sources_tenant_name_unique').on(t.tenantId, t.name).nullsNotDistinct()],
);

export type WorkflowDataSourceRow = typeof workflowDataSources.$inferSelect;

export type NewWorkflowDataSource = typeof workflowDataSources.$inferInsert;

// 流程连接器：统一外部集成（HTTP / Webhook / IM / 邮件 / 短信 / MQ / DB）注册中心
export const workflowConnectorTypeEnum = pgEnum('workflow_connector_type', [
  'http',
  'webhook',
  'mock',
  'email',
  'sms',
  'wecom',
  'dingtalk',
  'feishu',
  'mq',
  'database',
]);

export const workflowConnectors = pgTable(
  'workflow_connectors',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    code: varchar({ length: 64 }).notNull(),
    description: text(),
    type: workflowConnectorTypeEnum().notNull().default('http'),
    /** 调用配置（按 type 解释）：http → { baseUrl, method, headers, query, authType, contentType } */
    config: jsonb()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** 凭据（整体 JSON 经 AES-256-GCM 加密后的密文；明文绝不落库/回传） */
    credentialsEncrypted: text(),
    /** 单次调用超时（毫秒） */
    timeoutMs: integer().notNull().default(10000),
    /** 失败重试次数（5xx/网络错误，指数退避） */
    retryMax: integer().notNull().default(0),
    circuitBreakerEnabled: boolean().notNull().default(true),
    /** 熔断：连续失败阈值（达到则打开熔断，快速失败） */
    failureThreshold: integer().notNull().default(5),
    /** 熔断：打开后冷却秒数（之后进入半开试探） */
    cooldownSec: integer().notNull().default(60),
    /** 限流开关（与熔断并列：保护下游不被打挂） */
    rateLimitEnabled: boolean().notNull().default(false),
    /** 限流：滑动时间窗（秒） */
    rateLimitWindowSec: integer().notNull().default(1),
    /** 限流：窗口内最大调用次数（<=0 不限制） */
    rateLimitMax: integer().notNull().default(0),
    status: statusColumn(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [unique('workflow_connectors_code_uniq').on(t.tenantId, t.code)],
);

export type WorkflowConnectorRow = typeof workflowConnectors.$inferSelect;

export type NewWorkflowConnector = typeof workflowConnectors.$inferInsert;

// 连接器调用审计（每次 invokeConnector 写一条，供调用统计/排障）
export const workflowConnectorInvocationSourceEnum = pgEnum('workflow_connector_invocation_source', [
  'test',
  'trigger',
  'external',
  'webhook',
  'manual',
]);

export const workflowConnectorInvocations = pgTable(
  'workflow_connector_invocations',
  {
    id: idColumn(),
    connectorId: integer()
      .notNull()
      .references(() => workflowConnectors.id, { onDelete: 'cascade' }),
    source: workflowConnectorInvocationSourceEnum().notNull().default('manual'),
    ok: boolean().notNull(),
    status: integer(),
    durationMs: integer().notNull().default(0),
    requestUrl: varchar({ length: 1024 }),
    error: varchar({ length: 1024 }),
    tenantId: integer(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [index('workflow_connector_invocations_conn_idx').on(t.connectorId, t.createdAt)],
);

export type WorkflowConnectorInvocationRow = typeof workflowConnectorInvocations.$inferSelect;

// 流程仿真用例（保存的测试场景：表单数据 + 决策 + 发起人，按定义归档，供回归仿真复用）
export const workflowSimulationCases = pgTable(
  'workflow_simulation_cases',
  {
    id: idColumn(),
    definitionId: integer()
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: 'cascade' }),
    name: varchar({ length: 64 }).notNull(),
    /** 测试发起人（可空，空表示用当前登录用户） */
    starterUserId: integer().references(() => users.id, { onDelete: 'set null' }),
    formData: jsonb()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** 仿真决策序列（逐节点 approve/reject/skip/wait + reason + formPatch） */
    runtimeConfig: jsonb()
      .$type<{ now: number; seed: number; selectedInitiatorApprovers: Record<string, number[]> }>()
      .notNull(),
    decisions: jsonb()
      .notNull()
      .default(sql`'[]'::jsonb`),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_simulation_cases_tenant_idx').on(t.tenantId),
    unique('workflow_simulation_cases_name_uniq').on(t.definitionId, t.name),
  ],
);

export type WorkflowSimulationCaseRow = typeof workflowSimulationCases.$inferSelect;

// 运行中实例迁移记录（append-only）：旧版本→新版本，节点映射快照与结果
export const workflowInstanceMigrations = pgTable(
  'workflow_instance_migrations',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    definitionId: integer().notNull(),
    fromVersion: integer().notNull(),
    toVersion: integer().notNull(),
    nodeMap: jsonb()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: varchar({ length: 16 }).notNull().default('done'),
    note: text(),
    createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('workflow_instance_migrations_tenant_idx').on(t.tenantId),
    index('wf_inst_migration_idx').on(t.instanceId),
  ],
);

export type WorkflowInstanceMigrationRow = typeof workflowInstanceMigrations.$inferSelect;

export type NewWorkflowInstanceMigration = typeof workflowInstanceMigrations.$inferInsert;

// 工作流补偿/人工修复工单（catch 节点异常生成，运维手动恢复/终止）
export const workflowCompensations = pgTable(
  'workflow_compensations',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    repairActivationId: varchar({ length: 36 }),
    repairTaskId: integer(),
    nodeKey: varchar({ length: 64 }).notNull(),
    nodeName: varchar({ length: 64 }),
    errorMessage: varchar({ length: 1024 }),
    action: varchar({ length: 16 }).notNull().default('notify'),
    status: varchar({ length: 16 }).notNull().default('pending'),
    /** 自动反向 / 兜底动作执行状态：none（无自动动作）| pending | running | succeeded | failed */
    compensationActionStatus: varchar({ length: 16 }).notNull().default('none'),
    /** 失败节点 key（用于「恢复后继续推进」时重注 token） */
    failedNodeKey: varchar({ length: 64 }),
    /** 反向 / 兜底动作配置快照（WorkflowCompensationAction），供重试与审计 */
    actionPayload: jsonb(),
    resolution: text(),
    resolvedBy: integer().references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestamptz(),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('workflow_compensations_tenant_idx').on(t.tenantId),
    index('wf_compensation_instance_idx').on(t.instanceId),
    index('wf_compensation_status_idx').on(t.status),
  ],
);

/** 补偿工单处理历史（时间线：备注 / 附件 / 自动动作结果 / 恢复续跑 / 放行终止） */
export const workflowCompensationLogs = pgTable(
  'workflow_compensation_logs',
  {
    id: idColumn(),
    compensationId: integer()
      .notNull()
      .references(() => workflowCompensations.id, { onDelete: 'cascade' }),
    /** 事件类型：note（备注）| attachment | auto（自动动作结果）| retry | resume（恢复续跑）| resolve | terminate */
    action: varchar({ length: 16 }).notNull(),
    note: text(),
    /** 附件：managed_files 的 { id, name, url } 数组 */
    attachments: jsonb(),
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('workflow_compensation_logs_operator_idx').on(t.operatorId),
    index('workflow_compensation_logs_tenant_idx').on(t.tenantId),
    index('wf_compensation_log_cid_idx').on(t.compensationId),
  ],
);

export type WorkflowCompensationRow = typeof workflowCompensations.$inferSelect;

export type NewWorkflowCompensation = typeof workflowCompensations.$inferInsert;

export const workflowInstances = pgTable(
  'workflow_instances',
  {
    id: idColumn(),
    definitionId: integer()
      .notNull()
      .references(() => workflowDefinitions.id, { onDelete: 'restrict' }),
    definitionSnapshot: jsonb().$type<WorkflowDefinitionSnapshot>().notNull(), // 发起时的定义快照
    formSnapshot: jsonb().$type<WorkflowInstanceFormSnapshot>(), // 发起时冻结的表单配置与字段快照
    title: varchar({ length: 128 }).notNull(),
    /** 业务编号/流水号（按流程定义的编号规则在发起时生成，如 BX-20260620-0001） */
    serialNo: varchar({ length: 128 }),
    formData: jsonb(),
    draftRevision: integer().notNull().default(0),
    draftFormRevision: integer(),
    draftIntent: jsonb().$type<{ ccUserIds: number[]; selectedInitiatorApprovers?: Record<string, number[]> }>(),
    status: workflowInstanceStatusEnum().default('draft').notNull(),
    /** 加急/优先级：low/normal/high/urgent（发起人设置，审批列表据此置顶） */
    priority: varchar({ length: 16 }).notNull().default('normal'),
    currentNodeKey: varchar({ length: 64 }),
    initiatorId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    tenantId: tenantIdColumn(),
    /** 子流程：父实例 ID（subProcess 节点触发产生的子实例填此字段） */
    parentInstanceId: integer(),
    /** 子流程：父实例中触发本子流程的 subProcess 任务 ID，子实例完成时用于唤醒父任务 */
    parentTaskId: integer(),
    /** 子流程多实例：父任务下当前循环项的幂等 key */
    parentTaskItemKey: varchar({ length: 128 }),
    /** 子流程多实例：父任务下当前循环项的序号（0-based） */
    parentTaskItemIndex: integer(),
    /** 业务实体接入：业务类型（如 biz_leave），普通流程为空 */
    bizType: varchar({ length: 64 }),
    /** 业务实体接入：业务记录主键（字符串，兼容各类业务 PK），与 bizType 组成 businessKey */
    bizId: varchar({ length: 64 }),
    /** 挂起时间（status=suspended 时有值，恢复后清空） */
    suspendedAt: timestamptz(),
    submittedAt: timestamptz(),
    completedAt: timestamptz(),
    outcomeReason: varchar({ length: 64 }),
    cycle: integer().notNull().default(0),
    /** 挂起原因（管理员填写） */
    suspendReason: varchar({ length: 500 }),
    // ─── 审批单归档件：终态时按流程设置自动生成的 PDF（不可变存证），文件删除时解绑 ───
    archiveFileId: pgUuid().references(() => managedFiles.id, { onDelete: 'set null' }),
    /** 归档件 SHA-256（hex），验真页与下载校验比对 */
    archiveSha256: varchar({ length: 64 }),
    /** 归档时使用的打印模板；null = 按表单快照自动版式 */
    archiveTemplateId: integer(),
    archivedAt: timestamptz(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_instances_definition_idx').on(t.definitionId),
    uniqueIndex('workflow_instances_tenant_definition_serial_no_unique').on(
      sql`coalesce(${t.tenantId}, 0)`,
      t.definitionId,
      t.serialNo,
    ),
    // 业务键租户内唯一（仅活跃实例）：终态（approved/rejected/withdrawn/cancelled）实例不占用业务键，
    // 允许业务记录被驳回/撤回后重新发起；returned（退回待修改重提）仍占用业务键——重提是同一行
    // 的 UPDATE（returned→running），不会与自身冲突。状态列表与 shared WORKFLOW_ACTIVE_INSTANCE_STATUSES 保持一致。
    // tenant_id 可空（平台级/单租户数据），用 coalesce 归一为 0 保证空租户下依旧防重
    uniqueIndex('workflow_instances_biz_key_uniq')
      .on(sql`coalesce(${t.tenantId}, 0)`, t.bizType, t.bizId)
      .where(sql`${t.status} in ('draft', 'running', 'suspended', 'returned')`),
    uniqueIndex('workflow_instances_parent_task_item_key_idx').on(t.parentTaskId, t.parentTaskItemKey),
    index('workflow_instances_parent_instance_id_idx')
      .on(t.parentInstanceId, t.id)
      .where(sql`${t.parentInstanceId} is not null`),
    // 全局监控 / 租户视角列表的高频组合条件
    index('workflow_instances_tenant_status_idx').on(t.tenantId, t.status),
    // 我的申请 / 交接扫描按发起人过滤的高频组合条件
    index('workflow_instances_initiator_status_idx').on(t.initiatorId, t.status),
  ],
);

export type WorkflowInstanceRow = typeof workflowInstances.$inferSelect;

export type NewWorkflowInstance = typeof workflowInstances.$inferInsert;

/** The request identity survives instance deletion, so a late retry cannot recreate a deleted application. */
export const workflowLaunchReceipts = pgTable(
  'workflow_launch_receipts',
  {
    key: varchar({ length: 64 }).primaryKey(),
    requestHash: varchar({ length: 64 }).notNull(),
    instanceId: integer().references(() => workflowInstances.id, { onDelete: 'set null' }),
    createdAt: timestamptz().defaultNow().notNull(),
    tenantId: tenantIdColumn(),
  },
  (t) => [index('workflow_launch_receipts_instance_idx').on(t.instanceId)],
);

export const workflowTasks = pgTable(
  'workflow_tasks',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    nodeKey: varchar({ length: 64 }).notNull(),
    nodeName: varchar({ length: 64 }).notNull(),
    nodeType: workflowNodeTypeEnum(),
    assigneeId: integer().references(() => users.id, { onDelete: 'set null' }),
    status: workflowTaskStatusEnum().default('pending').notNull(),
    comment: text(),
    /** 手写签名（data URL / 图片地址，审批通过时若节点要求签名则写入） */
    signature: text(),
    signatureEvidence: jsonb().$type<Omit<SignatureSnapshot, 'dataUrl'>>(),
    /** 审批附件元数据快照；身份与授权来源由 workflowAttachmentLinks 持有。 */
    attachments: jsonb().$type<WorkflowAttachment[]>(),
    actionAt: timestamptz(),
    activatedAt: timestamptz(),
    slaDeadline: timestamptz(),
    slaPausedRemainingMs: bigint({ mode: 'number' }),
    slaVersion: integer().notNull().default(0),
    breachedAt: timestamptz(),
    pausedDurationMs: bigint({ mode: 'number' }).notNull().default(0),
    /** 当次处理事实：退回目标和动作不可由节点当前配置或意见文本推断。 */
    decision: jsonb().$type<WorkflowTaskDecision>(),
    slotId: integer().references((): AnyPgColumn => workflowApprovalSlots.id, { onDelete: 'cascade' }),
    taskKind: workflowTaskKindEnum().notNull(),
    waitReason: workflowTaskWaitReasonEnum(),
    /** 外部审批：回调 ID（task.status='waiting' 期间有效；派发/恢复由 workflow_jobs 接管） */
    externalCallbackId: varchar({ length: 64 }).unique('workflow_tasks_external_callback_id_unique'),
    /** 子流程（multi 多实例）：期望子实例总数（仅 subProcess 多实例 waiting 任务有值；单实例/非子流程为 null） */
    subTotal: integer(),
    /** 子流程（multi 多实例）：已结束的子实例数（用于汇聚 join 判定） */
    subDone: integer().default(0).notNull(),
    /** 任务最初的处理人（创建时快照，转办/委派不会修改） */
    originalAssigneeId: integer().references(() => users.id, { onDelete: 'set null' }),
    /** 委派来源（仅委派时设置，原 assignee 接手时清空） */
    delegatedFromId: integer().references(() => users.id, { onDelete: 'set null' }),
    /** 委派模式快照（分派时固化）：full=代理人直接代批；suggest=建议制回执；非委派任务为 null */
    delegationMode: varchar({ length: 16 }).$type<'full' | 'suggest'>(),
    /** 退回模式 backToOrigin：被退回任务记录发起退回的来源节点 key，通过后直接跳回该节点 */
    returnOriginNodeKey: varchar({ length: 64 }),
    /** 节点激活轮次 ID（同一次进入节点创建的一批任务共享；重入节点生成新值，完成判定只统计当前轮） */
    activationId: varchar({ length: 36 }).references((): AnyPgColumn => workflowNodeActivations.id, {
      onDelete: 'cascade',
    }),
    /** 抄送已读时间（仅 ccNode 任务有意义；null 表示未读） */
    ccReadAt: timestamptz(),
    createdAt: timestamptz().defaultNow().notNull(),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    unique('workflow_tasks_id_instance_unique').on(t.id, t.instanceId),
    check(
      'workflow_tasks_formal_slot_check',
      sql`${t.taskKind} not in ('approval', 'suggestion') or (${t.slotId} is not null and ${t.activationId} is not null)`,
    ),
    foreignKey({
      name: 'workflow_tasks_slot_activation_fk',
      columns: [t.slotId, t.activationId],
      foreignColumns: [workflowApprovalSlots.id, workflowApprovalSlots.activationId],
    }),
    // 会签完成检查 / 详情任务加载 / 待办扫描的高频组合条件
    index('workflow_tasks_instance_status_idx').on(t.instanceId, t.status),
    // 待我审批 / 我已办按处理人过滤的高频组合条件
    index('workflow_tasks_assignee_status_idx').on(t.assigneeId, t.status),
    // 运行时不变量：同一激活轮内同一节点、同一处理人至多一个活动任务。
    // 物理杜绝「驳回重提 / 转办 / 加签 / 委派回执」等路径残留或重复创建活动任务
    // （抄送等无阻塞语义任务为 skipped，外部审批 / 延时等无处理人任务 assignee 为空，均不在谓词内）
    uniqueIndex('wf_tasks_active_uniq')
      .on(t.instanceId, t.nodeKey, t.activationId, t.assigneeId)
      .where(sql`${t.status} in ('pending', 'waiting') and ${t.assigneeId} is not null`),
  ],
);

export type WorkflowTaskRow = typeof workflowTasks.$inferSelect;

export type NewWorkflowTask = typeof workflowTasks.$inferInsert;

/** 转办动作类型：转办 / 委派 / 管理员改派 / 离职交接 / 超时升级转交 */
export const workflowTaskTransferActionEnum = pgEnum('workflow_task_transfer_action', [
  'transfer',
  'delegate',
  'reassign',
  'handover',
  'timeout',
]);

// 任务转办明细：完整回答"谁在何时因何把任务交给了谁"
export const workflowTaskTransfers = pgTable(
  'workflow_task_transfers',
  {
    id: idColumn(),
    taskId: integer()
      .notNull()
      .references(() => workflowTasks.id, { onDelete: 'cascade' }),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    /** 移出方（系统超时转交等场景可能无原处理人） */
    fromUserId: integer().references(() => users.id, { onDelete: 'set null' }),
    toUserId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    action: workflowTaskTransferActionEnum().notNull(),
    reason: varchar({ length: 500 }),
    /** 操作人（本人转办=fromUserId；管理员改派/交接=管理员；系统超时=null） */
    operatorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('workflow_task_transfers_operator_idx').on(t.operatorId),
    index('workflow_task_transfers_tenant_idx').on(t.tenantId),
    index('wf_task_transfers_task_idx').on(t.taskId),
    index('wf_task_transfers_instance_idx').on(t.instanceId),
  ],
);

export type WorkflowTaskTransferRow = typeof workflowTaskTransfers.$inferSelect;

// ─── 显式执行 Token（活动路径 / 网关汇聚的权威来源）──────────────────────────
// 每条活动执行路径对应一行 token：
// fork 沿 branchPath 压入一帧分支栈、产生多条兄弟 token；join 在同组分支全部 parked
// 后消费它们并产出 1 条续接 token（弹出栈顶帧），构成可观测、可重放的执行树。
export const workflowTokens = pgTable(
  'workflow_tokens',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    /** token 当前停留的节点 key（frontier 人工/等待节点，或 parked 的网关 join 节点） */
    nodeKey: varchar({ length: 64 }).notNull(),
    status: workflowTokenStatusEnum().notNull().default('active'),
    /**
     * 分支栈：每帧 { id: fork 分支组 id, index: 组内序号, total: 组内分支数 }。
     * 空数组 = 主路径；fork 压栈、join 弹栈。join 汇聚判定 = 同 (父栈 + 帧 id) 下
     * total 个 index 全部 parked。自包含，无需回溯父 token。
     */
    branchPath: jsonb().$type<Array<{ id: string; index: number; total: number }>>().notNull().default([]),
    /** fork 处被消费的前驱 token（血缘/可观测，best-effort，可空） */
    parentTokenId: integer(),
    /** 子流程/多实例项作用域（预留） */
    scopeKey: varchar({ length: 128 }),
    tenantId: tenantIdColumn(),
    ...timestampColumns(),
    consumedAt: timestamptz(),
  },
  (t) => [
    index('workflow_tokens_tenant_idx').on(t.tenantId),
    index('workflow_tokens_instance_status_idx').on(t.instanceId, t.status),
    index('workflow_tokens_parent_idx').on(t.parentTokenId),
    // 运行时不变量：同一实例、同一节点、同一分支路径至多一个活动 token，
    // 物理杜绝重复物化 / 清场遗漏导致的重复执行路径
    uniqueIndex('wf_tokens_active_uniq')
      .on(t.instanceId, t.nodeKey, t.branchPath)
      .where(sql`${t.status} = 'active'`),
  ],
);

/** 显式节点进入身份；token 关联和基础票阈值在物化时冻结。 */
export const workflowNodeActivations = pgTable(
  'workflow_node_activations',
  {
    id: varchar({ length: 36 }).primaryKey(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    tokenId: integer()
      .references(() => workflowTokens.id, { onDelete: 'cascade' })
      .unique('workflow_node_activations_token_id_unique'),
    nodeKey: varchar({ length: 64 }).notNull(),
    nodeName: varchar({ length: 64 }).notNull(),
    kind: workflowActivationKindEnum().notNull().default('system'),
    settlementReason: text(),
    status: workflowApprovalActivationStatusEnum().notNull().default('active'),
    approveMethod: workflowApproveMethodEnum(),
    approveRatio: integer(),
    baseTotal: integer().notNull(),
    baseRequired: integer().notNull(),
    /** 是否计入审批效率统计（激活时冻结；不影响任务数 / 审计 / 工作量） */
    includeInEfficiencyStats: boolean().notNull().default(true),
    settledAt: timestamptz(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_node_activations_instance_node_idx').on(t.instanceId, t.nodeKey),
    check(
      'workflow_node_activations_base_votes_check',
      sql`${t.baseRequired} >= 0 and ${t.baseRequired} <= ${t.baseTotal}`,
    ),
  ],
);

/** 路由网关决策执行快照：到达网关时同步写入，作为实例分支与审计的唯一来源。 */
export const workflowDecisionExecutions = pgTable(
  'workflow_decision_executions',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    /** 由 instanceId + nodeKey + branchPath + parentTokenId 派生的幂等键 */
    decisionId: varchar({ length: 64 }).notNull().unique('workflow_decision_executions_decision_id_unique'),
    nodeKey: varchar({ length: 64 }).notNull(),
    branchPath: jsonb()
      .$type<unknown[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    parentTokenId: integer(),
    refKind: varchar({ length: 16 }).notNull(),
    ruleKey: varchar({ length: 64 }).notNull(),
    ruleVersion: integer(),
    matched: boolean().notNull().default(false),
    reason: varchar({ length: 64 }),
    usedFallback: boolean(),
    inputs: jsonb()
      .notNull()
      .default(sql`'{}'::jsonb`),
    outputs: jsonb()
      .notNull()
      .default(sql`'{}'::jsonb`),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('workflow_decision_executions_instance_node_idx').on(t.instanceId, t.nodeKey)],
);

export type WorkflowDecisionExecutionRow = typeof workflowDecisionExecutions.$inferSelect;
export type NewWorkflowDecisionExecution = typeof workflowDecisionExecutions.$inferInsert;

/** 一份正式意见的稳定席位。建议委派和回执属于同一席位。 */
export const workflowApprovalSlots = pgTable(
  'workflow_approval_slots',
  {
    id: idColumn(),
    activationId: varchar({ length: 36 })
      .notNull()
      .references(() => workflowNodeActivations.id, { onDelete: 'cascade' }),
    origin: workflowApprovalSlotOriginEnum().notNull(),
    groupId: integer().references((): AnyPgColumn => workflowSignGroups.id, { onDelete: 'cascade' }),
    originalAssigneeId: integer().references(() => users.id, { onDelete: 'set null' }),
    currentAssigneeId: integer().references(() => users.id, { onDelete: 'set null' }),
    status: workflowApprovalSlotStatusEnum().notNull().default('pending'),
    order: integer(),
    mandatory: boolean().notNull().default(false),
    currentTaskId: integer().references((): AnyPgColumn => workflowTasks.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    unique('workflow_approval_slots_id_activation_unique').on(t.id, t.activationId),
    index('workflow_approval_slots_activation_idx').on(t.activationId),
    index('workflow_approval_slots_group_idx').on(t.groupId),
    check(
      'workflow_approval_slots_origin_group_check',
      sql`(${t.origin} = 'base' and ${t.groupId} is null) or (${t.origin} = 'addSign' and ${t.groupId} is not null)`,
    ),
  ],
);

/** 仅汇总新增席位，所有未取消组都是节点必办关卡。 */
export const workflowSignGroups = pgTable(
  'workflow_sign_groups',
  {
    id: idColumn(),
    activationId: varchar({ length: 36 })
      .notNull()
      .references(() => workflowNodeActivations.id, { onDelete: 'cascade' }),
    anchorSlotId: integer()
      .notNull()
      .references(() => workflowApprovalSlots.id, { onDelete: 'cascade' }),
    position: workflowSignPositionEnum().notNull(),
    signMode: workflowSignModeEnum().notNull(),
    status: workflowSignGroupStatusEnum().notNull(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_sign_groups_activation_idx').on(t.activationId),
    index('workflow_sign_groups_anchor_idx').on(t.anchorSlotId),
  ],
);

export type WorkflowTokenRow = typeof workflowTokens.$inferSelect;

export type NewWorkflowToken = typeof workflowTokens.$inferInsert;

// 任务催办记录：发起人或管理员对 pending 任务的催办流水
export const workflowTaskUrges = pgTable(
  'workflow_task_urges',
  {
    id: idColumn(),
    taskId: integer()
      .notNull()
      .references(() => workflowTasks.id, { onDelete: 'cascade' }),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    urgerId: integer().references(() => users.id, { onDelete: 'set null' }),
    urgerName: varchar({ length: 64 }),
    /** 被催办人快照：转办 / 改派后仍保留当时实际通知对象 */
    assigneeId: integer().references(() => users.id, { onDelete: 'set null' }),
    assigneeName: varchar({ length: 64 }),
    nodeKey: varchar({ length: 64 }),
    nodeName: varchar({ length: 64 }),
    message: varchar({ length: 256 }),
    createdAt: timestamptz().defaultNow().notNull(),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    index('workflow_task_urges_task_idx').on(t.taskId),
    index('workflow_task_urges_instance_idx').on(t.instanceId),
  ],
);

export type WorkflowTaskUrgeRow = typeof workflowTaskUrges.$inferSelect;

export type NewWorkflowTaskUrge = typeof workflowTaskUrges.$inferInsert;

// ─── 工作流事件订阅 / 投递 / 触发器执行 ─────────────────────────────────────
export const workflowEventSubscriptions = pgTable(
  'workflow_event_subscriptions',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    description: varchar({ length: 256 }),
    /** 为 null 表示订阅全部流程；否则仅订阅指定流程 */
    definitionId: integer().references(() => workflowDefinitions.id, { onDelete: 'cascade' }),
    events: jsonb()
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    url: varchar({ length: 512 }).notNull(),
    /** HMAC 密钥（AES-256-GCM 加密存储，经 lib/secret-crypto） */
    secretEncrypted: text(),
    signMode: workflowEventSignModeEnum().default('hmacSha256').notNull(),
    /** 自定义请求头，JSON 字符串 */
    headers: text(),
    /** 经连接器投递：引用 http 连接器 id（设置后由连接器提供基础地址/鉴权/超时/重试/熔断，url 退化为相对路径） */
    connectorId: integer().references(() => workflowConnectors.id, { onDelete: 'set null' }),
    enabled: boolean().default(true).notNull(),
    tenantId: tenantIdColumn(),
    createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
    updatedBy: integer().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamptz().defaultNow().notNull(),
    updatedAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('workflow_event_subscriptions_definition_idx').on(t.definitionId),
    index('workflow_event_subscriptions_tenant_idx').on(t.tenantId),
  ],
);

export type WorkflowEventSubscriptionRow = typeof workflowEventSubscriptions.$inferSelect;

export type NewWorkflowEventSubscription = typeof workflowEventSubscriptions.$inferInsert;

// ─── 工作流统一作业账本 ────────────────────────────────────────────────────────
// 所有"系统级异步动作"（delay 唤醒 / 审批超时 / 触发器派发 / 外部审批派发 /
// 子流程发起·汇聚 / 事件派发 / Webhook 投递与补偿动作）统一落到本表，由统一 Worker 消费；
// workflow_tasks 上的 trigger*/external*/wakeAt/timeout* 调度列与此表配套。
export const workflowJobs = pgTable(
  'workflow_jobs',
  {
    id: idColumn(),
    /** 作业类型，决定派发到哪个 handler */
    jobType: workflowJobTypeEnum().notNull(),
    status: workflowJobStatusEnum().notNull().default('pending'),
    /** 关联运行态（纯事件派发可空） */
    instanceId: integer().references(() => workflowInstances.id, { onDelete: 'cascade' }),
    taskId: integer().references(() => workflowTasks.id, { onDelete: 'cascade' }),
    nodeKey: varchar({ length: 64 }),
    /** 幂等键（如 delay:{taskId} / trigger:{taskId}:{attempt} / event:{eventId}），唯一去重 */
    idempotencyKey: varchar({ length: 160 }).unique('workflow_jobs_idempotency_key_unique'),
    /** 贯穿一次推进的所有异步动作，串起任务/事件/触发器/Webhook/子流程 */
    correlationId: varchar({ length: 64 }),
    /** 因果父引用（`kind:refId` 或 `request`），链路时间线树形展示的触发源 */
    parentRef: varchar({ length: 32 }),
    /** W3C remote parent captured when the workflow job was enqueued. */
    traceParent: varchar({ length: 128 }),
    traceState: varchar({ length: 1024 }),
    /** 执行所需的上下文（事件 payload / 触发器配置 / 子流程参数等） */
    payload: jsonb()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** 优先级（复用实例 priority：low/normal/high/urgent，数值越小越先） */
    priority: integer().notNull().default(100),
    attempts: integer().notNull().default(0),
    /** 最大尝试次数（超过进死信） */
    maxAttempts: integer().notNull().default(1),
    generation: integer().notNull().default(0),
    operationKey: varchar({ length: 64 })
      .notNull()
      .default(sql`gen_random_uuid()::text`),
    executionTimeoutMs: integer().notNull().default(600_000),
    /** 何时应执行（delay=wakeAt、timeout=timeoutAt、retry=退避时间） */
    runAt: timestamptz().notNull().defaultNow(),
    /** 领取锁定时间（FOR UPDATE SKIP LOCKED 领取后写入，用于识别卡死 running） */
    lockedAt: timestamptz(),
    /** 领取者标识（worker/进程） */
    lockedBy: varchar({ length: 64 }),
    leaseToken: varchar({ length: 64 }),
    leaseUntil: timestamptz(),
    executionDeadline: timestamptz(),
    pausedRemainingMs: bigint({ mode: 'number' }),
    effectStatus: workflowExternalEffectStatusEnum().notNull().default('not_started'),
    effectEvidence: text(),
    lastError: text(),
    /** 执行结果（成功时写入，供审计/串联） */
    result: jsonb(),
    tenantId: tenantIdColumn('set null'),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_jobs_task_idx').on(t.taskId),
    index('workflow_jobs_tenant_idx').on(t.tenantId),
    index('workflow_jobs_due_idx').on(t.status, t.runAt),
    index('workflow_jobs_claim_idx')
      .on(t.priority, t.runAt, t.id)
      .where(sql`${t.status} = 'pending'`),
    index('workflow_jobs_delay_due_idx')
      .on(t.runAt, t.priority, t.id)
      .where(sql`${t.status} = 'pending' and ${t.jobType} = 'delay_wake'`),
    index('workflow_jobs_lease_idx').on(t.status, t.leaseUntil),
    index('workflow_jobs_deadline_idx').on(t.status, t.executionDeadline),
    index('workflow_jobs_type_status_idx').on(t.jobType, t.status),
    index('workflow_jobs_correlation_idx').on(t.correlationId),
    index('workflow_jobs_instance_idx').on(t.instanceId),
  ],
);

export type WorkflowJobRow = typeof workflowJobs.$inferSelect;

export type NewWorkflowJob = typeof workflowJobs.$inferInsert;

// 作业每一次执行尝试的审计日志（泛化到所有 jobType）
export const workflowJobExecutions = pgTable(
  'workflow_job_executions',
  {
    id: idColumn(),
    jobId: integer()
      .notNull()
      .references(() => workflowJobs.id, { onDelete: 'cascade' }),
    jobType: workflowJobTypeEnum().notNull(),
    attempt: integer().notNull().default(0),
    generation: integer().notNull().default(0),
    leaseToken: varchar({ length: 64 })
      .notNull()
      .default(sql`gen_random_uuid()::text`),
    status: workflowJobExecutionStatusEnum().notNull().default('running'),
    /** HTTP 类作业（trigger/external/webhook）的请求/响应明细 */
    effectStatus: workflowExternalEffectStatusEnum().notNull().default('not_started'),
    requestUrl: varchar({ length: 512 }),
    requestMethod: varchar({ length: 16 }),
    requestBody: text(),
    responseStatus: integer(),
    responseBody: text(),
    errorMessage: text(),
    durationMs: integer(),
    /** This attempt's due time, retained independently of retries for queue latency. */
    scheduledAt: timestamptz().notNull().defaultNow(),
    startedAt: timestamptz(),
    finishedAt: timestamptz(),
    tenantId: tenantIdColumn('set null'),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('workflow_job_executions_tenant_idx').on(t.tenantId),
    index('workflow_job_executions_job_idx').on(t.jobId, t.attempt),
    uniqueIndex('workflow_job_executions_lease_token_unique').on(t.leaseToken),
    index('workflow_job_executions_type_idx').on(t.jobType, t.status),
    index('workflow_job_executions_started_idx').on(t.startedAt),
    index('workflow_job_executions_status_finished_idx').on(t.status, t.finishedAt),
  ],
);

export type WorkflowJobExecutionRow = typeof workflowJobExecutions.$inferSelect;

export type NewWorkflowJobExecution = typeof workflowJobExecutions.$inferInsert;

/** Durable lifecycle facts retained independently of the event outbox. */
export const workflowInstanceCycles = pgTable(
  'workflow_instance_cycles',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    cycle: integer().notNull(),
    submittedAt: timestamptz().notNull(),
    completedAt: timestamptz(),
    outcome: varchar({ length: 32 }),
    outcomeReason: varchar({ length: 64 }),
    tenantId: tenantIdColumn(),
  },
  (t) => [
    unique('workflow_instance_cycles_unique').on(t.instanceId, t.cycle),
    index('workflow_instance_cycles_submitted_idx').on(t.submittedAt),
  ],
);

export const workflowInstanceTransitions = pgTable(
  'workflow_instance_transitions',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    cycle: integer().notNull(),
    fromStatus: workflowInstanceStatusEnum(),
    toStatus: workflowInstanceStatusEnum().notNull(),
    occurredAt: timestamptz().notNull().defaultNow(),
    actorId: integer().references(() => users.id, { onDelete: 'set null' }),
    tenantId: tenantIdColumn(),
  },
  (t) => [index('workflow_instance_transitions_time_idx').on(t.instanceId, t.occurredAt)],
);

// ─── 流程评论 / 沟通时间线 ────────────────────────────────────────────────────
// 审批人 / 抄送人 / 发起人均可在实例下自由留言（不影响审批流转），支持 @ 提及
export const workflowComments = pgTable(
  'workflow_comments',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    /** 关联的任务（在某审批任务上下文中评论时填写，可为空） */
    taskId: integer().references(() => workflowTasks.id, { onDelete: 'set null' }),
    /** 回复引用的父评论（楼中楼一层引用，父删除后置空保留本条） */
    parentId: integer().references((): AnyPgColumn => workflowComments.id, { onDelete: 'set null' }),
    userId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: text().notNull(),
    /** @ 提及的用户 ID 列表 */
    mentions: jsonb().$type<number[]>().default([]).notNull(),
    /** 附件元数据快照；输入只接收 fileId。 */
    attachments: jsonb().$type<WorkflowAttachment[]>().default([]).notNull(),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    unique('workflow_comments_id_instance_unique').on(t.id, t.instanceId),
    index('workflow_comments_task_idx').on(t.taskId),
    index('workflow_comments_parent_idx').on(t.parentId),
    index('workflow_comments_instance_idx').on(t.instanceId),
    index('workflow_comments_user_idx').on(t.userId),
    index('workflow_comments_tenant_idx').on(t.tenantId),
  ],
);

export type WorkflowCommentRow = typeof workflowComments.$inferSelect;

export type NewWorkflowComment = typeof workflowComments.$inferInsert;

// ─── 审批意见常用语 ───────────────────────────────────────────────────────────
// userId 为 null 表示系统预置（所有人可见）；否则为个人常用语
export const workflowQuickPhrases = pgTable(
  'workflow_quick_phrases',
  {
    id: idColumn(),
    userId: integer().references(() => users.id, { onDelete: 'cascade' }),
    content: varchar({ length: 255 }).notNull(),
    sort: sortColumn(),
    tenantId: tenantIdColumn(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_quick_phrases_user_idx').on(t.userId),
    index('workflow_quick_phrases_tenant_idx').on(t.tenantId),
  ],
);

export type WorkflowQuickPhraseRow = typeof workflowQuickPhrases.$inferSelect;

export type NewWorkflowQuickPhrase = typeof workflowQuickPhrases.$inferInsert;

// ─── 审批代理 / 离岗委托 ──────────────────────────────────────────────────────
// principal 在 [startAt, endAt] 区间内（或永久）将其待审批任务自动转交给 delegate
export const workflowDelegations = pgTable(
  'workflow_delegations',
  {
    id: idColumn(),
    /** 委托人（被代理人）：其待办将被转交 */
    principalId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 代理人（受托人）：接收待办 */
    delegateId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 限定的流程定义（为 null 表示对全部流程生效） */
    definitionId: integer().references(() => workflowDefinitions.id, { onDelete: 'cascade' }),
    /** 代理模式：full=代理人直接代批（默认）；suggest=建议制，代理人意见回执给委托人确认 */
    mode: varchar({ length: 16 }).$type<'full' | 'suggest'>().notNull().default('full'),
    reason: varchar({ length: 255 }),
    /** 生效开始时间（为 null 表示立即生效） */
    startAt: timestamptz(),
    /** 生效结束时间（为 null 表示长期有效） */
    endAt: timestamptz(),
    enabled: boolean().default(true).notNull(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [
    index('workflow_delegations_definition_idx').on(t.definitionId),
    index('workflow_delegations_tenant_idx').on(t.tenantId),
  ],
);

export type WorkflowDelegationRow = typeof workflowDelegations.$inferSelect;

export type NewWorkflowDelegation = typeof workflowDelegations.$inferInsert;

// ─── 流程模板库 ───────────────────────────────────────────────────────────────
export const workflowTemplates = pgTable(
  'workflow_templates',
  {
    id: idColumn(),
    name: varchar({ length: 64 }).notNull(),
    code: varchar({ length: 64 }),
    description: text(),
    categoryName: varchar({ length: 64 }),
    icon: varchar({ length: 64 }),
    color: varchar({ length: 16 }),
    /** 流程图数据（React Flow / process JSON），克隆时写入新流程定义的 flowData */
    flowData: jsonb(),
    /** 表单结构（{ fields, settings }），克隆时创建对应表单 */
    formSchema: jsonb(),
    sort: sortColumn(),
    /** 系统内置模板（不可删除） */
    builtin: boolean().default(false).notNull(),
    tenantId: tenantIdColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [index('workflow_templates_tenant_idx').on(t.tenantId), unique('workflow_templates_code_uniq').on(t.code)],
);

export type WorkflowTemplateRow = typeof workflowTemplates.$inferSelect;

export type NewWorkflowTemplate = typeof workflowTemplates.$inferInsert;

// ─── 审批协办 / 邀请处理意见 ──────────────────────────────────────────────────
export const workflowTaskConsultStatusEnum = pgEnum('workflow_task_consult_status', ['pending', 'replied', 'revoked']);

export const workflowTaskConsults = pgTable(
  'workflow_task_consults',
  {
    id: idColumn(),
    taskId: integer()
      .notNull()
      .references(() => workflowTasks.id, { onDelete: 'cascade' }),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    inviterId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    consulteeId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    question: varchar({ length: 500 }),
    opinion: text(),
    status: workflowTaskConsultStatusEnum().default('pending').notNull(),
    repliedAt: timestamptz(),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('workflow_task_consults_task_idx').on(t.taskId),
    index('workflow_task_consults_instance_idx').on(t.instanceId),
    index('workflow_task_consults_tenant_idx').on(t.tenantId),
  ],
);
export type WorkflowTaskConsultRow = typeof workflowTaskConsults.$inferSelect;
export type NewWorkflowTaskConsult = typeof workflowTaskConsults.$inferInsert;
/** Upload provenance: restricted objects created only by the workflow upload boundary. */
export const workflowAttachmentUploads = pgTable(
  'workflow_attachment_uploads',
  {
    fileId: pgUuid()
      .primaryKey()
      .references(() => managedFiles.id, { onDelete: 'cascade' }),
    userId: integer()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [index('workflow_attachment_uploads_tenant_idx').on(t.tenantId)],
);
/** Files are retained once per concrete source; the source is never inferred from a URL. */
export const workflowAttachmentLinks = pgTable(
  'workflow_attachment_links',
  {
    id: idColumn(),
    instanceId: integer()
      .notNull()
      .references(() => workflowInstances.id, { onDelete: 'cascade' }),
    taskId: integer(),
    commentId: integer(),
    fileId: pgUuid()
      .notNull()
      .references(() => managedFiles.id, { onDelete: 'restrict' }),
    source: varchar({ length: 16 }).$type<'form' | 'task' | 'comment' | 'compensation'>().notNull(),
    sourceKey: varchar({ length: 512 }).notNull(),
    fieldKeys: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    tenantId: tenantIdColumn(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    foreignKey({
      name: 'workflow_attachment_links_task_instance_fk',
      columns: [t.taskId, t.instanceId],
      foreignColumns: [workflowTasks.id, workflowTasks.instanceId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'workflow_attachment_links_comment_instance_fk',
      columns: [t.commentId, t.instanceId],
      foreignColumns: [workflowComments.id, workflowComments.instanceId],
    }).onDelete('restrict'),
    unique('workflow_attachment_links_source_file_unique').on(t.instanceId, t.source, t.sourceKey, t.fileId),
    index('workflow_attachment_links_instance_id_idx').on(t.instanceId, t.id),
    index('workflow_attachment_links_task_id_idx').on(t.taskId, t.id),
    index('workflow_attachment_links_file_id_idx').on(t.fileId),
    index('workflow_attachment_links_tenant_idx').on(t.tenantId),
    check(
      'workflow_attachment_links_source_check',
      sql`(${t.source} = 'form' and ${t.taskId} is null and ${t.commentId} is null and cardinality(${t.fieldKeys}) > 0) or (${t.source} = 'task' and ${t.taskId} is not null and ${t.commentId} is null and ${t.sourceKey} = ${t.taskId}::text and cardinality(${t.fieldKeys}) = 0) or (${t.source} = 'comment' and ${t.commentId} is not null and ${t.taskId} is null and ${t.sourceKey} = ${t.commentId}::text and cardinality(${t.fieldKeys}) = 0) or (${t.source} = 'compensation' and ${t.taskId} is null and ${t.commentId} is null and cardinality(${t.fieldKeys}) = 0)`,
    ),
  ],
);
