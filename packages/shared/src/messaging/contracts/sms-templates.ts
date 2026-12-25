import * as z from 'zod';
import {
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { SMS_PROVIDERS, SMS_PROVIDER_OPTIONS } from '../constants';
import { createSmsTemplateSchema, updateSmsTemplateSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const smsTemplateSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    code: z.string().meta({ example: 'login_code' }),
    templateCode: z.string().meta({ description: '服务商侧模板 ID' }),
    signName: z.string().nullable(),
    content: z.string(),
    variables: z.string().nullable().meta({ description: '模板变量说明（逗号分隔）' }),
    provider: z.enum(SMS_PROVIDERS),
    status: entityStatusSchema,
    remark: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'SmsTemplate' });

export type SmsTemplate = z.infer<typeof smsTemplateSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const smsTemplateSortFields = ['name', 'createdAt'] as const;

export const smsTemplateListQuery = paginationQuery.extend({
  sortBy: z.enum(smsTemplateSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  keyword: keywordQuery('名称 / 编码'),
  provider: queryEnum(SMS_PROVIDERS, { options: SMS_PROVIDER_OPTIONS }),
  status: entityStatusQuery,
});

export const smsTemplateContract = defineContract(
  '/api/sms-templates',
  {
    list: op.get('/', {
      access: { permission: 'system:sms-template:list' },
      query: smsTemplateListQuery,
      response: paginated(smsTemplateSchema),
      summary: '短信模板列表',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'system:sms-template:list' },
      params: idParam,
      response: smsTemplateSchema,
      summary: '获取短信模板详情',
    }),
    create: op.post('/', {
      command: {
        type: 'messaging.sms-templates.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:sms-template:create' },
      audit: '创建短信模板',
      body: createSmsTemplateSchema,
      response: smsTemplateSchema,
      summary: '创建短信模板',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'messaging.sms-templates.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:sms-template:update' },
      audit: '更新短信模板',
      params: idParam,
      body: updateSmsTemplateSchema,
      response: smsTemplateSchema,
      summary: '更新短信模板',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'messaging.sms-templates.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:sms-template:delete' },
      audit: '删除短信模板',
      params: idParam,
      summary: '删除短信模板',
    }),
  },
  { auditModule: '短信模板', tags: ['SmsTemplates'] },
);
