/**
 * 会员认证服务回归，覆盖身份校验、密码 / 令牌流程及成功后的事件发布。
 * 数据库、会话、短信、上下文及埋点依赖使用 mock；bcrypt 与 lib/jwt 保持真实实现，验证哈希与 token payload。
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import bcrypt from 'bcryptjs';

vi.mock('../../config', () => ({
  config: {
    jwtSecret: 'unit-test-only-fake-secret-do-not-use-in-production',
    jwtRefreshSecret: 'unit-test-only-fake-refresh-secret',
    redis: { keyPrefix: 'test:' },
  },
}));

vi.mock('../../lib/redis', () => ({
  default: { get: vi.fn(), set: vi.fn(), del: vi.fn(), scan: vi.fn() },
}));

vi.mock('../../db', () => {
  const db = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    $count: vi.fn(),
    transaction: vi.fn(async (callback: (tx: typeof db) => unknown) => callback(db)),
    query: {
      members: { findFirst: vi.fn(), findMany: vi.fn() },
    },
  };
  return { db };
});

vi.mock('../../lib/member-session-manager', () => ({
  generateMemberTokenId: vi.fn().mockReturnValue('mock-member-token-id'),
  registerMemberSession: vi.fn().mockResolvedValue(undefined),
  removeMemberSession: vi.fn().mockResolvedValue(undefined),
  forceLogoutAllByMember: vi.fn().mockResolvedValue(undefined),
  grantMemberRefresh: vi.fn().mockResolvedValue(undefined),
  consumeMemberRefreshGrant: vi.fn().mockResolvedValue(true),
  isMemberTokenBlacklisted: vi.fn().mockResolvedValue(false),
  getMemberSession: vi.fn().mockResolvedValue(null),
  checkMemberLoginGuard: vi.fn().mockResolvedValue(false),
  recordMemberLoginFailure: vi.fn().mockResolvedValue(0),
  clearMemberLoginAttempts: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./member-sms.service', () => ({
  verifyMemberSmsCode: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../lib/ip-location', () => ({
  lookupIpLocation: vi.fn().mockReturnValue('内网地址'),
}));

vi.mock('../../lib/member-context', () => ({
  currentMember: vi.fn(),
  currentMemberId: vi.fn().mockReturnValue(1),
}));

// 验证码挑战与校验是外部依赖（运行时设置 + Redis 验证码存储），单测只验证服务分支
vi.mock('../../lib/login-captcha-challenge', () => ({
  issueLoginCaptchaChallenge: vi.fn(async (message: string) => ({
    captchaRequired: true,
    provider: 'math',
    captchaId: 'mock-captcha-id',
    svg: '<svg/>',
    slider: null,
    message,
  })),
}));
vi.mock('../../lib/captcha', () => ({
  verifyCaptcha: vi.fn().mockResolvedValue(false),
  hasCaptchaAnswer: (input: {
    captchaId?: string;
    captchaCode?: string;
    captchaOffset?: number;
    captchaToken?: string;
  }) =>
    Boolean(
      input.captchaId?.trim() &&
      (input.captchaCode?.trim() ||
        input.captchaToken?.trim() ||
        (typeof input.captchaOffset === 'number' && Number.isInteger(input.captchaOffset))),
    ),
}));

vi.mock('../../lib/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

// 服务端权威事件为 best-effort 异步旁路，unit test 中整体 mock 掉，
// 避免真实 logger/db 依赖被间接加载，同时便于断言触发时机与字段脱敏。
vi.mock('../analytics/analytics-server-events.service', () => ({
  publishAnalyticsFactWithin: vi.fn(),
}));

// 入口反滥用：默认名单未命中（放行）
vi.mock('../platform/rules-runtime.service', () => ({
  decide: vi.fn().mockResolvedValue({
    matched: false,
    outputs: { hit: false },
    ref: { kind: 'list', key: 'risk_blacklist', version: null },
    reason: 'not_found',
  }),
}));

import { db } from '../../db';
import {
  generateMemberTokenId,
  registerMemberSession,
  removeMemberSession,
  forceLogoutAllByMember,
  checkMemberLoginGuard,
  recordMemberLoginFailure,
  grantMemberRefresh,
  consumeMemberRefreshGrant,
  isMemberTokenBlacklisted,
  getMemberSession,
} from '../../lib/member-session-manager';
import { verifyMemberSmsCode } from './member-sms.service';
import { verifyCaptcha } from '../../lib/captcha';
import { currentMember } from '../../lib/member-context';
import { verifyToken } from '../../lib/jwt';
import { publishAnalyticsFactWithin } from '../analytics/analytics-server-events.service';
import { decide } from '../platform/rules-runtime.service';
import {
  loginMember,
  registerMember,
  refreshMemberToken,
  issueMemberTokens,
  changeMyMemberPassword,
  resetMemberPassword,
  logoutMember,
  updateMyMemberProfile,
} from './member-auth.service';
import type { MemberRow } from '../../db/schema';

const dbMock = vi.mocked(db);
const smsMock = vi.mocked(verifyMemberSmsCode);
const currentMemberMock = vi.mocked(currentMember);
const publishAnalyticsFactWithinMock = vi.mocked(publishAnalyticsFactWithin);

// ─── 工具：可 await 的链式 query builder mock ─────────────────────────────────
// oxlint-disable-next-line typescript/no-explicit-any
function createChain(result: unknown[] | (() => Promise<unknown[]>)): any {
  const chain: Record<string, unknown> = {};
  const methods = ['from', 'where', 'limit', 'offset', 'orderBy', 'set', 'values', 'returning'];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  // 惰性求值：await 时才产生 Promise，避免急切创建的 rejected promise 触发 unhandled rejection
  const resolveResult = () => (typeof result === 'function' ? result() : Promise.resolve(result));
  chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    resolveResult().then(resolve, reject);
  chain.catch = (fn: (e: unknown) => unknown) => resolveResult().catch(fn);
  return chain;
}

const PASSWORD = 'P@ssw0rd123';
let HASHED: string;

beforeAll(async () => {
  HASHED = await bcrypt.hash(PASSWORD, 4); // 低轮数加速测试，compare 兼容
});

function makeMember(overrides: Partial<MemberRow> = {}): MemberRow {
  return {
    id: 1,
    username: 'alice',
    phone: '13800138000',
    email: 'alice@example.com',
    password: HASHED,
    nickname: '爱丽丝',
    avatar: null,
    gender: null,
    birthday: null,
    status: 'active',
    levelId: 1,
    growthValue: 0,
    experience: 0,
    registerSource: 'web',
    registerIp: null,
    lastLoginAt: null,
    lastLoginIp: null,
    remark: null,
    tenantId: null,
    createdAt: new Date('2026-07-01T00:00:00'),
    updatedAt: new Date('2026-07-01T00:00:00'),
    ...overrides,
  } as MemberRow;
}

const REQ = { ip: '203.0.113.9', ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' };

beforeEach(() => {
  vi.resetAllMocks();
  smsMock.mockResolvedValue(true);
  vi.mocked(generateMemberTokenId).mockReturnValue('mock-member-token-id');
  vi.mocked(registerMemberSession).mockResolvedValue(undefined);
  vi.mocked(removeMemberSession).mockResolvedValue(undefined);
  vi.mocked(grantMemberRefresh).mockResolvedValue(undefined);
  vi.mocked(consumeMemberRefreshGrant).mockResolvedValue(true);
  vi.mocked(isMemberTokenBlacklisted).mockResolvedValue(false);
  vi.mocked(getMemberSession).mockResolvedValue(null);
  vi.mocked(decide).mockResolvedValue({
    matched: false,
    outputs: { hit: false },
    ref: { kind: 'list', key: 'risk_blacklist', version: null },
    reason: 'not_found',
  });
  dbMock.transaction.mockImplementation(async (work) => work(db as never));
  // 默认：任意 insert/update 返回空结果链（登录日志等 fire-and-forget 写入）
  dbMock.insert.mockImplementation(() => createChain([]));
  dbMock.update.mockImplementation(() => createChain([]));
});

// ─── issueMemberTokens ────────────────────────────────────────────────────────
describe('issueMemberTokens', () => {
  it('access token 带 type=member + jti；refresh token 带 type=member-refresh', async () => {
    const { accessToken, refreshToken, tokenId } = await issueMemberTokens({ id: 8, identifier: '13800138000' });

    expect(tokenId).toBe('mock-member-token-id');
    const access = await verifyToken<{ memberId: number; type: string; jti: string }>(accessToken);
    expect(access).toMatchObject({ memberId: 8, type: 'member', jti: 'mock-member-token-id' });
    const refresh = await verifyToken<{ type: string }>(refreshToken);
    expect(refresh.type).toBe('member-refresh');
  });
});

// ─── loginMember - 密码模式 ───────────────────────────────────────────────────
describe('loginMember - 账号密码', () => {
  const input = { loginType: 'password' as const, account: 'alice', password: PASSWORD, ...REQ };

  it('缺少账号或密码 → 400', async () => {
    await expect(loginMember({ ...input, account: '' })).rejects.toMatchObject({ status: 400 });
    await expect(loginMember({ ...input, password: '' })).rejects.toMatchObject({ status: 400 });
  });

  it('账号不存在 → 400 模糊报错（防账号枚举）并记失败日志', async () => {
    dbMock.select.mockReturnValueOnce(createChain([]));
    await expect(loginMember(input)).rejects.toMatchObject({ status: 400, message: '账号或密码错误' });
    expect(dbMock.insert).toHaveBeenCalled(); // 失败登录日志
  });

  it('短信注册用户（无密码）用密码登录 → 400 同样模糊报错', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember({ password: null })]));
    await expect(loginMember(input)).rejects.toMatchObject({ status: 400, message: '账号或密码错误' });
  });

  it('密码错误 → 400', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    await expect(loginMember({ ...input, password: 'wrong-password' })).rejects.toMatchObject({
      status: 400,
      message: '账号或密码错误',
    });
  });

  it('密码错误时按 账号 × 来源 累计失败次数（防爆破）', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    await expect(loginMember({ ...input, password: 'wrong-password' })).rejects.toMatchObject({ status: 400 });
    // 会员已定位到，失败记录按其所属租户与请求来源 IP 记（makeMember 无租户 → null）
    expect(recordMemberLoginFailure).toHaveBeenCalledWith('alice', REQ.ip, null);
  });

  it('该来源已进入验证码防护 → 返回验证码挑战（不锁定账号、不查库）', async () => {
    vi.mocked(checkMemberLoginGuard).mockResolvedValueOnce(true);
    const result = await loginMember(input);
    expect(result).toMatchObject({
      captchaRequired: true,
      provider: 'math',
      captchaId: 'mock-captcha-id',
      slider: null,
    });
    expect(dbMock.select).not.toHaveBeenCalled();
  });

  it('验证码防护下携带了验证码：校验通过则继续登录流程，验码失败 → 400', async () => {
    vi.mocked(checkMemberLoginGuard).mockResolvedValueOnce(true);
    await expect(loginMember({ ...input, captchaId: 'x', captchaCode: '1234' })).rejects.toMatchObject({
      status: 400,
      message: '验证码错误或已过期',
    });

    vi.mocked(checkMemberLoginGuard).mockResolvedValueOnce(true);
    vi.mocked(verifyCaptcha).mockResolvedValueOnce(true);
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    const result = await loginMember({ ...input, captchaId: 'x', captchaCode: '1234' });
    expect(result).toMatchObject({ member: { id: 1 } });
  });

  it('滑块挑战按 captchaOffset 校验并透传耗时', async () => {
    vi.mocked(checkMemberLoginGuard).mockResolvedValueOnce(true);
    vi.mocked(verifyCaptcha).mockResolvedValueOnce(true);
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    const result = await loginMember({
      ...input,
      captchaId: 'slider-id',
      captchaOffset: 128,
      captchaDurationMs: 420,
    });
    expect(result).toMatchObject({ member: { id: 1 } });
    expect(verifyCaptcha).toHaveBeenCalledWith(
      expect.objectContaining({
        captchaId: 'slider-id',
        captchaOffset: 128,
        captchaDurationMs: 420,
      }),
    );
  });

  it('滑块预校验凭证随登录提交并校验', async () => {
    vi.mocked(checkMemberLoginGuard).mockResolvedValueOnce(true);
    vi.mocked(verifyCaptcha).mockResolvedValueOnce(true);
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    const result = await loginMember({
      ...input,
      captchaId: 'slider-id',
      captchaToken: 'proof-token-1',
    });
    expect(result).toMatchObject({ member: { id: 1 } });
    expect(verifyCaptcha).toHaveBeenCalledWith(
      expect.objectContaining({ captchaId: 'slider-id', captchaToken: 'proof-token-1' }),
    );
  });

  it('封禁账号 → 403 账号已被封禁', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember({ status: 'banned' })]));
    await expect(loginMember(input)).rejects.toMatchObject({ status: 403, message: '账号已被封禁' });
  });

  it('未激活账号 → 403', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember({ status: 'inactive' })]));
    await expect(loginMember(input)).rejects.toMatchObject({ status: 403 });
  });

  it('登录成功：返回会员信息 + 双 token，注册会话并更新最后登录', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    const updateChain = createChain([]);
    dbMock.update.mockReturnValueOnce(updateChain);

    const result = await loginMember(input);
    if (!('member' in result)) throw new Error('expected member login result');

    expect(result.member.id).toBe(1);
    expect(result.member).not.toHaveProperty('password'); // 密码不外泄
    const payload = await verifyToken<{ memberId: number; type: string }>(result.token.accessToken);
    expect(payload).toMatchObject({ memberId: 1, type: 'member' });
    expect(registerMemberSession).toHaveBeenCalledWith(
      expect.objectContaining({ tokenId: 'mock-member-token-id', memberId: 1, ip: REQ.ip }),
    );
    expect(updateChain.set).toHaveBeenCalledWith(
      expect.objectContaining({ lastLoginIp: REQ.ip, lastLoginAt: expect.any(Date) }),
    );
  });
});

// ─── loginMember - 短信模式 ───────────────────────────────────────────────────
describe('loginMember - 短信验证码', () => {
  const input = { loginType: 'sms' as const, phone: '13800138000', smsCode: '123456', ...REQ };

  it('缺少手机号或验证码 → 400', async () => {
    await expect(loginMember({ ...input, smsCode: '' })).rejects.toMatchObject({ status: 400 });
  });

  it('验证码错误 → 400 并记失败日志', async () => {
    smsMock.mockResolvedValueOnce(false);
    await expect(loginMember(input)).rejects.toMatchObject({ status: 400, message: '验证码错误或已过期' });
    expect(smsMock).toHaveBeenCalledWith('13800138000', 'login', '123456');
  });

  it('手机号未注册 → 400', async () => {
    dbMock.select.mockReturnValueOnce(createChain([]));
    await expect(loginMember(input)).rejects.toMatchObject({ status: 400, message: '该手机号未注册' });
  });

  it('验证码正确 → 登录成功（无需密码）', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember({ password: null })]));
    const result = await loginMember(input);
    if (!('member' in result)) throw new Error('expected member login result');
    expect(result.member.id).toBe(1);
    expect(result.token.accessToken).toBeTruthy();
  });
});

// ─── refreshMemberToken ───────────────────────────────────────────────────────
describe('refreshMemberToken', () => {
  it('非法 token 字符串 → 401', async () => {
    await expect(refreshMemberToken('garbage')).rejects.toMatchObject({ status: 401, message: '无效的刷新令牌' });
  });

  it('access token 冒充 refresh token（type=member）→ 401', async () => {
    const { accessToken } = await issueMemberTokens({ id: 1, identifier: 'alice' });
    await expect(refreshMemberToken(accessToken)).rejects.toMatchObject({ status: 401 });
  });

  it('会员已被删除 → 401', async () => {
    const { refreshToken } = await issueMemberTokens({ id: 1, identifier: 'alice' });
    dbMock.select.mockReturnValueOnce(createChain([]));
    await expect(refreshMemberToken(refreshToken)).rejects.toMatchObject({ status: 401, message: '会员不存在' });
  });

  it('会员被封禁 → 403 拒绝续签', async () => {
    const { refreshToken } = await issueMemberTokens({ id: 1, identifier: 'alice' });
    dbMock.select.mockReturnValueOnce(createChain([makeMember({ status: 'banned' })]));
    await expect(refreshMemberToken(refreshToken)).rejects.toMatchObject({ status: 403 });
  });

  it('会员所在租户被禁用 → 403，旧 refresh token 不能续签', async () => {
    const { refreshToken } = await issueMemberTokens({ id: 1, identifier: 'alice', tenantId: 7 });
    dbMock.select
      .mockReturnValueOnce(createChain([makeMember({ tenantId: 7 })]))
      .mockReturnValueOnce(createChain([{ status: 'disabled', expireAt: null }]));
    await expect(refreshMemberToken(refreshToken)).rejects.toMatchObject({
      status: 403,
      message: '租户已被禁用或过期',
    });
  });

  it('会员 refresh 的租户声明漂移 → 401', async () => {
    const { refreshToken } = await issueMemberTokens({ id: 1, identifier: 'alice', tenantId: null });
    dbMock.select.mockReturnValueOnce(createChain([makeMember({ tenantId: 7 })]));
    await expect(refreshMemberToken(refreshToken)).rejects.toMatchObject({
      status: 401,
      message: '登录状态已失效，请重新登录',
    });
  });

  it('会员租户已过期 → 403，旧 refresh token 不能续签', async () => {
    const { refreshToken } = await issueMemberTokens({ id: 1, identifier: 'alice', tenantId: 7 });
    dbMock.select
      .mockReturnValueOnce(createChain([makeMember({ tenantId: 7 })]))
      .mockReturnValueOnce(createChain([{ status: 'enabled', expireAt: new Date(Date.now() - 1000) }]));
    await expect(refreshMemberToken(refreshToken)).rejects.toMatchObject({
      status: 403,
      message: '租户已被禁用或过期',
    });
  });

  it('合法 refresh → 轮换签发新 access + refresh token（type=member），旧 jti 被吊销', async () => {
    const { refreshToken } = await issueMemberTokens({ id: 1, identifier: 'alice' });
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));

    const result = await refreshMemberToken(refreshToken);

    const payload = await verifyToken<{ memberId: number; type: string; jti: string }>(result.accessToken);
    expect(payload).toMatchObject({ memberId: 1, type: 'member', jti: 'mock-member-token-id' });
    const refreshPayload = await verifyToken<{ type: string; jti: string }>(result.refreshToken);
    expect(refreshPayload).toMatchObject({ type: 'member-refresh', jti: 'mock-member-token-id' });
    const sm = await import('../../lib/member-session-manager');
    expect(vi.mocked(sm.consumeMemberRefreshGrant)).toHaveBeenCalledWith('mock-member-token-id');
    expect(vi.mocked(sm.grantMemberRefresh)).toHaveBeenCalledWith('mock-member-token-id');
    expect(vi.mocked(sm.removeMemberSession)).toHaveBeenCalledWith('mock-member-token-id');
  });

  it('refresh 授权已被消费 / 登出后 → 401，不再查库', async () => {
    const { refreshToken } = await issueMemberTokens({ id: 1, identifier: 'alice' });
    const sm = await import('../../lib/member-session-manager');
    vi.mocked(sm.consumeMemberRefreshGrant).mockResolvedValueOnce(false);
    await expect(refreshMemberToken(refreshToken)).rejects.toMatchObject({
      status: 401,
      message: '登录状态已失效，请重新登录',
    });
    expect(dbMock.select).not.toHaveBeenCalled();
  });
});

// ─── registerMember ───────────────────────────────────────────────────────────
describe('入口反滥用（risk_blacklist 名单）', () => {
  it('登录：手机号/IP 命中黑名单 → 403，不进入后续校验', async () => {
    vi.mocked(decide).mockResolvedValueOnce({
      matched: true,
      outputs: { hit: true, listType: 'black', matches: [{ value: '13800000000', label: null }] },
      ref: { kind: 'list', key: 'risk_blacklist', version: null },
    });
    await expect(
      loginMember({ loginType: 'sms', phone: '13800000000', smsCode: '123456', ip: '1.2.3.4', ua: 'UA' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(smsMock).not.toHaveBeenCalled();
    expect(vi.mocked(decide)).toHaveBeenCalledWith(
      { kind: 'list', key: 'risk_blacklist' },
      {},
      expect.objectContaining({ caller: 'member.auth', subjects: ['13800000000', '1.2.3.4'] }),
    );
  });

  it('注册：IP 命中黑名单 → 403，不落库', async () => {
    vi.mocked(decide).mockResolvedValueOnce({
      matched: true,
      outputs: { hit: true },
      ref: { kind: 'list', key: 'risk_blacklist', version: null },
    });
    await expect(
      registerMember({ phone: '13900000000', smsCode: '123456', ip: '198.51.100.23', ua: 'UA' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(dbMock.transaction).not.toHaveBeenCalled();
  });

  it('名单未命中/不存在 → 正常放行进入后续校验', async () => {
    smsMock.mockResolvedValueOnce(false);
    await expect(
      loginMember({ loginType: 'sms', phone: '13800000001', smsCode: '000000', ip: '1.2.3.4', ua: 'UA' }),
    ).rejects.toMatchObject({ status: 400, message: '验证码错误或已过期' });
  });
});

describe('registerMember', () => {
  const base = { ...REQ, source: 'web' };

  it('无密码且无（手机号+验证码）→ 400', async () => {
    await expect(registerMember({ ...base, username: 'bob' })).rejects.toMatchObject({
      status: 400,
      message: '请设置密码，或使用手机验证码注册',
    });
  });

  it('手机号注册验证码错误 → 400', async () => {
    smsMock.mockResolvedValueOnce(false);
    await expect(registerMember({ ...base, phone: '13900139000', smsCode: '000000' })).rejects.toMatchObject({
      status: 400,
      message: '验证码错误或已过期',
    });
    expect(smsMock).toHaveBeenCalledWith('13900139000', 'register', '000000');
  });

  it('用户名已被注册 → 400', async () => {
    dbMock.select.mockReturnValueOnce(createChain([{ id: 99 }]));
    await expect(registerMember({ ...base, username: 'alice', password: PASSWORD })).rejects.toMatchObject({
      status: 400,
      message: '用户名已被注册',
    });
  });

  it('成功注册：密码 bcrypt 落库，事务内初始化积分 + 钱包账户', async () => {
    const created = makeMember({ id: 20, username: 'bob', phone: null, email: null });
    dbMock.select
      .mockReturnValueOnce(createChain([])) // username 可用
      .mockReturnValueOnce(createChain([{ id: 3 }])); // 默认等级
    const memberInsert = createChain([created]);
    const pointsInsert = createChain([]);
    const walletInsert = createChain([]);
    dbMock.insert.mockReturnValueOnce(memberInsert).mockReturnValueOnce(pointsInsert).mockReturnValueOnce(walletInsert);

    const result = await registerMember({ ...base, username: 'bob', password: PASSWORD });

    const inserted = memberInsert.values.mock.calls[0][0];
    expect(inserted.username).toBe('bob');
    expect(inserted.levelId).toBe(3);
    expect(inserted.registerIp).toBe(REQ.ip);
    expect(inserted.password).not.toBe(PASSWORD); // 绝不明文落库
    expect(await bcrypt.compare(PASSWORD, inserted.password)).toBe(true);
    expect(pointsInsert.values).toHaveBeenCalledWith({ memberId: 20 });
    expect(walletInsert.values).toHaveBeenCalledWith({ memberId: 20 });
    expect(result.token.accessToken).toBeTruthy();
    // 服务端权威事件：仅在事务成功后触发，且不落 phone/email 原值
    expect(publishAnalyticsFactWithinMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        eventName: 'member.registered',
        memberId: 20,
        properties: expect.objectContaining({ memberId: 20, hasPhone: false, hasEmail: false }),
      }),
      expect.objectContaining({ type: 'member.member' }),
      expect.any(String),
    );
    const props = publishAnalyticsFactWithinMock.mock.calls[0][1].properties as Record<string, unknown>;
    expect(JSON.stringify(props)).not.toMatch(/13900139000|@example\.com/);
  });

  it('并发注册撞唯一约束 → 400 统一提示', async () => {
    dbMock.select.mockReturnValueOnce(createChain([])).mockReturnValueOnce(createChain([{ id: 3 }]));
    dbMock.insert.mockReturnValueOnce(createChain(() => Promise.reject({ cause: { code: '23505' } })));

    await expect(registerMember({ ...base, username: 'bob', password: PASSWORD })).rejects.toMatchObject({
      status: 400,
      message: '用户名、手机号或邮箱已被注册',
    });
    expect(publishAnalyticsFactWithinMock).not.toHaveBeenCalled();
  });

  it('昵称缺省时按 手机号 > 用户名 > 邮箱前缀 兜底', async () => {
    dbMock.select.mockReturnValueOnce(createChain([])).mockReturnValueOnce(createChain([{ id: 3 }]));
    const memberInsert = createChain([makeMember({ id: 21 })]);
    dbMock.insert.mockReturnValueOnce(memberInsert);

    await registerMember({ ...base, email: 'carol@example.com', password: PASSWORD });

    expect(memberInsert.values.mock.calls[0][0].nickname).toBe('carol');
  });
});

// ─── 密码管理 ─────────────────────────────────────────────────────────────────
describe('changeMyMemberPassword', () => {
  beforeEach(() => {
    currentMemberMock.mockReturnValue({ memberId: 1, identifier: 'alice', type: 'member', tenantId: null, jti: 'j1' });
  });

  it('已设密码时未提供原密码 → 400', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    await expect(changeMyMemberPassword({ newPassword: 'NewP@ss123' })).rejects.toMatchObject({
      status: 400,
      message: '请输入原密码',
    });
  });

  it('原密码错误 → 400', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    await expect(changeMyMemberPassword({ oldPassword: 'wrong', newPassword: 'NewP@ss123' })).rejects.toMatchObject({
      status: 400,
      message: '原密码错误',
    });
  });

  it('原密码正确 → 更新为新密码 bcrypt 哈希', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    const updateChain = createChain([]);
    dbMock.update.mockReturnValueOnce(updateChain);

    await changeMyMemberPassword({ oldPassword: PASSWORD, newPassword: 'NewP@ss123' });

    const patch = updateChain.set.mock.calls[0][0];
    expect(await bcrypt.compare('NewP@ss123', patch.password)).toBe(true);
  });

  it('短信注册用户首次设密码无需原密码', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember({ password: null })]));
    const updateChain = createChain([]);
    dbMock.update.mockReturnValueOnce(updateChain);

    await changeMyMemberPassword({ newPassword: 'FirstP@ss1' });

    expect(updateChain.set).toHaveBeenCalled();
  });
});

describe('resetMemberPassword', () => {
  const input = { phone: '13800138000', smsCode: '123456', newPassword: 'ResetP@ss1' };

  it('验证码错误 → 400', async () => {
    smsMock.mockResolvedValueOnce(false);
    await expect(resetMemberPassword(input)).rejects.toMatchObject({ status: 400 });
  });

  it('手机号未注册 → 400', async () => {
    dbMock.select.mockReturnValueOnce(createChain([]));
    await expect(resetMemberPassword(input)).rejects.toMatchObject({ status: 400, message: '该手机号未注册' });
  });

  it('重置成功 → 更新密码并强制下线该会员所有会话', async () => {
    dbMock.select.mockReturnValueOnce(createChain([makeMember()]));
    const updateChain = createChain([]);
    dbMock.update.mockReturnValueOnce(updateChain);

    await resetMemberPassword(input);

    expect(smsMock).toHaveBeenCalledWith('13800138000', 'reset', '123456');
    expect(await bcrypt.compare('ResetP@ss1', updateChain.set.mock.calls[0][0].password)).toBe(true);
    expect(forceLogoutAllByMember).toHaveBeenCalledWith(1); // 防旧会话继续有效
  });
});

describe('logoutMember', () => {
  it('携带 jti → 移除对应会话', async () => {
    currentMemberMock.mockReturnValue({
      memberId: 1,
      identifier: 'alice',
      type: 'member',
      tenantId: null,
      jti: 'jti-9',
    });
    await logoutMember();
    expect(removeMemberSession).toHaveBeenCalledWith('jti-9');
  });

  it('无 jti（历史 token）→ 静默成功', async () => {
    currentMemberMock.mockReturnValue({ memberId: 1, identifier: 'alice', type: 'member', tenantId: null });
    await logoutMember();
    expect(removeMemberSession).not.toHaveBeenCalled();
  });
});

// ─── updateMyMemberProfile：服务端权威事件（仅传变更字段名，不落 PII）──────────
describe('updateMyMemberProfile', () => {
  beforeEach(() => {
    currentMemberMock.mockReturnValue({ memberId: 1, identifier: 'alice', type: 'member', tenantId: 2, jti: 'j1' });
    (dbMock.query.members.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...makeMember(),
      level: { name: '普通会员' },
      pointAccount: { balance: 10 },
      wallet: { balance: 0 },
    });
  });

  it('有变更字段 → 更新成功后触发 member.profile.updated，仅含字段名不含值', async () => {
    const updateChain = createChain([]);
    dbMock.update.mockReturnValueOnce(updateChain);

    await updateMyMemberProfile({ nickname: '新昵称', email: 'new@example.com' });

    expect(publishAnalyticsFactWithinMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        eventName: 'member.profile.updated',
        memberId: 1,
        tenantId: 2,
        properties: { memberId: 1, changedFields: ['nickname', 'email'] },
      }),
      expect.objectContaining({ type: 'member.member' }),
      expect.any(String),
    );
    const props = publishAnalyticsFactWithinMock.mock.calls[0][1].properties as Record<string, unknown>;
    expect(JSON.stringify(props)).not.toMatch(/新昵称|new@example\.com/);
  });

  it('无任何变更字段 → 不触发事件（无实际更新）', async () => {
    await updateMyMemberProfile({});
    expect(dbMock.update).not.toHaveBeenCalled();
    expect(publishAnalyticsFactWithinMock).not.toHaveBeenCalled();
  });

  it('更新失败（唯一约束冲突）→ 不触发事件', async () => {
    dbMock.update.mockReturnValueOnce(createChain(() => Promise.reject({ cause: { code: '23505' } })));
    await expect(updateMyMemberProfile({ email: 'dup@example.com' })).rejects.toMatchObject({ status: 400 });
    expect(publishAnalyticsFactWithinMock).not.toHaveBeenCalled();
  });
});
