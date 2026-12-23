/** 企业 SSO 登录（OIDC/SAML/LDAP 回调、JIT 建号与单用户同步）（原 identity-providers.service.ts）。 */
import crypto from 'node:crypto';
import { config } from '../../../config';
import redis from '../../../lib/redis';
import { db } from '../../../db';
import { tenantIdentityProviders, userIdentityAccounts, users, type UserRow } from '../../../db/schema';
import { httpGet, httpPost, HttpClientError } from '../../../lib/http-client';
import { hashPassword } from '../../../lib/password';
import { isSourceChallenged, clearLoginAttempts, recordLoginFailure } from '../../../lib/session-manager';
import { getSettings } from '../../../lib/settings';
import { exactTenantCondition } from '../../../lib/tenant';
import { reserveTenantSeats } from '../../../lib/tenant-quota';
import { completeLoginWithMfa, recordLoginLog, type DeviceInfo } from '../auth.service';
import { provisionUserRoles } from '../authority-write.service';
import { resolveGrantableDefaultRoleIds, userHasPlatformSuperRole } from '../role-grant';
import { syncUserDynamicMembershipsSafe } from '../user-group-rules.service';
import {
  isDirectoryProviderType,
  ensureDirectoryProvider,
  prepareDirectoryClient,
  mapDirectoryProfile,
  searchDirectoryEntries,
} from './directory';
import { getEnterpriseLoginProvider, getUsableProvider } from './discovery';
import {
  normalizeMapping,
  readMappedString,
  OIDC_STATE_TTL,
  OIDC_STATE_PREFIX,
  SAML_STATE_TTL,
  SAML_STATE_PREFIX,
  SAML_REQUEST_PREFIX,
  SAML_LOGIN_TICKET_TTL,
  SAML_LOGIN_TICKET_PREFIX,
} from './shared';
import type { CacheItem, CacheProvider, Profile, SAML } from '@node-saml/node-saml';
import { trimTrailingSlash } from '@zenith/shared/core';
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { Entry } from 'ldapts';

/** 企业 SSO 的登录收口：复用 auth.service 的 MFA 决策 + 密码过期检查 + finalizeLogin */
const completeEnterpriseLogin = completeLoginWithMfa;

interface EnterpriseAuthStatePayload {
  providerId: number;
  tenantId: number | null;
  redirectTo?: string | null;
  ip: string;
  ua: string;
  samlRequestId?: string;
}

type EnterpriseLoginResult = Awaited<ReturnType<typeof completeLoginWithMfa>>;

interface SamlLoginTicketPayload {
  loginResult: EnterpriseLoginResult;
  redirectTo?: string | null;
}

function oidcRedirectUri(): string {
  return `${config.oauth.callbackBaseUrl}/enterprise/callback`;
}

function samlAcsUrl(): string {
  return `${trimTrailingSlash(config.oauth.samlAcsBaseUrl)}/api/auth/enterprise/saml/acs`;
}

function enterpriseCallbackUrl(ticket: string): string {
  const url = new URL(`${trimTrailingSlash(config.oauth.callbackBaseUrl)}/enterprise/callback`);
  url.searchParams.set('samlTicket', ticket);
  return url.toString();
}

function randomToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString('hex');
}

class RedisSamlCacheProvider implements CacheProvider {
  constructor(
    private readonly prefix: string,
    private readonly ttlSeconds: number,
  ) {}

  async saveAsync(key: string, value: string): Promise<CacheItem> {
    await redis.set(`${this.prefix}${key}`, value, 'EX', this.ttlSeconds);
    return { value, createdAt: Date.now() };
  }

  async getAsync(key: string): Promise<string | null> {
    if (!key) return null;
    return redis.get(`${this.prefix}${key}`);
  }

  async removeAsync(key: string | null): Promise<string | null> {
    if (!key) return null;
    const redisKey = `${this.prefix}${key}`;
    const value = await redis.get(redisKey);
    await redis.del(redisKey);
    return value;
  }
}

function getSamlSpEntityId(provider: typeof tenantIdentityProviders.$inferSelect): string {
  const spEntityId = provider.samlEntityId?.trim();
  if (!spEntityId) throw new HTTPException(400, { message: 'SAML SP Entity ID 未配置' });
  return spEntityId;
}

async function createSamlClient(
  provider: typeof tenantIdentityProviders.$inferSelect,
  options: { onRequestId?: (id: string) => void } = {},
): Promise<SAML> {
  if (!provider.samlSsoUrl) throw new HTTPException(400, { message: 'SAML SSO URL 未配置' });
  if (!provider.samlCertificate) throw new HTTPException(400, { message: 'SAML 签名证书未配置' });
  const spEntityId = getSamlSpEntityId(provider);
  const idpIssuer = provider.issuer?.trim();
  if (!idpIssuer) throw new HTTPException(400, { message: 'SAML IdP Issuer 未配置' });
  const { SAML: SamlCtor, ValidateInResponseTo } = await import('@node-saml/node-saml');
  return new SamlCtor({
    entryPoint: provider.samlSsoUrl,
    idpCert: provider.samlCertificate,
    issuer: spEntityId,
    audience: spEntityId,
    idpIssuer,
    callbackUrl: samlAcsUrl(),
    identifierFormat: null,
    disableRequestedAuthnContext: true,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: 120_000,
    maxAssertionAgeMs: SAML_STATE_TTL * 1000,
    requestIdExpirationPeriodMs: SAML_STATE_TTL * 1000,
    validateInResponseTo: ValidateInResponseTo.always,
    cacheProvider: new RedisSamlCacheProvider(`${SAML_REQUEST_PREFIX}${provider.id}:`, SAML_STATE_TTL),
    generateUniqueId: () => {
      const id = `_${randomToken(20)}`;
      options.onRequestId?.(id);
      return id;
    },
  });
}

export async function generateEnterpriseAuthUrl(
  providerId: number,
  client: { ip: string; ua: string; tenantCode?: string; redirectTo?: string | null },
) {
  const provider = await getEnterpriseLoginProvider(providerId, client.tenantCode);
  if (isDirectoryProviderType(provider.type)) {
    throw new HTTPException(400, { message: 'LDAP/AD 身份源不支持跳转授权，请使用目录账号密码登录' });
  }
  if (provider.type === 'saml') {
    const state = randomToken();
    let samlRequestId: string | undefined;
    const payload: EnterpriseAuthStatePayload = {
      providerId: provider.id,
      tenantId: provider.tenantId,
      redirectTo: client.redirectTo ?? null,
      ip: client.ip,
      ua: client.ua,
    };
    const authUrl = await (
      await createSamlClient(provider, {
        onRequestId: (id) => {
          samlRequestId = id;
        },
      })
    ).getAuthorizeUrlAsync(state, undefined, {});
    if (!samlRequestId) throw new HTTPException(500, { message: 'SAML AuthnRequest 生成失败' });
    payload.samlRequestId = samlRequestId;
    await redis.set(`${SAML_STATE_PREFIX}${state}`, JSON.stringify(payload), 'EX', SAML_STATE_TTL);
    return { authUrl, state };
  }
  if (!provider.authorizationEndpoint || !provider.clientId) {
    throw new HTTPException(400, { message: 'OIDC 授权端点或 Client ID 未配置' });
  }
  const state = randomToken();
  const payload: EnterpriseAuthStatePayload = {
    providerId: provider.id,
    tenantId: provider.tenantId,
    redirectTo: client.redirectTo ?? null,
    ip: client.ip,
    ua: client.ua,
  };
  await redis.set(`${OIDC_STATE_PREFIX}${state}`, JSON.stringify(payload), 'EX', OIDC_STATE_TTL);
  const params = new URLSearchParams({
    client_id: provider.clientId,
    redirect_uri: oidcRedirectUri(),
    response_type: 'code',
    scope: provider.scopes || 'openid profile email',
    state,
  });
  return { authUrl: `${provider.authorizationEndpoint}?${params}`, state };
}

export function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

interface OidcTokenResponse {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: string;
  error_description?: string;
}

async function exchangeOidcCode(
  provider: typeof tenantIdentityProviders.$inferSelect,
  code: string,
): Promise<OidcTokenResponse> {
  if (!provider.tokenEndpoint || !provider.clientId)
    throw new HTTPException(400, { message: 'OIDC Token Endpoint 或 Client ID 未配置' });
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: oidcRedirectUri(),
    client_id: provider.clientId,
  });
  if (provider.clientSecret) body.set('client_secret', provider.clientSecret);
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

async function loadOidcProfile(provider: typeof tenantIdentityProviders.$inferSelect, token: OidcTokenResponse) {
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

export function normalizeExternalProfile(
  provider: typeof tenantIdentityProviders.$inferSelect,
  profile: Record<string, unknown>,
) {
  const mapping = normalizeMapping(provider.attributeMapping, provider.type);
  const subject = readMappedString(profile, mapping.subject);
  const fallbackSubject = readMappedString(profile, 'dn');
  const resolvedSubject = subject ?? fallbackSubject;
  if (!resolvedSubject) throw new HTTPException(400, { message: '企业身份源未返回用户唯一标识' });
  const email = readMappedString(profile, mapping.email);
  const username =
    readMappedString(profile, mapping.username) ?? email?.split('@')[0] ?? `idp_${resolvedSubject.slice(0, 24)}`;
  const nickname = readMappedString(profile, mapping.nickname) ?? username;
  const phone = readMappedString(profile, mapping.phone);
  const department = readMappedString(profile, mapping.department);
  return { subject: resolvedSubject, email, username, nickname, phone, department };
}

type NormalizedExternalProfile = ReturnType<typeof normalizeExternalProfile>;

const OIDC_EMAIL_VERIFIED_CLAIM = 'email_verified';

/**
 * IdP 是否断言邮箱已验证：OIDC 读标准 claim `email_verified`；
 * SAML / LDAP / AD 没有对应标准字段，视企业目录为权威源。
 */
function externalEmailVerified(
  provider: typeof tenantIdentityProviders.$inferSelect,
  profile: Record<string, unknown>,
): boolean {
  if (provider.type !== 'oidc') return true;
  const value = profile[OIDC_EMAIL_VERIFIED_CLAIM];
  return value === true || value === 'true';
}

/**
 * 按邮箱查找可与外部身份关联的本地账号（登录 / 同步共用）：
 * - 只按邮箱匹配 —— username 由 IdP 任意指定且 `admin` 之类可枚举，不能作为关联依据；
 * - 限定在身份源自己的租户作用域内，且必须唯一命中；
 * - 登录路径要求身份源显式开启 `autoLinkByEmail`（默认关闭）并由 IdP 断言邮箱已验证；
 * - 目标账号不得持有平台超管角色：超管只能在已登录态下显式绑定，任何自动路径都不接管它。
 */
async function findLinkableUserByEmail(
  provider: typeof tenantIdentityProviders.$inferSelect,
  external: NormalizedExternalProfile,
  profile: Record<string, unknown>,
  options: { requireOptIn: boolean },
): Promise<UserRow | null> {
  if (!external.email) return null;
  if (options.requireOptIn && (!provider.autoLinkByEmail || !externalEmailVerified(provider, profile))) return null;
  const tenant = exactTenantCondition(users.tenantId, provider.tenantId);
  const matches = await db
    .select()
    .from(users)
    .where(and(eq(users.email, external.email), tenant))
    .limit(2);
  if (matches.length !== 1) return null;
  const [matched] = matches;
  // 登录路径不给已禁用账号建立绑定（登录本身也会被拒绝）；管理员同步允许先绑定、后启用
  if (options.requireOptIn && matched.status !== 'enabled') return null;
  if (await userHasPlatformSuperRole(matched.id)) return null;
  return matched;
}

function identityAccountValues(input: {
  providerId: number;
  userId: number;
  external: NormalizedExternalProfile;
  profile: Record<string, unknown>;
  lastLoginAt?: Date;
}) {
  return {
    userId: input.userId,
    providerId: input.providerId,
    subject: input.external.subject,
    email: input.external.email,
    username: input.external.username,
    displayName: input.external.nickname,
    rawProfile: input.profile,
    ...(input.lastLoginAt ? { lastLoginAt: input.lastLoginAt } : {}),
  };
}

function assignStringAlias(target: Record<string, unknown>, key: string, value: unknown) {
  if (target[key] !== undefined) return;
  if (typeof value === 'string' && value.trim()) target[key] = value.trim();
}

function mapSamlProfile(profile: Profile): Record<string, unknown> {
  const source = profile as Record<string, unknown>;
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'function') record[key] = value;
  }
  const attrs = source.attributes;
  if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
    for (const [key, value] of Object.entries(attrs as Record<string, unknown>)) {
      if (record[key] === undefined) record[key] = value;
    }
  }
  assignStringAlias(record, 'NameID', profile.nameID);
  assignStringAlias(record, 'nameId', profile.nameID);
  assignStringAlias(record, 'sub', profile.nameID);
  assignStringAlias(record, 'email', profile.email ?? profile.mail ?? profile['urn:oid:0.9.2342.19200300.100.1.3']);
  assignStringAlias(record, 'username', record.uid ?? record.userName ?? record.email);
  assignStringAlias(record, 'displayName', record.displayName ?? record.cn ?? record.name);
  return record;
}

/** 已绑定的外部身份账号（providerId + subject 唯一） */
async function findIdentityAccount(providerId: number, subject: string) {
  const [account] = await db
    .select()
    .from(userIdentityAccounts)
    .where(and(eq(userIdentityAccounts.providerId, providerId), eq(userIdentityAccounts.subject, subject)))
    .limit(1);
  return account;
}

/**
 * JIT 建号（登录路径与管理员目录同步共用）：事务内占用租户席位 → 建用户 → 绑定身份账号 →
 * 授予可授予的默认角色（永不授予平台保留角色）；提交后异步补动态成员关系。
 * 调用方已确认 `provider.jitEnabled` 且 `external.email` 存在。
 */
async function provisionJitUser(
  provider: typeof tenantIdentityProviders.$inferSelect,
  external: NormalizedExternalProfile & { email: string },
  profile: Record<string, unknown>,
  opts: { lastLoginAt?: Date; phone?: string | null; membershipReason: string },
) {
  const password = await hashPassword(crypto.randomBytes(32).toString('hex'));
  const created = await db.transaction(async (tx) => {
    await reserveTenantSeats(tx, provider.tenantId ?? null);
    const [user] = await tx
      .insert(users)
      .values({
        username: external.username.slice(0, 32),
        nickname: external.nickname.slice(0, 32),
        email: external.email,
        ...(opts.phone !== undefined ? { phone: opts.phone } : {}),
        password,
        tenantId: provider.tenantId ?? null,
      })
      .returning();
    await tx.insert(userIdentityAccounts).values(
      identityAccountValues({
        providerId: provider.id,
        userId: user.id,
        external,
        profile,
        lastLoginAt: opts.lastLoginAt,
      }),
    );
    const roleIds = await resolveGrantableDefaultRoleIds(provider.defaultRoleIds, provider.tenantId ?? null, tx);
    if (roleIds.length > 0) {
      await provisionUserRoles(tx, user.id, roleIds, provider.tenantId ?? null);
    }
    return user;
  });
  syncUserDynamicMembershipsSafe([created.id], opts.membershipReason);
  return created;
}

/**
 * 登录路径：解析外部身份对应的本地账号。
 * 1) 已绑定（providerId + subject）→ 直接返回；
 * 2) 身份源开启 autoLinkByEmail 且 IdP 断言邮箱已验证 → 关联唯一命中的本地账号（排除平台超管）；
 * 3) 否则按 JIT 建号，默认角色经 resolveGrantableDefaultRoleIds 过滤（永不授予平台保留角色）。
 * 未命中且未开 JIT → 403，请管理员先同步 / 绑定；不再按 username 隐式关联。
 */
export async function findOrCreateUserForProvider(
  provider: typeof tenantIdentityProviders.$inferSelect,
  profile: Record<string, unknown>,
) {
  const external = normalizeExternalProfile(provider, profile);
  const now = new Date();
  const existingAccount = await findIdentityAccount(provider.id, external.subject);
  if (existingAccount) {
    const [user] = await db.select().from(users).where(eq(users.id, existingAccount.userId)).limit(1);
    if (!user) throw new HTTPException(401, { message: '绑定用户不存在' });
    await db
      .update(userIdentityAccounts)
      .set({ lastLoginAt: now, rawProfile: profile })
      .where(eq(userIdentityAccounts.id, existingAccount.id));
    return user;
  }

  const matchedUser = await findLinkableUserByEmail(provider, external, profile, { requireOptIn: true });
  if (matchedUser) {
    await db.insert(userIdentityAccounts).values(
      identityAccountValues({
        providerId: provider.id,
        userId: matchedUser.id,
        external,
        profile,
        lastLoginAt: now,
      }),
    );
    return matchedUser;
  }

  if (!provider.jitEnabled)
    throw new HTTPException(403, { message: '未找到已绑定账号，请联系管理员完成账号绑定或启用 JIT 创建' });
  if (!external.email) throw new HTTPException(400, { message: '企业身份源未返回邮箱，无法自动创建账号' });
  return provisionJitUser(provider, { ...external, email: external.email }, profile, {
    lastLoginAt: now,
    membershipReason: 'SSO JIT 建号',
  });
}

type ProviderSyncAction = 'created' | 'linked' | 'updated' | 'skipped';

/**
 * 管理员显式触发的目录同步：允许按邮箱把目录条目关联到本地账号（同样排除平台超管），
 * 但邮箱是找回密码的凭证通道 —— 只有身份源声明「以目录邮箱为准」（autoLinkByEmail）时才允许同步覆盖本地邮箱。
 */
export async function syncUserForProvider(
  provider: typeof tenantIdentityProviders.$inferSelect,
  profile: Record<string, unknown>,
): Promise<ProviderSyncAction> {
  const external = normalizeExternalProfile(provider, profile);
  const existingAccount = await findIdentityAccount(provider.id, external.subject);

  if (existingAccount) {
    const [user] = await db.select().from(users).where(eq(users.id, existingAccount.userId)).limit(1);
    if (!user) return 'skipped';
    await Promise.all([
      db
        .update(userIdentityAccounts)
        .set({
          email: external.email,
          username: external.username,
          displayName: external.nickname,
          rawProfile: profile,
        })
        .where(eq(userIdentityAccounts.id, existingAccount.id)),
      db
        .update(users)
        .set({
          ...(provider.autoLinkByEmail && external.email ? { email: external.email } : {}),
          nickname: external.nickname.slice(0, 32),
          phone: external.phone ?? user.phone,
        })
        .where(eq(users.id, user.id)),
    ]);
    return 'updated';
  }

  const matchedUser = await findLinkableUserByEmail(provider, external, profile, { requireOptIn: false });
  if (matchedUser) {
    await db.insert(userIdentityAccounts).values(
      identityAccountValues({
        providerId: provider.id,
        userId: matchedUser.id,
        external,
        profile,
      }),
    );
    return 'linked';
  }

  if (!provider.jitEnabled || !external.email) return 'skipped';
  await provisionJitUser(provider, { ...external, email: external.email }, profile, {
    phone: external.phone ?? null,
    membershipReason: '身份源同步建号',
  });
  return 'created';
}

export async function handleEnterpriseLdapLogin(input: {
  providerId: number;
  tenantCode?: string;
  username: string;
  password: string;
  redirectTo?: string | null;
  ip: string;
  ua: string;
  deviceInfo?: DeviceInfo;
  deviceId?: string;
}) {
  const provider = await getEnterpriseLoginProvider(input.providerId, input.tenantCode);
  ensureDirectoryProvider(provider);
  const lockKey = `enterprise:${provider.id}:${input.username.toLowerCase()}`;
  // 失败防护按「账号 × 来源」计数：企业 LDAP 没有验证码环节，只节流失败的那个来源，
  // 不给攻击者用他人的目录用户名把真正的用户挡在门外（目录账号永不被锁定）
  if (await isSourceChallenged(lockKey, input.ip)) {
    throw new HTTPException(429, { message: '登录尝试过于频繁，请稍后再试' });
  }
  // 企业身份源归属租户的身份安全策略（平台级身份源用平台策略）
  const { loginChallenge } = await getSettings('identitySecurity', { tenantId: provider.tenantId ?? null });
  const failCredentials = async () => {
    await Promise.all([
      recordLoginLog({
        ip: input.ip,
        ua: input.ua,
        username: input.username,
        status: 'fail',
        message: `企业身份源 ${provider.name} 目录账号或密码错误`,
        tenantId: provider.tenantId ?? null,
      }),
      recordLoginFailure(lockKey, input.ip, loginChallenge, provider.tenantId ?? null),
    ]);
    throw new HTTPException(400, { message: '目录账号或密码错误' });
  };

  let entry: Entry;
  try {
    const entries = await searchDirectoryEntries(provider, {
      mode: 'login',
      username: input.username,
      limit: 2,
    });
    if (entries.length !== 1) await failCredentials();
    entry = entries[0];
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    await recordLoginLog({
      ip: input.ip,
      ua: input.ua,
      username: input.username,
      status: 'fail',
      message: `企业身份源 ${provider.name} 目录查询失败`,
      tenantId: provider.tenantId ?? null,
    });
    throw new HTTPException(400, { message: '目录登录暂不可用，请联系管理员' });
  }

  const client = await prepareDirectoryClient(provider);
  try {
    await client.bind(entry.dn, input.password);
  } catch (err) {
    const { InvalidCredentialsError } = await import('ldapts');
    if (err instanceof InvalidCredentialsError) await failCredentials();
    await recordLoginLog({
      ip: input.ip,
      ua: input.ua,
      username: input.username,
      status: 'fail',
      message: `企业身份源 ${provider.name} 目录认证失败`,
      tenantId: provider.tenantId ?? null,
    });
    throw new HTTPException(400, { message: '目录认证失败，请联系管理员' });
  } finally {
    await client.unbind().catch(() => undefined);
  }

  const { profile } = mapDirectoryProfile(provider, entry);
  const user = await findOrCreateUserForProvider(provider, profile);
  if (user.status === 'disabled') {
    await recordLoginLog({
      ip: input.ip,
      ua: input.ua,
      username: input.username,
      status: 'fail',
      message: '账号已被禁用',
      userId: user.id,
      tenantId: user.tenantId ?? null,
    });
    throw new HTTPException(403, { message: '账号已被禁用' });
  }
  await clearLoginAttempts(lockKey, input.ip);
  const loginResult = await completeEnterpriseLogin(
    user,
    { ip: input.ip, ua: input.ua, deviceInfo: input.deviceInfo, deviceId: input.deviceId },
    `企业身份源 ${provider.name} LDAP 登录成功`,
  );
  return { loginResult, redirectTo: input.redirectTo ?? null };
}

async function consumeEnterpriseAuthState(stateKey: string): Promise<EnterpriseAuthStatePayload> {
  const raw = await redis.get(stateKey);
  if (!raw) throw new HTTPException(400, { message: '企业登录状态已过期，请重新发起登录' });
  await redis.del(stateKey);
  const payload = JSON.parse(raw) as EnterpriseAuthStatePayload;
  if (payload.tenantId === undefined) throw new HTTPException(400, { message: '企业登录状态已过期，请重新发起登录' });
  return payload;
}

export async function handleEnterpriseOidcCallback(
  code: string,
  state: string,
  deviceInfo?: DeviceInfo,
  deviceId?: string,
) {
  const payload = await consumeEnterpriseAuthState(`${OIDC_STATE_PREFIX}${state}`);
  const provider = await getUsableProvider(payload.providerId, payload.tenantId);
  if (provider.type !== 'oidc') throw new HTTPException(400, { message: '身份源类型不匹配' });
  const token = await exchangeOidcCode(provider, code);
  const profile = await loadOidcProfile(provider, token);
  const user = await findOrCreateUserForProvider(provider, profile);
  if (user.status === 'disabled') throw new HTTPException(403, { message: '账号已被禁用' });
  const loginResult = await completeEnterpriseLogin(
    user,
    { ip: payload.ip, ua: payload.ua, deviceInfo, deviceId },
    `企业身份源 ${provider.name} 登录成功`,
  );
  return { loginResult, redirectTo: payload.redirectTo ?? null };
}

export async function handleEnterpriseSamlAcs(samlResponse: string, relayState: string) {
  if (!samlResponse) throw new HTTPException(400, { message: 'SAMLResponse 不能为空' });
  if (!relayState) throw new HTTPException(400, { message: 'RelayState 不能为空' });
  const payload = await consumeEnterpriseAuthState(`${SAML_STATE_PREFIX}${relayState}`);
  const provider = await getUsableProvider(payload.providerId, payload.tenantId);
  if (provider.type !== 'saml') throw new HTTPException(400, { message: '身份源类型不匹配' });

  let profile: Profile | null;
  try {
    const validated = await (
      await createSamlClient(provider)
    ).validatePostResponseAsync({ SAMLResponse: samlResponse });
    profile = validated.profile;
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : 'SAML 断言校验失败';
    throw new HTTPException(400, { message: `SAML 断言校验失败：${message}` });
  }
  if (!profile) throw new HTTPException(400, { message: 'SAML 断言未返回用户信息' });
  const profileRecord = mapSamlProfile(profile);
  const inResponseTo = typeof profileRecord.inResponseTo === 'string' ? profileRecord.inResponseTo : null;
  if (payload.samlRequestId && inResponseTo !== payload.samlRequestId) {
    throw new HTTPException(400, { message: 'SAML 响应与本次登录请求不匹配' });
  }

  const user = await findOrCreateUserForProvider(provider, profileRecord);
  if (user.status === 'disabled') throw new HTTPException(403, { message: '账号已被禁用' });
  // 票据里可能是登录结果，也可能是 MFA 挑战：前端兑换后按 mfaRequired 分流
  const loginResult = await completeEnterpriseLogin(
    user,
    { ip: payload.ip, ua: payload.ua },
    `企业身份源 ${provider.name} SAML 登录成功`,
  );
  const ticket = randomToken(32);
  const ticketPayload: SamlLoginTicketPayload = {
    loginResult,
    redirectTo: payload.redirectTo ?? null,
  };
  await redis.set(`${SAML_LOGIN_TICKET_PREFIX}${ticket}`, JSON.stringify(ticketPayload), 'EX', SAML_LOGIN_TICKET_TTL);
  return { ticket, redirectUrl: enterpriseCallbackUrl(ticket) };
}

export async function exchangeEnterpriseSamlTicket(ticket: string) {
  if (!ticket) throw new HTTPException(400, { message: 'SAML 登录票据不能为空' });
  const ticketKey = `${SAML_LOGIN_TICKET_PREFIX}${ticket}`;
  const raw = await redis.get(ticketKey);
  if (!raw) throw new HTTPException(400, { message: 'SAML 登录票据已过期，请重新登录' });
  await redis.del(ticketKey);
  return JSON.parse(raw) as SamlLoginTicketPayload;
}
