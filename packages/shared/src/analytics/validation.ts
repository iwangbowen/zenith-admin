import * as z from 'zod';
import {
  boundedJsonRecord,
  dateTimeStringSchema,
  httpUrl,
  partialForUpdate,
  validateAlertDelivery,
  webhookUrlSchema,
} from '../core/validation';
import {
  ANALYTICS_ACQUISITION_DIMENSIONS,
  ANALYTICS_ATTRIBUTION_MODELS,
  ANALYTICS_BREAKDOWN_DIMENSIONS,
  ANALYTICS_BREADCRUMB_DATA_MAX_BYTES,
  ANALYTICS_CAMPAIGN_CHANNELS,
  ANALYTICS_COMPARE_MAX_SEGMENTS,
  ANALYTICS_CONTEXT_MAX_BYTES,
  ANALYTICS_DEVICE_TYPES,
  ANALYTICS_DRILL_FUNNEL_OUTCOMES,
  ANALYTICS_DRILL_PAGE_SIZE_MAX,
  ANALYTICS_DRILL_RETENTION_OUTCOMES,
  ANALYTICS_ENVIRONMENTS,
  ANALYTICS_EVENT_META_STATUSES,
  ANALYTICS_EVENT_OVERRIDE_STATUSES,
  ANALYTICS_EVENT_PROPERTY_TYPES,
  ANALYTICS_EVENT_QUERY_GROUP_BY_FIELDS,
  ANALYTICS_EVENT_QUERY_METRICS,
  ANALYTICS_EVENT_SOURCES,
  ANALYTICS_EXPERIMENT_STATUSES,
  ANALYTICS_METRIC_DEDUP_KEYS,
  ANALYTICS_METRIC_TYPES,
  ANALYTICS_PROPERTIES_MAX_BYTES,
  ANALYTICS_PROPERTY_KEY_PATTERN,
  ANALYTICS_RETENTION_MAX_DAYS,
  ANALYTICS_RETENTION_MAX_PERIODS,
  ANALYTICS_RETENTION_MODES,
  ANALYTICS_RETENTION_PERIOD_TYPES,
  ANALYTICS_SAVED_REPORT_TYPES,
  ANALYTICS_SAVED_REPORT_VISIBILITIES,
  ANALYTICS_SEGMENT_COMPARE_OPS,
  ANALYTICS_SEGMENT_MEMBER_FIELDS,
  ANALYTICS_SEGMENT_MEMBER_NUMERIC_OPS,
  ANALYTICS_SEGMENT_MEMBER_WINDOW_MAX_DAYS,
  ANALYTICS_SEGMENT_RULE_OPERATORS,
  ERROR_ALERT_CHANNELS,
  ERROR_ALERT_CONDITIONS,
  ERROR_BREADCRUMB_TYPES,
  ERROR_LEVELS,
  ERROR_STATUSES,
  ERROR_TYPES,
  FRONTEND_ERROR_TYPES,
  REPLAY_MODES,
  REPLAY_TRIGGER_TYPES,
  SOURCE_MAP_MAX_BYTES,
  analyticsMetricRequiresProperty,
  isAnalyticsSegmentMemberWindowField,
  USER_BEHAVIOR_EVENT_TYPES,
} from './constants';

/** 行为事件类型枚举（上报 / 查询共用） */
export const userBehaviorEventTypeEnum = z.enum(USER_BEHAVIOR_EVENT_TYPES);

const trackEventBaseSchema = z.object({
  eventId: z.uuid(),
  sessionId: z.string().min(1).max(36),
  anonymousId: z.string().min(1).max(64).optional(),
  distinctId: z.string().min(1).max(64).optional(),
  eventName: z.string().max(128).optional(),
  pagePath: z.string().min(1).max(256),
  pageTitle: z.string().max(128).optional(),
  elementKey: z.string().max(128).optional(),
  elementLabel: z.string().max(128).optional(),
  componentArea: z.string().max(64).optional(),
  clickX: z.number().min(0).max(100).optional(),
  clickY: z.number().min(0).max(100).optional(),
  scrollDepth: z.number().int().min(0).max(100).optional(),
  durationMs: z.number().int().min(0).max(86_400_000).optional(),
  properties: boundedJsonRecord('事件属性', 50, ANALYTICS_PROPERTIES_MAX_BYTES).optional(),
  referrer: z.string().max(512).optional(),
  utmSource: z.string().max(128).optional(),
  utmMedium: z.string().max(128).optional(),
  utmCampaign: z.string().max(128).optional(),
  utmTerm: z.string().max(128).optional(),
  utmContent: z.string().max(128).optional(),
  screenW: z.number().int().min(0).max(100_000).optional(),
  screenH: z.number().int().min(0).max(100_000).optional(),
  language: z.string().max(16).optional(),
  metricName: z.string().max(32).optional(),
  metricValue: z.number().optional(),
  ts: z.number().int().positive().optional(),
  // 行为中心阶段 1：多端平台字段（均可选，未携带时由服务端按接入方式默认推断）
  source: z.enum(ANALYTICS_EVENT_SOURCES).optional(),
  appId: z.string().min(1).max(64).optional(),
  environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
  sdkVersion: z.string().max(32).optional(),
});

export const trackEventInputSchema = z.discriminatedUnion('eventType', [
  trackEventBaseSchema.extend({ eventType: z.literal('page_view') }),
  trackEventBaseSchema.extend({ eventType: z.literal('page_leave') }),
  trackEventBaseSchema.extend({ eventType: z.literal('feature_use') }),
  trackEventBaseSchema.extend({ eventType: z.literal('area_click') }),
  trackEventBaseSchema.extend({ eventType: z.literal('api_request') }),
  trackEventBaseSchema.extend({
    eventType: z.literal('custom'),
    eventName: z.string().min(1).max(128),
  }),
  trackEventBaseSchema.extend({
    eventType: z.literal('perf'),
    metricName: z.string().min(1).max(32),
    metricValue: z.number(),
  }),
  trackEventBaseSchema.extend({
    eventType: z.literal('identify'),
    distinctId: z.string().min(1).max(64),
  }),
]);

export const batchTrackEventsSchema = z.object({
  events: z.array(trackEventInputSchema).min(1).max(100),
});

// ─── 错误上报 ─────────────────────────────────────────────────────────────────
export const errorBreadcrumbSchema = z.object({
  type: z.enum(ERROR_BREADCRUMB_TYPES),
  message: z.string().max(512),
  level: z.enum(ERROR_LEVELS).optional(),
  data: boundedJsonRecord('面包屑数据', 20, ANALYTICS_BREADCRUMB_DATA_MAX_BYTES, 4).optional(),
  timestamp: z.string().max(32),
});

export type ErrorBreadcrumb = z.infer<typeof errorBreadcrumbSchema>;

/** 前端错误上报（匿名 / 登录均可） */
export const reportFrontendErrorSchema = z.object({
  errorType: z.enum(FRONTEND_ERROR_TYPES),
  level: z.enum(ERROR_LEVELS).optional(),
  message: z.string().min(1).max(2000),
  stack: z.string().max(16_000).optional(),
  sourceUrl: z.string().max(512).optional(),
  lineNo: z.number().int().optional(),
  colNo: z.number().int().optional(),
  pageUrl: z.string().max(512).optional(),
  release: z.string().max(64).optional(),
  sessionId: z.string().min(1).max(36).optional(),
  breadcrumbs: z.array(errorBreadcrumbSchema).max(50).optional(),
  context: boundedJsonRecord('错误上下文', 50, ANALYTICS_CONTEXT_MAX_BYTES, 6).optional(),
  httpStatus: z.number().int().optional(),
  httpMethod: z.string().max(16).optional(),
  httpUrl: z.string().max(512).optional(),
  // 多端平台字段（均可选，未携带时由服务端按接入方式默认推断）
  source: z.enum(ANALYTICS_EVENT_SOURCES).optional(),
  appId: z.string().min(1).max(64).optional(),
  environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
  /** 报错时刻活跃的回放会话 ID（SDK 注入） */
  replayId: z.uuid().optional(),
  /** 接口错误对应的失败响应 `X-Request-Id`，与服务端异常事件按同一列互查 */
  correlationId: z.string().min(1).max(64).optional(),
});

export type ReportFrontendErrorInput = z.infer<typeof reportFrontendErrorSchema>;

// ─── 错误处理（后台）─────────────────────────────────────────────────────────
export const updateErrorGroupSchema = z.object({
  status: z.enum(ERROR_STATUSES).optional(),
  level: z.enum(ERROR_LEVELS).optional(),
  assigneeId: z.number().int().positive().nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
});

const errorAlertRuleBaseSchema = z.object({
  name: z.string().min(1).max(128),
  /** 只对某一来源生效：`server` = 服务端异常日志，`web_admin` / `web_member` = 前端；null = 全部来源 */
  source: z.enum(ANALYTICS_EVENT_SOURCES).nullable().optional(),
  errorType: z.enum(ERROR_TYPES).nullable().optional(),
  level: z.enum(ERROR_LEVELS).nullable().optional(),
  condition: z.enum(ERROR_ALERT_CONDITIONS).default('threshold'),
  thresholdCount: z.number().int().min(1).max(100_000).default(10),
  windowMinutes: z.number().int().min(1).max(10_080).default(60),
  channels: z.array(z.enum(ERROR_ALERT_CHANNELS)).default([]),
  webhookUrl: webhookUrlSchema.nullable().optional(),
  recipients: z.array(z.string().max(128)).default([]),
  enabled: z.boolean().default(true),
});

export const createErrorAlertRuleSchema = errorAlertRuleBaseSchema.superRefine(validateAlertDelivery);

export const updateErrorAlertRuleSchema = partialForUpdate(errorAlertRuleBaseSchema).superRefine((value, ctx) => {
  if (value.enabled === true && value.channels !== undefined) validateAlertDelivery(value, ctx);
});

// ─── 事件元数据（Tracking Plan）───────────────────────────────────────────────
export const analyticsEventPropertyDefSchema = z.object({
  key: z.string().min(1).max(64),
  type: z.enum(ANALYTICS_EVENT_PROPERTY_TYPES),
  description: z.string().max(256).optional(),
  /** 是否为必填属性（严格模式下用于质量校验） */
  required: z.boolean().optional(),
  /** 枚举取值范围（仅对 string 类型有效） */
  enumValues: z.array(z.string().max(128)).max(50).optional(),
  /** 是否含个人敏感信息，供采集/导出侧脱敏参考 */
  pii: z.boolean().optional(),
});

export type AnalyticsEventPropertyDef = z.infer<typeof analyticsEventPropertyDefSchema>;

// 同一事件的属性 schema 中，key 必须唯一（否则前后定义相互覆盖，采集/校验行为不可预期）
export const analyticsPropertySchemaListSchema = z
  .array(analyticsEventPropertyDefSchema)
  .max(100)
  .superRefine((defs, ctx) => {
    const seen = new Set<string>();
    defs.forEach((def, index) => {
      if (seen.has(def.key)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'key'],
          message: `属性 key「${def.key}」重复，同一事件的属性 schema 中 key 必须唯一`,
        });
      }
      seen.add(def.key);
    });
  });

export const createAnalyticsEventMetaSchema = z.object({
  eventName: z.string().min(1).max(128),
  displayName: z.string().max(128).nullable().optional(),
  category: z.string().max(64).nullable().optional(),
  description: z.string().max(1000).nullable().optional(),
  propertySchema: analyticsPropertySchemaListSchema.nullable().optional(),
  status: z.enum(ANALYTICS_EVENT_META_STATUSES).default('active'),
  // Tracking Plan 契约负责人（版本号由服务端在结构性变更时自动递增，不作为客户端入参）
  ownerId: z.number().int().positive().nullable().optional(),
  ownerName: z.string().max(64).nullable().optional(),
  strictMode: z.boolean().default(false),
});

export const updateAnalyticsEventMetaSchema = partialForUpdate(createAnalyticsEventMetaSchema);

// ─── 行为中心阶段 1：租户级事件启停覆盖 ───────────────────────────────────────
export const createAnalyticsEventOverrideSchema = z.object({
  eventName: z.string().min(1).max(128),
  status: z.enum(ANALYTICS_EVENT_OVERRIDE_STATUSES).default('enabled'),
  reason: z.string().max(500).nullable().optional(),
});

export const updateAnalyticsEventOverrideSchema = z.object({
  status: z.enum(ANALYTICS_EVENT_OVERRIDE_STATUSES).optional(),
  reason: z.string().max(500).nullable().optional(),
});

// ─── 行为中心阶段 2：站点模型 ──────────────────────────────────────────────────
const analyticsOriginSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => {
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      return url.origin === value && url.pathname === '/' && url.search === '' && url.hash === '';
    } catch {
      return false;
    }
  }, '来源必须是合法 origin，如 https://example.com 或 http://localhost:3000，不能包含路径或查询参数');

export const createAnalyticsSiteSchema = z.object({
  name: z.string().min(1).max(100),
  appId: z
    .string()
    .min(1)
    .max(50)
    .regex(/^[a-z][a-z0-9_-]*$/, 'appId 必须以小写字母开头，仅允许小写字母、数字、下划线和中划线'),
  allowedOrigins: z.array(analyticsOriginSchema).max(100).nullable().optional(),
  dailyEventQuota: z.number().int().positive().nullable().optional(),
  status: z.enum(ANALYTICS_EVENT_OVERRIDE_STATUSES).default('enabled'),
  remark: z.string().max(500).nullable().optional(),
});

export const updateAnalyticsSiteSchema = partialForUpdate(createAnalyticsSiteSchema);

// ─── 行为中心阶段 1：用户分群 ──────────────────────────────────────────────────
export const analyticsSegmentPropertyFilterSchema = z.object({
  key: z.string().min(1).max(64),
  op: z.enum(ANALYTICS_SEGMENT_COMPARE_OPS),
  value: z.unknown(),
});

export type AnalyticsSegmentPropertyFilter = z.infer<typeof analyticsSegmentPropertyFilterSchema>;

/** 事件型条件：过滤最近 N 天内触发过指定事件（可选属性过滤 / 最小次数）的用户 */
const analyticsSegmentEventConditionSchema = z.object({
  type: z.literal('event'),
  eventName: z.string().min(1).max(128),
  /** 统计窗口（天） */
  days: z.number().int().min(1).max(365),
  /** 最小触发次数，默认 1 */
  minCount: z.number().int().min(1).max(100_000).optional(),
  properties: z.array(analyticsSegmentPropertyFilterSchema).max(20).optional(),
});

export type AnalyticsSegmentEventCondition = z.infer<typeof analyticsSegmentEventConditionSchema>;

/** 属性型条件：过滤画像属性（identityType / userId / memberId / properties.xxx） */
const analyticsSegmentAttributeConditionSchema = z.object({
  type: z.literal('attribute'),
  // 'identityType' | 'userId' | 'memberId' | `property.<key>`
  field: z.string().min(1).max(128),
  op: z.enum(ANALYTICS_SEGMENT_COMPARE_OPS),
  value: z.unknown(),
});

export type AnalyticsSegmentAttributeCondition = z.infer<typeof analyticsSegmentAttributeConditionSchema>;

export const analyticsSegmentMemberConditionSchema = z
  .object({
    type: z.literal('member'),
    field: z.enum(ANALYTICS_SEGMENT_MEMBER_FIELDS),
    op: z.enum(ANALYTICS_SEGMENT_MEMBER_NUMERIC_OPS),
    value: z.int().min(0).max(2_147_483_647),
  })
  .superRefine(({ field, op, value }, ctx) => {
    if (field === 'pointsBalance') return;
    if (op !== 'eq') ctx.addIssue({ code: 'custom', path: ['op'], message: '该会员条件使用固定匹配方式' });
    if (isAnalyticsSegmentMemberWindowField(field)) {
      if (value < 1 || value > ANALYTICS_SEGMENT_MEMBER_WINDOW_MAX_DAYS) {
        ctx.addIssue({
          code: 'custom',
          path: ['value'],
          message: `时间窗必须在 1 至 ${ANALYTICS_SEGMENT_MEMBER_WINDOW_MAX_DAYS} 天之间`,
        });
      }
    } else if (value === 0) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: '请选择有效的会员等级或标签' });
    }
  });

export type AnalyticsSegmentMemberCondition = z.infer<typeof analyticsSegmentMemberConditionSchema>;

/** 分群原子条件，不支持分群嵌套。 */
export const analyticsSegmentConditionSchema = z.discriminatedUnion('type', [
  analyticsSegmentEventConditionSchema,
  analyticsSegmentAttributeConditionSchema,
  analyticsSegmentMemberConditionSchema,
]);

export type AnalyticsSegmentCondition = z.infer<typeof analyticsSegmentConditionSchema>;

export const analyticsSegmentRuleSchema = z.object({
  operator: z.enum(ANALYTICS_SEGMENT_RULE_OPERATORS),
  /** 条件数组，长度限制 1~10 */
  conditions: z.array(analyticsSegmentConditionSchema).min(1).max(10),
});

export type AnalyticsSegmentRule = z.infer<typeof analyticsSegmentRuleSchema>;

export const createAnalyticsUserSegmentSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(1000).nullable().optional(),
  rules: analyticsSegmentRuleSchema,
  status: z.enum(ANALYTICS_EVENT_OVERRIDE_STATUSES).default('enabled'),
});

export const updateAnalyticsUserSegmentSchema = partialForUpdate(createAnalyticsUserSegmentSchema);

const analyticsWebhookUrlSchema = z
  .string()
  .max(500)
  .url('Webhook URL 格式不正确')
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Webhook URL 必须以 http:// 或 https:// 开头');

function refineAnalyticsCampaign(
  value: {
    channel?: (typeof ANALYTICS_CAMPAIGN_CHANNELS)[number];
    templateId?: number | null;
    webhookUrl?: string | null;
  },
  ctx: z.RefinementCtx,
) {
  if (value.channel === 'webhook') {
    if (!value.webhookUrl) {
      ctx.addIssue({ code: 'custom', path: ['webhookUrl'], message: 'Webhook 渠道必须填写 Webhook URL' });
    }
    return;
  }
  if (value.channel === 'email' || value.channel === 'in_app' || value.channel === 'sms') {
    if (!value.templateId) {
      ctx.addIssue({ code: 'custom', path: ['templateId'], message: '邮件/站内信/短信渠道必须选择模板' });
    }
  }
}

const analyticsCampaignBaseSchema = z.object({
  segmentId: z.number().int().positive(),
  name: z.string().min(1).max(100),
  channel: z.enum(ANALYTICS_CAMPAIGN_CHANNELS),
  templateId: z.number().int().positive().nullable().optional(),
  webhookUrl: z.preprocess((value) => (value === '' ? null : value), analyticsWebhookUrlSchema.nullable().optional()),
  landingUrl: z.preprocess(
    (value) => (value === '' ? null : value),
    httpUrl('落地页必须是合法的 http(s) URL').max(2048).nullable().optional(),
  ),
  conversionEvent: z.preprocess((value) => (value === '' ? null : value), z.string().max(128).nullable().optional()),
  attributionWindowHours: z.number().int().min(1).max(720).default(168),
});

export const createAnalyticsCampaignSchema = analyticsCampaignBaseSchema.superRefine(refineAnalyticsCampaign);

export const updateAnalyticsCampaignSchema = partialForUpdate(
  analyticsCampaignBaseSchema.omit({ segmentId: true }),
).superRefine(refineAnalyticsCampaign);

// ─── 行为中心阶段 2：A/B 实验 ──────────────────────────────────────────────────
const analyticsExperimentKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_-]*$/, '标识必须以小写字母开头，仅允许小写字母、数字、下划线和中划线');

export const analyticsExperimentVariantSchema = z.object({
  key: analyticsExperimentKeySchema,
  name: z.string().min(1).max(100),
  weight: z.number().int().min(0).max(100),
});

export type AnalyticsExperimentVariant = z.infer<typeof analyticsExperimentVariantSchema>;

export const analyticsExperimentVariantsSchema = z
  .array(analyticsExperimentVariantSchema)
  .min(2, '至少配置 2 个变体')
  .max(6, '最多配置 6 个变体')
  .superRefine((variants, ctx) => {
    const seen = new Set<string>();
    let total = 0;
    variants.forEach((variant, index) => {
      total += variant.weight;
      if (seen.has(variant.key)) {
        ctx.addIssue({ code: 'custom', path: [index, 'key'], message: `变体 key「${variant.key}」重复` });
      }
      seen.add(variant.key);
    });
    if (total !== 100) ctx.addIssue({ code: 'custom', path: ['weight'], message: '变体权重总和必须等于 100' });
  });

function refineExperimentWindow(value: { startAt?: string | null; endAt?: string | null }, ctx: z.RefinementCtx) {
  if (value.startAt && value.endAt && value.endAt <= value.startAt) {
    ctx.addIssue({ code: 'custom', path: ['endAt'], message: '结束时间必须晚于开始时间' });
  }
}

const analyticsExperimentBaseSchema = z.object({
  expKey: analyticsExperimentKeySchema,
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable().optional(),
  status: z.enum(ANALYTICS_EXPERIMENT_STATUSES).default('draft'),
  trafficAllocation: z.number().int().min(0).max(100).default(100),
  variants: analyticsExperimentVariantsSchema,
  metricEventName: z.string().min(1).max(128),
  startAt: dateTimeStringSchema.nullable().optional(),
  endAt: dateTimeStringSchema.nullable().optional(),
});

export const createAnalyticsExperimentSchema = analyticsExperimentBaseSchema.superRefine(refineExperimentWindow);

export const updateAnalyticsExperimentSchema =
  partialForUpdate(analyticsExperimentBaseSchema).superRefine(refineExperimentWindow);

// ─── 会话回放 ─────────────────────────────────────────────────────────────────
export const replayTriggerSchema = z.object({
  type: z.enum(REPLAY_TRIGGER_TYPES),
  /** 触发时刻（客户端 ISO 时间） */
  at: z.string(),
  /** 关联业务标识（如错误 fingerprint / 反馈 ID） */
  refId: z.string().max(128).optional(),
});

export type ReplayTrigger = z.infer<typeof replayTriggerSchema>;

/** 回放分片上报 meta（multipart 的 meta 字段，与二进制 gz 数据同包提交） */
export const replaySegmentUploadMetaSchema = z.object({
  /** 回放会话 ID（客户端生成 UUID，首分片 upsert 会话） */
  replayId: z.uuid(),
  /** tracker 会话 ID */
  sessionId: z.string().min(1).max(36),
  seq: z.number().int().min(0).max(600),
  mode: z.enum(REPLAY_MODES),
  triggers: z.array(replayTriggerSchema).max(50),
  /** 会话起点（客户端毫秒时间戳） */
  startedAt: z.number(),
  /** 分片时间范围（客户端毫秒时间戳） */
  fromTs: z.number(),
  toTs: z.number(),
  eventCount: z.number().int().min(0),
  hasFullSnapshot: z.boolean(),
  /** 分片内翻页/点击计数（会话行聚合） */
  pageCount: z.number().int().min(0).default(0),
  clickCount: z.number().int().min(0).default(0),
  /** 分片内访问页面路径与点击元素文案（检索索引，会话行去重合并） */
  pagePaths: z.array(z.string().max(256)).max(20).default([]),
  clickLabels: z.array(z.string().max(64)).max(30).default([]),
  /** 归一化点击坐标（按页面路径分组，热力聚合） */
  clickPoints: z
    .array(
      z.object({
        path: z.string().max(256),
        x: z.number().int().min(0).max(100),
        y: z.number().int().min(0).max(100),
      }),
    )
    .max(100)
    .default([]),
  /** 会话是否随本分片收尾（unload 终包标记） */
  final: z.boolean().default(false),
  entryPageUrl: z.string().max(512).optional(),
  sdkVersion: z.string().max(32).optional(),
  source: z.enum(ANALYTICS_EVENT_SOURCES).optional(),
  appId: z.string().min(1).max(64).optional(),
  environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
});

export type ReplaySegmentUploadMetaInput = z.infer<typeof replaySegmentUploadMetaSchema>;

// ─── 阶段 2：统一对比轴（breakdown 维度 / 群组对比）──────────────────────────
export const analyticsBreakdownDimensionSchema = z.enum(ANALYTICS_BREAKDOWN_DIMENSIONS);

/**
 * 判别联合而非可选字段组合：`{ dimension?, segmentIds? }` 这类写法允许两者同时出现，
 * 服务端就必须在运行时再决定优先级，前后端极易理解不一致。判别联合把「二选一」
 * 焊死在类型层。
 */
export const analyticsComparisonSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('dimension'), dimension: analyticsBreakdownDimensionSchema }),
  z.object({
    type: z.literal('segments'),
    segmentIds: z.array(z.number().int().positive()).min(1).max(ANALYTICS_COMPARE_MAX_SEGMENTS),
  }),
]);

/**
 * 对比轴：漏斗/留存/事件分析共用。
 * `dimension` 按事件维度拆分，`segments` 按分群对比，两者互斥（不做笛卡尔积）。
 */
export type AnalyticsComparison = z.infer<typeof analyticsComparisonSchema>;

// ─── 漏斗 / 路径分析查询 ──────────────────────────────────────────────────────
export const funnelStepSchema = z
  .object({
    eventType: userBehaviorEventTypeEnum.optional(),
    eventName: z.string().min(1).max(128).optional(),
    pagePath: z.string().min(1).max(256).optional(),
    elementKey: z.string().min(1).max(128).optional(),
    label: z.string().min(1).max(64),
    /** 该步骤的属性过滤（最多 5 条，AND 语义） */
    properties: z.array(analyticsSegmentPropertyFilterSchema).max(5).optional(),
  })
  .refine(
    (step) =>
      step.eventType !== undefined ||
      step.eventName !== undefined ||
      step.pagePath !== undefined ||
      step.elementKey !== undefined,
    { message: '漏斗步骤至少需要一个事件或页面条件' },
  );

export type FunnelStepInput = z.infer<typeof funnelStepSchema>;

export const funnelQuerySchema = z.object({
  days: z.number().int().min(1).max(365).default(30),
  siteId: z.number().int().positive().optional(),
  appId: z.string().max(64).optional(),
  environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
  steps: z.array(funnelStepSchema).min(2).max(10),
  /** 转化窗口（小时）：首步到末步必须在该窗口内完成，默认 72 */
  conversionWindowHours: z.number().int().min(1).max(720).default(72),
  comparison: analyticsComparisonSchema.default({ type: 'none' }),
});

/** 漏斗查询（客户端形态：带默认值的字段可省略） */
export type FunnelQuery = z.input<typeof funnelQuerySchema>;

export const createAnalyticsSavedReportSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(500).nullable().optional(),
  reportType: z.enum(ANALYTICS_SAVED_REPORT_TYPES).default('funnel'),
  visibility: z.enum(ANALYTICS_SAVED_REPORT_VISIBILITIES).default('team'),
  config: z.record(z.string(), z.unknown()),
});

export const updateAnalyticsSavedReportSchema = partialForUpdate(createAnalyticsSavedReportSchema);

export type CreateAnalyticsSavedReportInput = z.infer<typeof createAnalyticsSavedReportSchema>;

// ─── 自定义指标定义 ───────────────────────────────────────────────────────────
export const analyticsMetricDefinitionSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_]*$/, '指标标识必须以小写字母开头，仅允许小写字母、数字和下划线'),
    name: z.string().min(1).max(128),
    description: z.string().max(500).nullable().optional(),
    metricType: z.enum(ANALYTICS_METRIC_TYPES).default('count'),
    /** count / unique_users / sum / avg 的事件名 */
    eventName: z.string().min(1).max(128).nullable().optional(),
    /** sum / avg 的数值属性 key */
    propertyKey: z.string().min(1).max(128).nullable().optional(),
    /** ratio 的分子 / 分母事件名 */
    numeratorEventName: z.string().min(1).max(128).nullable().optional(),
    denominatorEventName: z.string().min(1).max(128).nullable().optional(),
    dedupKey: z.enum(ANALYTICS_METRIC_DEDUP_KEYS).default('event'),
    source: z.enum(ANALYTICS_EVENT_SOURCES).nullable().optional(),
    filters: z.array(analyticsSegmentPropertyFilterSchema).max(10).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.metricType === 'ratio') {
      if (!value.numeratorEventName)
        ctx.addIssue({ code: 'custom', path: ['numeratorEventName'], message: '比率指标必须填写分子事件' });
      if (!value.denominatorEventName)
        ctx.addIssue({ code: 'custom', path: ['denominatorEventName'], message: '比率指标必须填写分母事件' });
      return;
    }
    if (!value.eventName) ctx.addIssue({ code: 'custom', path: ['eventName'], message: '指标必须填写事件名' });
    if (value.metricType === 'sum' || value.metricType === 'avg') {
      if (!value.propertyKey)
        ctx.addIssue({ code: 'custom', path: ['propertyKey'], message: '求和 / 均值指标必须填写数值属性' });
    }
  });

export type AnalyticsMetricDefinition = z.infer<typeof analyticsMetricDefinitionSchema>;

export const analyticsMetricQuerySchema = z.object({
  definition: analyticsMetricDefinitionSchema,
  days: z.number().int().min(1).max(365).default(30),
  appId: z.string().max(64).optional(),
  environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
  siteId: z.number().int().positive().optional(),
});

export type AnalyticsMetricQueryInput = z.input<typeof analyticsMetricQuerySchema>;

// ─── 留存分析查询 ─────────────────────────────────────────────────────────────
export const analyticsRetentionModeSchema = z.enum(ANALYTICS_RETENTION_MODES);

export const analyticsRetentionPeriodTypeSchema = z.enum(ANALYTICS_RETENTION_PERIOD_TYPES);

export const retentionQuerySchema = z.object({
  // 上限按 periodType 在服务端二次收敛：周/月留存需要远超 60 天的回溯窗口
  days: z.number().int().min(1).max(ANALYTICS_RETENTION_MAX_DAYS).optional(),
  siteId: z.number().int().positive().optional(),
  appId: z.string().max(64).optional(),
  environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
  /** 队列进入事件（如注册）；留空 = 首访 */
  startEvent: z.string().min(1).max(128).optional(),
  /** 回访行为事件（如关键操作）；留空 = 任意事件 */
  returnEvent: z.string().min(1).max(128).optional(),
  mode: analyticsRetentionModeSchema.default('first_seen'),
  periodType: analyticsRetentionPeriodTypeSchema.default('day'),
  maxPeriods: z.number().int().min(1).max(ANALYTICS_RETENTION_MAX_PERIODS).optional(),
  comparison: analyticsComparisonSchema.default({ type: 'none' }),
});

// ─── 阶段 2：获客与归因报表 ───────────────────────────────────────────────────
export const analyticsAttributionModelSchema = z.enum(ANALYTICS_ATTRIBUTION_MODELS);

export const analyticsAcquisitionDimensionSchema = z.enum(ANALYTICS_ACQUISITION_DIMENSIONS);

export const analyticsAcquisitionQuerySchema = z.object({
  days: z.number().int().min(1).max(365).default(30),
  dimension: analyticsAcquisitionDimensionSchema.default('channel'),
  model: analyticsAttributionModelSchema.default('last_touch'),
  /** 转化事件名；留空则只看流量结构，不算转化 */
  conversionEvent: z.string().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

// ─── 阶段 2：图表下钻用户列表 ─────────────────────────────────────────────────
const analyticsDrillFunnelContextSchema = z
  .object({
    type: z.literal('funnel'),
    days: z.number().int().min(1).max(365).default(30),
    siteId: z.number().int().positive().optional(),
    appId: z.string().max(64).optional(),
    environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
    steps: z.array(funnelStepSchema).min(2).max(10),
    conversionWindowHours: z.number().int().min(1).max(720).default(72),
    comparison: analyticsComparisonSchema.default({ type: 'none' }),
    seriesKey: z.string().max(256).optional(),
    stepIndex: z.number().int().min(0).max(9),
    outcome: z.enum(ANALYTICS_DRILL_FUNNEL_OUTCOMES),
  })
  .refine((ctx) => ctx.stepIndex < ctx.steps.length, { message: 'stepIndex 超出漏斗步骤范围' })
  // 首步没有「上一步」，流失口径无从定义；放行会静默返回空列表，用户以为没人流失
  .refine((ctx) => !(ctx.outcome === 'dropped' && ctx.stepIndex === 0), { message: '首步不存在流失用户' });

const analyticsDrillRetentionContextSchema = z.object({
  type: z.literal('retention'),
  days: z.number().int().min(1).max(ANALYTICS_RETENTION_MAX_DAYS).optional(),
  siteId: z.number().int().positive().optional(),
  appId: z.string().max(64).optional(),
  environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
  startEvent: z.string().min(1).max(128).optional(),
  returnEvent: z.string().min(1).max(128).optional(),
  mode: analyticsRetentionModeSchema.default('first_seen'),
  periodType: analyticsRetentionPeriodTypeSchema.default('day'),
  comparison: analyticsComparisonSchema.default({ type: 'none' }),
  seriesKey: z.string().max(256).optional(),
  cohortDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodIndex: z
    .number()
    .int()
    .min(0)
    .max(ANALYTICS_RETENTION_MAX_PERIODS - 1),
  outcome: z.enum(ANALYTICS_DRILL_RETENTION_OUTCOMES),
});

export const analyticsDrillUsersSchema = z.object({
  context: z.discriminatedUnion('type', [analyticsDrillFunnelContextSchema, analyticsDrillRetentionContextSchema]),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(ANALYTICS_DRILL_PAGE_SIZE_MAX).default(20),
});

/**
 * 下钻定位坐标（客户端形态）：由「分析上下文」+「图表坐标」共同确定一个用户集合。
 * 上下文字段必须与产生该图表的查询一致，否则下钻出的人群与图上数字对不上。
 */
export type AnalyticsDrillContext = z.input<typeof analyticsDrillUsersSchema>['context'];

export type AnalyticsDrillUsersInput = z.input<typeof analyticsDrillUsersSchema>;

// ─── 从分析结果冻结分群 ───────────────────────────────────────────────────────
export const createFrozenSegmentSchema = z
  .object({
    name: z.string().min(1).max(128),
    description: z.string().max(1000).nullable().optional(),
    sourceType: z.enum(['funnel', 'retention']),
    context: analyticsDrillUsersSchema.shape.context,
  })
  .superRefine((value, ctx) => {
    if (value.context.type !== value.sourceType) {
      ctx.addIssue({ code: 'custom', path: ['sourceType'], message: '冻结来源与分析上下文不一致' });
    }
    if (value.context.comparison.type !== 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['context', 'comparison'],
        message: '暂不支持按对比序列冻结分群，请切换到整体序列',
      });
    }
  });

export type CreateFrozenSegmentInput = z.infer<typeof createFrozenSegmentSchema>;

// ─── 行为中心阶段 1：通用事件分析工作台 ────────────────────────────────────────
export const analyticsEventQuerySchema = z
  .object({
    /** 自定义区间起止日（YYYY-MM-DD），优先于 days */
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    /** 未提供 startDate/endDate 时，最近 N 天，默认 30 */
    days: z.number().int().min(1).max(365).default(30),
    /** 事件名过滤（最多 20 个，OR 语义） */
    eventNames: z.array(z.string().min(1).max(128)).max(20).optional(),
    source: z.enum(ANALYTICS_EVENT_SOURCES).optional(),
    siteId: z.number().int().positive().optional(),
    appId: z.string().max(64).optional(),
    environment: z.enum(ANALYTICS_ENVIRONMENTS).optional(),
    deviceType: z.enum(ANALYTICS_DEVICE_TYPES).optional(),
    /** 事件属性过滤（最多 10 条，AND 语义） */
    propertyFilters: z.array(analyticsSegmentPropertyFilterSchema).max(10).optional(),
    /** 仅统计指定分群内成员 */
    segmentId: z.number().int().positive().optional(),
    /** 分组维度（1~2 维，来自白名单） */
    groupBy: z.array(z.enum(ANALYTICS_EVENT_QUERY_GROUP_BY_FIELDS)).min(1).max(2).default(['date']),
    metric: z.enum(ANALYTICS_EVENT_QUERY_METRICS).default('events'),
    /** 数值属性 key，与属性过滤共用白名单正则，杜绝 jsonb 路径注入 */
    metricProperty: z
      .string()
      .regex(ANALYTICS_PROPERTY_KEY_PATTERN, '属性 key 只允许字母数字下划线点横线，长度 1~64')
      .optional(),
    page: z.number().int().min(1).default(1),
    pageSize: z.number().int().min(1).max(200).default(20),
  })
  .refine(
    // 缺 metricProperty 时若静默退化成事件计数，用户会拿着「事件次数」当成「金额求和」读
    (input) => !analyticsMetricRequiresProperty(input.metric) || !!input.metricProperty,
    { message: '该指标需要指定数值属性字段', path: ['metricProperty'] },
  );

/** 事件分析查询（客户端形态：带默认值的字段可省略） */
export type AnalyticsEventQueryInput = z.input<typeof analyticsEventQuerySchema>;
/** 解析后的事件分析查询（page / pageSize 已补默认值），服务层入参类型 */
export type AnalyticsEventQuery = z.infer<typeof analyticsEventQuerySchema>;

export const sourceMapUploadSchema = z.object({
  release: z.string().min(1).max(64),
  fileName: z.string().min(1).max(256),
  content: z
    .string()
    .min(1)
    .max(SOURCE_MAP_MAX_BYTES)
    .refine(
      (value) => new TextEncoder().encode(value).byteLength <= SOURCE_MAP_MAX_BYTES,
      'Source Map 超出 20MB 大小限制',
    ),
});

export type UpdateErrorGroupInput = z.infer<typeof updateErrorGroupSchema>;

export type CreateErrorAlertRuleInput = z.infer<typeof createErrorAlertRuleSchema>;

export type UpdateErrorAlertRuleInput = z.infer<typeof updateErrorAlertRuleSchema>;

export type CreateAnalyticsEventMetaInput = z.infer<typeof createAnalyticsEventMetaSchema>;

export type UpdateAnalyticsEventMetaInput = z.infer<typeof updateAnalyticsEventMetaSchema>;

export type CreateAnalyticsEventOverrideInput = z.infer<typeof createAnalyticsEventOverrideSchema>;

export type UpdateAnalyticsEventOverrideInput = z.infer<typeof updateAnalyticsEventOverrideSchema>;

export type CreateAnalyticsSiteInput = z.infer<typeof createAnalyticsSiteSchema>;

export type UpdateAnalyticsSiteInput = z.infer<typeof updateAnalyticsSiteSchema>;

export type CreateAnalyticsExperimentInput = z.infer<typeof createAnalyticsExperimentSchema>;

export type UpdateAnalyticsExperimentInput = z.infer<typeof updateAnalyticsExperimentSchema>;

export type CreateAnalyticsUserSegmentInput = z.infer<typeof createAnalyticsUserSegmentSchema>;

export type UpdateAnalyticsUserSegmentInput = z.infer<typeof updateAnalyticsUserSegmentSchema>;

export type CreateAnalyticsCampaignInput = z.infer<typeof createAnalyticsCampaignSchema>;

export type UpdateAnalyticsCampaignInput = z.infer<typeof updateAnalyticsCampaignSchema>;

/** 留存查询（客户端形态：带默认值的字段可省略） */
export type RetentionQueryInput = z.input<typeof retentionQuerySchema>;

/** 获客报表查询（客户端形态） */
export type AnalyticsAcquisitionQueryInput = z.input<typeof analyticsAcquisitionQuerySchema>;

export type SourceMapUploadInput = z.infer<typeof sourceMapUploadSchema>;
