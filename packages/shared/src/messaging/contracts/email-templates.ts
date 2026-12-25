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
import { createEmailTemplateSchema, updateEmailTemplateSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const emailTemplateSchema = z
  .object({
    id: z.int(),
    name: z.string(),
    code: z.string().meta({ example: 'welcome' }),
    subject: z.string(),
    content: z.string(),
    variables: z.string().nullable().meta({ description: '模板变量说明（逗号分隔）' }),
    status: entityStatusSchema,
    remark: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'EmailTemplate' });

export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const emailTemplateSortFields = ['name', 'createdAt'] as const;

export const emailTemplateListQuery = paginationQuery.extend({
  sortBy: z.enum(emailTemplateSortFields).optional().meta({ description: '排序字段' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向' }),
  keyword: keywordQuery('名称 / 编码'),
  status: entityStatusQuery,
});

export const emailTemplateContract = defineContract(
  '/api/email-templates',
  {
    list: op.get('/', {
      access: { permission: 'system:email-template:list' },
      query: emailTemplateListQuery,
      response: paginated(emailTemplateSchema),
      summary: '邮件模板列表',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'system:email-template:list' },
      params: idParam,
      response: emailTemplateSchema,
      summary: '获取邮件模板详情',
    }),
    create: op.post('/', {
      command: {
        type: 'messaging.email-templates.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:email-template:create' },
      audit: '创建邮件模板',
      body: createEmailTemplateSchema,
      response: emailTemplateSchema,
      summary: '创建邮件模板',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'messaging.email-templates.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:email-template:update' },
      audit: '更新邮件模板',
      params: idParam,
      body: updateEmailTemplateSchema,
      response: emailTemplateSchema,
      summary: '更新邮件模板',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'messaging.email-templates.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:email-template:delete' },
      audit: '删除邮件模板',
      params: idParam,
      summary: '删除邮件模板',
    }),
  },
  { auditModule: '邮件模板', tags: ['EmailTemplates'] },
);
