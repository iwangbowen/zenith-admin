/**
 * OAuth2 端点 Mock：授权同意页的两个业务信封端点由契约绑定；
 * /token、/token/revoke、/token/introspect、/userinfo 是 RFC 协议端点（表单入参 + 顶层响应），保持 http.* 声明。
 */
import { http, HttpResponse } from 'msw';
import { oauth2AuthContract, OAUTH2_SCOPE_DESCRIPTIONS } from '@zenith/shared/open-platform';
import { readFormOrJsonBody } from '@/mocks/utils/body';
import { mock } from '@/mocks/utils/contract';
import { mockDateTime } from '@/mocks/utils/date';
import { ok } from '@/mocks/utils/handlers';
const BASE = oauth2AuthContract.basePath;

// 简单的 mock token store
const accessTokens = new Map<string, { userId: number; clientId: string; scopes: string[] }>();

export const oauth2AuthHandlers = [
  mock(oauth2AuthContract.authorizeInfo, ({ query, ok }) => {
    const requestedScopes = query.scope.split(' ').filter(Boolean);
    return ok({
      clientId: query.client_id,
      name: 'Demo 应用（Mock）',
      logoUrl: null,
      description: '这是一个演示应用',
      requestedScopes,
      scopeDetails: requestedScopes.map((code) => ({
        code,
        name: code,
        description: OAUTH2_SCOPE_DESCRIPTIONS[code] ?? null,
        granted: false,
      })),
      alreadyGranted: false,
      consentRequired: true,
      requiresPkce: true,
    });
  }),

  mock(oauth2AuthContract.authorize, ({ body, ok }) => {
    const code = `mock_code_${Date.now()}`;
    // mock 不需要真正存储 code，直接返回跳转 URL
    const stateParam = body.state ? `&state=${encodeURIComponent(body.state)}` : '';
    return ok({ redirectUrl: `${body.redirect_uri}?code=${code}${stateParam}` });
  }),

  mock(oauth2AuthContract.signingKeys, ({ ok }) =>
    ok([
      {
        kid: 'mock-active-signing-key',
        alg: 'RS256',
        status: 'active',
        publishedUntil: null,
        createdAt: mockDateTime(),
      },
    ]),
  ),

  mock(oauth2AuthContract.rotateSigningKey, ({ ok }) =>
    ok([
      {
        kid: `mock-signing-key-${Date.now()}`,
        alg: 'RS256',
        status: 'active',
        publishedUntil: null,
        createdAt: mockDateTime(),
      },
      {
        kid: 'mock-previous-signing-key',
        alg: 'RS256',
        status: 'verifying',
        publishedUntil: mockDateTime(),
        createdAt: mockDateTime(),
      },
    ]),
  ),

  mock(oauth2AuthContract.logoutComplete, ({ ok }) => ok({ redirectUrl: `${window.location.origin}/login` })),

  // 令牌端点（form-urlencoded，mock 接受 JSON 也行）
  http.post(`${BASE}/token`, async ({ request: req }) => {
    const body = await readFormOrJsonBody(req);
    const grantType = body.grant_type;
    if (grantType === 'authorization_code' || grantType === 'client_credentials') {
      const token = `oat_mock_${Date.now()}`;
      accessTokens.set(token, { userId: 1, clientId: body.client_id ?? '', scopes: ['openid', 'profile'] });
      return HttpResponse.json({
        access_token: token,
        token_type: 'Bearer',
        expires_in: 7200,
        refresh_token: `ort_mock_${Date.now()}`,
        scope: body.scope ?? 'openid',
      });
    }
    return HttpResponse.json({ error: 'unsupported_grant_type' }, { status: 400 });
  }),

  http.post(`${BASE}/token/revoke`, async ({ request: req }) => {
    if (req.headers.has('content-type') || req.headers.has('content-length')) {
      await readFormOrJsonBody(req);
    }
    return ok(null, '已撤销');
  }),

  http.post(`${BASE}/token/introspect`, async ({ request: req }) => {
    const body = await readFormOrJsonBody(req);
    const token = body.token ?? '';
    const info = accessTokens.get(token);
    if (!info) {
      return HttpResponse.json({ active: false });
    }
    return HttpResponse.json({
      active: true,
      scope: info.scopes.join(' '),
      client_id: info.clientId,
      username: 'admin',
      sub: String(info.userId),
      token_type: 'access',
    });
  }),

  http.get(`${BASE}/.well-known/openid-configuration`, () => {
    const issuer = `${window.location.origin}/api/oauth2`;
    return HttpResponse.json({
      issuer,
      authorization_endpoint: `${window.location.origin}/oauth2/authorize`,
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
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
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
    });
  }),

  http.get(`${BASE}/jwks`, () => HttpResponse.json({ keys: [] })),

  http.get(`${BASE}/logout`, ({ request: req }) => {
    const url = new URL(req.url);
    const redirect = url.searchParams.get('post_logout_redirect_uri') || `${window.location.origin}/login`;
    const state = url.searchParams.get('state');
    const target = new URL(redirect);
    if (state) target.searchParams.set('state', state);
    return new Response(null, { status: 302, headers: { location: target.toString() } });
  }),

  http.get(`${BASE}/userinfo`, () => {
    return HttpResponse.json({
      sub: '1',
      name: 'Super Admin',
      nickname: 'admin',
      preferred_username: 'admin',
      email: 'admin@zenith.com',
      roles: [],
      groups: [],
      tenant: null,
    });
  }),
];
