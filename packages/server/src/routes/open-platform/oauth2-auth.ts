/**
 * OAuth2 / OIDC 标准端点
 *   authorize/info  — 查询应用信息（用于前端同意页面）
 *   authorize       — 用户确认授权
 *   token           — 令牌端点（RFC 6749）
 *   token/revoke    — 令牌撤销（RFC 7009）
 *   token/introspect — 令牌自省（RFC 7662）
 *   userinfo        — UserInfo（OIDC Core）
 *   .well-known/openid-configuration — OIDC Discovery
 *   jwks            — 公钥集合
 *   logout          — RP-Initiated Logout 入口
 *   signing-keys    — 管理端查看 / 轮换签名密钥
 */
import { OpenAPIHono, createRoute, defineOpenAPIRoute, z } from '@hono/zod-openapi';
import { config } from '../../config';
import {
  oauth2AuthContract,
  oauth2IntrospectResponseSchema,
  oauth2TokenResponseSchema,
  oauth2UserInfoSchema,
  oidcJwksSchema,
} from '@zenith/shared/open-platform';
import { OAuth2Error } from '../../lib/oauth2-error';
import { defineContractRoute } from '../../lib/contract-route';
import { validationHook, okBody, commonErrorResponses } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';

const {
  getAuthorizeInfo,
  createAuthorizationCode,
  exchangeCodeForToken,
  clientCredentialsToken,
  refreshAccessToken,
  revokeTokenByValue,
  introspectToken,
  getUserInfoByToken,
} = lazyService(() => import('../../services/open-platform/oauth2-auth.service'));
const { ensureActiveSigningKey, listSigningKeys, rotateSigningKey, getJwks } = lazyService(
  () => import('../../services/open-platform/oidc-signing-key.service'),
);
const { createOidcLogoutRedirect, completeOidcLogout } = lazyService(
  () => import('../../services/open-platform/oidc-logout.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

function decodeBasicPart(value: string): string {
  return decodeURIComponent(value.replace(/\+/g, ' '));
}

function parseBasicClientAuth(header: string | undefined): { clientId: string; clientSecret: string } | null {
  if (!header?.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator < 0) return null;
    return {
      clientId: decodeBasicPart(decoded.slice(0, separator)),
      clientSecret: decodeBasicPart(decoded.slice(separator + 1)),
    };
  } catch {
    return null;
  }
}

function resolveClientAuth(
  authorization: string | undefined,
  body: Record<string, unknown>,
): { clientId: string; clientSecret?: string } {
  const basic = parseBasicClientAuth(authorization);
  const bodyClientId = typeof body['client_id'] === 'string' ? body['client_id'] : '';
  const bodyClientSecret = typeof body['client_secret'] === 'string' ? body['client_secret'] : undefined;
  if (basic) {
    if (bodyClientId && bodyClientId !== basic.clientId) throw new OAuth2Error('invalid_client');
    if (bodyClientSecret && bodyClientSecret !== basic.clientSecret) throw new OAuth2Error('invalid_client');
    return { clientId: basic.clientId, clientSecret: basic.clientSecret };
  }
  return { clientId: bodyClientId, clientSecret: bodyClientSecret };
}

// ─── 查询应用信息（供同意页面展示）────────────────────────────────────────────

const authorizeInfo = defineContractRoute(oauth2AuthContract.authorizeInfo, {
  handler: async (c) => {
    const { client_id, redirect_uri, response_type, scope, prompt } = c.req.valid('query');
    return c.json(
      okBody(
        await getAuthorizeInfo({
          clientId: client_id,
          redirectUri: redirect_uri,
          responseType: response_type,
          scope,
          prompt,
        }),
      ),
      200,
    );
  },
});

// ─── 用户确认授权 ────────────────────────────────────────────────────────────

const authorize = defineContractRoute(oauth2AuthContract.authorize, {
  handler: async (c) => {
    const body = c.req.valid('json');
    const result = await createAuthorizationCode({
      clientId: body.client_id,
      redirectUri: body.redirect_uri,
      responseType: body.response_type,
      scope: body.scope,
      state: body.state,
      nonce: body.nonce,
      prompt: body.prompt,
      maxAge: body.max_age,
      codeChallenge: body.code_challenge,
      codeChallengeMethod: body.code_challenge_method,
    });
    return c.json(okBody(result), 200);
  },
});

const signingKeys = defineContractRoute(oauth2AuthContract.signingKeys, {
  handler: async (c) => {
    await ensureActiveSigningKey();
    return c.json(okBody(await listSigningKeys()), 200);
  },
});

const rotateSigningKeyRoute = defineContractRoute(oauth2AuthContract.rotateSigningKey, {
  handler: async (c) => c.json(okBody(await rotateSigningKey()), 200),
});

const logoutCompleteRoute = defineContractRoute(oauth2AuthContract.logoutComplete, {
  handler: async (c) => c.json(okBody(await completeOidcLogout(c.req.valid('json').ticket)), 200),
});

// ─── 令牌端点（application/x-www-form-urlencoded，RFC 6749）──────────────────

const token = defineOpenAPIRoute({
  route: createRoute({
    method: 'post',
    path: '/token',
    tags: ['OAuth2'],
    summary: '令牌端点（RFC 6749 application/x-www-form-urlencoded）',
    security: [],
    responses: {
      200: {
        description: '令牌响应',
        content: { 'application/json': { schema: oauth2TokenResponseSchema } },
      },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    c.header('Cache-Control', 'no-store');
    const body = await c.req.parseBody();
    const grantType = body['grant_type'] as string;
    const clientAuth = resolveClientAuth(c.req.header('Authorization'), body);

    if (grantType === 'authorization_code') {
      const result = await exchangeCodeForToken({
        code: body['code'] as string,
        redirectUri: body['redirect_uri'] as string,
        clientId: clientAuth.clientId,
        clientSecret: clientAuth.clientSecret,
        codeVerifier: body['code_verifier'] as string | undefined,
      });
      return c.json(result, 200);
    }

    if (grantType === 'client_credentials') {
      const result = await clientCredentialsToken({
        clientId: clientAuth.clientId,
        clientSecret: clientAuth.clientSecret ?? '',
        scope: (body['scope'] as string) ?? '',
      });
      return c.json(result, 200);
    }

    if (grantType === 'refresh_token') {
      const result = await refreshAccessToken({
        refreshToken: body['refresh_token'] as string,
        clientId: clientAuth.clientId,
        clientSecret: clientAuth.clientSecret,
        scope: (body['scope'] as string | undefined) ?? undefined,
      });
      return c.json(result, 200);
    }

    throw new OAuth2Error('unsupported_grant_type', `不支持的 grant_type：${grantType || '(空)'}`);
  },
});

// ─── 令牌撤销（RFC 7009）──────────────────────────────────────────────────────

const revoke = defineOpenAPIRoute({
  route: createRoute({
    method: 'post',
    path: '/token/revoke',
    tags: ['OAuth2'],
    summary: '撤销令牌（RFC 7009）',
    security: [],
    responses: {
      200: {
        description: '已撤销（RFC 7009 规定始终 200，无业务信封）',
        content: { 'application/json': { schema: z.object({}).openapi('OAuth2RevokeResponse') } },
      },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const body = await c.req.parseBody();
    const clientAuth = resolveClientAuth(c.req.header('Authorization'), body);
    await revokeTokenByValue(body['token'] as string, clientAuth.clientId, clientAuth.clientSecret);
    return c.json({}, 200);
  },
});

// ─── 令牌自省（RFC 7662）──────────────────────────────────────────────────────

const introspect = defineOpenAPIRoute({
  route: createRoute({
    method: 'post',
    path: '/token/introspect',
    tags: ['OAuth2'],
    summary: '令牌自省（RFC 7662）',
    security: [],
    responses: {
      200: {
        description: '自省结果（RFC 7662 顶层格式，无业务信封）',
        content: { 'application/json': { schema: oauth2IntrospectResponseSchema } },
      },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const body = await c.req.parseBody();
    const clientAuth = resolveClientAuth(c.req.header('Authorization'), body);
    return c.json(
      await introspectToken(body['token'] as string, clientAuth.clientId, clientAuth.clientSecret ?? ''),
      200,
    );
  },
});

// ─── UserInfo（OIDC Core）────────────────────────────────────────────────────

const userinfo = defineOpenAPIRoute({
  route: createRoute({
    method: 'get',
    path: '/userinfo',
    tags: ['OAuth2'],
    summary: '获取用户信息（需要 Authorization: Bearer <access_token>）',
    security: [{ BearerAuth: [] }],
    responses: {
      200: {
        description: '用户信息（OIDC 标准 claims 顶层格式，无业务信封）',
        content: { 'application/json': { schema: oauth2UserInfoSchema } },
      },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const authHeader = c.req.header('Authorization') ?? '';
    const tokenValue = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!tokenValue) throw new OAuth2Error('invalid_token');
    c.header('Cache-Control', 'no-store');
    return c.json(await getUserInfoByToken(tokenValue), 200);
  },
});

// ─── OIDC Discovery ──────────────────────────────────────────────────────────

const discovery = defineOpenAPIRoute({
  route: createRoute({
    method: 'get',
    path: '/.well-known/openid-configuration',
    tags: ['OAuth2'],
    summary: 'OIDC Discovery 元数据',
    security: [],
    responses: {
      200: {
        description: 'OIDC Provider 元数据',
        content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } },
      },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const issuer = config.oidc.issuer;
    const authMethods = ['client_secret_basic', 'client_secret_post', 'none'];
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(
      {
        issuer,
        authorization_endpoint: `${config.frontendBaseUrl}/oauth2/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        revocation_endpoint: `${issuer}/token/revoke`,
        introspection_endpoint: `${issuer}/token/introspect`,
        end_session_endpoint: `${issuer}/logout`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'client_credentials', 'refresh_token'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: authMethods,
        revocation_endpoint_auth_methods_supported: authMethods,
        introspection_endpoint_auth_methods_supported: authMethods,
        code_challenge_methods_supported: ['S256'],
        scopes_supported: ['openid', 'profile', 'email', 'offline_access', 'roles', 'groups', 'tenant'],
        claims_supported: [
          'sub',
          'name',
          'preferred_username',
          'nickname',
          'picture',
          'email',
          'roles',
          'groups',
          'tenant',
          'auth_time',
          'nonce',
          'sid',
          'amr',
        ],
        request_parameter_supported: false,
        request_uri_parameter_supported: false,
      },
      200,
    );
  },
});

const jwks = defineOpenAPIRoute({
  route: createRoute({
    method: 'get',
    path: '/jwks',
    tags: ['OAuth2'],
    summary: 'OIDC JSON Web Key Set',
    security: [],
    responses: {
      200: {
        description: '公钥集合',
        content: {
          'application/json': {
            schema: oidcJwksSchema,
          },
        },
      },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(await getJwks(), 200);
  },
});

// ─── RP-Initiated Logout 入口 ────────────────────────────────────────────────

const logoutEntry = defineOpenAPIRoute({
  route: createRoute({
    method: 'get',
    path: '/logout',
    tags: ['OAuth2'],
    summary: 'OIDC RP-Initiated Logout 入口（302 到前端登出页）',
    security: [],
    responses: {
      302: { description: '跳转到前端登出页' },
      ...commonErrorResponses,
    },
  }),
  handler: async (c) => {
    const query = c.req.query();
    const { redirectUrl } = await createOidcLogoutRedirect({
      clientId: query.client_id,
      postLogoutRedirectUri: query.post_logout_redirect_uri,
      state: query.state,
      idTokenHint: query.id_token_hint,
    });
    return c.redirect(redirectUrl, 302);
  },
});

router.openapiRoutes([
  authorizeInfo,
  authorize,
  signingKeys,
  rotateSigningKeyRoute,
  logoutCompleteRoute,
  token,
  revoke,
  introspect,
  userinfo,
  discovery,
  jwks,
  logoutEntry,
] as const);

export default router;
