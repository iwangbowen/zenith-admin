import * as z from 'zod';
import { idParam } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { isRootRelativePath } from '../../core/url';
import { IDENTITY_PROVIDER_TYPES } from '../constants';
import { enterpriseLdapLoginSchema, enterpriseOidcCallbackSchema, enterpriseSamlExchangeSchema } from '../validation';
import { sessionLoginResultSchema } from './auth';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 登录页展示的企业身份源入口（不含任何凭据） */
export const tenantIdentityProviderSummarySchema = z
  .object({
    id: z.int(),
    name: z.string(),
    code: z.string(),
    type: z.enum(IDENTITY_PROVIDER_TYPES),
  })
  .meta({ id: 'TenantIdentityProviderSummary' });

export type TenantIdentityProviderSummary = z.infer<typeof tenantIdentityProviderSummarySchema>;

export const enterpriseIdentityDiscoverySchema = z
  .object({
    tenantCode: z.string().nullable().optional(),
    providers: z.array(tenantIdentityProviderSummarySchema),
  })
  .meta({ id: 'EnterpriseIdentityDiscovery' });

export type EnterpriseIdentityDiscovery = z.infer<typeof enterpriseIdentityDiscoverySchema>;

export const enterpriseAuthUrlSchema = z
  .object({
    authUrl: z.string(),
    state: z.string().nullable(),
  })
  .meta({ id: 'EnterpriseAuthUrl' });

export type EnterpriseAuthUrl = z.infer<typeof enterpriseAuthUrlSchema>;

/**
 * 企业登录结果：登录态 / MFA 挑战 / 会话冲突 + 发起登录时携带的回跳地址。
 * 不含密码登录的验证码挑战分支：企业 LDAP 没有验证码环节，失败防护只对失败的那个来源做节流。
 */
export const enterpriseLoginResultSchema = z
  .object({
    loginResult: sessionLoginResultSchema,
    redirectTo: z.string().nullable().optional(),
  })
  .meta({ id: 'EnterpriseLoginResult' });

export type EnterpriseLoginResult = z.infer<typeof enterpriseLoginResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const enterpriseDiscoveryQuery = z.object({
  tenantCode: z.string().max(50).optional(),
});

export const enterpriseAuthUrlQuery = enterpriseDiscoveryQuery.extend({
  redirect: z
    .string()
    .max(512)
    .refine(isRootRelativePath, '登录后跳转地址必须是站内相对路径')
    .optional()
    .meta({ description: '登录成功后的回跳地址（仅站内相对路径）' }),
});

/**
 * 企业身份源登录（公开端点）。SAML ACS 端点为 IdP 表单回调并 302 重定向到前端，
 * 不是 JSON 协议，由路由文件单独声明。
 */
export const enterpriseAuthContract = defineContract(
  '/api/auth/enterprise',
  {
    providers: op.get('/providers', {
      query: enterpriseDiscoveryQuery,
      response: enterpriseIdentityDiscoverySchema,
      summary: '发现企业身份源',
      public: true,
    }),
    authUrl: op.get('/{id}', {
      params: idParam,
      query: enterpriseAuthUrlQuery,
      response: enterpriseAuthUrlSchema,
      summary: '获取企业身份源授权链接',
      public: true,
    }),
    callback: op.post('/callback', {
      command: { type: 'identity.auth.enterprise.callback', execution: 'sync', idempotency: 'protocol' },
      body: enterpriseOidcCallbackSchema,
      response: enterpriseLoginResultSchema,
      summary: '企业 OIDC 登录回调',
      public: true,
    }),
    ldapLogin: op.post('/ldap/login', {
      command: { type: 'identity.auth.enterprise.ldap-login', execution: 'sync', idempotency: 'protocol' },
      body: enterpriseLdapLoginSchema,
      response: enterpriseLoginResultSchema,
      summary: '企业 LDAP/AD 登录',
      public: true,
    }),
    samlExchange: op.post('/saml/exchange', {
      command: { type: 'identity.auth.enterprise.saml-exchange', execution: 'sync', idempotency: 'protocol' },
      body: enterpriseSamlExchangeSchema,
      response: enterpriseLoginResultSchema,
      summary: '兑换企业 SAML 登录票据',
      public: true,
    }),
  },
  { tags: ['EnterpriseAuth'] },
);
