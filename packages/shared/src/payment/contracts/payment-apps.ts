import * as z from 'zod';
import {
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { PAYMENT_APP_ENVIRONMENTS } from '../constants';
import { createPaymentAppSchema, updatePaymentAppSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 支付应用（App 维度）：外部身份由开放平台客户端管理，这里只维护支付渠道路由 */
export const paymentAppSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    openClientId: z.int(),
    openClientKey: z.string(),
    openClientName: z.string(),
    environment: z.enum(PAYMENT_APP_ENVIRONMENTS),
    status: entityStatusSchema,
    wechatConfigId: z.int().nullable().optional(),
    wechatConfigName: z.string().nullable().optional(),
    alipayConfigId: z.int().nullable().optional(),
    alipayConfigName: z.string().nullable().optional(),
    unionpayConfigId: z.int().nullable().optional(),
    unionpayConfigName: z.string().nullable().optional(),
    remark: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'PaymentApp' });

export type PaymentApp = z.infer<typeof paymentAppSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const paymentAppSortFields = ['name', 'createdAt'] as const;

export const paymentAppListQuery = paginationQuery.extend({
  sortBy: z.enum(paymentAppSortFields).optional().meta({ description: '排序字段，默认按应用 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery(),
  status: entityStatusQuery,
});

export const paymentAppContract = defineContract(
  '/api/payment/apps',
  {
    list: op.get('/', {
      access: { permission: 'payment:app:list' },
      query: paymentAppListQuery,
      response: paginated(paymentAppSchema),
      summary: '支付应用列表',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'payment:app:list' },
      params: idParam,
      response: paymentAppSchema,
      summary: '支付应用详情',
    }),
    create: op.post('/', {
      command: { type: 'payment.apps.create', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'payment:app:manage' },
      audit: '新增支付应用',
      body: createPaymentAppSchema,
      response: paymentAppSchema,
      summary: '新增支付应用',
    }),
    update: op.put('/{id}', {
      command: { type: 'payment.apps.update', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'payment:app:manage' },
      audit: '编辑支付应用',
      params: idParam,
      body: updatePaymentAppSchema,
      response: paymentAppSchema,
      summary: '编辑支付应用',
    }),
    remove: op.delete('/{id}', {
      command: { type: 'payment.apps.remove', execution: 'sync', idempotency: 'required', maxExecutionMs: 2000 },
      access: { permission: 'payment:app:manage' },
      audit: '删除支付应用',
      params: idParam,
      summary: '删除支付应用',
    }),
  },
  { auditModule: '支付中心', tags: ['支付中心-应用'] },
);
