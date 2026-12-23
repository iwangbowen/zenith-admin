import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { and, desc, eq, gt } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomBytes } from 'node:crypto';
import { db } from '../../db';
import { loginRiskEvents, userMfaFactors, userTrustedDevices, users, type UserRow } from '../../db/schema';
import { currentUser } from '../../lib/context';
import { formatDateTime } from '../../lib/datetime';
import type { LoginAuditInfo } from './login-log.service';
import { lookupIpLocation } from '../../lib/ip-location';
import { decryptSecret, encryptSecret, SecretDecryptError } from '../../lib/secret-crypto';
import { getSettings } from '../../lib/settings';
import { buildTotpUri, generateTotpSecret, verifyTotp } from '../../lib/totp';
import type { IdentitySecuritySettings } from '@zenith/shared/settings';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { identitySecurityContract, MfaLoginChallenge, SessionClientKind } from '@zenith/shared/identity';
import { tenantCondition } from '../../lib/tenant';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import { buildListResult } from '../../lib/list-query';
import { config } from '../../config';

export type MfaMethod = 'totp' | 'passkey';

export interface MfaChallengePayload {
  userId: number;
  username: string;
  tenantId: number | null;
  ip: string;
  ua: string;
  /** 发起登录的终端类型；挑战完成后注册会话沿用（缺省 web） */
  client?: SessionClientKind;
  deviceInfo?: unknown;
  deviceId?: string;
  rememberDevice?: boolean;
  /** 客户端自报的展示用浏览器 / OS，仅展示，不参与鉴权 */
  browser?: string;
  os?: string;
  /** 冲突票据兑换后转入 MFA：用户已确认下线其它设备，验证通过签发后全部挤掉 */
  evictOthers?: boolean;
  /** 原登录路径的日志文案（密码 / SSO / OAuth），验证通过后写登录日志沿用 */
  logMessage?: string;
  /** 强制 MFA 策略但用户尚未绑定因子：挑战用于完成首次 TOTP 绑定 */
  enrollmentRequired?: boolean;
  /** 登录鉴权审计信息（协议 / 身份源 / 外部主体），MFA 验证后写入登录日志 */
  loginAudit?: LoginAuditInfo;
  createdAt: number;
  expiresAt: number;
}

const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
const MFA_CHALLENGE_PREFIX = `${config.redis.keyPrefix}mfa-challenge:`;

/**
 * 身份安全策略：由运行时设置 `identitySecurity` 模块承载（租户级，未覆盖时继承平台值）。
 * 保留本函数作为域内语义别名；管理界面读写统一走 `/api/settings/identity-security`。
 */
export async function getIdentitySecurityPolicy(tenantId?: number | null): Promise<IdentitySecuritySettings> {
  return getSettings('identitySecurity', tenantId === undefined ? undefined : { tenantId });
}

export async function listMyMfaFactors() {
  const userId = currentUser().userId;
  const rows = await db
    .select()
    .from(userMfaFactors)
    .where(eq(userMfaFactors.userId, userId))
    .orderBy(desc(userMfaFactors.createdAt));
  return rows.map(mapMfaFactor);
}

interface TotpSetupUser {
  id: number;
  username: string;
  email: string | null;
}

async function createTotpSetup(user: TotpSetupUser) {
  const secret = generateTotpSecret();
  const row = await db.transaction(async (tx) => {
    // 重新发起绑定时清理遗留的待验证因子，避免挂起记录堆积
    await tx
      .delete(userMfaFactors)
      .where(
        and(eq(userMfaFactors.userId, user.id), eq(userMfaFactors.type, 'totp'), eq(userMfaFactors.status, 'pending')),
      );
    const [created] = await tx
      .insert(userMfaFactors)
      .values({
        userId: user.id,
        type: 'totp',
        name: '身份验证器',
        secretEncrypted: encryptSecret(secret),
        status: 'pending',
      })
      .returning();
    return created;
  });
  const accountName = user.email || user.username;
  return {
    factorId: row.id,
    secret,
    otpauthUrl: buildTotpUri({ issuer: 'Zenith Admin', accountName, secret }),
  };
}

export async function beginTotpSetup() {
  const user = currentUser();
  const [profileRow] = await db
    .select({ username: users.username, email: users.email })
    .from(users)
    .where(eq(users.id, user.userId))
    .limit(1);
  const profile = requireRow(profileRow, '用户不存在');
  return createTotpSetup({ id: user.userId, username: profile.username, email: profile.email });
}

/**
 * 登录 MFA 强制绑定挑战：仅当挑战由登录链路创建且标记 enrollmentRequired 时允许获取 TOTP 密钥；
 * 用户身份来自服务端挑战载荷，不依赖登录态，避免未完成登录的用户访问已认证接口。
 */
export async function beginMfaEnrollment(challengeId: string) {
  const challenge = await getMfaChallenge(challengeId);
  if (!challenge.enrollmentRequired) throw new HTTPException(400, { message: '当前登录无需绑定 MFA' });
  const [profileRow] = await db
    .select({ id: users.id, username: users.username, email: users.email, status: users.status })
    .from(users)
    .where(eq(users.id, challenge.userId))
    .limit(1);
  const profile = requireRow(profileRow, '用户不存在');
  if (profile.status !== 'enabled') throw new HTTPException(403, { message: '账号已被禁用' });
  return createTotpSetup(profile);
}

const MFA_SECRET_UNREADABLE_MESSAGE =
  '多因素认证密钥无法读取（服务端加密密钥已变更），请联系管理员重置后重新绑定身份验证器';

/** 解密 TOTP 密钥；密钥不一致时给出可操作的 400 而非 500 */
function decryptTotpSecret(encrypted: string): string {
  try {
    return decryptSecret(encrypted);
  } catch (err) {
    if (err instanceof SecretDecryptError) throw new HTTPException(400, { message: MFA_SECRET_UNREADABLE_MESSAGE });
    throw err;
  }
}

export async function verifyTotpSetup(factorId: number, code: string) {
  const userId = currentUser().userId;
  const factor = await ensureOwnTotpFactor(userId, factorId);
  if (!factor.secretEncrypted) throw new HTTPException(400, { message: 'MFA 因子无效' });
  const secret = decryptTotpSecret(factor.secretEncrypted);
  if (!verifyTotp(code, secret)) throw new HTTPException(400, { message: '动态验证码错误' });
  const [row] = await db
    .update(userMfaFactors)
    .set({ status: 'enabled', verifiedAt: new Date(), lastUsedAt: new Date() })
    .where(and(eq(userMfaFactors.id, factorId), eq(userMfaFactors.userId, userId)))
    .returning();
  return mapMfaFactor(row);
}

export async function disableMyMfaFactor(factorId: number) {
  const userId = currentUser().userId;
  await ensureOwnTotpFactor(userId, factorId);
  await db
    .update(userMfaFactors)
    .set({ status: 'disabled' })
    .where(and(eq(userMfaFactors.id, factorId), eq(userMfaFactors.userId, userId)));
}

export async function deleteMyMfaFactor(factorId: number) {
  const userId = currentUser().userId;
  const factor = await ensureOwnTotpFactor(userId, factorId);
  if (factor.status === 'enabled') throw new HTTPException(400, { message: '已启用的 MFA 因子请先停用后再删除' });
  await db.delete(userMfaFactors).where(and(eq(userMfaFactors.id, factorId), eq(userMfaFactors.userId, userId)));
}

export async function hasEnabledMfa(userId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: userMfaFactors.id })
    .from(userMfaFactors)
    .where(and(eq(userMfaFactors.userId, userId), eq(userMfaFactors.status, 'enabled')))
    .limit(1);
  return !!row;
}

export async function shouldRequireMfa(input: {
  user: Pick<UserRow, 'id' | 'username' | 'tenantId'>;
  ip: string;
  ua: string;
  deviceId?: string;
  /** 调用方（登录链路）已解析的策略，避免重复读取 */
  policy?: IdentitySecuritySettings;
}) {
  const policy = input.policy ?? (await getIdentitySecurityPolicy(input.user.tenantId));
  if (!policy.mfa.enabled || policy.mfa.mode === 'off')
    return { required: false, methods: [] as MfaMethod[], reason: null };

  const hasFactor = await hasEnabledMfa(input.user.id);
  const requiredByPolicy = policy.mfa.mode === 'required';
  const enrollmentRequired = requiredByPolicy && !hasFactor;
  let requiredByRisk = false;
  let riskReason: string | null = null;

  if (policy.risk.enabled && policy.risk.newDeviceAction === 'challenge' && hasFactor) {
    const trusted = input.deviceId ? await isTrustedDevice(input.user.id, input.deviceId) : false;
    if (!trusted) {
      requiredByRisk = true;
      riskReason = '新设备登录';
      await recordLoginRiskEvent({
        userId: input.user.id,
        username: input.user.username,
        tenantId: input.user.tenantId ?? null,
        riskLevel: 'medium',
        reason: riskReason,
        action: 'challenge',
        ip: input.ip,
        ua: input.ua,
        deviceId: input.deviceId,
      });
    }
  }

  if (!requiredByPolicy && !requiredByRisk) return { required: false, methods: [] as MfaMethod[], reason: null };
  return {
    required: true,
    methods: ['totp'] as MfaMethod[],
    reason: enrollmentRequired ? 'MFA 策略要求绑定身份验证器' : (riskReason ?? 'MFA 策略要求'),
    enrollmentRequired,
  };
}

/** 组装对外返回的 MFA 挑战对象（普通验证 / 首次强制绑定） */
export function buildMfaLoginChallenge(
  challenge: { challengeId: string; expiresAt: number },
  mfa: { methods: MfaMethod[]; reason: string | null; enrollmentRequired?: boolean },
): MfaLoginChallenge {
  return {
    mfaRequired: true,
    challengeId: challenge.challengeId,
    methods: mfa.methods,
    expiresAt: challenge.expiresAt,
    reason: mfa.reason,
    ...(mfa.enrollmentRequired ? { enrollmentRequired: true } : {}),
  };
}

export async function createMfaChallenge(payload: Omit<MfaChallengePayload, 'createdAt' | 'expiresAt'>) {
  const challengeId = randomBytes(24).toString('base64url');
  const now = Date.now();
  const fullPayload: MfaChallengePayload = {
    ...payload,
    createdAt: now,
    expiresAt: now + MFA_CHALLENGE_TTL_SECONDS * 1000,
  };
  const { default: redis } = await import('../../lib/redis');
  await redis.set(
    `${MFA_CHALLENGE_PREFIX}${challengeId}`,
    JSON.stringify(fullPayload),
    'EX',
    MFA_CHALLENGE_TTL_SECONDS,
  );
  return { challengeId, expiresAt: fullPayload.expiresAt };
}

export async function getMfaChallenge(challengeId: string): Promise<MfaChallengePayload> {
  const { default: redis } = await import('../../lib/redis');
  const key = `${MFA_CHALLENGE_PREFIX}${challengeId}`;
  const raw = await redis.get(key);
  if (!raw) throw new HTTPException(400, { message: 'MFA 验证已过期，请重新登录' });
  const payload = JSON.parse(raw) as MfaChallengePayload;
  if (payload.expiresAt < Date.now()) throw new HTTPException(400, { message: 'MFA 验证已过期，请重新登录' });
  return payload;
}

export async function clearMfaChallenge(challengeId: string): Promise<void> {
  const { default: redis } = await import('../../lib/redis');
  await redis.del(`${MFA_CHALLENGE_PREFIX}${challengeId}`);
}

export async function verifyUserTotp(userId: number, code: string): Promise<number> {
  const rows = await db
    .select()
    .from(userMfaFactors)
    .where(
      and(eq(userMfaFactors.userId, userId), eq(userMfaFactors.type, 'totp'), eq(userMfaFactors.status, 'enabled')),
    );
  if (!rows.length) throw new HTTPException(400, { message: '请先在个人中心绑定认证器，再进行 MFA 验证' });
  let unreadable = 0;
  for (const factor of rows) {
    if (!factor.secretEncrypted) continue;
    let secret: string;
    try {
      secret = decryptSecret(factor.secretEncrypted);
    } catch (err) {
      if (!(err instanceof SecretDecryptError)) throw err;
      unreadable += 1;
      continue;
    }
    if (verifyTotp(code, secret)) {
      await db.update(userMfaFactors).set({ lastUsedAt: new Date() }).where(eq(userMfaFactors.id, factor.id));
      return factor.id;
    }
  }
  // 全部因子都解不开 → 不是验证码错误，而是密钥变更后的存量数据，提示走管理员重置路径
  if (unreadable > 0 && unreadable === rows.filter((r) => r.secretEncrypted).length) {
    throw new HTTPException(400, { message: MFA_SECRET_UNREADABLE_MESSAGE });
  }
  throw new HTTPException(400, { message: '动态验证码错误' });
}

/** 校验强制绑定挑战创建的待启用 TOTP 因子，验证通过即启用并返回因子 id */
async function verifyPendingTotpAndEnable(userId: number, code: string): Promise<number> {
  const rows = await db
    .select()
    .from(userMfaFactors)
    .where(
      and(eq(userMfaFactors.userId, userId), eq(userMfaFactors.type, 'totp'), eq(userMfaFactors.status, 'pending')),
    )
    .orderBy(desc(userMfaFactors.id))
    .limit(1);
  const factor = rows[0];
  if (!factor) throw new HTTPException(400, { message: '请先获取身份验证器密钥后再验证' });
  if (!factor.secretEncrypted) throw new HTTPException(400, { message: 'MFA 绑定信息无效，请重新获取密钥' });
  const secret = decryptTotpSecret(factor.secretEncrypted);
  if (!verifyTotp(code, secret)) throw new HTTPException(400, { message: '动态验证码错误' });
  const now = new Date();
  await db
    .update(userMfaFactors)
    .set({ status: 'enabled', verifiedAt: now, lastUsedAt: now })
    .where(and(eq(userMfaFactors.id, factor.id), eq(userMfaFactors.userId, userId)));
  return factor.id;
}

export async function verifyLoginTotp(challenge: MfaChallengePayload, code: string): Promise<void> {
  if (challenge.enrollmentRequired) await verifyPendingTotpAndEnable(challenge.userId, code);
  else await verifyUserTotp(challenge.userId, code);
  if (challenge.rememberDevice && challenge.deviceId) {
    const policy = await getIdentitySecurityPolicy(challenge.tenantId);
    await trustDevice({
      userId: challenge.userId,
      deviceId: challenge.deviceId,
      ip: challenge.ip,
      ua: challenge.ua,
      days: policy.mfa.rememberDeviceDays,
    });
  }
}

export async function listMyTrustedDevices() {
  const userId = currentUser().userId;
  const now = new Date();
  const rows = await db
    .select()
    .from(userTrustedDevices)
    .where(and(eq(userTrustedDevices.userId, userId), gt(userTrustedDevices.trustedUntil, now)))
    .orderBy(desc(userTrustedDevices.lastSeenAt));
  return rows.map((row) => ({
    id: row.id,
    deviceName: row.deviceName,
    ip: row.ip,
    userAgent: row.userAgent,
    trustedUntil: formatDateTime(row.trustedUntil),
    lastSeenAt: formatDateTime(row.lastSeenAt),
    createdAt: formatDateTime(row.createdAt),
  }));
}

export async function removeMyTrustedDevice(id: number) {
  const userId = currentUser().userId;
  const [row] = await db
    .delete(userTrustedDevices)
    .where(and(eq(userTrustedDevices.id, id), eq(userTrustedDevices.userId, userId)))
    .returning();
  requireRow(row, '可信设备不存在');
}

export async function listLoginRiskEvents(query: QueryOutputOf<typeof identitySecurityContract.riskEvents>) {
  const { page, pageSize } = query;
  const where = buildWhere(
    tenantCondition(loginRiskEvents, currentUser()),
    keywordCondition(query.keyword, [loginRiskEvents.username, loginRiskEvents.reason, loginRiskEvents.ip]),
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(loginRiskEvents, where),
    rows: () =>
      withPagination(
        db
          .select({
            id: loginRiskEvents.id,
            userId: loginRiskEvents.userId,
            username: loginRiskEvents.username,
            tenantId: loginRiskEvents.tenantId,
            riskLevel: loginRiskEvents.riskLevel,
            reason: loginRiskEvents.reason,
            action: loginRiskEvents.action,
            ip: loginRiskEvents.ip,
            location: loginRiskEvents.location,
            userAgent: loginRiskEvents.userAgent,
            createdAt: loginRiskEvents.createdAt,
          })
          .from(loginRiskEvents)
          .where(where)
          .orderBy(desc(loginRiskEvents.createdAt), desc(loginRiskEvents.id))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (row) => ({ ...row, createdAt: formatDateTime(row.createdAt) }),
  });
}

async function ensureOwnTotpFactor(userId: number, factorId: number) {
  return requireFirstRow(
    db
      .select()
      .from(userMfaFactors)
      .where(and(eq(userMfaFactors.id, factorId), eq(userMfaFactors.userId, userId), eq(userMfaFactors.type, 'totp')))
      .limit(1),
    'MFA 因子不存在',
  );
}

function mapMfaFactor(row: typeof userMfaFactors.$inferSelect) {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    status: row.status,
    verifiedAt: row.verifiedAt ? formatDateTime(row.verifiedAt) : null,
    lastUsedAt: row.lastUsedAt ? formatDateTime(row.lastUsedAt) : null,
    createdAt: formatDateTime(row.createdAt),
  };
}

async function recordLoginRiskEvent(input: {
  userId: number | null;
  username: string;
  tenantId: number | null;
  riskLevel: 'low' | 'medium' | 'high';
  reason: string;
  action: 'allow' | 'challenge' | 'block';
  ip: string;
  ua: string;
  deviceId?: string;
}) {
  await db.insert(loginRiskEvents).values({
    userId: input.userId,
    username: input.username,
    tenantId: input.tenantId,
    riskLevel: input.riskLevel,
    reason: input.reason,
    action: input.action,
    ip: input.ip,
    location: input.ip ? lookupIpLocation(input.ip) : null,
    userAgent: input.ua,
    deviceIdHash: input.deviceId ? hashDeviceId(input.deviceId) : null,
  });
}

async function isTrustedDevice(userId: number, deviceId: string) {
  const [row] = await db
    .select({ id: userTrustedDevices.id })
    .from(userTrustedDevices)
    .where(
      and(
        eq(userTrustedDevices.userId, userId),
        eq(userTrustedDevices.deviceIdHash, hashDeviceId(deviceId)),
        gt(userTrustedDevices.trustedUntil, new Date()),
      ),
    )
    .limit(1);
  return !!row;
}

async function trustDevice(input: { userId: number; deviceId: string; ip: string; ua: string; days: number }) {
  const now = new Date();
  const trustedUntil = new Date(now.getTime() + Math.max(input.days, 1) * 24 * 60 * 60 * 1000);
  const deviceIdHash = hashDeviceId(input.deviceId);
  const [existing] = await db
    .select({ id: userTrustedDevices.id })
    .from(userTrustedDevices)
    .where(and(eq(userTrustedDevices.userId, input.userId), eq(userTrustedDevices.deviceIdHash, deviceIdHash)))
    .limit(1);
  const values = {
    deviceName: '可信设备',
    ip: input.ip,
    userAgent: input.ua,
    trustedUntil,
    lastSeenAt: now,
  };
  if (existing) {
    await db.update(userTrustedDevices).set(values).where(eq(userTrustedDevices.id, existing.id));
  } else {
    await db.insert(userTrustedDevices).values({ userId: input.userId, deviceIdHash, ...values });
  }
}

function hashDeviceId(deviceId: string) {
  return createHash('sha256').update(deviceId).digest('hex');
}
