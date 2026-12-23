/** OIDC 授权码兑换、UserInfo 读取与 id_token 验签（JWKS 缓存）。 */
import crypto from 'node:crypto';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import { HTTPException } from 'hono/http-exception';
import { config } from '../../../config';
import type { tenantIdentityProviders } from '../../../db/schema';
import { httpGet, httpPost, HttpClientError } from '../../../lib/http-client';

type ProviderRow = typeof tenantIdentityProviders.$inferSelect;

export interface OidcTokenResponse {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: string;
  error_description?: string;
}

const OIDC_ID_TOKEN_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
];
const JWKS_CACHE_TTL_MS = 5 * 60_000;

interface JwksCacheEntry {
  keys: JSONWebKeySet;
  expiresAt: number;
}

const jwksCache = new Map<string, JwksCacheEntry>();

export function clearOidcJwksCache(): void {
  jwksCache.clear();
}

export function oidcRedirectUri(): string {
  return `${config.oauth.callbackBaseUrl}/enterprise/callback`;
}

export function createOidcCodeVerifier(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function createOidcCodeChallenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

/** 生成 OIDC 授权 URL：强制 PKCE S256 + nonce，返回地址与 state。 */
export function createOidcAuthUrl(
  provider: ProviderRow,
  input: { state: string; nonce: string; codeVerifier: string },
): string {
  if (!provider.authorizationEndpoint || !provider.clientId) {
    throw new HTTPException(400, { message: 'OIDC 授权端点或 Client ID 未配置' });
  }
  const params = new URLSearchParams({
    client_id: provider.clientId,
    redirect_uri: oidcRedirectUri(),
    response_type: 'code',
    scope: provider.scopes || 'openid profile email',
    state: input.state,
    nonce: input.nonce,
    code_challenge: createOidcCodeChallenge(input.codeVerifier),
    code_challenge_method: 'S256',
  });
  return `${provider.authorizationEndpoint}?${params}`;
}

export async function exchangeOidcCode(
  provider: ProviderRow,
  code: string,
  codeVerifier?: string,
): Promise<OidcTokenResponse> {
  if (!provider.tokenEndpoint || !provider.clientId) {
    throw new HTTPException(400, { message: 'OIDC Token Endpoint 或 Client ID 未配置' });
  }
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: oidcRedirectUri(),
    client_id: provider.clientId,
  });
  if (provider.clientSecret) body.set('client_secret', provider.clientSecret);
  if (codeVerifier) body.set('code_verifier', codeVerifier);
  const resp = await httpPost(provider.tokenEndpoint, body, {
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    timeout: 10_000,
    retries: 1,
  });
  const data = await resp.json<OidcTokenResponse>();
  if (!resp.ok || data.error) {
    throw new HttpClientError(data.error_description || data.error || 'OIDC token request failed', {
      status: resp.status,
      url: resp.url,
    });
  }
  return data;
}

export async function loadOidcProfile(provider: ProviderRow, token: OidcTokenResponse) {
  if (provider.userinfoEndpoint && token.access_token) {
    const resp = await httpGet(provider.userinfoEndpoint, {
      headers: { Authorization: `Bearer ${token.access_token}`, accept: 'application/json' },
      timeout: 10_000,
      retries: 1,
    });
    if (resp.ok) return resp.json<Record<string, unknown>>();
  }
  throw new HTTPException(400, { message: 'OIDC UserInfo Endpoint 未配置或无法获取用户信息' });
}

export async function fetchOidcJwks(jwksUri: string, options: { force?: boolean } = {}): Promise<JSONWebKeySet> {
  const cached = jwksCache.get(jwksUri);
  if (!options.force && cached && cached.expiresAt > Date.now()) return cached.keys;
  const resp = await httpGet(jwksUri, {
    headers: { accept: 'application/json' },
    timeout: 10_000,
    retries: 1,
  });
  if (!resp.ok) {
    throw new HTTPException(400, { message: `OIDC JWKS 获取失败（HTTP ${resp.status}）` });
  }
  let data: unknown;
  try {
    data = await resp.json();
  } catch {
    throw new HTTPException(400, { message: 'OIDC JWKS 响应不是合法 JSON' });
  }
  const keys = (data as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new HTTPException(400, { message: 'OIDC JWKS 未包含可用签名密钥' });
  }
  const keySet = data as JSONWebKeySet;
  jwksCache.set(jwksUri, { keys: keySet, expiresAt: Date.now() + JWKS_CACHE_TTL_MS });
  return keySet;
}

/**
 * 校验 OIDC id_token：JWKS 验签 + iss/aud/exp/nbf + nonce。
 * scope 含 openid 时必须返回 id_token；未声明 openid 的纯 OAuth2 配置仅在返回 id_token 时校验。
 */
export async function verifyOidcIdToken(
  provider: ProviderRow,
  token: OidcTokenResponse,
  expected: { nonce?: string },
): Promise<JWTPayload | null> {
  const scopes = (provider.scopes || '').split(/\s+/).filter(Boolean);
  if (!token.id_token) {
    if (scopes.includes('openid')) {
      throw new HTTPException(400, { message: 'OIDC 身份源未返回 id_token，无法完成登录校验' });
    }
    return null;
  }
  if (!provider.issuer?.trim()) throw new HTTPException(400, { message: 'OIDC Issuer 未配置，无法校验 id_token' });
  if (!provider.jwksUri?.trim()) throw new HTTPException(400, { message: 'OIDC JWKS URI 未配置，无法校验 id_token' });
  if (!provider.clientId) throw new HTTPException(400, { message: 'OIDC Client ID 未配置，无法校验 id_token' });
  if (!expected.nonce) throw new HTTPException(400, { message: 'OIDC 登录状态缺少 nonce，请重新发起登录' });

  const keySet = await fetchOidcJwks(provider.jwksUri.trim());
  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(token.id_token, createLocalJWKSet(keySet), {
      issuer: provider.issuer.trim(),
      audience: provider.clientId,
      algorithms: OIDC_ID_TOKEN_ALGORITHMS,
      clockTolerance: 120,
      requiredClaims: ['sub', 'exp', 'iat', 'iss', 'aud'],
    });
    payload = verified.payload;
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : '校验失败';
    throw new HTTPException(400, { message: `OIDC id_token 校验失败：${message}` });
  }
  if (payload.nonce !== expected.nonce) {
    throw new HTTPException(400, { message: 'OIDC id_token nonce 校验失败，请重新发起登录' });
  }
  return payload;
}

/** 管理端连接测试：校验必填配置并强制刷新拉取 JWKS */
export async function testOidcConnection(provider: ProviderRow): Promise<{ ok: boolean; message: string }> {
  const missing: string[] = [];
  if (!provider.issuer?.trim()) missing.push('Issuer');
  if (!provider.authorizationEndpoint?.trim()) missing.push('授权端点');
  if (!provider.tokenEndpoint?.trim()) missing.push('Token 端点');
  if (!provider.userinfoEndpoint?.trim()) missing.push('UserInfo 端点');
  if (!provider.jwksUri?.trim()) missing.push('JWKS URI');
  if (!provider.clientId?.trim()) missing.push('Client ID');
  if (missing.length > 0) return { ok: false, message: `OIDC 配置缺少：${missing.join('、')}` };
  try {
    const keySet = await fetchOidcJwks(provider.jwksUri!.trim(), { force: true });
    const count = Array.isArray(keySet.keys) ? keySet.keys.length : 0;
    return { ok: true, message: `连接成功：JWKS 可用（${count} 个密钥）` };
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : '未知错误';
    return { ok: false, message: `连接失败：${message}` };
  }
}
