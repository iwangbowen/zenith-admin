import * as z from 'zod';
import { defineContract, op } from '../../core/contract';
import { OIDC_SIGNING_KEY_STATUSES } from '../constants';
import { oauth2AuthorizeSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 授权同意页所需的应用信息 */
export const oauth2AuthorizeInfoSchema = z
  .object({
    clientId: z.string(),
    name: z.string(),
    logoUrl: z.string().nullable(),
    description: z.string().nullable(),
    requestedScopes: z.array(z.string()),
    scopeDetails: z
      .array(
        z.object({
          code: z.string(),
          name: z.string(),
          description: z.string().nullable(),
          granted: z.boolean().meta({ description: '当前用户此前是否已授予该 scope' }),
        }),
      )
      .meta({ description: '每个申请 scope 的展示信息（取自 API Scope 表，缺失时回退到编码本身）' }),
    alreadyGranted: z.boolean().meta({ description: '申请的全部 scope 此前均已授予' }),
    consentRequired: z.boolean().meta({ description: '当前用户是否需要展示同意页' }),
    requiresPkce: z.boolean().meta({ description: '授权端点是否强制 PKCE' }),
  })
  .meta({ id: 'OAuth2AuthorizeInfo' });

export type OAuth2AuthorizeInfo = z.infer<typeof oauth2AuthorizeInfoSchema>;

/** 用户确认授权后的跳转地址（携带授权码与 state） */
export const oauth2AuthorizeResponseSchema = z
  .object({
    redirectUrl: z.string(),
  })
  .meta({ id: 'OAuth2AuthorizeResponse' });

export type OAuth2AuthorizeResponse = z.infer<typeof oauth2AuthorizeResponseSchema>;

// ─── RFC 协议端点的响应形状（顶层 JSON，无业务信封） ─────────────────────────
// /token、/token/revoke、/token/introspect、/userinfo 以 form-urlencoded 入参、不经契约 DSL，
// 这里只固定响应 schema 供服务端文档引用。

/** 令牌端点响应（RFC 6749） */
export const oauth2TokenResponseSchema = z
  .object({
    access_token: z.string(),
    token_type: z.literal('Bearer'),
    expires_in: z.int(),
    refresh_token: z.string().optional(),
    scope: z.string(),
    id_token: z.string().optional().meta({ description: 'OIDC ID Token（授权码流程且包含 openid scope 时返回）' }),
  })
  .meta({ id: 'OAuth2TokenResponse' });

export type OAuth2TokenResponse = z.infer<typeof oauth2TokenResponseSchema>;

/** UserInfo 端点响应（OIDC Core 标准 claims） */
export const oauth2UserInfoSchema = z
  .object({
    sub: z.string(),
    name: z.string().optional(),
    nickname: z.string().optional(),
    preferred_username: z.string().optional(),
    picture: z.string().optional(),
    email: z.string().optional(),
    email_verified: z.boolean().optional(),
    roles: z.array(z.string()).optional(),
    groups: z.array(z.string()).optional(),
    tenant: z
      .object({
        id: z.int(),
        code: z.string(),
        name: z.string(),
      })
      .nullable()
      .optional(),
  })
  .meta({ id: 'OAuth2UserInfo' });

export type OAuth2UserInfo = z.infer<typeof oauth2UserInfoSchema>;

/** 令牌自省端点响应（RFC 7662） */
export const oauth2IntrospectResponseSchema = z
  .object({
    active: z.boolean(),
    scope: z.string().optional(),
    client_id: z.string().optional(),
    username: z.string().optional(),
    exp: z.int().optional(),
    iat: z.int().optional(),
    sub: z.string().optional(),
    token_type: z.string().optional(),
  })
  .meta({ id: 'OAuth2IntrospectResponse' });

export type OAuth2IntrospectResponse = z.infer<typeof oauth2IntrospectResponseSchema>;

/** OIDC 签名密钥（不含私钥） */
export const oidcSigningKeySchema = z
  .object({
    kid: z.string(),
    alg: z.string(),
    status: z.enum(OIDC_SIGNING_KEY_STATUSES),
    publishedUntil: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'OidcSigningKey' });

export type OidcSigningKey = z.infer<typeof oidcSigningKeySchema>;

export const oidcSigningKeyListSchema = z.array(oidcSigningKeySchema).meta({ id: 'OidcSigningKeyList' });

/** OIDC RP-Initiated Logout ticket 兑换结果 */
export const oauth2LogoutCompleteSchema = z
  .object({
    redirectUrl: z.string(),
  })
  .meta({ id: 'OAuth2LogoutComplete' });

export type OAuth2LogoutComplete = z.infer<typeof oauth2LogoutCompleteSchema>;

/** OIDC JWKS 响应（顶层报文字段） */
export const oidcJwksSchema = z
  .object({
    keys: z.array(z.record(z.string(), z.unknown())),
  })
  .meta({ id: 'OidcJwks' });

// ─── 契约 ────────────────────────────────────────────────────────────────────

/** 授权同意页查询参数；字段名沿用 RFC 6749 的下划线命名 */
export const oauth2AuthorizeInfoQuery = z.object({
  client_id: z.string(),
  redirect_uri: z.string(),
  response_type: z.string(),
  scope: z.string(),
  state: z.string().optional(),
  nonce: z.string().max(256).optional(),
  prompt: z.string().max(64).optional(),
  max_age: z.string().regex(/^\d+$/, 'max_age 必须是非负整数秒数').optional(),
  login_hint: z.string().max(128).optional(),
});

export const oauth2LogoutCompleteInput = z.object({
  ticket: z.string().min(1).max(128),
});

export const oauth2AuthContract = defineContract(
  '/api/oauth2',
  {
    authorizeInfo: op.get('/authorize/info', {
      access: 'authenticated',
      query: oauth2AuthorizeInfoQuery,
      response: oauth2AuthorizeInfoSchema,
      summary: '获取 OAuth2 应用授权信息（供同意页面展示）',
    }),
    authorize: op.post('/authorize', {
      command: { type: 'open-platform.oauth2.authorize', execution: 'sync', idempotency: 'protocol' },
      access: 'authenticated',
      body: oauth2AuthorizeSchema,
      response: oauth2AuthorizeResponseSchema,
      summary: '用户确认授权（OAuth 2.1 授权码模式）',
    }),
    signingKeys: op.get('/signing-keys', {
      access: { permission: 'system:oauth2-apps:view', platformOnly: 'multi-tenant' },
      response: oidcSigningKeyListSchema,
      summary: '获取 OIDC Provider 签名密钥',
    }),
    rotateSigningKey: op.post('/signing-keys/rotate', {
      command: {
        type: 'open-platform.oauth2.rotate-signing-key',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'system:oauth2-apps:manage', platformOnly: 'multi-tenant' },
      audit: '轮换 OIDC 签名密钥',
      response: oidcSigningKeyListSchema,
      summary: '轮换 OIDC Provider 签名密钥',
    }),
    logoutComplete: op.post('/logout/complete', {
      command: { type: 'open-platform.oauth2.logout-complete', execution: 'sync', idempotency: 'protocol' },
      public: true,
      body: oauth2LogoutCompleteInput,
      response: oauth2LogoutCompleteSchema,
      summary: '消费登出 ticket 并获取经校验的登出后回跳地址',
    }),
  },
  { tags: ['OAuth2'] },
);
