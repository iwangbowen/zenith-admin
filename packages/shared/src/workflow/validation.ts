import { signatureInputSchema, signaturePolicySchema } from '../core/signatures';
import * as z from 'zod';
import { dateRangeBound, entityStatusSchema } from '../core/api-schemas';
import { httpUrl, lazyRecursive, linkUrl, partialForUpdate } from '../core/validation';
import {
  WORKFLOW_EVENT_SIGN_MODES,
  WORKFLOW_EVENT_TYPES,
  WORKFLOW_JOB_TYPES,
  WORKFLOW_CONNECTOR_RUNTIME_TYPES,
  WORKFLOW_CONNECTOR_HTTP_METHODS,
  WORKFLOW_CONNECTOR_AUTH_TYPES,
  WORKFLOW_CONNECTOR_CONTENT_TYPES,
} from './constants';
import { isWorkflowSubscriptionRelativePath, isWorkflowSubscriptionUrl } from './subscription-url';
import type { WorkflowFieldVisibilityRuleGroup, WorkflowFormCascaderNode, WorkflowFormField } from './types';

export * from './graph-schema';
import { workflowFlowDataSchema } from './graph-schema';

export const workflowFieldVisibilityConditionSchema = z.object({
  field: z.string().min(1),
  operator: z.enum(['eq', 'neq', 'in', 'contains', 'gt', 'lt', 'gte', 'lte', 'isEmpty', 'notEmpty']),
  value: z.unknown(),
});

/** 规则组（支持嵌套子组）：rules 项为「单条条件」或「子组」 */
export const workflowFieldVisibilityRuleGroupSchema: z.ZodType<WorkflowFieldVisibilityRuleGroup> = lazyRecursive(() =>
  z.object({
    logic: z.enum(['and', 'or']),
    rules: z.array(z.union([workflowFieldVisibilityRuleGroupSchema, workflowFieldVisibilityConditionSchema])),
  }),
).meta({ id: 'WorkflowFieldVisibilityRuleGroup' });

export const workflowFormCascaderNodeSchema: z.ZodType<WorkflowFormCascaderNode> = lazyRecursive(() =>
  z.object({
    value: z.string().min(1),
    label: z.string().optional(),
    children: z.array(workflowFormCascaderNodeSchema).optional(),
  }),
).meta({ id: 'WorkflowFormCascaderNode' });

export const workflowFormFieldSchema: z.ZodType<WorkflowFormField> = lazyRecursive(() =>
  z.object({
    key: z.string().min(1, '字段 key 不能为空'),
    label: z.string().min(1, '字段标签不能为空'),
    type: z.enum([
      'text',
      'textarea',
      'number',
      'date',
      'dateRange',
      'time',
      'select',
      'multiSelect',
      'autoComplete',
      'radio',
      'checkbox',
      'switch',
      'slider',
      'tags',
      'colorPicker',
      'amount',
      'phone',
      'email',
      'idCard',
      'url',
      'password',
      'pinCode',
      'rate',
      'formula',
      'attachment',
      'image',
      'region',
      'signature',
      'richtext',
      'userSelect',
      'deptSelect',
      'dictSelect',
      'relation',
      'cascader',
      'nps',
      'matrix',
      'location',
      'detail',
      'description',
      'serialNumber',
      'row',
      'divider',
      'group',
      'tabs',
      'steps',
    ]),
    required: z.boolean().optional(),
    signaturePolicy: signaturePolicySchema.optional(),
    placeholder: z.string().optional(),
    helpText: z.string().optional(),
    options: z.array(z.string()).optional(),
    optionItems: z
      .array(
        z.object({
          value: z.string(),
          label: z.string().optional(),
          color: z.string().optional(),
          disabled: z.boolean().optional(),
          imageUrl: z.string().optional(),
        }),
      )
      .optional(),
    allowOther: z.boolean().optional(),
    defaultValue: z.unknown().optional(),
    visibilityCondition: workflowFieldVisibilityConditionSchema.optional(),
    visibilityRules: workflowFieldVisibilityRuleGroupSchema.optional(),
    requiredRules: workflowFieldVisibilityRuleGroupSchema.optional(),
    readOnlyRules: workflowFieldVisibilityRuleGroupSchema.optional(),
    children: z.array(workflowFormFieldSchema).optional(),
    precision: z.number().int().min(0).max(6).optional(),
    step: z.number().optional(),
    unit: z.string().optional(),
    currency: z.string().optional(),
    amountInWords: z.boolean().optional(),
    dateFormat: z.string().optional(),
    timeFormat: z.string().optional(),
    regionLevel: z.enum(['province', 'city', 'district']).optional(),
    dictCode: z.string().optional(),
    multiple: z.boolean().optional(),
    relationDefinitionId: z.number().int().positive().optional(),
    relationDisplayField: z.string().optional(),
    sliderMarks: z.boolean().optional(),
    cascaderOptions: z.array(workflowFormCascaderNodeSchema).optional(),
    cascaderChangeOnSelect: z.boolean().optional(),
    npsMinLabel: z.string().optional(),
    npsMaxLabel: z.string().optional(),
    matrixRows: z.array(z.string()).optional(),
    matrixColumns: z.array(z.string()).optional(),
    alpha: z.boolean().optional(),
    labelPosition: z.enum(['top', 'left', 'inset']).optional(),
    labelAlign: z.enum(['left', 'right']).optional(),
    labelWidth: z.number().int().min(40).max(400).optional(),
    columnSpan: z.number().int().min(1).max(24).optional(),
    readOnly: z.boolean().optional(),
    hidden: z.boolean().optional(),
    maxCount: z.number().int().min(1).optional(),
    description: z.string().optional(),
    rateMax: z.number().int().min(1).max(10).optional(),
    formula: z.string().optional(),
    defaultFormula: z.string().optional(),
    validationFormula: z.string().optional(),
    validationMessage: z.string().optional(),
    detailSummary: z.boolean().optional(),
    detailColumnWidth: z.number().int().min(40).max(800).optional(),
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(1).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    pattern: z.string().optional(),
    patternMessage: z.string().optional(),
    unique: z.boolean().optional(),
    compareRules: z
      .array(
        z.object({
          operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'neq']),
          field: z.string().min(1),
          message: z.string().optional(),
        }),
      )
      .optional(),
    dateLimit: z.enum(['none', 'noPast', 'noFuture', 'custom']).optional(),
    minDate: z.string().optional(),
    maxDate: z.string().optional(),
    accept: z.string().optional(),
    maxSize: z.number().positive().optional(),
    daysFromKey: z.string().optional(),
    optionsFrom: z
      .object({
        sourceKey: z.string().min(1),
        mapping: z.record(z.string(), z.array(z.string())),
      })
      .optional(),
    autoFill: z
      .object({
        targets: z.array(z.string()),
        byOption: z.record(z.string(), z.record(z.string(), z.string())),
        dataSourceFieldMap: z.record(z.string(), z.string()).optional(),
      })
      .optional(),
    dataSourceId: z.number().int().positive().optional(),
    columns: z
      .array(
        z.object({
          span: z.number().min(1).max(24),
          fields: z.array(workflowFormFieldSchema),
        }),
      )
      .optional(),
    panes: z
      .array(
        z.object({
          title: z.string(),
          fields: z.array(workflowFormFieldSchema),
        }),
      )
      .optional(),
    title: z.string().optional(),
    collapsible: z.boolean().optional(),
    defaultCollapsed: z.boolean().optional(),
  }),
).meta({ id: 'WorkflowFormField' });

// ─── 流程分类 ─────────────────────────────────────────────────────────────────
export const createWorkflowCategorySchema = z.object({
  name: z.string().min(1).max(64),
  code: z.string().max(64).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(16).nullable().optional(),
  sort: z.number().int().optional(),
  description: z.string().max(500).nullable().optional(),
});

export const updateWorkflowCategorySchema = partialForUpdate(createWorkflowCategorySchema);

export type CreateWorkflowCategoryInput = z.input<typeof createWorkflowCategorySchema>;

export type UpdateWorkflowCategoryInput = z.input<typeof updateWorkflowCategorySchema>;

// ─── 表单库 ─────────────────────────────────────────────────────────────────

export const workflowFormSettingsSchema = z.object({
  description: z.string().max(500).optional(),
  submitButtonText: z.string().max(32).optional(),
  labelPosition: z.enum(['top', 'left', 'inset']).optional(),
  labelAlign: z.enum(['left', 'right']).optional(),
  labelWidth: z.number().int().min(40).max(400).optional(),
});

export const workflowFormSchemaSchema = z.object({
  fields: z.array(workflowFormFieldSchema).default([]),
  settings: workflowFormSettingsSchema.optional(),
});

export const createWorkflowFormSchema = z.object({
  name: z.string().min(1, '表单名称不能为空').max(64),
  code: z.string().max(64).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
  schema: workflowFormSchemaSchema.nullable().optional(),
  status: entityStatusSchema.default('enabled'),
});

export const updateWorkflowFormSchema = partialForUpdate(createWorkflowFormSchema).extend({
  /** 乐观锁：客户端持有的 revision，与当前不一致时返回 409 */
  expectedRevision: z.number().int().min(1).optional(),
  /** 字段 key 重命名映射（旧 key → 新 key），服务端级联更新引用该表单的流程定义 flowData */
  renamedKeys: z.record(z.string(), z.string()).optional(),
});

export type CreateWorkflowFormInput = z.input<typeof createWorkflowFormSchema>;

export type UpdateWorkflowFormInput = z.input<typeof updateWorkflowFormSchema>;

// ─── 表单远程数据源 ──────────────────────────────────────────────────────────
export const createWorkflowDataSourceSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(64),
  method: z.enum(['GET', 'POST']).default('GET'),
  url: z
    .union([
      httpUrl('URL 需以 http:// 或 https:// 开头'),
      z
        .string()
        .trim()
        .regex(/^mock:\/\/[a-z][a-z0-9/_-]*$/i, 'Mock 地址需为 mock://<场景>'),
    ])
    .pipe(z.string().max(1024)),
  headers: z.record(z.string(), z.string()).optional(),
  itemsPath: z.string().max(128).optional(),
  valueField: z.string().min(1, '取值字段不能为空').max(64),
  labelField: z.string().min(1, '显示字段不能为空').max(64),
  keywordParam: z.string().max(64).optional(),
  status: entityStatusSchema.default('enabled'),
  remark: z.string().max(256).optional(),
});

export const updateWorkflowDataSourceSchema = partialForUpdate(createWorkflowDataSourceSchema);

export type CreateWorkflowDataSourceInput = z.input<typeof createWorkflowDataSourceSchema>;

export type UpdateWorkflowDataSourceInput = z.input<typeof updateWorkflowDataSourceSchema>;

// ── 流程连接器 ──
/** 连接器类型（仅含运行时已实现调用的类型；mq/database 尚无 adapter，暂不开放创建） */
export const workflowConnectorTypeSchema = z.enum(WORKFLOW_CONNECTOR_RUNTIME_TYPES);

export const workflowConnectorHttpConfigSchema = z.object({
  baseUrl: z
    .string()
    .trim()
    .regex(/^https?:\/\//i, '基础地址需以 HTTP/HTTPS 开头')
    .pipe(httpUrl('基础地址需为有效的 HTTP/HTTPS 地址')),
  method: z.enum(WORKFLOW_CONNECTOR_HTTP_METHODS).optional(),
  authType: z.enum(WORKFLOW_CONNECTOR_AUTH_TYPES).optional(),
  apiKeyHeader: z.string().trim().max(128).optional(),
  contentType: z.enum(WORKFLOW_CONNECTOR_CONTENT_TYPES).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  query: z.record(z.string(), z.string()).optional(),
});

export const workflowConnectorMockConfigSchema = z.object({
  scenario: z.string().trim().min(1, 'Mock 场景不能为空').max(128),
});

const splitConnectorRecipients = (value: string) =>
  value
    .split(/[,;；，]/)
    .map((part) => part.trim())
    .filter(Boolean);
export const workflowConnectorEmailConfigSchema = z.object({
  to: z
    .string()
    .trim()
    .min(1, '请填写邮件收件人')
    .refine((value) => {
      const recipients = splitConnectorRecipients(value);
      return recipients.length > 0 && recipients.every((address) => z.email().safeParse(address).success);
    }, '邮件收件人需为有效邮箱，多人用逗号分隔')
    .transform((value) => splitConnectorRecipients(value).join(',')),
  subject: z.string().trim().min(1, '请填写邮件主题').max(256),
});

export const workflowConnectorSmsConfigSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^\+?\d{6,20}$/, '收件手机号格式不正确'),
  templateCode: z.string().trim().min(1, '请选择短信模板').max(100),
});

export function validateWorkflowConnectorConfig(type: string, config: unknown) {
  if (type === 'mock') return workflowConnectorMockConfigSchema.safeParse(config);
  if (type === 'email') return workflowConnectorEmailConfigSchema.safeParse(config);
  if (type === 'sms') return workflowConnectorSmsConfigSchema.safeParse(config);
  return workflowConnectorHttpConfigSchema.safeParse(config);
}

/** 凭据明文（按 authType 解释；落库前整体 AES 加密，绝不回传） */
export const workflowConnectorCredentialsSchema = z.object({
  token: z.string().max(2048).optional(),
  username: z.string().max(256).optional(),
  password: z.string().max(2048).optional(),
  apiKey: z.string().max(2048).optional(),
});

export const createWorkflowConnectorSchema = z
  .object({
    name: z.string().min(1, '名称不能为空').max(64),
    code: z
      .string()
      .min(1, '编码不能为空')
      .max(64)
      .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/, '编码以字母开头，仅含字母/数字/下划线/连字符'),
    description: z.string().max(512).nullable().optional(),
    type: workflowConnectorTypeSchema.default('http'),
    config: z.record(z.string(), z.unknown()).default({}),
    credentials: workflowConnectorCredentialsSchema.optional(),
    timeoutMs: z.number().int().min(100).max(120000).default(10000),
    retryMax: z.number().int().min(0).max(10).default(0),
    circuitBreakerEnabled: z.boolean().default(true),
    failureThreshold: z.number().int().min(1).max(100).default(5),
    cooldownSec: z.number().int().min(1).max(3600).default(60),
    rateLimitEnabled: z.boolean().default(false),
    rateLimitWindowSec: z.number().int().min(1).max(3600).default(1),
    rateLimitMax: z.number().int().min(0).max(100000).default(0),
    status: entityStatusSchema.default('enabled'),
  })
  .superRefine((value, ctx) => {
    const parsed = validateWorkflowConnectorConfig(value.type, value.config);
    if (!parsed.success)
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: 'custom', path: ['config', ...issue.path], message: issue.message });
      }
  });

export const updateWorkflowConnectorSchema = partialForUpdate(createWorkflowConnectorSchema).extend({
  /** true=清空凭据；不传且 credentials 也不传=保留原凭据 */
  clearCredentials: z.boolean().optional(),
});

/** 测试调用：对连接器发一次探测请求（http: 相对 baseUrl 的 path + 方法 + body 覆盖） */
export const testWorkflowConnectorSchema = z.object({
  path: z.string().max(1024).optional(),
  method: z.enum(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']).optional(),
  body: z.unknown().optional(),
});

export type CreateWorkflowConnectorInput = z.input<typeof createWorkflowConnectorSchema>;

export type UpdateWorkflowConnectorInput = z.input<typeof updateWorkflowConnectorSchema>;

export type TestWorkflowConnectorInput = z.infer<typeof testWorkflowConnectorSchema>;

export const workflowFormTypeSchema = z.enum(['designer', 'custom', 'external']);

export const workflowCustomFormVariableSchema = z.object({
  id: z.string().optional(),
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  type: z.enum(['string', 'number', 'boolean', 'date', 'user', 'dept']),
  optionItems: z.array(z.object({ value: z.string(), label: z.string().optional() })).optional(),
});

export const workflowCustomFormConfigSchema = z.object({
  businessType: z.string().min(1).max(128).optional(),
  // 允许草稿期为空（便于先存草稿再补全）；发布时强制校验非空
  createComponent: z.string().max(256),
  viewComponent: z.string().max(256).nullable().optional(),
  actionComponent: z.string().max(256).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  variables: z.array(workflowCustomFormVariableSchema).optional(),
  printFields: z.array(workflowFormFieldSchema).optional(),
});

export const createWorkflowDefinitionSchema = z.object({
  name: z.string().min(1, '流程名称不能为空').max(64),
  description: z.string().max(500).nullable().optional(),
  categoryId: z.number().int().nullable().optional(),
  initiatorScopeType: z.enum(['all', 'users', 'departments', 'roles']).default('all'),
  initiatorScopeIds: z.array(z.number().int()).nullable().optional(),
  flowData: workflowFlowDataSchema.nullable().optional(),
  formId: z.number().int().positive().nullable().optional(),
  formType: workflowFormTypeSchema.default('designer'),
  customForm: workflowCustomFormConfigSchema.nullable().optional(),
  /** 审批单打印模板（报表打印设计器中 sourceType=entity / entityKind=workflow_instance 的模板），为空按表单自动生成版式 */
  printTemplateId: z.number().int().positive().nullable().optional(),
  status: z.enum(['draft', 'published', 'disabled']).default('draft'),
});

export const updateWorkflowDefinitionSchema = partialForUpdate(createWorkflowDefinitionSchema);

// 流程级自动化规则
const workflowAutomationActionStartWorkflowSchema = z.object({
  type: z.literal('startWorkflow'),
  definitionId: z.number().int().positive('请选择目标流程'),
  titleTemplate: z.string().max(128).optional(),
  formMapping: z.record(z.string(), z.string()).optional(),
});

const workflowAutomationActionSendMessageSchema = z.object({
  type: z.literal('sendMessage'),
  title: z.string().min(1, '消息标题不能为空').max(128),
  content: z.string().min(1, '消息内容不能为空').max(2000),
  messageType: z.enum(['info', 'success', 'warning', 'error']).optional(),
  recipients: z
    .union([z.literal('initiator'), z.object({ userIds: z.array(z.number().int().positive()).min(1) })])
    .optional(),
  buttons: z
    .array(z.object({ text: z.string().min(1).max(32), url: linkUrl().min(1).max(512) }))
    .max(3, '按钮最多 3 个')
    .optional(),
});

const workflowAutomationActionWebhookSchema = z.object({
  type: z.literal('webhook'),
  url: httpUrl('Webhook 地址需为合法的 http(s) URL').max(512),
  method: z.enum(['GET', 'POST', 'PUT']).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  bodyTemplate: z.string().max(4000).optional(),
});

const workflowAutomationActionUpdateFieldSchema = z.object({
  type: z.literal('updateField'),
  fields: z.record(z.string(), z.string()).refine((v) => Object.keys(v).length > 0, '至少配置 1 个字段'),
});

export const workflowAutomationActionSchema = z.discriminatedUnion('type', [
  workflowAutomationActionStartWorkflowSchema,
  workflowAutomationActionSendMessageSchema,
  workflowAutomationActionWebhookSchema,
  workflowAutomationActionUpdateFieldSchema,
]);

export const createWorkflowAutomationSchema = z.object({
  definitionId: z.number().int().positive('请选择流程'),
  name: z.string().min(1, '规则名称不能为空').max(128),
  trigger: z.enum(['approved', 'rejected', 'withdrawn', 'created']),
  actions: z.array(workflowAutomationActionSchema).min(1, '至少配置 1 个动作').max(10),
  status: entityStatusSchema.default('enabled'),
  sort: z.number().int().nonnegative().default(0),
});

export const updateWorkflowAutomationSchema = partialForUpdate(createWorkflowAutomationSchema);

export type WorkflowAutomationActionInput = z.infer<typeof workflowAutomationActionSchema>;

export type CreateWorkflowAutomationInput = z.infer<typeof createWorkflowAutomationSchema>;

export type UpdateWorkflowAutomationInput = z.infer<typeof updateWorkflowAutomationSchema>;

// ── 流程定时发起 ──
export const workflowScheduleCronSchema = z
  .string()
  .trim()
  .min(1, '请输入 cron 表达式')
  .max(64)
  .refine((value) => value.split(/\s+/).length === 5, '定时发起仅支持标准 5 段 Cron（分 时 日 月 周），不支持秒级周期');
export const createWorkflowScheduleSchema = z.object({
  definitionId: z.number().int().positive('请选择流程'),
  name: z.string().min(1, '规则名称不能为空').max(128),
  cronExpression: workflowScheduleCronSchema,
  /** IANA 时区（如 Asia/Shanghai、America/New_York）；空 = 默认 Asia/Shanghai */
  timezone: z.string().max(64).nullable().optional(),
  initiatorId: z.number().int().positive('请选择发起人'),
  titleTemplate: z.string().max(256).nullable().optional(),
  formData: z.record(z.string(), z.unknown()).nullable().optional(),
  status: entityStatusSchema.default('enabled'),
});

export const updateWorkflowScheduleSchema = partialForUpdate(createWorkflowScheduleSchema);

export type CreateWorkflowScheduleInput = z.infer<typeof createWorkflowScheduleSchema>;

export type UpdateWorkflowScheduleInput = z.infer<typeof updateWorkflowScheduleSchema>;

// ── 列表保存视图 ──
export const createWorkflowSavedViewSchema = z.object({
  pageKey: z.string().min(1).max(64),
  name: z.string().min(1, '视图名称不能为空').max(64),
  filters: z.record(z.string(), z.unknown()).default({}),
  isDefault: z.boolean().optional(),
  sort: z.number().int().nonnegative().optional(),
});

export const updateWorkflowSavedViewSchema = partialForUpdate(createWorkflowSavedViewSchema).omit({ pageKey: true });

export type CreateWorkflowSavedViewInput = z.infer<typeof createWorkflowSavedViewSchema>;

export type UpdateWorkflowSavedViewInput = z.infer<typeof updateWorkflowSavedViewSchema>;

// ── 提交前审批链路预览 ──
export const previewWorkflowSchema = z.object({
  formData: z.record(z.string(), z.unknown()).nullable().optional(),
});

export type PreviewWorkflowInput = z.infer<typeof previewWorkflowSchema>;

// ── 流程仿真 ──
export const workflowSimulationDecisionSchema = z.object({
  nodeKey: z.string().min(1, '节点标识不能为空'),
  action: z.enum([
    'approve',
    'reject',
    'skip',
    'wait',
    'advanceTime',
    'resubmit',
    'transfer',
    'delegate',
    'addSign',
    'reduceSign',
  ]),
  assigneeId: z.number().int().positive().optional(),
  taskId: z.number().int().positive().optional(),
  executionPath: z.string().max(256).optional(),
  selectedNextApprovers: z.record(z.string(), z.array(z.number().int().positive())).optional(),
  minutes: z.number().min(0).max(525600).optional(),
  outcome: z.enum(['approved', 'rejected', 'failed']).optional(),
  requirementsConfirmed: z.boolean().optional(),
  targetUserIds: z.array(z.number().int().positive()).optional(),
  targetSlotIds: z.array(z.number().int().positive()).optional(),
  groupId: z.number().int().positive().optional(),
  position: z.enum(['before', 'after', 'parallel']).optional(),
  signMode: z.enum(['and', 'or']).optional(),
  reason: z.string().max(256).optional(),
  formPatch: z.record(z.string(), z.unknown()).optional(),
});

export const workflowSimulationOptionsSchema = z.object({
  maxSteps: z.number().int().min(1).max(500).optional(),
  autoApprove: z.boolean().optional(),
  seed: z.number().int().optional(),
  now: z.number().int().optional(),
});

export const simulateWorkflowSchema = z
  .object({
    definitionId: z.number().int().positive().optional(),
    flowData: workflowFlowDataSchema.nullable().optional(),
    formData: z.record(z.string(), z.unknown()).nullable().optional(),
    starterUserId: z.number().int().positive().optional(),
    decisions: z.array(workflowSimulationDecisionSchema).max(200).optional(),
    selectedInitiatorApprovers: z.record(z.string(), z.array(z.number().int().positive())).optional(),
    formFields: z.array(workflowFormFieldSchema).optional(),
    options: workflowSimulationOptionsSchema.optional(),
  })
  .refine((v) => v.definitionId || v.flowData, {
    message: 'definitionId 和 flowData 至少需要提供一个',
  });

export type SimulateWorkflowInput = z.infer<typeof simulateWorkflowSchema>;

/** 保存仿真用例（按 definitionId + name 归档，重名覆盖） */
export const saveWorkflowSimulationCaseSchema = z.object({
  definitionId: z.number().int().positive(),
  name: z.string().min(1, '用例名称不能为空').max(64),
  starterUserId: z.number().int().positive().nullish(),
  formData: z.record(z.string(), z.unknown()).default({}),
  decisions: z.array(workflowSimulationDecisionSchema).max(200).default([]),
  runtimeConfig: z.object({
    now: z.number().int(),
    seed: z.number().int(),
    selectedInitiatorApprovers: z.record(z.string(), z.array(z.number().int().positive())),
  }),
});

export type SaveWorkflowSimulationCaseInput = z.input<typeof saveWorkflowSimulationCaseSchema>;

export const workflowHealthCheckSchema = z
  .object({
    definitionId: z.number().int().positive().optional(),
    flowData: workflowFlowDataSchema.nullable().optional(),
    /** 设计器草稿：当前绑定表单的字段（key + 类型），用于条件/表达式字段引用与类型兼容性实时校验 */
    formFields: z.array(z.object({ key: z.string(), type: z.string().optional() })).optional(),
  })
  .refine((v) => v.definitionId || v.flowData, {
    message: 'definitionId 和 flowData 至少需要提供一个',
  });

export type WorkflowHealthCheckInput = z.infer<typeof workflowHealthCheckSchema>;

// ── 主动抄送 / 转发 ──
export const forwardInstanceSchema = z.object({
  userIds: z.array(z.number().int().positive()).min(1, '请选择抄送人').max(50),
  note: z.string().max(256).optional(),
});

export type ForwardInstanceInput = z.infer<typeof forwardInstanceSchema>;

export const workflowPriorityEnum = z.enum(['low', 'normal', 'high', 'urgent']);

export const workflowSelectedApproversSchema = z.record(
  z.string().min(1),
  z.array(z.number().int().positive()).min(1, '请选择审批人').max(50),
);

export const createWorkflowInstanceSchema = z.object({
  definitionId: z.number().int().positive('请选择流程'),
  title: z.string().min(1, '申请标题不能为空').max(128),
  formData: z.record(z.string(), z.unknown()).nullable().optional(),
  /** 加急/优先级（默认 normal） */
  priority: workflowPriorityEnum.optional(),
  /** 发起时自选抄送人（提交后立即抄送，与流程内 ccNode 并存） */
  ccUserIds: z.array(z.number().int().positive()).max(50).optional(),
  /** 发起时按节点选择审批人：{ [nodeKey]: userIds } */
  selectedInitiatorApprovers: workflowSelectedApproversSchema.optional(),
});

/** 审批附件只接受已上传文件的身份，名称、大小和访问地址由服务端确定。 */
export const workflowTaskAttachmentSchema = z.object({
  fileId: z.uuid(),
});

export const workflowTaskAttachmentsSchema = z.array(workflowTaskAttachmentSchema).max(20);

export const approveWorkflowTaskSchema = z.object({
  businessInput: z
    .record(z.string(), z.unknown())
    .optional()
    .meta({ description: '业务审批动作的临时输入，由领域适配器校验；不写入实例表单或审计请求体' }),
  comment: z.string().max(500).optional(),
  /** 手写签名（data URL，节点要求签名时必填） */
  signature: signatureInputSchema.optional(),
  attachments: workflowTaskAttachmentsSchema.optional(),
  /** 当紧邻的下一节点为 approverSelect 类型时，由当前审批人按节点指定审批人：{ [nodeKey]: userIds } */
  selectedNextApprovers: workflowSelectedApproversSchema.optional(),
  /** 审批人对节点「可编辑」字段的修改（{ 字段key: 新值 }），服务端按节点 fieldPermissions 白名单过滤后合并进实例 formData */
  formUpdates: z.record(z.string(), z.unknown()).optional(),
});

export const rejectWorkflowTaskSchema = z.object({
  comment: z.string().min(1, '驳回原因不能为空').max(500),
  attachments: workflowTaskAttachmentsSchema.optional(),
});

export const transferWorkflowTaskSchema = z.object({
  targetUserId: z.number().int().positive('请选择转办人'),
  comment: z.string().max(500).optional(),
  attachments: workflowTaskAttachmentsSchema.optional(),
});

export const delegateWorkflowTaskSchema = z.object({
  targetUserId: z.number().int().positive('请选择委派人'),
  comment: z.string().max(500).optional(),
  attachments: workflowTaskAttachmentsSchema.optional(),
});

export const addSignWorkflowTaskSchema = z.object({
  targetUserIds: z
    .array(z.number().int().positive())
    .min(1, '请选择加签人')
    .refine((ids) => new Set(ids).size === ids.length, '加签人不可重复'),
  position: z.enum(['before', 'after', 'parallel']).default('parallel'),
  /** 仅本次新增组的意见汇总方式，三个位置均生效，不覆盖节点基础策略。 */
  signMode: z.enum(['and', 'or']).default('and'),
  comment: z.string().max(500).optional(),
  attachments: workflowTaskAttachmentsSchema.optional(),
});

export const reduceSignWorkflowTaskSchema = z.object({
  targetSlotIds: z
    .array(z.number().int().positive())
    .min(1, '请选择要减签的席位')
    .refine((ids) => new Set(ids).size === ids.length, '席位不可重复'),
  comment: z.string().max(500).optional(),
});

export const returnWorkflowTaskSchema = z.object({
  targetNodeKeys: z.array(z.string().min(1)).min(1, '请选择退回节点').max(20),
  comment: z.string().min(1, '退回原因不能为空').max(500),
  attachments: workflowTaskAttachmentsSchema.optional(),
});

export const urgeWorkflowTaskSchema = z.object({
  message: z.string().max(256).optional(),
});

export const addInstanceCcSchema = z.object({
  nodeKey: z.string().min(1, '请选择抄送节点'),
  userIds: z.array(z.number().int().positive()).min(1, '请选择抄送人'),
});

// ── 草稿 / 重新提交 ──
export const createWorkflowInstanceWithDraftSchema = createWorkflowInstanceSchema.extend({
  /** true = 保存为草稿（不进入审批流转） */
  asDraft: z.boolean().optional(),
});

export const submitWorkflowDraftSchema = z.object({
  expectedRevision: z.int().min(0).optional(),
  expectedDefinitionVersion: z.int().optional(),
  expectedFormRevision: z.int().nullable().optional(),
  /** 草稿提交时补充发起人自选审批人 */
  selectedInitiatorApprovers: workflowSelectedApproversSchema.optional(),
});

export const updateWorkflowInstanceSchema = z.object({
  expectedRevision: z.int().min(0).optional(),
  expectedDefinitionVersion: z.int().optional(),
  expectedFormRevision: z.int().nullable().optional(),
  draftIntent: z
    .object({
      ccUserIds: z.array(z.int().positive()).max(50).default([]),
      selectedInitiatorApprovers: workflowSelectedApproversSchema.optional(),
    })
    .optional(),
  title: z.string().min(1, '申请标题不能为空').max(128).optional(),
  formData: z.record(z.string(), z.unknown()).nullable().optional(),
  priority: workflowPriorityEnum.optional(),
});

// ── 批量审批 ──
export const batchApproveWorkflowTaskSchema = z.object({
  signature: signatureInputSchema.options[1].optional(),
  taskIds: z.array(z.number().int().positive()).min(1, '请选择任务').max(200),
  comment: z.string().max(500).optional(),
});

export const batchRejectWorkflowTaskSchema = z.object({
  taskIds: z.array(z.number().int().positive()).min(1, '请选择任务').max(200),
  comment: z.string().min(1, '驳回原因不能为空').max(500),
});

// ── 批量撤回 / 批量催办（跨实例，发起人/管理员维度）──
export const batchWithdrawWorkflowInstanceSchema = z.object({
  instanceIds: z.array(z.number().int().positive()).min(1, '请选择流程').max(200),
  comment: z.string().max(500).optional(),
});

export const batchUrgeWorkflowInstanceSchema = z.object({
  instanceIds: z.array(z.number().int().positive()).min(1, '请选择流程').max(200),
  message: z.string().max(256).optional(),
});

// ── 流程定义导入（自包含 JSON）──
export const importWorkflowDefinitionSchema = z.object({
  name: z.string().min(1, '流程名称不能为空').max(128),
  description: z.string().max(512).nullable().optional(),
  categoryName: z.string().max(64).nullable().optional(),
  flowData: workflowFlowDataSchema.nullable(),
  formType: workflowFormTypeSchema.optional(),
  customForm: workflowCustomFormConfigSchema.nullable().optional(),
  form: z
    .object({
      name: z.string().max(128),
      description: z.string().max(512).nullable().optional(),
      schema: z.unknown(),
    })
    .nullable()
    .optional(),
  schemaVersion: z.number().int().positive().optional(),
});

// ── 流程评论 ──
export const createWorkflowCommentSchema = z.object({
  content: z.string().min(1, '评论内容不能为空').max(2000),
  taskId: z.number().int().positive().nullable().optional(),
  /** 回复引用的父评论 ID（须属于同一实例） */
  parentId: z.number().int().positive().nullable().optional(),
  mentions: z.array(z.number().int().positive()).max(50).optional(),
  attachments: workflowTaskAttachmentsSchema.optional(),
});

// ── 审批意见常用语 ──
export const createWorkflowQuickPhraseSchema = z.object({
  content: z.string().min(1, '内容不能为空').max(255),
  sort: z.number().int().nonnegative().default(0),
});

export const updateWorkflowQuickPhraseSchema = partialForUpdate(createWorkflowQuickPhraseSchema);

// ── 审批代理 / 离岗委托 ──
export const createWorkflowDelegationSchema = z.object({
  /** 委托人（被代理人）；不传则默认当前登录用户 */
  principalId: z.number().int().positive().optional(),
  delegateId: z.number().int().positive('请选择代理人'),
  definitionId: z.number().int().positive().nullable().optional(),
  /** full=代理人直接代批（默认）；suggest=建议制回执 */
  mode: z.enum(['full', 'suggest']).default('full'),
  reason: z.string().max(255).nullable().optional(),
  startAt: z.string().max(32).nullable().optional(),
  endAt: z.string().max(32).nullable().optional(),
  enabled: z.boolean().default(true),
});

export const updateWorkflowDelegationSchema = partialForUpdate(createWorkflowDelegationSchema);

// ── 管理员强制操作 ──
export const jumpWorkflowInstanceSchema = z.object({
  previewToken: z.string().min(1),
  /** 强制跳转到的目标节点 key */
  targetNodeKey: z.string().min(1, '请选择目标节点'),
  /** 跳转原因：强制干预必须留痕（审计与任务备注） */
  comment: z.string().trim().min(2, '请填写跳转原因').max(500),
});

export const reassignWorkflowTaskSchema = z.object({
  targetUserId: z.number().int().positive('请选择新的处理人'),
  comment: z.string().max(500).optional(),
});

/** 管理员挂起流程实例 */
export const suspendWorkflowInstanceSchema = z.object({
  reason: z.string().min(1, '请填写挂起原因').max(500),
});

/** 离职交接：把 fromUser 名下未处理待办批量移交 toUser */
export const workflowHandoverSchema = z.object({
  previewToken: z.string().min(1),
  fromUserId: z.number().int().positive('请选择交接人'),
  toUserId: z.number().int().positive('请选择接手人'),
  /** 同时停用交接人名下启用中的审批代理规则（默认 true） */
  disableDelegations: z.boolean().optional(),
  comment: z.string().max(255).optional(),
});

// ── 流程模板 ──
export const createWorkflowTemplateSchema = z.object({
  name: z.string().min(1, '模板名称不能为空').max(64),
  code: z.string().max(64).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  categoryName: z.string().max(64).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(16).nullable().optional(),
  flowData: workflowFlowDataSchema.nullable().optional(),
  formSchema: z.record(z.string(), z.unknown()).nullable().optional(),
  sort: z.number().int().nonnegative().default(0),
});

export const updateWorkflowTemplateSchema = partialForUpdate(createWorkflowTemplateSchema);

/** 从现有流程定义另存为模板 */
export const saveAsTemplateSchema = z.object({
  definitionId: z.number().int().positive('请选择流程定义'),
  name: z.string().min(1, '模板名称不能为空').max(64),
  code: z.string().max(64).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(16).nullable().optional(),
});

/** 从模板创建流程定义 */
export const cloneFromTemplateSchema = z.object({
  name: z.string().min(1, '流程名称不能为空').max(64).optional(),
  description: z.string().max(512).nullable().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
});

/** 批量推进卡死实例：按流程定义 + 节点 + 卡死时长筛选活动 Token 后逐个跳过推进 */
export const batchSkipStuckTokensSchema = z.object({
  previewToken: z.string().min(1),
  definitionId: z.number().int().positive(),
  nodeKey: z.string().min(1, '请指定节点').max(64),
  olderThanMinutes: z.number().int().nonnegative().max(100000).optional(),
  /** 恢复原因：批量强制干预必须留痕（审计与任务备注） */
  reason: z.string().trim().min(2, '请填写恢复原因').max(256),
});

export type BatchSkipStuckTokensInput = z.infer<typeof batchSkipStuckTokensSchema>;

// ── 审批协办 ──
export const createWorkflowConsultSchema = z.object({
  consulteeIds: z.array(z.number().int().positive()).min(1, '请选择协办人').max(20),
  question: z.string().max(500).optional(),
});

export const replyWorkflowConsultSchema = z.object({
  opinion: z.string().min(1, '协办意见不能为空').max(1000),
});

// ── 撤回已办 ──
export const recallWorkflowTaskSchema = z.object({
  comment: z.string().max(500).optional(),
});

export type CreateWorkflowDefinitionInput = z.infer<typeof createWorkflowDefinitionSchema>;

export type UpdateWorkflowDefinitionInput = z.infer<typeof updateWorkflowDefinitionSchema>;

export type CreateWorkflowInstanceInput = z.infer<typeof createWorkflowInstanceSchema>;

export type ApproveWorkflowTaskInput = z.infer<typeof approveWorkflowTaskSchema>;

export type RejectWorkflowTaskInput = z.infer<typeof rejectWorkflowTaskSchema>;

export type TransferWorkflowTaskInput = z.infer<typeof transferWorkflowTaskSchema>;

export type DelegateWorkflowTaskInput = z.infer<typeof delegateWorkflowTaskSchema>;

export type AddSignWorkflowTaskInput = z.infer<typeof addSignWorkflowTaskSchema>;

export type ReduceSignWorkflowTaskInput = z.infer<typeof reduceSignWorkflowTaskSchema>;

export type ReturnWorkflowTaskInput = z.infer<typeof returnWorkflowTaskSchema>;

export type UrgeWorkflowTaskInput = z.infer<typeof urgeWorkflowTaskSchema>;

export type AddInstanceCcInput = z.infer<typeof addInstanceCcSchema>;

export type CreateWorkflowInstanceWithDraftInput = z.infer<typeof createWorkflowInstanceWithDraftSchema>;

export type SubmitWorkflowDraftInput = z.infer<typeof submitWorkflowDraftSchema>;

export type UpdateWorkflowInstanceInput = z.infer<typeof updateWorkflowInstanceSchema>;

export type BatchApproveWorkflowTaskInput = z.infer<typeof batchApproveWorkflowTaskSchema>;

export type BatchRejectWorkflowTaskInput = z.infer<typeof batchRejectWorkflowTaskSchema>;

export type BatchWithdrawWorkflowInstanceInput = z.infer<typeof batchWithdrawWorkflowInstanceSchema>;

export type BatchUrgeWorkflowInstanceInput = z.infer<typeof batchUrgeWorkflowInstanceSchema>;

export type ImportWorkflowDefinitionInput = z.infer<typeof importWorkflowDefinitionSchema>;

export type CreateWorkflowCommentInput = z.infer<typeof createWorkflowCommentSchema>;

export type CreateWorkflowQuickPhraseInput = z.infer<typeof createWorkflowQuickPhraseSchema>;

export type UpdateWorkflowQuickPhraseInput = z.infer<typeof updateWorkflowQuickPhraseSchema>;

export type CreateWorkflowDelegationInput = z.infer<typeof createWorkflowDelegationSchema>;

export type UpdateWorkflowDelegationInput = z.infer<typeof updateWorkflowDelegationSchema>;

export type JumpWorkflowInstanceInput = z.infer<typeof jumpWorkflowInstanceSchema>;

export type ReassignWorkflowTaskInput = z.infer<typeof reassignWorkflowTaskSchema>;

export type CreateWorkflowTemplateInput = z.infer<typeof createWorkflowTemplateSchema>;

export type UpdateWorkflowTemplateInput = z.infer<typeof updateWorkflowTemplateSchema>;

export type SaveAsTemplateInput = z.infer<typeof saveAsTemplateSchema>;

export type CloneFromTemplateInput = z.infer<typeof cloneFromTemplateSchema>;

export type CreateWorkflowConsultInput = z.infer<typeof createWorkflowConsultSchema>;

export type ReplyWorkflowConsultInput = z.infer<typeof replyWorkflowConsultSchema>;

export type RecallWorkflowTaskInput = z.infer<typeof recallWorkflowTaskSchema>;

// ── 事件订阅 ──
export const createWorkflowEventSubscriptionSchema = z
  .object({
    name: z.string().min(1).max(64),
    description: z.string().max(256).nullish(),
    definitionId: z.number().int().nullish(),
    events: z.array(z.enum(WORKFLOW_EVENT_TYPES)).min(1),
    url: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => isWorkflowSubscriptionUrl(value) || isWorkflowSubscriptionRelativePath(value),
        '请输入 HTTP/HTTPS 地址或连接器相对路径',
      ),
    secret: z.string().max(256).nullish(),
    signMode: z.enum(WORKFLOW_EVENT_SIGN_MODES).optional(),
    headers: z.record(z.string(), z.string()).nullish(),
    connectorId: z.number().int().positive().nullish(),
    enabled: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (!isWorkflowSubscriptionUrl(value.url, value.connectorId)) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: '使用相对路径时必须选择 HTTP 或 Webhook 连接器' });
    }
  });

export const updateWorkflowEventSubscriptionSchema = partialForUpdate(createWorkflowEventSubscriptionSchema);

export const toggleWorkflowEventSubscriptionSchema = z.object({ enabled: z.boolean() });

/** 按筛选批量重放投递（含补发已成功） */
export const replayWorkflowEventDeliveriesSchema = z.object({
  subscriptionId: z.number().int().positive().optional(),
  eventType: z.enum(WORKFLOW_EVENT_TYPES).optional(),
  status: z.enum(['success', 'failed', 'pending', 'all']).optional(),
  startAt: dateRangeBound('起始时间'),
  endAt: dateRangeBound('结束时间', 'end'),
});

export type CreateWorkflowEventSubscriptionInput = z.input<typeof createWorkflowEventSubscriptionSchema>;

export type UpdateWorkflowEventSubscriptionInput = z.input<typeof updateWorkflowEventSubscriptionSchema>;

export type ReplayWorkflowEventDeliveriesInput = z.infer<typeof replayWorkflowEventDeliveriesSchema>;

// ── 执行 Token 运维 ──
export const workflowTokenOpSchema = z.object({
  reason: z.string().trim().min(2).max(255),
  previewToken: z.string().min(1),
});

// ── 补偿工单 ──
export const resolveWorkflowCompensationSchema = z.object({
  action: z.enum(['resolve', 'terminate']),
  resolution: z.string().optional(),
});

export const addWorkflowCompensationNoteSchema = z.object({
  note: z.string().max(4000).optional(),
  attachments: workflowTaskAttachmentsSchema.optional(),
});

// ── 流程引擎运维 ──
/** 运维动作筛选条件（jobType 由动作固定，此处为附加维度） */
export const workflowEngineActionFilterSchema = z.object({
  previewToken: z.string().optional(),
  reason: z.string().trim().min(2).max(255).optional(),
  instanceId: z.number().int().positive().optional(),
  olderThanMinutes: z
    .number()
    .int()
    .min(0)
    .max(60 * 24 * 30)
    .optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

/** 重试 / 改参重放作业 */
export const workflowJobRetrySchema = z.object({
  payload: z.record(z.string(), z.unknown()).optional(),
});

/** 批量重试作业：选中的作业 id + 可选限流速率 */
export const workflowJobBatchRetrySchema = z.object({
  ids: z.array(z.number().int().positive()).min(1),
  ratePerSecond: z.number().int().min(1).max(200).optional(),
});

/** 死信条件重放过滤条件（多维：类型/实例/correlationId/错误原因/入库时长） */
export const workflowJobReplayFilterSchema = z.object({
  status: z.enum(['dead', 'failed']).optional(),
  jobType: z.enum(WORKFLOW_JOB_TYPES).optional(),
  instanceId: z.number().int().positive().optional(),
  correlationId: z.string().trim().min(1).max(128).optional(),
  reasonKeyword: z.string().trim().min(1).max(200).optional(),
  olderThanMinutes: z
    .number()
    .int()
    .min(0)
    .max(60 * 24 * 30)
    .optional(),
});

/** 死信重放：过滤条件 + 限流（ratePerSecond 条/秒错峰）+ 单次上限 limit */
export const workflowJobReplaySchema = workflowJobReplayFilterSchema.extend({
  previewToken: z.string().min(1),
  reason: z.string().trim().min(2).max(255),
  ratePerSecond: z.number().int().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export type WorkflowEngineActionFilterInput = z.infer<typeof workflowEngineActionFilterSchema>;

export type WorkflowJobReplayFilterInput = z.infer<typeof workflowJobReplayFilterSchema>;

export type WorkflowJobReplayInput = z.infer<typeof workflowJobReplaySchema>;

// ── 公开回调（外部审批 / 触发器） ──
export const workflowExternalCallbackSchema = z.object({
  action: z.enum(['approve', 'reject']),
  comment: z.string().max(1024).optional(),
  approverName: z.string().min(1).max(64).optional(),
});

export const workflowTriggerCallbackSchema = z.object({
  comment: z.string().max(1024).optional(),
  callerName: z.string().min(1).max(64).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export type WorkflowExternalCallbackInput = z.infer<typeof workflowExternalCallbackSchema>;

export type WorkflowTriggerCallbackInput = z.infer<typeof workflowTriggerCallbackSchema>;
