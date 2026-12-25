import * as z from 'zod';
import {
  auditFieldsSchema,
  entityStatusQuery,
  entityStatusSchema,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { SAML_NAME_ID_FORMATS } from '../constants';
import {
  createSamlServiceProviderSchema,
  importSamlSpMetadataSchema,
  updateSamlServiceProviderSchema,
} from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

export const samlServiceProviderSchema = z
  .object({
    id: z.int(),
    tenantId: z.int().nullable(),
    name: z.string(),
    code: z.string(),
    entityId: z.string(),
    acsUrls: z.array(z.string()),
    sloUrl: z.string().nullable(),
    nameIdFormat: z.enum(SAML_NAME_ID_FORMATS),
    attributeMapping: z.record(z.string(), z.string()),
    status: entityStatusSchema,
    remark: z.string().nullable(),
    ...auditFieldsSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'SamlServiceProvider' });

export type SamlServiceProvider = z.infer<typeof samlServiceProviderSchema>;

export const samlIdpAuthorizeInputSchema = z.object({
  ticket: z.string().min(1).max(128),
});

export const samlIdpAuthorizeResponseSchema = z
  .object({
    acsUrl: z.string(),
    samlResponse: z.string(),
    relayState: z.string().nullable(),
  })
  .meta({ id: 'SamlIdpAuthorizeResponse' });

export type SamlIdpAuthorizeResponse = z.infer<typeof samlIdpAuthorizeResponseSchema>;

export const samlIdpLogoutRespondSchema = z
  .object({
    sloUrl: z.string(),
    samlResponse: z.string(),
    relayState: z.string().nullable(),
  })
  .meta({ id: 'SamlIdpLogoutResponse' });

export type SamlIdpLogoutResponse = z.infer<typeof samlIdpLogoutRespondSchema>;

export const samlServiceProviderListQuery = paginationQuery.extend({
  keyword: keywordQuery('名称 / 编码 / EntityID'),
  status: entityStatusQuery,
});

export const samlIdpContract = defineContract(
  '/api/saml/idp',
  {
    list: op.get('/service-providers', {
      access: { permission: 'system:oauth2-apps:view' },
      query: samlServiceProviderListQuery,
      response: paginated(samlServiceProviderSchema),
      summary: '获取 SAML 服务提供方列表',
    }),
    detail: op.get('/service-providers/{id}', {
      access: { permission: 'system:oauth2-apps:view' },
      params: idParam,
      response: samlServiceProviderSchema,
      summary: '获取 SAML 服务提供方详情',
    }),
    create: op.post('/service-providers', {
      command: {
        type: 'open-platform.saml.idp.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:oauth2-apps:manage' },
      audit: '创建 SAML 服务提供方',
      body: createSamlServiceProviderSchema,
      response: samlServiceProviderSchema,
      summary: '创建 SAML 服务提供方',
    }),
    importMetadata: op.post('/service-providers/import-metadata', {
      command: {
        type: 'open-platform.saml.idp.import-metadata',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:oauth2-apps:manage' },
      audit: '导入 SAML SP Metadata',
      body: importSamlSpMetadataSchema,
      response: samlServiceProviderSchema,
      summary: '从 SP Metadata XML 导入 SAML 服务提供方',
    }),
    update: op.put('/service-providers/{id}', {
      command: {
        type: 'open-platform.saml.idp.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:oauth2-apps:manage' },
      audit: '更新 SAML 服务提供方',
      params: idParam,
      body: updateSamlServiceProviderSchema,
      response: samlServiceProviderSchema,
      summary: '更新 SAML 服务提供方',
    }),
    remove: op.delete('/service-providers/{id}', {
      command: {
        type: 'open-platform.saml.idp.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:oauth2-apps:manage' },
      audit: '删除 SAML 服务提供方',
      params: idParam,
      summary: '删除 SAML 服务提供方',
    }),
    authorize: op.post('/authorize', {
      command: { type: 'open-platform.saml.idp.authorize', execution: 'sync', idempotency: 'protocol' },
      access: 'authenticated',
      body: samlIdpAuthorizeInputSchema,
      response: samlIdpAuthorizeResponseSchema,
      summary: '基于已登录会话签发 SAML Response',
    }),
    logoutRespond: op.post('/slo/respond', {
      command: { type: 'open-platform.saml.idp.logout-respond', execution: 'sync', idempotency: 'protocol' },
      public: true,
      body: samlIdpAuthorizeInputSchema,
      response: samlIdpLogoutRespondSchema,
      summary: '基于一次性 SLO ticket 生成签名 LogoutResponse',
    }),
  },
  { auditModule: 'SAML 服务提供方', tags: ['SamlIdp'] },
);
