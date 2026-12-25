import * as z from 'zod';
import { dateRangeQuery, idParam, idQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_DECISIONS,
  NOTIFICATION_EVENT_GROUPS,
  NOTIFICATION_RECIPIENT_TYPES,
  NOTIFICATION_SEVERITIES,
} from '../constants';
import {
  resetNotificationOverrideSchema,
  saveNotificationOverrideSchema,
  testFireNotificationSchema,
} from '../validation';

// ─── 实体：策略中心的事件行（目录信息 + 当前作用域的覆盖） ─────────────────────

export const notificationPolicyChannelSchema = z
  .object({
    channel: z.enum(NOTIFICATION_CHANNELS),
    available: z.boolean(),
    defaultEnabled: z.boolean().meta({ description: '租户视图 = 平台覆盖 ?? 事件默认；平台视图 = 事件默认' }),
    defaultLocked: z.boolean().meta({ description: '当前作用域未覆盖时继承的渠道锁定状态' }),
    override: z
      .object({ enabled: z.boolean(), locked: z.boolean() })
      .nullable()
      .meta({ description: '当前作用域的覆盖；null = 未覆盖' }),
  })
  .meta({ id: 'NotificationPolicyChannel' });

export type NotificationPolicyChannel = z.infer<typeof notificationPolicyChannelSchema>;

export const notificationPolicyEventSchema = z
  .object({
    key: z.string(),
    group: z.enum(NOTIFICATION_EVENT_GROUPS),
    groupLabel: z.string(),
    label: z.string(),
    description: z.string().optional(),
    severity: z.enum(NOTIFICATION_SEVERITIES),
    mandatory: z.boolean(),
    bypassQuietHours: z.boolean(),
    channels: z.array(notificationPolicyChannelSchema),
  })
  .meta({ id: 'NotificationPolicyEvent' });

export type NotificationPolicyEvent = z.infer<typeof notificationPolicyEventSchema>;

/** 派发日志（含抑制归因） */
export const notificationDispatchSchema = z
  .object({
    id: z.int(),
    outboxId: z.int().nullable(),
    eventKey: z.string(),
    eventLabel: z.string().meta({ description: '事件名；事件已下线时回落为 eventKey' }),
    recipientType: z.enum(NOTIFICATION_RECIPIENT_TYPES),
    recipientId: z.int().nullable(),
    recipientName: z.string().nullable().meta({ description: 'user 主体的昵称 / 用户名' }),
    recipientAddress: z.string().nullable(),
    channel: z.enum(NOTIFICATION_CHANNELS),
    decision: z.enum(NOTIFICATION_DECISIONS),
    reasonCode: z.string().nullable(),
    reasonDetail: z.string().nullable(),
    providerMsgId: z.string().nullable(),
    tenantId: z.int().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'NotificationDispatch' });

export type NotificationDispatch = z.infer<typeof notificationDispatchSchema>;

export const notificationDispatchContentSchema = z
  .discriminatedUnion('status', [
    z.object({
      status: z.literal('available'),
      source: z.enum(['original', 'preview']),
      title: z.string(),
      content: z.string(),
      format: z.enum(['text', 'html']),
    }),
    z.object({ status: z.literal('unavailable') }),
  ])
  .meta({ id: 'NotificationDispatchContent' });

export type NotificationDispatchContent = z.infer<typeof notificationDispatchContentSchema>;

export const notificationOutboxSchema = z
  .object({
    id: z.int(),
    eventKey: z.string(),
    status: z.string(),
    link: z.string().nullable(),
    attempts: z.int(),
    lastError: z.string().nullable(),
    scheduledAt: z.string().nullable(),
    tenantId: z.int().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'NotificationOutbox' });
export type NotificationOutbox = z.infer<typeof notificationOutboxSchema>;

export const notificationTestFireResultSchema = z
  .object({
    outboxId: z.int().nullable().meta({ description: '写入的 outbox 记录 ID；事件被整体抑制时为 null' }),
  })
  .meta({ id: 'NotificationTestFireResult' });

export type NotificationTestFireResult = z.infer<typeof notificationTestFireResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const notificationDispatchListQuery = paginationQuery.extend({
  eventKey: z.string().optional(),
  channel: queryEnum(NOTIFICATION_CHANNELS),
  decision: queryEnum(NOTIFICATION_DECISIONS),
  recipientType: queryEnum(NOTIFICATION_RECIPIENT_TYPES),
  recipientId: idQuery(),
  ...dateRangeQuery('派发时间'),
});

export const notificationPolicyContract = defineContract(
  '/api/notification-policies',
  {
    events: op.get('/events', {
      access: { permission: 'system:notify-policy:list' },
      response: z.array(notificationPolicyEventSchema),
      summary: '通知事件目录与当前作用域覆盖',
    }),
    saveOverride: op.put('/overrides', {
      command: {
        type: 'messaging.notification-policies.save-override',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:notify-policy:save' },
      audit: '保存通知策略覆盖',
      body: saveNotificationOverrideSchema,
      summary: '保存事件渠道覆盖',
    }),
    resetOverride: op.post('/overrides/reset', {
      command: {
        type: 'messaging.notification-policies.reset-override',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:notify-policy:save' },
      audit: '重置通知策略覆盖',
      body: resetNotificationOverrideSchema,
      summary: '重置事件渠道覆盖（恢复默认）',
    }),
    testFire: op.post('/test-fire', {
      access: { permission: 'system:notify-policy:test' },
      audit: '测试触发通知事件',
      body: testFireNotificationSchema,
      response: notificationTestFireResultSchema,
      summary: '测试触发事件（真实派发给当前管理员）',
      command: {
        type: 'notification.policies.test.fire.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    dispatches: op.get('/dispatches', {
      access: { permission: 'system:notify-policy:list' },
      query: notificationDispatchListQuery,
      response: paginated(notificationDispatchSchema),
      summary: '通知派发日志（含抑制归因）',
    }),
    dispatchContent: op.get('/dispatches/{id}/content', {
      access: { permission: 'system:notify-policy:list' },
      params: idParam,
      response: notificationDispatchContentSchema,
      summary: '查看单次通知投递的内容',
    }),
    outboxDetail: op.get('/outbox/{id}', {
      access: { permission: 'system:notify-policy:list' },
      params: idParam,
      response: notificationOutboxSchema,
      summary: '通知事件详情',
    }),
  },
  { auditModule: '通知策略', tags: ['NotificationPolicies'] },
);
