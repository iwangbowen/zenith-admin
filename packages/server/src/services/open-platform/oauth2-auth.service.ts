/**
 * OAuth2 授权服务（authorization_code + PKCE / client_credentials / refresh_token）
 * 令牌使用 opaque token（SHA256 哈希存储于 DB），支持精确撤销
 */
import { randomBytes, createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { requireRow } from '../../lib/db-assert';
import { eq, and, inArray } from 'drizzle-orm';
import { db } from '../../db';
import {
  apiScopes,
  oauth2Clients,
  oauth2AuthorizationCodes,
  oauth2TokenFamilies,
  oauth2Tokens,
  oauth2UserGrants,
} from '../../db/schema';
import { currentUser } from '../../lib/context';
import { HTTPException } from 'hono/http-exception';

import { isSafeOAuthRedirectUri } from '@zenith/shared/identity';
import { OIDC_IDENTITY_SCOPES, OAUTH2_TOKEN_EXPIRY } from '@zenith/shared/open-platform';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { config } from '../../config';
import { OAuth2Error } from '../../lib/oauth2-error';
import { checkSubjectLiveness, loadSubjectRow } from '../../lib/subject-liveness';
import { getSession } from '../../lib/session-manager';
import { buildOidcClaims } from './oidc-claims.service';
import { signJwt } from './oidc-signing-key.service';

// ─── 内部工具 ─────────────────────────────────────────────────────────────────

function sha256(data: string): string {
  return createHash('sha256').update(data).digest('hex');
}

function secretMatches(raw: string, expectedHash: string | null): boolean {
  if (!expectedHash || !/^[0-9a-f]{64}$/i.test(expectedHash)) return false;
  const actual = Buffer.from(sha256(raw), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function clientSecretMatches(
  raw: string,
  client: {
    clientSecretHash: string | null;
    previousClientSecretHash: string | null;
    previousSecretExpiresAt: Date | null;
  },
): boolean {
  if (secretMatches(raw, client.clientSecretHash)) return true;
  return Boolean(
    client.previousSecretExpiresAt &&
    client.previousSecretExpiresAt > new Date() &&
    secretMatches(raw, client.previousClientSecretHash),
  );
}

function generateOpaqueToken(prefix: string): { raw: string; hash: string; tokenPrefix: string } {
  const raw = `${prefix}_${randomBytes(32).toString('hex')}`;
  const hash = sha256(raw);
  const tokenPrefix = `${raw.slice(0, 12)}...`;
  return { raw, hash, tokenPrefix };
}

/** PKCE S256 验证：base64url(sha256(codeVerifier)) === codeChallenge */
function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  const digest = createHash('sha256').update(codeVerifier).digest('base64url');
  const actual = Buffer.from(digest);
  const expected = Buffer.from(codeChallenge);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const VALID_PROMPT_VALUES = new Set(['none', 'login', 'consent']);

function parsePrompt(prompt?: string): Set<string> {
  if (!prompt?.trim()) return new Set();
  const values = prompt.trim().split(/\s+/);
  const invalid = values.find((value) => !VALID_PROMPT_VALUES.has(value));
  if (invalid) throw new HTTPException(400, { message: `prompt 参数无效：${invalid}` });
  const prompts = new Set(values);
  if (prompts.has('none') && prompts.size > 1) {
    throw new HTTPException(400, { message: 'prompt=none 不能与其他 prompt 组合使用' });
  }
  return prompts;
}

async function currentSessionContext() {
  const user = currentUser();
  const session = user.jti ? await getSession(user.jti) : null;
  return {
    user,
    session,
    sessionId: session?.sessionId ?? user.jti ?? randomUUID(),
    authTime: session?.loginAt ?? new Date(),
    authMethods: session?.authMethods?.length ? session.authMethods : ['pwd'],
  };
}

// ─── 辅助：校验客户端 ─────────────────────────────────────────────────────────

async function ensureClient(clientId: string) {
  const [row] = await db.select().from(oauth2Clients).where(eq(oauth2Clients.clientId, clientId));
  requireRow(row, 'invalid_client', 400);
  if (!isClientUsable(row)) {
    throw new HTTPException(403, { message: row.status !== 'enabled' ? '应用已禁用' : '应用尚未审核通过' });
  }
  return row;
}

/** 协议端点专用：客户端不可用统一表达为 RFC 6749 的 invalid_client */
async function ensureClientForToken(clientId: string) {
  try {
    return await ensureClient(clientId);
  } catch (err) {
    if (err instanceof OAuth2Error) throw err;
    if (err instanceof HTTPException) {
      throw new OAuth2Error('invalid_client', err.message === 'invalid_client' ? undefined : err.message);
    }
    throw err;
  }
}

async function lockUsableClient(tx: DbTransaction, clientId: string) {
  const [row] = await tx
    .select()
    .from(oauth2Clients)
    .where(eq(oauth2Clients.clientId, clientId))
    .for('update')
    .limit(1);
  requireRow(row, 'invalid_client', 400);
  if (!isClientUsable(row)) {
    throw new HTTPException(403, { message: row.status !== 'enabled' ? '应用已禁用' : '应用尚未审核通过' });
  }
  return row;
}

/**
 * 令牌端点专用的客户端加载：把客户端不可用统一表达为 RFC 6749 的 invalid_client。
 * 授权同意页走 `lockUsableClient`，保留业务错误格式供前端直接展示。
 */
async function lockUsableClientForToken(tx: DbTransaction, clientId: string) {
  try {
    return await lockUsableClient(tx, clientId);
  } catch (err) {
    if (err instanceof OAuth2Error) throw err;
    if (err instanceof HTTPException) {
      throw new OAuth2Error('invalid_client', err.message === 'invalid_client' ? undefined : err.message);
    }
    throw err;
  }
}

function isClientUsable(client: typeof oauth2Clients.$inferSelect): boolean {
  if (client.status !== 'enabled') return false;
  // 与网关 checkAppUsable 对齐：仅生产环境要求审核通过，沙箱豁免
  if (
    config.openPlatform.gatewayRequireApproval &&
    client.environment === 'production' &&
    client.reviewStatus !== 'approved'
  ) {
    return false;
  }
  return true;
}

/** OAuth 主体是否仍可用：与 JWT 鉴权 / 续签同口径（lib/subject-liveness），无令牌租户声明可比对 */
async function getUsableOAuthUser(userId: number, executor: DbExecutor = db) {
  const verdict = checkSubjectLiveness(await loadSubjectRow(userId, executor));
  return verdict.ok ? verdict.row : null;
}

async function revokeTokenFamily(executor: DbExecutor, token: typeof oauth2Tokens.$inferSelect, compromised = false) {
  if (token.familyId) {
    await executor
      .update(oauth2TokenFamilies)
      .set({
        revoked: true,
        compromised: compromised ? true : undefined,
      })
      .where(eq(oauth2TokenFamilies.id, token.familyId));
    await executor.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.familyId, token.familyId));
    return;
  }
  await executor.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.id, token.id));
}

async function isTokenFamilyUsable(token: typeof oauth2Tokens.$inferSelect, executor: DbExecutor = db) {
  if (!token.familyId) return false;
  const [family] = await executor
    .select({
      revoked: oauth2TokenFamilies.revoked,
      compromised: oauth2TokenFamilies.compromised,
    })
    .from(oauth2TokenFamilies)
    .where(eq(oauth2TokenFamilies.id, token.familyId))
    .limit(1);
  return Boolean(family && !family.revoked && !family.compromised);
}

// ─── 授权码端点：查询应用信息 ────────────────────────────────────────────────

export async function getAuthorizeInfo(params: {
  clientId: string;
  redirectUri: string;
  scope: string;
  responseType: string;
  prompt?: string;
}) {
  const { clientId, redirectUri, scope, responseType, prompt } = params;
  const prompts = parsePrompt(prompt);
  const client = await ensureClient(clientId);
  if (!isSafeOAuthRedirectUri(redirectUri)) {
    throw new HTTPException(400, { message: 'redirect_uri 协议不安全' });
  }

  // 校验 redirect_uri
  const allowedRedirects: string[] = client.redirectUris ?? [];
  if (!allowedRedirects.includes(redirectUri)) {
    throw new HTTPException(400, { message: 'redirect_uri 不在允许列表中' });
  }

  // 校验 response_type
  if (responseType !== 'code') {
    throw new HTTPException(400, { message: 'unsupported_response_type：仅支持 code' });
  }
  if (!client.grantTypes?.includes('authorization_code')) {
    throw new HTTPException(400, { message: '该应用不支持 authorization_code 授权' });
  }

  const requestedScopes = scope.split(' ').filter(Boolean);
  const allowedScopes: string[] = client.allowedScopes ?? [];
  const invalidScopes = requestedScopes.filter((s) => !allowedScopes.includes(s));
  if (invalidScopes.length > 0) {
    throw new HTTPException(400, { message: `不支持的 scope：${invalidScopes.join(', ')}` });
  }
  if (prompts.has('none') && requestedScopes.length === 0) {
    throw new HTTPException(400, { message: 'scope 不能为空' });
  }

  // 检查当前用户是否已授权
  const user = currentUser();
  const [grant] = await db
    .select()
    .from(oauth2UserGrants)
    .where(and(eq(oauth2UserGrants.userId, user.userId), eq(oauth2UserGrants.clientId, clientId)));
  const grantedScopes: string[] = grant?.scopes ?? [];
  const alreadyGranted = requestedScopes.length > 0 && requestedScopes.every((item) => grantedScopes.includes(item));
  const consentRequired = prompts.has('consent') || (client.requireConsent && !alreadyGranted);

  // scope 说明取自 API Scope 表（管理端可维护），缺失时回退到编码本身
  const scopeRows =
    requestedScopes.length > 0
      ? await db
          .select({
            code: apiScopes.code,
            name: apiScopes.name,
            description: apiScopes.description,
          })
          .from(apiScopes)
          .where(inArray(apiScopes.code, requestedScopes))
      : [];
  const scopeMap = new Map(scopeRows.map((row) => [row.code, row]));
  const scopeDetails = requestedScopes.map((code) => {
    const row = scopeMap.get(code);
    return {
      code,
      name: row?.name ?? code,
      description: row?.description ?? null,
      granted: grantedScopes.includes(code),
    };
  });

  return {
    clientId: client.clientId,
    name: client.name,
    logoUrl: client.logoUrl,
    description: client.description,
    requestedScopes,
    scopeDetails,
    alreadyGranted,
    consentRequired,
    /** 授权端点强制 PKCE（OAuth 2.1），前端据此在进入同意页前校验参数 */
    requiresPkce: true,
  };
}

// ─── 授权码端点：用户确认授权 ────────────────────────────────────────────────

export async function createAuthorizationCode(params: {
  clientId: string;
  redirectUri: string;
  scope: string;
  state?: string;
  nonce?: string;
  prompt?: string;
  maxAge?: number;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  responseType: 'code';
}) {
  const prompts = parsePrompt(params.prompt);
  const { clientId, redirectUri, scope, state, nonce, maxAge, codeChallenge, codeChallengeMethod, responseType } =
    params;
  if (!isSafeOAuthRedirectUri(redirectUri)) {
    throw new HTTPException(400, { message: 'redirect_uri 协议不安全' });
  }
  if (responseType !== 'code') {
    throw new HTTPException(400, { message: 'unsupported_response_type：仅支持 code' });
  }

  if (codeChallengeMethod !== 'S256') {
    throw new HTTPException(400, { message: '仅支持 PKCE S256' });
  }
  if (!codeChallenge || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
    throw new HTTPException(400, { message: 'code_challenge 格式无效' });
  }
  if (prompts.has('login')) {
    throw new HTTPException(400, { message: '重新登录后继续授权' });
  }
  const sessionCtx = await currentSessionContext();
  if (maxAge !== undefined) {
    const elapsedMs = Date.now() - sessionCtx.authTime.getTime();
    if (elapsedMs > maxAge * 1000 + 1000) {
      throw new HTTPException(400, { message: prompts.has('none') ? 'login_required' : '登录状态已过期，请重新登录' });
    }
  }

  return db.transaction(async (tx) => {
    const client = await lockUsableClient(tx, clientId);
    if (!(client.redirectUris ?? []).includes(redirectUri)) {
      throw new HTTPException(400, { message: 'redirect_uri 不在允许列表中' });
    }
    if (!client.grantTypes?.includes('authorization_code')) {
      throw new HTTPException(400, { message: '该应用不支持 authorization_code 授权' });
    }
    const requestedScopes = scope.split(' ').filter(Boolean);
    if (requestedScopes.length === 0) {
      throw new HTTPException(400, { message: 'scope 不能为空' });
    }
    const invalidScopes = requestedScopes.filter((item) => !(client.allowedScopes ?? []).includes(item));
    if (invalidScopes.length > 0) {
      throw new HTTPException(400, { message: `不支持的 scope：${invalidScopes.join(', ')}` });
    }

    const [existingGrant] = await tx
      .select()
      .from(oauth2UserGrants)
      .where(and(eq(oauth2UserGrants.userId, sessionCtx.user.userId), eq(oauth2UserGrants.clientId, clientId)))
      .limit(1);
    const alreadyGranted =
      requestedScopes.length > 0 && requestedScopes.every((item) => (existingGrant?.scopes ?? []).includes(item));
    if (prompts.has('none') && client.requireConsent && !alreadyGranted) {
      throw new HTTPException(400, { message: 'consent_required' });
    }

    await tx
      .insert(oauth2UserGrants)
      .values({ userId: sessionCtx.user.userId, clientId, scopes: requestedScopes })
      .onConflictDoUpdate({
        target: [oauth2UserGrants.userId, oauth2UserGrants.clientId],
        set: { scopes: requestedScopes, updatedAt: new Date() },
      });

    const code = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + OAUTH2_TOKEN_EXPIRY.authorizationCode * 1000);
    await tx.insert(oauth2AuthorizationCodes).values({
      codeHash: sha256(code),
      clientId,
      userId: sessionCtx.user.userId,
      redirectUri,
      scopes: requestedScopes,
      nonce: nonce ?? null,
      authTime: sessionCtx.authTime,
      sessionId: sessionCtx.sessionId,
      amr: sessionCtx.authMethods,
      codeChallenge,
      codeChallengeMethod: 'S256',
      expiresAt,
    });
    const stateParam = state ? `&state=${encodeURIComponent(state)}` : '';
    const separator = redirectUri.includes('?') ? '&' : '?';
    return { redirectUrl: `${redirectUri}${separator}code=${code}${stateParam}` };
  });
}

/**
 * 为 API 调试台签发一枚短期访问令牌。
 *
 * 调试台由服务端代为发起调用，应用可能并未开启签名通道，此时必须走 Bearer。
 * 令牌作用域取应用允许的全部 scope（与签名通道等价），有效期压到 5 分钟，
 * 用完即弃，不进入用户授权体系。
 */
export async function issueDebugAccessToken(clientId: string): Promise<string> {
  const DEBUG_TOKEN_TTL_SECONDS = 300;
  return db.transaction(async (tx) => {
    const client = await lockUsableClient(tx, clientId);
    const familyId = randomUUID();
    await tx.insert(oauth2TokenFamilies).values({ id: familyId, clientId, userId: null });
    const token = generateOpaqueToken('oat');
    await tx.insert(oauth2Tokens).values({
      tokenType: 'access',
      tokenHash: token.hash,
      tokenPrefix: token.tokenPrefix,
      familyId,
      clientId,
      userId: null,
      scopes: client.allowedScopes ?? [],
      expiresAt: new Date(Date.now() + DEBUG_TOKEN_TTL_SECONDS * 1000),
    });
    return token.raw;
  });
}

// ─── Token 端点 ──────────────────────────────────────────────────────────────

async function issueTokenPair(
  executor: DbExecutor,
  opts: {
    clientId: string;
    userId: number | null;
    scopes: string[];
    includeRefresh: boolean;
    familyId?: string;
    sessionId?: string | null;
  },
) {
  const { clientId, userId, scopes, includeRefresh } = opts;
  const familyId = opts.familyId ?? randomUUID();
  if (!opts.familyId) {
    await executor.insert(oauth2TokenFamilies).values({
      id: familyId,
      clientId,
      userId,
      sessionId: opts.sessionId ?? null,
    });
  }

  const accessTokenData = generateOpaqueToken('oat');
  const accessExpiresAt = new Date(Date.now() + OAUTH2_TOKEN_EXPIRY.accessToken * 1000);
  await executor.insert(oauth2Tokens).values({
    tokenType: 'access',
    tokenHash: accessTokenData.hash,
    tokenPrefix: accessTokenData.tokenPrefix,
    familyId,
    clientId,
    userId,
    scopes,
    expiresAt: accessExpiresAt,
  });

  let refreshTokenRaw: string | undefined;
  if (includeRefresh) {
    const refreshTokenData = generateOpaqueToken('ort');
    const refreshExpiresAt = new Date(Date.now() + OAUTH2_TOKEN_EXPIRY.refreshToken * 1000);
    await executor.insert(oauth2Tokens).values({
      tokenType: 'refresh',
      tokenHash: refreshTokenData.hash,
      tokenPrefix: refreshTokenData.tokenPrefix,
      familyId,
      clientId,
      userId,
      scopes,
      expiresAt: refreshExpiresAt,
    });
    refreshTokenRaw = refreshTokenData.raw;
  }

  return {
    access_token: accessTokenData.raw,
    token_type: 'Bearer' as const,
    expires_in: OAUTH2_TOKEN_EXPIRY.accessToken,
    refresh_token: refreshTokenRaw,
    scope: scopes.join(' '),
  };
}

export async function exchangeCodeForToken(params: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret?: string;
  codeVerifier?: string;
}) {
  const { code, redirectUri, clientId, clientSecret, codeVerifier } = params;
  if (!code) throw new OAuth2Error('invalid_request', '缺少参数 code');
  if (!clientId) throw new OAuth2Error('invalid_client');
  if (!isSafeOAuthRedirectUri(redirectUri)) {
    throw new OAuth2Error('invalid_request', 'redirect_uri 协议不安全');
  }
  if (!codeVerifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
    throw new OAuth2Error('invalid_request', 'code_verifier 格式无效（PKCE）');
  }
  const result = await db.transaction(async (tx) => {
    const client = await lockUsableClientForToken(tx, clientId);
    if (!client.isPublic) {
      if (!clientSecret || !clientSecretMatches(clientSecret, client)) {
        throw new OAuth2Error('invalid_client');
      }
    }
    if (!client.grantTypes?.includes('authorization_code')) {
      throw new OAuth2Error('unauthorized_client', '该应用不支持 authorization_code 授权');
    }
    const [row] = await tx
      .select()
      .from(oauth2AuthorizationCodes)
      .where(and(eq(oauth2AuthorizationCodes.codeHash, sha256(code)), eq(oauth2AuthorizationCodes.clientId, clientId)))
      .for('update')
      .limit(1);
    if (!row) throw new OAuth2Error('invalid_grant', '授权码不存在');
    if (row.used) throw new OAuth2Error('invalid_grant', '授权码已使用');
    if (row.expiresAt < new Date()) throw new OAuth2Error('invalid_grant', '授权码已过期');
    if (row.redirectUri !== redirectUri) throw new OAuth2Error('invalid_grant', 'redirect_uri 不匹配');
    if (!row.codeChallenge || row.codeChallengeMethod !== 'S256' || !verifyPkceS256(codeVerifier, row.codeChallenge)) {
      throw new OAuth2Error('invalid_grant', 'code_verifier 验证失败');
    }
    const scopes: string[] = row.scopes ?? [];
    if (scopes.some((scope) => !(client.allowedScopes ?? []).includes(scope))) {
      throw new OAuth2Error('invalid_grant', '授权范围已变更，请重新授权');
    }
    const usableUser = await getUsableOAuthUser(row.userId, tx);
    if (!usableUser) {
      throw new OAuth2Error('invalid_grant', '用户或租户已停用');
    }
    const consumed = await tx
      .update(oauth2AuthorizationCodes)
      .set({ used: true })
      .where(and(eq(oauth2AuthorizationCodes.id, row.id), eq(oauth2AuthorizationCodes.used, false)))
      .returning({ id: oauth2AuthorizationCodes.id });
    if (consumed.length === 0) {
      throw new OAuth2Error('invalid_grant', '授权码已使用');
    }
    const includeRefresh = scopes.includes('offline_access') && client.grantTypes?.includes('refresh_token') === true;
    const tokens = await issueTokenPair(tx, {
      clientId,
      userId: row.userId,
      scopes,
      includeRefresh,
      sessionId: row.sessionId,
    });
    return {
      tokens,
      scopes,
      user: usableUser,
      nonce: row.nonce,
      authTime: row.authTime,
      sessionId: row.sessionId,
      amr: row.amr,
    };
  });

  let idToken: string | undefined;
  if (result.scopes.includes('openid')) {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const claims = await buildOidcClaims(result.user, result.scopes);
    const payload: Record<string, unknown> = {
      ...claims,
      iss: config.oidc.issuer,
      aud: clientId,
      iat: nowSeconds,
      exp: nowSeconds + config.oidc.idTokenTtlSeconds,
      auth_time: Math.floor((result.authTime ?? new Date()).getTime() / 1000),
    };
    if (result.nonce) payload.nonce = result.nonce;
    if (result.sessionId) payload.sid = result.sessionId;
    if (result.amr?.length) payload.amr = result.amr;
    idToken = await signJwt(payload);
  }
  return idToken ? { ...result.tokens, id_token: idToken } : result.tokens;
}

export async function clientCredentialsToken(params: { clientId: string; clientSecret: string; scope: string }) {
  const { clientId, clientSecret, scope } = params;
  return db.transaction(async (tx) => {
    const client = await lockUsableClientForToken(tx, clientId);
    if (client.isPublic || !clientSecretMatches(clientSecret, client)) {
      throw new OAuth2Error('invalid_client');
    }
    if (!client.grantTypes?.includes('client_credentials')) {
      throw new OAuth2Error('unauthorized_client', '该应用不支持 client_credentials 授权');
    }
    const requestedScopes = scope.split(' ').filter(Boolean);
    const identityScopes = requestedScopes.filter((item) => OIDC_IDENTITY_SCOPES.has(item));
    if (identityScopes.length > 0) {
      throw new OAuth2Error('invalid_scope', `client_credentials 不能申请身份 scope：${identityScopes.join(', ')}`);
    }
    const invalidScopes = requestedScopes.filter((item) => !(client.allowedScopes ?? []).includes(item));
    if (invalidScopes.length > 0) {
      throw new OAuth2Error('invalid_scope', `不支持的 scope：${invalidScopes.join(', ')}`);
    }
    return issueTokenPair(tx, { clientId, userId: null, scopes: requestedScopes, includeRefresh: false });
  });
}

export async function refreshAccessToken(params: {
  refreshToken: string;
  clientId: string;
  clientSecret?: string;
  /** RFC 6749 §6：允许请求窄于原授权的 scope 子集 */
  scope?: string;
}) {
  const { refreshToken, clientId, clientSecret } = params;
  if (!refreshToken) throw new OAuth2Error('invalid_request', '缺少参数 refresh_token');
  if (!clientId) throw new OAuth2Error('invalid_client');
  const tokenHash = sha256(refreshToken);
  const result = await db.transaction(async (tx) => {
    const client = await lockUsableClientForToken(tx, clientId);
    if (!client.grantTypes?.includes('refresh_token')) {
      throw new OAuth2Error('unauthorized_client', '该应用不支持 refresh_token 授权');
    }
    if (!client.isPublic && (!clientSecret || !clientSecretMatches(clientSecret, client))) {
      throw new OAuth2Error('invalid_client');
    }

    const [row] = await tx
      .select()
      .from(oauth2Tokens)
      .where(
        and(
          eq(oauth2Tokens.tokenHash, tokenHash),
          eq(oauth2Tokens.tokenType, 'refresh'),
          eq(oauth2Tokens.clientId, clientId),
        ),
      )
      .for('update')
      .limit(1);
    if (!row) throw new OAuth2Error('invalid_grant', 'refresh_token 不存在');
    if (!row.familyId) {
      await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.id, row.id));
      return { error: '旧版 refresh_token 已失效，请重新授权' } as const;
    }

    const [family] = await tx
      .select()
      .from(oauth2TokenFamilies)
      .where(eq(oauth2TokenFamilies.id, row.familyId))
      .for('update')
      .limit(1);
    if (!family) {
      await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.id, row.id));
      return { error: '令牌族不存在' } as const;
    }
    if (row.revoked || family.revoked || family.compromised) {
      await tx
        .update(oauth2TokenFamilies)
        .set({ revoked: true, compromised: true })
        .where(eq(oauth2TokenFamilies.id, family.id));
      await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.familyId, family.id));
      return { error: '检测到 refresh_token 重放，令牌族已撤销' } as const;
    }
    if (row.expiresAt && row.expiresAt < new Date()) {
      await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.id, row.id));
      return { error: 'refresh_token 已过期' } as const;
    }
    const scopes: string[] = row.scopes ?? [];
    // 可选缩窄：请求的 scope 必须是原授予的子集，超限以 invalid_scope 拒绝且不撤销令牌族
    const requestedScopes = params.scope ? params.scope.split(' ').filter(Boolean) : [];
    const outOfGrant = requestedScopes.filter((item) => !scopes.includes(item));
    if (outOfGrant.length > 0) {
      throw new OAuth2Error('invalid_scope', `不支持的 scope：${outOfGrant.join(', ')}`);
    }
    const effectiveScopes = requestedScopes.length > 0 ? requestedScopes : scopes;
    if (scopes.some((item) => !(client.allowedScopes ?? []).includes(item))) {
      await tx.update(oauth2TokenFamilies).set({ revoked: true }).where(eq(oauth2TokenFamilies.id, family.id));
      await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.familyId, family.id));
      return { error: '授权范围已变更，请重新授权' } as const;
    }
    if (row.userId && !(await getUsableOAuthUser(row.userId, tx))) {
      await tx.update(oauth2TokenFamilies).set({ revoked: true }).where(eq(oauth2TokenFamilies.id, family.id));
      await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.familyId, family.id));
      return { error: '用户或租户已停用' } as const;
    }

    await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.id, row.id));
    const tokens = await issueTokenPair(tx, {
      clientId,
      userId: row.userId,
      scopes: effectiveScopes,
      includeRefresh:
        effectiveScopes.includes('offline_access') && client.grantTypes?.includes('refresh_token') === true,
      familyId: family.id,
      sessionId: family.sessionId,
    });
    return { tokens } as const;
  });
  if ('error' in result) {
    throw new OAuth2Error('invalid_grant', result.error);
  }
  return result.tokens;
}

// ─── Token 撤销 ──────────────────────────────────────────────────────────────

export async function revokeTokenByValue(token: string, clientId: string, clientSecret?: string) {
  if (!token) throw new OAuth2Error('invalid_request', '缺少参数 token');
  if (!clientId) throw new OAuth2Error('invalid_client');
  const tokenHash = sha256(token);
  await db.transaction(async (tx) => {
    const [client] = await tx
      .select()
      .from(oauth2Clients)
      .where(eq(oauth2Clients.clientId, clientId))
      .for('update')
      .limit(1);
    if (!client) throw new OAuth2Error('invalid_client');
    if (!client.isPublic && (!clientSecret || !clientSecretMatches(clientSecret, client))) {
      throw new OAuth2Error('invalid_client');
    }
    const [row] = await tx
      .select()
      .from(oauth2Tokens)
      .where(and(eq(oauth2Tokens.tokenHash, tokenHash), eq(oauth2Tokens.clientId, clientId)))
      .for('update')
      .limit(1);
    if (!row) return;
    if (row.tokenType === 'refresh' && row.familyId) {
      await tx
        .select({ id: oauth2TokenFamilies.id })
        .from(oauth2TokenFamilies)
        .where(eq(oauth2TokenFamilies.id, row.familyId))
        .for('update')
        .limit(1);
      await revokeTokenFamily(tx, row);
      return;
    }
    await tx.update(oauth2Tokens).set({ revoked: true }).where(eq(oauth2Tokens.id, row.id));
  });
  // RFC 7009：无论是否找到，都返回 200
}

// ─── Token 自省 ──────────────────────────────────────────────────────────────

export async function introspectToken(token: string, clientId: string, clientSecret: string) {
  if (!token) throw new OAuth2Error('invalid_request', '缺少参数 token');
  if (!clientId || !clientSecret) throw new OAuth2Error('invalid_client');
  const client = await ensureClientForToken(clientId);
  if (client.isPublic || !clientSecretMatches(clientSecret, client)) {
    throw new OAuth2Error('invalid_client');
  }
  const tokenHash = sha256(token);
  const [row] = await db
    .select()
    .from(oauth2Tokens)
    .where(and(eq(oauth2Tokens.tokenHash, tokenHash), eq(oauth2Tokens.clientId, clientId)));

  if (!row || row.revoked || (row.expiresAt && row.expiresAt < new Date())) {
    return { active: false };
  }
  if (!(await isTokenFamilyUsable(row))) return { active: false };

  let username: string | undefined;
  if (row.userId) {
    const user = await getUsableOAuthUser(row.userId);
    if (!user) return { active: false };
    username = user.username;
  }

  return {
    active: true,
    scope: (row.scopes ?? []).join(' '),
    client_id: row.clientId,
    username,
    exp: row.expiresAt ? Math.floor(row.expiresAt.getTime() / 1000) : undefined,
    iat: Math.floor(row.createdAt.getTime() / 1000),
    sub: row.userId?.toString(),
    // RFC 7662 token_type 为令牌类型标识：access 令牌恒为 Bearer，refresh 不报
    token_type: row.tokenType === 'access' ? 'Bearer' : undefined,
  };
}

// ─── 开放网关 Bearer 通道：解析 access token ─────────────────────────────────

export interface ResolvedAccessToken {
  clientId: string;
  userId: number | null;
  /** 该令牌实际被授予的 scope（用户授权粒度），网关据此做 scope 校验 */
  scopes: string[];
}

/**
 * 解析开放网关的 Bearer access token。
 *
 * 与 `getUserInfoByToken` 的区别：这里只做「令牌是否可用」的判定并返回主体信息，
 * 不要求令牌一定绑定用户（client_credentials 令牌同样合法），供网关构造 principal。
 * 返回 null 表示令牌无效，由调用方决定响应形态。
 */
export async function resolveAccessToken(accessToken: string): Promise<ResolvedAccessToken | null> {
  const tokenHash = sha256(accessToken);
  const [row] = await db
    .select()
    .from(oauth2Tokens)
    .where(and(eq(oauth2Tokens.tokenHash, tokenHash), eq(oauth2Tokens.tokenType, 'access')));
  if (!row || row.revoked || (row.expiresAt && row.expiresAt < new Date())) return null;
  if (!(await isTokenFamilyUsable(row))) return null;
  // 用户令牌需确认用户与租户仍可用，避免停用账号的令牌继续调用
  if (row.userId && !(await getUsableOAuthUser(row.userId))) return null;
  return { clientId: row.clientId, userId: row.userId ?? null, scopes: row.scopes ?? [] };
}

// ─── UserInfo ────────────────────────────────────────────────────────────────

export async function getUserInfoByToken(accessToken: string) {
  const tokenHash = sha256(accessToken);
  const [row] = await db
    .select()
    .from(oauth2Tokens)
    .where(and(eq(oauth2Tokens.tokenHash, tokenHash), eq(oauth2Tokens.tokenType, 'access')));
  if (!row || row.revoked || (row.expiresAt && row.expiresAt < new Date())) {
    throw new OAuth2Error('invalid_token');
  }
  if (!(await isTokenFamilyUsable(row))) throw new OAuth2Error('invalid_token');
  await ensureClientForToken(row.clientId);
  if (!row.userId) {
    throw new OAuth2Error('invalid_request', 'client_credentials 令牌不含用户信息');
  }

  const user = await getUsableOAuthUser(row.userId);
  if (!user) throw new OAuth2Error('invalid_token', '用户或租户已停用');

  const scopes: string[] = row.scopes ?? [];
  if (!scopes.includes('openid')) {
    throw new OAuth2Error('invalid_token', '访问令牌缺少 openid scope');
  }
  return buildOidcClaims(user, scopes);
}
