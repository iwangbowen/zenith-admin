import * as z from 'zod';
import {
  auditFieldsSchema,
  batchIdsBody,
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
  idQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import type { Permission } from '../../core/permissions';
import { OPEN_WEBHOOK_DELIVERY_STATUSES, OPEN_WEBHOOK_SIGN_MODES } from '../constants';
import { createAppWebhookSchema, updateAppWebhookSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 应用级 Webhook 订阅 */
export const appWebhookSubscriptionSchema = z
  .object({
    id: z.int(),
    clientId: z.string().nullable().meta({ description: '所属应用 client_id；系统内部订阅为 null' }),
    tenantId: z.int().nullable(),
    name: z.string(),
    url: z.string().meta({ example: 'https://example.com/webhook' }),
    signMode: z.enum(OPEN_WEBHOOK_SIGN_MODES),
    events: z.array(z.string()).meta({ description: '订阅事件；空数组 = 全部非支付事件' }),
    headers: z.record(z.string(), z.string()).nullable(),
    status: entityStatusSchema,
    hasSecret: z.boolean().meta({ description: '是否已配置签名密钥' }),
    secretMasked: z.string().nullable().meta({ description: '密钥掩码；未配置为 null' }),
    lastDeliveryAt: z.string().nullable(),
    consecutiveFailures: z.int(),
    autoDisabledAt: z.string().nullable().meta({ description: '连续失败触发自动停用的时间' }),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'AppWebhookSubscription' });

export type AppWebhookSubscription = z.infer<typeof appWebhookSubscriptionSchema>;

/** 创建时一次性返回明文 secret（signMode=none 时为空串） */
export const appWebhookSubscriptionCreatedSchema = appWebhookSubscriptionSchema
  .extend({
    secret: z.string(),
  })
  .meta({ id: 'AppWebhookSubscriptionCreated' });

export type AppWebhookSubscriptionCreated = z.infer<typeof appWebhookSubscriptionCreatedSchema>;

/** 重置签名密钥时一次性返回明文 secret */
export const appWebhookSecretResultSchema = z
  .object({
    id: z.int(),
    secret: z.string(),
  })
  .meta({ id: 'AppWebhookSecretResult' });

export type AppWebhookSecretResult = z.infer<typeof appWebhookSecretResultSchema>;

/** Webhook 投递记录 */
export const appWebhookDeliverySchema = z
  .object({
    id: z.int(),
    subscriptionId: z.int(),
    clientId: z.string().nullable(),
    tenantId: z.int().nullable(),
    eventType: z.string().meta({ example: 'app.test' }),
    eventId: z.string(),
    status: z.enum(OPEN_WEBHOOK_DELIVERY_STATUSES),
    attempt: z.int(),
    requestUrl: z.string().nullable(),
    responseStatus: z.int().nullable(),
    responseBody: z.string().nullable(),
    errorMessage: z.string().nullable(),
    durationMs: z.int().nullable(),
    nextRetryAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'AppWebhookDelivery' });

export type AppWebhookDelivery = z.infer<typeof appWebhookDeliverySchema>;

/** 测试投递 / 手动重试触发的投递记录 */
export const appWebhookDeliveryActionSchema = z
  .object({
    deliveryId: z.int(),
  })
  .meta({ id: 'AppWebhookDeliveryAction' });

export type AppWebhookDeliveryAction = z.infer<typeof appWebhookDeliveryActionSchema>;

export const appWebhookBatchRetryResultSchema = z
  .object({
    scheduled: z.int().meta({ description: '实际加入重试队列的投递数' }),
  })
  .meta({ id: 'AppWebhookBatchRetryResult' });

export type AppWebhookBatchRetryResult = z.infer<typeof appWebhookBatchRetryResultSchema>;

/** 事件类型元数据（供订阅界面选择） */
export const openWebhookEventMetaSchema = z
  .object({
    code: z.string(),
    label: z.string(),
  })
  .meta({ id: 'OpenWebhookEventMeta' });

export type OpenWebhookEventMeta = z.infer<typeof openWebhookEventMetaSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const appWebhookSortFields = ['name', 'lastDeliveryAt'] as const;

export const appWebhookListQuery = paginationQuery.extend({
  sortBy: z.enum(appWebhookSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  clientId: z.string().optional(),
  status: entityStatusQuery,
  keyword: keywordQuery('名称 / 回调地址'),
});

export const appWebhookDeliveryListQuery = paginationQuery.extend({
  subscriptionId: idQuery(),
  clientId: z.string().optional(),
  status: queryEnum(OPEN_WEBHOOK_DELIVERY_STATUSES),
  eventType: z.string().optional(),
});

/** Webhook 契约组的访问要求：`view` 为只读权限码，`manage` 为管理权限码（读操作二者任一即可） */
export interface AppWebhookAccess {
  readonly view: Permission;
  readonly manage: Permission;
}

/**
 * Webhook 订阅管理契约组。同一订阅模型在开放平台（全部事件）与支付中心（仅支付 / 退款事件）
 * 各挂一份，路径根、文档标签、权限码与审计 module 不同、操作完全一致，由此函数生成。
 */
export function defineAppWebhookContract(
  basePath: string,
  tags: readonly string[],
  access: AppWebhookAccess,
  auditModule: string,
) {
  const read = { permission: [access.view, access.manage] } as const;
  const manage = { permission: access.manage } as const;
  const commandPrefix = basePath === '/api/payment/webhooks' ? 'payment.webhooks' : 'open-platform.app-webhooks';
  return defineContract(
    basePath,
    {
      list: op.get('/', {
        access: read,
        query: appWebhookListQuery,
        response: paginated(appWebhookSubscriptionSchema),
        summary: '获取 Webhook 订阅列表',
      }),
      events: op.get('/events', {
        access: read,
        response: z.array(openWebhookEventMetaSchema),
        summary: '获取可订阅的事件类型',
      }),
      deliveries: op.get('/deliveries', {
        access: read,
        query: appWebhookDeliveryListQuery,
        response: paginated(appWebhookDeliverySchema),
        summary: '获取投递日志列表',
      }),
      batchRetryDeliveries: op.post('/deliveries/batch-retry', {
        command: {
          type: 'open-platform.app-webhooks.batch-retry-deliveries',
          execution: 'sync',
          idempotency: 'required',
          maxExecutionMs: 2000,
        },
        access: manage,
        audit: '批量重试 Webhook 投递',
        body: batchIdsBody,
        response: appWebhookBatchRetryResultSchema,
        summary: '批量重试失败投递',
      }),
      deliveryDetail: op.get('/deliveries/{id}', {
        access: read,
        params: idParam,
        response: appWebhookDeliverySchema,
        summary: '获取投递详情',
      }),
      retryDelivery: op.post('/deliveries/{id}/retry', {
        command: {
          type: 'open-platform.app-webhooks.retry-delivery',
          execution: 'sync',
          idempotency: 'required',
          maxExecutionMs: 2000,
        },
        access: manage,
        audit: '重试 Webhook 投递',
        params: idParam,
        response: appWebhookDeliveryActionSchema,
        summary: '重试投递',
      }),
      create: op.post('/', {
        command: {
          type: 'open-platform.app-webhooks.create',
          execution: 'sync',
          idempotency: 'required',
          maxExecutionMs: 2000,
        },
        access: manage,
        audit: { description: '创建 Webhook 订阅', recordResponseBody: false },
        body: createAppWebhookSchema,
        response: appWebhookSubscriptionCreatedSchema,
        summary: '创建 Webhook 订阅（secret 仅返回一次）',
      }),
      detail: op.get('/{id}', {
        access: read,
        params: idParam,
        response: appWebhookSubscriptionSchema,
        summary: '获取 Webhook 订阅详情',
      }),
      update: op.put('/{id}', {
        command: {
          type: 'open-platform.app-webhooks.update',
          execution: 'sync',
          idempotency: 'required',
          maxExecutionMs: 2000,
        },
        access: manage,
        audit: '更新Webhook 订阅',
        params: idParam,
        body: updateAppWebhookSchema,
        response: appWebhookSubscriptionSchema,
        summary: '更新 Webhook 订阅',
      }),
      regenerateSecret: op.post('/{id}/regenerate-secret', {
        command: {
          type: 'open-platform.app-webhooks.regenerate-secret',
          execution: 'sync',
          idempotency: 'required',
          maxExecutionMs: 2000,
        },
        access: manage,
        audit: { description: '重置 Webhook 密钥', recordResponseBody: false },
        params: idParam,
        response: appWebhookSecretResultSchema,
        summary: '重置签名密钥（仅返回一次）',
      }),
      test: op.post('/{id}/test', {
        command: { type: `${commandPrefix}.test`, execution: 'durable', idempotency: 'required' },
        access: manage,
        audit: '发送 Webhook 测试',
        params: idParam,
        response: appWebhookDeliveryActionSchema,
        summary: '发送测试投递',
      }),
      remove: op.delete('/{id}', {
        command: {
          type: 'open-platform.app-webhooks.remove',
          execution: 'sync',
          idempotency: 'required',
          maxExecutionMs: 2000,
        },
        access: manage,
        audit: '删除Webhook 订阅',
        params: idParam,
        summary: '删除 Webhook 订阅',
      }),
    },
    { tags, auditModule },
  );
}

export type AppWebhookContract = ReturnType<typeof defineAppWebhookContract>;

/** 开放平台 Webhook：全部可订阅事件 */
export const appWebhookContract = defineAppWebhookContract(
  '/api/app-webhooks',
  ['AppWebhooks'],
  { view: 'open:webhook:view', manage: 'open:webhook:manage' },
  '开放平台-Webhook',
);

/** 支付中心 Webhook：同一订阅模型限定在支付 / 退款事件域 */
export const paymentWebhookContract = defineAppWebhookContract(
  '/api/payment/webhooks',
  ['支付中心-Webhook'],
  { view: 'payment:webhook:list', manage: 'payment:webhook:manage' },
  '支付中心-Webhook',
);
