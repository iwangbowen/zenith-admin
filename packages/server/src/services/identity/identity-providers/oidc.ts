/** OIDC 授权码兑换、UserInfo 读取与 id_token 验签（JWKS 缓存）。 */
import crypto from 'node:crypto';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import { HTTPException } from 'hono/http-exception';
import { config } from '../../../config';
import type { tenantIdentityProviders } from '../../../db/schema';
import { httpGet, httpPost, HttpClientError } from '../../../lib/http-client';
import { isHttpUrl, trimTrailingSlash } from '@zenith/shared/core';

type ProviderRow = typeof tenantIdentityProviders.$inferSelect;

interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
}

export interface OidcResolvedEndpoints {
  issuer: string | null;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  jwksUri: string;
  discovered: boolean;
}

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
const DISCOVERY_CACHE_TTL_MS = 5 * 60_000;

interface JwksCacheEntry {
  keys: JSONWebKeySet;
  expiresAt: number;
}

interface DiscoveryCacheEntry {
  document: OidcDiscoveryDocument;
  expiresAt: number;
}

const jwksCache = new Map<string, JwksCacheEntry>();
const discoveryCache = new Map<string, DiscoveryCacheEntry>();

export function clearOidcJwksCache(): void {
  jwksCache.clear();
  discoveryCache.clear();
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

function readDiscoveryUrl(data: Record<string, unknown>, field: string): string {
  const value = data[field];
  if (typeof value !== 'string' || !isHttpUrl(value.trim())) {
    throw new HTTPException(400, { message: `OIDC Discovery 的 ${field} 无效` });
  }
  return value.trim();
}

/** 拉取并校验 OIDC Discovery（`.well-known/openid-configuration`），内存缓存 5 分钟 */
export async function fetchOidcDiscovery(
  issuer: string,
  options: { force?: boolean } = {},
): Promise<OidcDiscoveryDocument> {
  const normalizedIssuer = trimTrailingSlash(issuer.trim());
  if (!isHttpUrl(normalizedIssuer)) {
    throw new HTTPException(400, { message: 'OIDC Issuer 必须是有效的 http(s) URL' });
  }
  const cached = discoveryCache.get(normalizedIssuer);
  if (!options.force && cached && cached.expiresAt > Date.now()) return cached.document;
  const url = `${normalizedIssuer}/.well-known/openid-configuration`;
  const resp = await httpGet(url, {
    headers: { accept: 'application/json' },
    timeout: 10_000,
    retries: 1,
  });
  if (!resp.ok) {
    throw new HTTPException(400, { message: `OIDC Discovery 获取失败（HTTP ${resp.status}）` });
  }
  let data: Record<string, unknown>;
  try {
    data = await resp.json<Record<string, unknown>>();
  } catch {
    throw new HTTPException(400, { message: 'OIDC Discovery 响应不是合法 JSON' });
  }
  if (!data || typeof data !== 'object') {
    throw new HTTPException(400, { message: 'OIDC Discovery 响应格式无效' });
  }
  const docIssuer = typeof data.issuer === 'string' ? trimTrailingSlash(data.issuer.trim()) : '';
  if (!docIssuer || docIssuer !== normalizedIssuer) {
    throw new HTTPException(400, { message: 'OIDC Discovery issuer 与配置不一致' });
  }
  const document: OidcDiscoveryDocument = {
    issuer: normalizedIssuer,
    authorization_endpoint: readDiscoveryUrl(data, 'authorization_endpoint'),
    token_endpoint: readDiscoveryUrl(data, 'token_endpoint'),
    userinfo_endpoint: readDiscoveryUrl(data, 'userinfo_endpoint'),
    jwks_uri: readDiscoveryUrl(data, 'jwks_uri'),
  };
  discoveryCache.set(normalizedIssuer, {
    document,
    expiresAt: Date.now() + DISCOVERY_CACHE_TTL_MS,
  });
  return document;
}

/**
 * 解析 OIDC 端点：显式配置优先；任一端点缺失时按 Issuer 自动拉取 Discovery 补齐。
 * 显式端点齐全时不发起额外网络请求。
 */
export async function resolveOidcEndpoints(
  provider: ProviderRow,
  options: { forceDiscovery?: boolean } = {},
): Promise<OidcResolvedEndpoints> {
  const issuer = provider.issuer?.trim() || null;
  const explicit = {
    authorizationEndpoint: provider.authorizationEndpoint?.trim() || null,
    tokenEndpoint: provider.tokenEndpoint?.trim() || null,
    userinfoEndpoint: provider.userinfoEndpoint?.trim() || null,
    jwksUri: provider.jwksUri?.trim() || null,
  };
  if (explicit.authorizationEndpoint && explicit.tokenEndpoint && explicit.userinfoEndpoint && explicit.jwksUri) {
    return { issuer, ...explicit, discovered: false } as OidcResolvedEndpoints;
  }
  if (!issuer) {
    throw new HTTPException(400, {
      message: 'OIDC 端点未配置完整且缺少 Issuer，无法自动发现：请填写 Issuer 或补全授权/Token/UserInfo/JWKS 端点',
    });
  }
  const discovery = await fetchOidcDiscovery(issuer, { force: options.forceDiscovery });
  return {
    issuer,
    authorizationEndpoint: explicit.authorizationEndpoint ?? discovery.authorization_endpoint,
    tokenEndpoint: explicit.tokenEndpoint ?? discovery.token_endpoint,
    userinfoEndpoint: explicit.userinfoEndpoint ?? discovery.userinfo_endpoint,
    jwksUri: explicit.jwksUri ?? discovery.jwks_uri,
    discovered: true,
  };
}

/** 生成 OIDC 授权 URL：强制 PKCE S256 + nonce；端点缺失时自动 Discovery 补齐。 */
export async function createOidcAuthUrl(
  provider: ProviderRow,
  input: { state: string; nonce: string; codeVerifier: string },
): Promise<string> {
  if (!provider.clientId) {
    throw new HTTPException(400, { message: 'OIDC Client ID 未配置' });
  }
  const endpoints = await resolveOidcEndpoints(provider);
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
  return `${endpoints.authorizationEndpoint}?${params}`;
}

export async function exchangeOidcCode(
  provider: ProviderRow,
  code: string,
  codeVerifier?: string,
): Promise<OidcTokenResponse> {
  if (!provider.clientId) {
    throw new HTTPException(400, { message: 'OIDC Client ID 未配置' });
  }
  const endpoints = await resolveOidcEndpoints(provider);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: oidcRedirectUri(),
    client_id: provider.clientId,
  });
  if (provider.clientSecret) body.set('client_secret', provider.clientSecret);
  if (codeVerifier) body.set('code_verifier', codeVerifier);
  const resp = await httpPost(endpoints.tokenEndpoint, body, {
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
  if (token.access_token) {
    const endpoints = await resolveOidcEndpoints(provider);
    const resp = await httpGet(endpoints.userinfoEndpoint, {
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
  if (!provider.clientId) throw new HTTPException(400, { message: 'OIDC Client ID 未配置，无法校验 id_token' });
  if (!expected.nonce) throw new HTTPException(400, { message: 'OIDC 登录状态缺少 nonce，请重新发起登录' });

  const endpoints = await resolveOidcEndpoints(provider);
  const keySet = await fetchOidcJwks(endpoints.jwksUri);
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

/** 管理端连接测试：解析端点（缺失时走 Discovery）并强制刷新拉取 JWKS */
export async function testOidcConnection(provider: ProviderRow): Promise<{ ok: boolean; message: string }> {
  const missing: string[] = [];
  if (!provider.issuer?.trim()) missing.push('Issuer');
  if (!provider.clientId?.trim()) missing.push('Client ID');
  if (missing.length > 0) return { ok: false, message: `OIDC 配置缺少：${missing.join('、')}` };
  try {
    const endpoints = await resolveOidcEndpoints(provider, { forceDiscovery: true });
    const keySet = await fetchOidcJwks(endpoints.jwksUri, { force: true });
    const count = Array.isArray(keySet.keys) ? keySet.keys.length : 0;
    return {
      ok: true,
      message: `连接成功：${endpoints.discovered ? 'Discovery 与 ' : ''}JWKS 可用（${count} 个密钥）`,
    };
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : '未知错误';
    return { ok: false, message: `连接失败：${message}` };
  }
}
